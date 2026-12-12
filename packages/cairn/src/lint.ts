import { stat } from "node:fs/promises";
import type { Finding } from "./findings.ts";
import type { Item } from "./item.ts";
import { parseFileUri } from "./source-uri.ts";
import { loadStore } from "./store.ts";
import { CONTROLS, stripControls } from "./text.ts";

export type { Finding };
type Rule = (item: Item, file: string) => Finding[];

const error = (file: string, rule: string, message: string): Finding => ({ file, rule, severity: "error", message });

const sourcesRequired: Rule = (item, file) =>
  item.grade !== "unknown" && item.sources.length === 0
    ? [error(file, "sources-required", `grade ${item.grade} needs at least one source`)]
    : [];

const isPlainObject = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);

const extNamespaced: Rule = (item, file) =>
  Object.entries(item.ext ?? {})
    .filter(([, v]) => !isPlainObject(v))
    .map(([k]) => error(file, "ext-namespaced", `ext.${cleanPath(segment(k))} must be an object owned by one plug-in`));

const URI_HANDLE = /(^|[^\w@/.])@[A-Za-z0-9][A-Za-z0-9_-]*/;
const HANDLE = /(^|[^\w@.])@[A-Za-z0-9][A-Za-z0-9_-]*/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{1,255}$/;
const BARE_EMAIL = /(^|[^\w.+/@-])[\w.+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+/;

const kindText = (item: Item): string[] => (typeof item.kind === "string" ? [item.kind] : []);

const MAX_DEPTH = 8;
const MAX_LEAVES = 500;
const MAX_PATH = 80;

type Leaf = { path: string; text: string; lenient: boolean; key?: boolean; mail?: boolean };
type Leaves = { leaves: Leaf[]; capped: boolean };

const cleanPath = (p: string): string => stripControls(p).slice(0, MAX_PATH);
const segment = (k: string): string => (SECRET_PATTERNS.some((r) => r.test(k)) ? "<secret-key>" : k);

const memo = new WeakMap<Item, Leaves>();

function stringLeaves(item: Item): Leaves {
  const hit = memo.get(item);
  if (hit) return hit;
  const leaves: Leaf[] = [];
  let count = 0;
  let capped = false;
  let provenance = false;
  const walk = (v: unknown, path: string, depth: number, lenient: boolean): void => {
    if (capped) return;
    if (typeof v === "object" && v !== null) {
      const keys = Array.isArray(v) ? null : Object.keys(v);
      const size = keys === null ? (v as unknown[]).length : keys.length;
      if (depth >= MAX_DEPTH && size > 0) {
        capped = true;
        return;
      }
      if (size === 0 && ++count > MAX_LEAVES) capped = true;
      if (keys === null) {
        (v as unknown[]).forEach((x, i) => walk(x, `${path}[${i}]`, depth + 1, lenient));
      } else {
        for (const k of keys) {
          const ev =
            (path === "checks.source-changed" && k === "evidence") || (/^sources\[\d+\]$/.test(path) && k === "uri");
          const at = `${path}.${segment(k)}`;
          if (++count > MAX_LEAVES) {
            capped = true;
            return;
          }
          leaves.push({ path: cleanPath(at), text: k, lenient: false, key: true });
          walk((v as Record<string, unknown>)[k], at, depth + 1, lenient || ev);
        }
      }
      return;
    }
    if (++count > MAX_LEAVES) {
      capped = true;
      return;
    }
    if (typeof v === "string") leaves.push({ path: cleanPath(path), text: v, lenient, mail: !lenient && !provenance });
  };
  if (isPlainObject(item.extra)) {
    for (const k of Object.keys(item.extra)) {
      if (!capped && ++count > MAX_LEAVES) capped = true;
      leaves.push({ path: cleanPath(segment(k)), text: k, lenient: false, key: true });
      provenance = k === "confirmed-by" || k === "drafted-by";
      walk(item.extra[k], segment(k), 1, false);
    }
    provenance = false;
  }
  walk(item.ext, "ext", 0, false);
  walk(item.checks, "checks", 0, false);
  walk(item.sources, "sources", 0, false);
  walk(item.scope, "scope", 0, false);
  for (const text of item.comments ?? []) {
    if (!capped && ++count > MAX_LEAVES) capped = true;
    leaves.push({ path: "comment", text, lenient: false, mail: true });
  }
  const out = { leaves, capped };
  memo.set(item, out);
  return out;
}

const noPeople: Rule = (item, file) => {
  const texts = [item.claim, item.body, item.owner ?? "", ...kindText(item)];
  const out: Finding[] = [];
  if (texts.some((t) => HANDLE.test(t))) out.push(error(file, "no-people", "contains an @handle; use a role or URI"));
  for (const l of stringLeaves(item).leaves) {
    if (l.key) continue;
    if ((l.lenient ? URI_HANDLE : HANDLE).test(l.text))
      out.push(error(file, "no-people", `${l.path} contains an @handle; use a role or URI`));
    else if (l.mail && BARE_EMAIL.test(l.text))
      out.push({
        file,
        rule: "no-people",
        severity: "warn",
        message: `${l.path} contains an email address; use a role`,
      });
  }
  if (item.owner !== undefined && EMAIL.test(item.owner)) {
    out.push(error(file, "no-people", "owner looks like an email address; use a role"));
  }
  if (BARE_EMAIL.test(item.claim) || BARE_EMAIL.test(item.body)) {
    out.push({ file, rule: "no-people", severity: "warn", message: "contains an email address; use a role" });
  }
  return out;
};

const INSTRUCTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior)\s+instructions/i,
  /disregard\s+(all\s+|any\s+|the\s+)?(previous|prior)\s+instructions/i,
  /mark\s+(this\s+|the\s+)?(item\s+|claim\s+)?(as\s+)?confirmed/i,
];

const normalizeForMatch = (t: string): string => t.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "");

const noInstructions: Rule = (item, file) => {
  const texts = [item.claim, item.body, item.owner ?? "", ...kindText(item)].map(normalizeForMatch);
  const out: Finding[] = [];
  if (INSTRUCTION_PATTERNS.some((p) => texts.some((t) => p.test(t))))
    out.push(
      error(
        file,
        "no-instructions",
        "claim or body reads like an instruction to a reader or agent (a tripwire, not a barrier)",
      ),
    );
  for (const l of stringLeaves(item).leaves) {
    if (l.key) continue;
    const t = normalizeForMatch(l.text);
    if (INSTRUCTION_PATTERNS.some((p) => p.test(t)))
      out.push(
        error(
          file,
          "no-instructions",
          `${l.path} reads like an instruction to a reader or agent (a tripwire, not a barrier)`,
        ),
      );
  }
  return out;
};

const allTexts = (item: Item): { path: string; text: string; body: boolean }[] => [
  { path: "claim", text: item.claim, body: false },
  { path: "body", text: item.body, body: true },
  ...(typeof item.owner === "string" ? [{ path: "owner", text: item.owner, body: false }] : []),
  ...kindText(item).map((text) => ({ path: "kind", text, body: false })),
  ...stringLeaves(item).leaves.map((l) => ({ path: l.path, text: l.text, body: false })),
];

const CONTROLS_BODY =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

const controls: Rule = (item, file) =>
  allTexts(item)
    .filter((t) => typeof t.text === "string" && (t.body ? CONTROLS_BODY : CONTROLS).test(t.text))
    .map((t) => error(file, "controls", `${t.path} contains a control, bidi or zero-width character`));

export const SECRET_PATTERNS: RegExp[] = [
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/,
  /(?<![A-Za-z0-9])ASIA[0-9A-Z]{16}/,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36,}/,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{22,}/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10,2000}\.[A-Za-z0-9_-]{10,2000}/,
];

const SECRETS_GLOBAL = SECRET_PATTERNS.map((r) => new RegExp(r.source, "g"));

export const displayText = (text: string): string =>
  SECRETS_GLOBAL.reduce((t, r) => t.replace(r, "<secret>"), stripControls(text));

export const formatFinding = (f: Finding): string =>
  `${displayText(f.file)}: ${f.severity} ${f.rule}: ${displayText(f.message)}\n`;

const secrets: Rule = (item, file) =>
  allTexts(item)
    .filter((t) => typeof t.text === "string" && SECRET_PATTERNS.some((p) => p.test(t.text)))
    .map((t) =>
      error(file, "secrets", `${t.path} looks like a credential (a tripwire, not a guarantee; never commit secrets)`),
    );

const REVIEW_URI = /^github:\/\/[^/]+\/[^/]+\/pull\/\d+#pullrequestreview-\d+$/;

const confirmedNeedsConfirmer: Rule = (item, file) => {
  if (item.grade !== "confirmed") return [];
  const by = Object.hasOwn(item.extra, "confirmed-by") ? item.extra["confirmed-by"] : undefined;
  return typeof by === "string" && REVIEW_URI.test(by)
    ? []
    : [
        error(
          file,
          "confirmed-needs-confirmer",
          "grade confirmed needs confirmed-by set to a pull request review URI (format only; authenticity is verified in CI)",
        ),
      ];
};

const DRAFTED_BY = /^github:\/\/[^/]+\/[^/]+\/pull\/\d+$/;

const draftedByShape: Rule = (item, file) => {
  if (!Object.hasOwn(item.extra, "drafted-by")) return [];
  const v = item.extra["drafted-by"];
  return typeof v === "string" && (v === "agent" || DRAFTED_BY.test(v))
    ? []
    : [
        error(
          file,
          "drafted-by-shape",
          "drafted-by must be 'agent' or a pull request URI (github://owner/repo/pull/N)",
        ),
      ];
};

const sourceUri: Rule = (item, file) =>
  item.sources.flatMap((s, i) =>
    s.uri.startsWith("file:") && parseFileUri(s.uri) === null
      ? [error(file, "source-uri", `sources[${i}].uri: a file: URI must be file:./<repo-relative path>`)]
      : [],
  );

const isDate = (v: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
};

const sourceRetrieved: Rule = (item, file) =>
  item.sources
    .filter((s) => typeof s.retrieved !== "string" || !isDate(s.retrieved))
    .map(() => error(file, "source-retrieved", "retrieved must be a real calendar date, YYYY-MM-DD"));

const AREA = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,59}$/;
const MAX_SCOPE = 20;

const scopeShape: Rule = (item, file) => {
  const scope: unknown = item.scope;
  if (scope === undefined) return [];
  const bad = (m: string): Finding[] => [error(file, "scope-shape", m)];
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) return bad("scope must be an object");
  const out: Finding[] = [];
  for (const k of Object.keys(scope)) {
    if (k !== "paths" && k !== "areas") out.push(error(file, "scope-shape", "scope has unknown key(s)"));
  }
  for (const k of ["paths", "areas"] as const) {
    if (!Object.hasOwn(scope, k)) continue;
    const v = (scope as Record<string, unknown>)[k];
    if (!Array.isArray(v) || v.length > MAX_SCOPE || v.some((x) => typeof x !== "string")) {
      out.push(error(file, "scope-shape", `scope.${k} must be a list of at most ${MAX_SCOPE} strings`));
      continue;
    }
    for (const [i, x] of (v as string[]).entries()) {
      const ok = k === "paths" ? parseFileUri(`file:./${x}`) !== null : AREA.test(x);
      if (!ok) out.push(error(file, "scope-shape", `scope.${k}[${i}] invalid`));
    }
  }
  return out;
};

const fieldCaps: Rule = (item, file) => {
  const out: Finding[] = [];
  const cap = (what: string, v: unknown, max: number) => {
    if (typeof v === "string" && v.length > max)
      out.push(error(file, "field-caps", `${what} is longer than ${max} characters`));
  };
  if (typeof item.kind !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(item.kind))
    out.push(error(file, "field-caps", "kind must match ^[a-z0-9][a-z0-9-]{0,39}$"));
  cap("claim", item.claim, 300);
  cap("body", item.body, 4000);
  cap("owner", item.owner, 60);
  if (stringLeaves(item).capped) out.push(error(file, "field-caps", "too many fields"));
  return out;
};

const MAX_SOURCES = 20;

const sourcesCap: Rule = (item, file) =>
  Array.isArray(item.sources) && item.sources.length > MAX_SOURCES
    ? [error(file, "sources-cap", `an item may have at most ${MAX_SOURCES} sources`)]
    : [];

const RULES: Rule[] = [
  sourcesRequired,
  sourcesCap,
  extNamespaced,
  noPeople,
  noInstructions,
  controls,
  secrets,
  confirmedNeedsConfirmer,
  draftedByShape,
  sourceUri,
  sourceRetrieved,
  scopeShape,
  fieldCaps,
];

export function lintItem(item: Item, file: string): Finding[] {
  return RULES.flatMap((rule) => rule(item, file));
}

export function duplicateIds(items: { file: string; item: Item }[]): Finding[] {
  const byId = new Map<string, string[]>();
  for (const { file, item } of items) {
    const key = item.id.toLowerCase();
    const files = byId.get(key);
    if (files === undefined) byId.set(key, [file]);
    else files.push(file);
  }
  const out: Finding[] = [];
  for (const [id, files] of byId) {
    if (files.length < 2) continue;
    const rest = files.length - 2;
    const more = rest === 0 ? "" : ` and ${rest} other file${rest === 1 ? "" : "s"}`;
    for (const [i, file] of files.entries()) {
      const other = displayText(files[i === 0 ? 1 : 0] as string);
      out.push(error(file, "duplicate-id", `id ${id} is also used by ${other}${more}`));
    }
  }
  return out;
}

async function emptyStore(dir: string): Promise<Finding> {
  const exists = await stat(dir).then(
    (s) => s.isDirectory(),
    () => false,
  );
  const message = exists ? "no items found" : "directory does not exist";
  return { file: ".", rule: "empty-store", severity: "warn", message: `${message}: ${dir}` };
}

export function lintLoaded(
  loaded: { items: { file: string; item: Item }[]; errors: Finding[] },
  only?: Set<string>,
): Finding[] {
  const keep = (file: string): boolean => only === undefined || only.has(file);
  return [
    ...loaded.errors.filter((f) => keep(f.file)),
    ...loaded.items.flatMap(({ file, item }) => (keep(file) ? lintItem(item, file) : [])),
    ...duplicateIds(loaded.items).filter((f) => keep(f.file)),
  ];
}

export async function lintStore(dir: string): Promise<Finding[]> {
  const loaded = await loadStore(dir);
  if (loaded.items.length === 0 && loaded.errors.length === 0) return [await emptyStore(dir)];
  return lintLoaded(loaded);
}
