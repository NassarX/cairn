import { randomUUID as nodeUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { MAX_NEW_ITEMS } from "./ci-run.ts";
import { ItemError, parseItem, serializeItem, type Grade, type Item } from "./item.ts";
import { lintItem } from "./lint.ts";
import { findRepoRoot } from "./repo-root.ts";
import { assertSafeWritePath } from "./safe-path.ts";
import { defaultSources, exitReason, schemeOf, sourceFor, type Exec, type Source } from "./sources.ts";
import { isGithubName, parseGithubUri } from "./source-uri.ts";
import { CONTROLS, errorText, slugify } from "./text.ts";

export type { Exec };

export type DraftItem = {
  kind: string;
  claim: string;
  grade: Grade;
  sources: { uri: string; retrieved: string }[];
  scope?: Item["scope"];
  owner?: string;
  body?: string;
};

const MAX_DIFF_LINES = 200;

async function ghText(exec: Exec, args: string[]): Promise<string> {
  const what = `gh ${args.slice(0, 2).join(" ")}`;
  let r;
  try {
    r = await exec("gh", args);
  } catch (e) {
    throw new Error(`${what} failed: ${errorText(e)}`, { cause: e });
  }
  if (r.code !== 0) throw new Error(exitReason(what, r));
  return Buffer.from(r.stdout).toString("utf8");
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`gh ${what} returned invalid JSON`);
  }
}

export async function assembleDraftContext(args: { pr: string; exec: Exec }): Promise<{
  ticketLinks: string[];
  diffStat: string;
  droppedNames: number;
  filesTruncated: boolean;
  threadUris: string[];
}> {
  const p = parseGithubUri(args.pr);
  if (p === null || p.kind !== "pull") throw new Error("invalid pull request URI: expected github://owner/repo/pull/N");
  const { owner, repo, n } = p;
  const view = parseJson(
    await ghText(args.exec, [
      "pr",
      "view",
      n,
      "--repo",
      `${owner}/${repo}`,
      "--json",
      "title,body,closingIssuesReferences,url",
    ]),
    "pr view",
  );
  const files = parseJson(
    await ghText(args.exec, ["api", `repos/${owner}/${repo}/pulls/${n}/files?per_page=100`, "--jq", "map(.filename)"]),
    "api files",
  );
  if (!Array.isArray(files)) throw new Error("gh api files did not return a list");
  const comments = parseJson(await ghText(args.exec, ["api", `repos/${owner}/${repo}/pulls/${n}/comments`]), "api");

  const refs = (view as { closingIssuesReferences?: unknown } | null)?.closingIssuesReferences;
  const ticketLinks: string[] = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const url = (ref as { url?: unknown } | null)?.url;
    const m =
      typeof url === "string" ? /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/([0-9]{1,10})$/.exec(url) : null;
    if (m && isGithubName(m[1]) && isGithubName(m[2])) ticketLinks.push(`github://${m[1]}/${m[2]}/issues/${m[3]}`);
  }
  const threadUris: string[] = [];
  for (const c of Array.isArray(comments) ? comments : []) {
    const id = (c as { id?: unknown } | null)?.id;
    if (typeof id === "number" || typeof id === "string") {
      if (/^[0-9]{1,20}$/.test(String(id))) threadUris.push(`github://${owner}/${repo}/pull/${n}#discussion_r${id}`);
    }
  }
  const names = files.filter((name): name is string => typeof name === "string" && name !== "");
  const clean = names.filter((l) => !CONTROLS.test(l));
  const droppedNames = names.length - clean.length;
  const diffStat = clean
    .slice(0, MAX_DIFF_LINES)
    .map((l) => Array.from(l).slice(0, 300).join(""))
    .join("\n");
  const filesTruncated = files.length >= 100 || clean.length > MAX_DIFF_LINES;
  return { ticketLinks, diffStat, droppedNames, filesTruncated, threadUris };
}

const DRAFTED_BY = /^github:\/\/[^/\s]+\/[^/\s]+\/pull\/\d+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const slugOf = (kind: string, claim: string): string =>
  slugify(`${kind} ${claim.split(/\s+/).slice(0, 6).join(" ")}`, `${kind}\n${claim}`, 80) || "item";

function toItem(d: unknown, id: string, draftedBy: string): Item | string {
  if (!isObj(d)) return "draft is not an object";
  const { kind, claim, grade, sources, scope, owner, body } = d;
  if (typeof kind !== "string" || kind.trim() === "") return "kind must be a non-empty string";
  if (typeof claim !== "string" || claim.trim() === "") return "claim must be a non-empty string";
  if (grade !== "inferred" && grade !== "unknown") return `propose cannot write grade ${String(grade)}`;
  if (sources !== undefined && !Array.isArray(sources)) return "sources must be an array";
  const src = (sources ?? []) as unknown[];
  for (const s of src) {
    if (!isObj(s) || typeof s["uri"] !== "string" || typeof s["retrieved"] !== "string")
      return "each source needs a string uri and retrieved";
  }
  if (owner !== undefined && typeof owner !== "string") return "owner must be a string";
  if (body !== undefined && typeof body !== "string") return "body must be a string";
  if (scope !== undefined && !isObj(scope)) return "scope must be an object";
  const strs = (v: unknown): string[] | undefined =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
  const item: Item = {
    schema: 1,
    id,
    kind,
    claim,
    grade,
    status: "open",
    sources: (src as Record<string, string>[]).map((s) => ({
      uri: s["uri"] as string,
      retrieved: s["retrieved"] as string,
    })),
    body: body ?? "",
    extra: { "drafted-by": draftedBy },
  };
  if (isObj(scope)) {
    const paths = strs(Object.hasOwn(scope, "paths") ? scope["paths"] : undefined);
    const areas = strs(Object.hasOwn(scope, "areas") ? scope["areas"] : undefined);
    item.scope = { ...(paths ? { paths } : {}), ...(areas ? { areas } : {}) };
  }
  if (owner !== undefined) item.owner = owner;
  return item;
}

async function recordDigests(item: Item, sources: Source[]): Promise<{ source: number; reason: string }[]> {
  const missing: { source: number; reason: string }[] = [];
  for (const [i, s] of item.sources.entries()) {
    const handler = sourceFor(s.uri, sources);
    const got =
      handler === undefined
        ? { unreachable: `no source for scheme "${schemeOf(s.uri)}"` }
        : await handler.fetch(s.uri).catch((e: unknown) => ({ unreachable: errorText(e) }));
    if ("digest" in got) s.digest = got.digest;
    else missing.push({ source: i, reason: got.unreachable });
  }
  return missing;
}

export async function proposeItems(
  storeDir: string,
  drafts: DraftItem[],
  draftedBy: string,
  deps: { randomUUID?: () => string; repoDir?: string; sources?: Source[] } = {},
): Promise<{
  written: string[];
  rejected: { index: number; reason: string }[];
  undigested: { file: string; source: number; reason: string }[];
}> {
  if (draftedBy !== "agent" && !DRAFTED_BY.test(draftedBy)) {
    throw new Error("drafted-by must be 'agent' or a pull request URI (github://owner/repo/pull/N)");
  }
  if (!Array.isArray(drafts)) throw new Error("drafts must be an array");
  if (drafts.length > MAX_NEW_ITEMS) throw new Error(`too many drafts: ${drafts.length} (max ${MAX_NEW_ITEMS})`);
  const uuid = deps.randomUUID ?? nodeUUID;
  const root = resolve(deps.repoDir ?? (await findRepoRoot(storeDir, process.cwd())));
  const relStore = relative(root, resolve(storeDir)).split(sep).join("/");
  if (relStore === ".." || relStore.startsWith("../") || isAbsolute(relStore))
    throw new Error("store directory is outside the repository");
  const dirRel = [relStore, "proposed"].filter(Boolean).join("/");
  const sources = deps.sources ?? defaultSources(root);
  const written: string[] = [];
  const undigested: { file: string; source: number; reason: string }[] = [];
  const rejected: { index: number; reason: string }[] = [];
  for (const [index, draft] of drafts.entries()) {
    const id = uuid();
    const item = toItem(draft, id, draftedBy);
    if (typeof item === "string") {
      rejected.push({ index, reason: item });
      continue;
    }
    const findings = lintItem(item, "proposed/draft.md");
    if (findings.length > 0) {
      rejected.push({ index, reason: findings.map((f) => f.message).join("; ") });
      continue;
    }
    const missing = await recordDigests(item, sources);
    let text: string;
    try {
      text = serializeItem(item);
      parseItem(text);
    } catch (e) {
      rejected.push({ index, reason: e instanceof ItemError ? `${e.code}: ${e.message}` : String(e) });
      continue;
    }
    const slug = slugOf(item.kind, item.claim);
    for (let attempt = 0; ; attempt++) {
      const name = attempt === 0 ? `${slug}.md` : `${slug}-${id.replace(/-/g, "").slice(0, 6 + attempt)}.md`;
      const rel = `${dirRel}/${name}`;
      await assertSafeWritePath(root, rel);
      await mkdir(join(root, dirRel), { recursive: true });
      try {
        await writeFile(join(root, rel), text, { flag: "wx" });
        written.push(rel);
        undigested.push(...missing.map((m) => ({ file: rel, ...m })));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 5) throw e;
      }
    }
  }
  return { written, rejected, undigested };
}
