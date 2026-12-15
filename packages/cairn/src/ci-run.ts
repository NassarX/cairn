import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { verifyClosingNote } from "./ci.ts";
import { cleanStore, resolveStore } from "./config.ts";
import { parseReviewUri, verifyConfirmations, type Review } from "./confirm.ts";
import { presentAtBase, verifyConfirmedContent } from "./confirm-git.ts";
import type { Finding } from "./findings.ts";
import { displayText, lintLoaded } from "./lint.ts";
import { listPrCommits, verifyNotCommitter, type PrCommit } from "./pr-commits.ts";
import { assertSafeReadPath, isSafeRelPath } from "./safe-path.ts";
import { defaultExec, type Exec } from "./sources.ts";
import { isItemFile, loadStore } from "./store.ts";
import { SHA, stripControls } from "./text.ts";

export const MAX_NEW_ITEMS = 20;
const MAX_CHANGED_ITEMS = 200;

function newItemsResult(tooMany: boolean, unknownBase: string | null, added: number): { ok: boolean; reason?: string } {
  if (tooMany) return { ok: false, reason: `too many changed items (more than ${MAX_CHANGED_ITEMS})` };
  if (unknownBase !== null) return { ok: false, reason: `cannot read changed items at base: ${unknownBase}` };
  if (added > MAX_NEW_ITEMS)
    return { ok: false, reason: `too many new knowledge items in one PR (${added}, at most ${MAX_NEW_ITEMS})` };
  return { ok: true };
}
const MAX_INPUT = 1024 * 1024;
const FLAGS = [
  "--pr",
  "--drafter",
  "--repo",
  "--repo-dir",
  "--base",
  "--store",
  "--pr-body-file",
  "--changed-files",
  "--reviews-file",
];
const REQUIRED = FLAGS.filter((f) => f !== "--repo-dir");
const STORE_ERROR = "--store must be a relative path inside the repository, and not the repository root";

async function readRegular(path: string): Promise<string> {
  const s = await stat(path);
  if (!s.isFile()) throw new Error("input is not a regular file");
  if (s.size > MAX_INPUT) throw new Error("input too large (max 1 MiB)");
  return readFile(path, "utf8");
}

function toReview(v: unknown): Review | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const u = typeof r["user"] === "object" && r["user"] !== null ? (r["user"] as Record<string, unknown>) : {};
  if (typeof r["id"] !== "number" || !Number.isInteger(r["id"]) || typeof r["state"] !== "string") return null;
  if (typeof u["login"] !== "string") return null;
  const out: Review = {
    id: r["id"],
    user: u["login"],
    state: r["state"],
    type: u["type"] === "User" ? "User" : "Bot",
  };
  if (typeof r["commit_id"] === "string") out.commit_id = r["commit_id"];
  if (typeof r["author_association"] === "string") out.author_association = r["author_association"];
  return out;
}

const unsafeChanged = (p: string): boolean => p.startsWith('"') || !isSafeRelPath(p);

export async function ciCommand(rest: string[], usage: string, exec: Exec = defaultExec): Promise<number> {
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    const v = rest[++i];
    if (!FLAGS.includes(a) || v === undefined || (v.startsWith("-") && a !== "--drafter") || flags.has(a)) {
      process.stderr.write(usage);
      return 2;
    }
    flags.set(a, v);
  }
  const repo = flags.get("--repo") ?? "";
  if (
    REQUIRED.some((f) => !flags.has(f)) ||
    !/^[1-9]\d{0,14}$/.test(flags.get("--pr") as string) ||
    !/^[^/\s]+\/[^/\s]+$/.test(repo)
  ) {
    process.stderr.write(usage);
    return 2;
  }
  const pr = Number(flags.get("--pr"));
  const drafter = flags.get("--drafter") as string;
  const base = flags.get("--base") as string;
  if (!SHA.test(base)) throw new Error("--base must be a full lowercase commit id");
  const repoDir = resolve(flags.get("--repo-dir") ?? ".");
  const storeRel = cleanStore(flags.get("--store") as string);
  if (storeRel === null) throw new Error(STORE_ERROR);
  if (!(await stat(repoDir)).isDirectory()) throw new Error("--repo-dir is not a directory");
  await assertSafeReadPath(repoDir, storeRel);
  const store = join(repoDir, storeRel);

  const body = await readRegular(flags.get("--pr-body-file") as string);
  const changedText = await readRegular(flags.get("--changed-files") as string);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readRegular(flags.get("--reviews-file") as string));
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error("reviews file is not valid JSON", { cause: e });
    throw e;
  }
  if (!Array.isArray(parsed)) throw new Error("reviews file is not a JSON array");
  const mapped = parsed.map(toReview);
  const reviews = mapped.filter((r): r is Review => r !== null);
  const out: string[] = [];
  if (reviews.length < mapped.length) out.push(`warn dropped ${mapped.length - reviews.length} malformed review(s)\n`);

  const paths = changedText.split("\0");
  if (paths[paths.length - 1] === "") paths.pop();
  const changed = new Set<string>();
  let unsafe = 0;
  let configChanged = false;
  let nestedConfig = false;
  for (const p of paths) {
    const norm = p.split("/").filter((x) => x !== ".");
    if (norm.join("/") === "cairn.config.json") configChanged = true;
    else if (norm[norm.length - 1] === "cairn.config.json") nestedConfig = true;
    if (unsafeChanged(p)) unsafe++;
    else if (p.startsWith(`${storeRel}/`) && isItemFile(p.slice(storeRel.length + 1)))
      changed.add(p.slice(storeRel.length + 1));
  }

  const tooMany = changed.size > MAX_CHANGED_ITEMS;
  const loaded = await loadStore(store);
  const { items, errors } = loaded;
  let failed = 0;
  const report = (check: string, r: { ok: boolean; reason?: string }): void => {
    if (!r.ok) failed++;
    out.push(r.ok ? `ok ${check}\n` : `fail ${check}: ${r.reason}\n`);
  };
  report(
    "changed-files",
    unsafe === 0 ? { ok: true } : { ok: false, reason: `${unsafe} unsafe or unparsable path(s)` },
  );
  report(
    "config",
    configChanged ? { ok: false, reason: "cairn.config.json changed; needs owner review" } : { ok: true },
  );
  report(
    "nested-config",
    nestedConfig ? { ok: false, reason: "nested cairn.config.json changed; needs owner review" } : { ok: true },
  );
  report(
    "store",
    await resolveStore(repoDir).then(
      (s) => (resolve(s) === resolve(store) ? { ok: true } : { ok: false, reason: "store differs from base" }),
      (e: unknown) => ({ ok: false, reason: displayText(e instanceof Error ? e.message : String(e)) }),
    ),
  );
  const links = errors.some((f) => f.rule === "symlink-skipped");
  report("symlinks", links ? { ok: false, reason: "symlink in store" } : { ok: true });
  let added = 0;
  let unknownBase: string | null = null;
  for (const file of tooMany ? [] : changed) {
    const there = await presentAtBase(repoDir, base, `${storeRel}/${file}`, exec);
    if (typeof there === "string") unknownBase ??= there;
    else if (!there) added++;
  }
  report("new-items", newItemsResult(tooMany, unknownBase, added));
  if (tooMany) return finish(out, failed);
  const findings: Finding[] | null = changed.size > 0 ? lintLoaded(loaded, changed) : null;
  report("closing-note", verifyClosingNote(body, findings));
  const ctx = { repo, pr };
  let prCommits: Promise<PrCommit[] | string> | undefined;
  for (const { file, item } of items) {
    const cites = item.grade === "confirmed" && parseReviewUri(item)?.pr === pr;
    if (item.grade !== "confirmed" || !(changed.has(file) || cites)) continue;
    const confirmation = verifyConfirmations([item], reviews, drafter, ctx)[0];
    let res: { ok: boolean; reason?: string } = confirmation ?? { ok: false, reason: "not confirmed" };
    const path = `${storeRel}/${file}`;
    const { commit, reviewer } = confirmation ?? {};
    if (res.ok && commit !== undefined)
      res = await verifyConfirmedContent({ repoDir, file: path, item, reviewCommit: commit, base, exec });
    if (res.ok && reviewer !== undefined) {
      prCommits ??= listPrCommits(exec, repo, pr);
      const commits = await prCommits;
      res = typeof commits === "string" ? { ok: false, reason: commits } : verifyNotCommitter(reviewer, commits);
    }
    report(`confirmation ${stripControls(file)}`, res);
  }
  return finish(out, failed);
}

function finish(out: string[], failed: number): number {
  out.push(failed > 0 ? `${failed} check(s) failed\n` : "all checks passed\n");
  process.stdout.write(out.join(""));
  return failed > 0 ? 1 : 0;
}
