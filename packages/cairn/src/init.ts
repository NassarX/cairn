import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { configuredStore } from "./config.ts";
import { digestOf } from "./digest.ts";
import { serializeItem, type Item } from "./item.ts";
import { lintItem } from "./lint.ts";
import { assertSafeWritePath, SYMLINK_REFUSAL, UnsafePathError } from "./safe-path.ts";
import { fileUri } from "./source-uri.ts";
import { maskFences } from "./markdown.ts";
import { loadStore } from "./store.ts";
import { slugify } from "./text.ts";

export type InitResult = { created: string[]; skipped: { file: string; reason: string }[] };

const INDEX = `# Knowledge

This folder holds what your team knows about this repo, one item per file.
Items are Markdown with YAML front matter: a claim, a grade, and the sources behind it.

Check them with \`cairn lint\`. Items under \`imported/\` are pointers to existing docs; read the source for details.
`;
const STORE_WIDE = ["ENOSPC", "EROFS", "EACCES", "EPERM", "EIO"];
const POINTER = "Imported pointer; read the source for details.";
const ADR_DIRS = ["docs/adr", "docs/adrs", "adr"];
const TOP_FILES: [string, string][] = [
  ["AGENTS.md", "convention"],
  ["CLAUDE.md", "convention"],
  ["README.md", "overview"],
];
const LABEL: Record<string, string> = { adr: "ADR", convention: "Convention", overview: "Overview" };

async function kind(path: string): Promise<"file" | "dir" | "symlink" | "other" | undefined> {
  try {
    const s = await lstat(path);
    if (s.isSymbolicLink()) return "symlink";
    if (s.isFile()) return "file";
    return s.isDirectory() ? "dir" : "other";
  } catch {
    return undefined;
  }
}

async function exists(path: string): Promise<boolean> {
  return (await kind(path)) !== undefined;
}

async function createIfMissing(repoDir: string, rel: string, text: string, created: string[]): Promise<void> {
  await assertSafeWritePath(repoDir, rel);
  const abs = join(repoDir, rel);
  if (await exists(abs)) return;
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, text, { flag: "wx" });
  created.push(rel);
}

async function scan(repoDir: string, skipped: InitResult["skipped"]): Promise<{ rel: string; kind: string }[]> {
  const out: { rel: string; kind: string }[] = [];
  const note = (file: string) => {
    if (!skipped.some((s) => s.file === file)) skipped.push({ file, reason: SYMLINK_REFUSAL });
  };
  const add = async (rel: string, k: string) => {
    const t = await kind(join(repoDir, rel));
    if (t === "file") out.push({ rel, kind: k });
    else if (t === "symlink") note(rel);
  };
  for (const dir of ADR_DIRS) {
    const parts = dir.split("/");
    let ok = true;
    for (let i = 1; ok && i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      const t = await kind(join(repoDir, prefix));
      if (t === "symlink") note(prefix);
      ok = t === "dir";
    }
    if (!ok) continue;
    try {
      const names = (await readdir(join(repoDir, dir))).filter((n) => n.endsWith(".md")).sort();
      for (const n of names) await add(`${dir}/${n}`, "adr");
    } catch (e) {
      skipped.push({ file: dir, reason: (e as Error).message });
    }
  }
  for (const [name, k] of TOP_FILES) await add(name, k);
  return out;
}

const slugOf = (rel: string): string => slugify(rel, rel, 71);

const isBlank = (c: string | undefined): boolean => c === " " || c === "\t";

function atxHeading(line: string): string | undefined {
  if (/[\r\n\u2028\u2029]/.test(line)) return undefined;
  let hashes = 0;
  while (line[hashes] === "#") hashes++;
  if (hashes === 0 || hashes > 6 || !isBlank(line[hashes])) return undefined;
  let start = hashes;
  while (start < line.length - 1 && isBlank(line[start])) start++;
  if (start === hashes) return undefined;
  let end = line.length;
  while (end > start + 1 && isBlank(line[end - 1])) end--;
  while (end > start + 1 && line[end - 1] === "#") end--;
  while (end > start + 1 && isBlank(line[end - 1])) end--;
  return line.slice(start, end);
}

function headingOf(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  let i = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) i = end + 1;
  }
  for (const line of maskFences(lines.slice(i))) {
    const h = atxHeading(line);
    if (h) return h;
  }
  return undefined;
}

export async function init(repoDir: string, opts: { importExisting: boolean; now?: () => Date }): Promise<InitResult> {
  const created: string[] = [];
  const skipped: InitResult["skipped"] = [];
  const store = await configuredStore(repoDir);
  if ((await kind(join(repoDir, store))) === "symlink") {
    return { created, skipped: [{ file: store, reason: SYMLINK_REFUSAL }] };
  }
  await createIfMissing(repoDir, `${store}/index.md`, INDEX, created);
  await createIfMissing(
    repoDir,
    "cairn.config.json",
    `${JSON.stringify({ schema: 1, store: "knowledge" }, null, 2)}\n`,
    created,
  );
  if (!opts.importExisting) return { created, skipped };

  const known = new Set((await loadStore(join(repoDir, store))).items.flatMap((i) => i.item.sources.map((s) => s.uri)));
  const date = (opts.now?.() ?? new Date()).toISOString().slice(0, 10);
  for (const { rel, kind: k } of await scan(repoDir, skipped)) {
    const uri = fileUri(rel);
    if (known.has(uri)) continue;
    let text: string;
    try {
      const bytes = await readFile(join(repoDir, rel));
      const heading = headingOf(bytes.toString("utf8")) ?? rel.slice(rel.lastIndexOf("/") + 1);
      const item: Item = {
        schema: 1,
        id: randomUUID(),
        kind: k,
        claim: Array.from(`${LABEL[k]}: ${heading}`).slice(0, 120).join(""),
        grade: "inferred",
        status: "open",
        sources: [{ uri, retrieved: date, digest: digestOf(bytes) }],
        body: POINTER,
        extra: {},
      };
      const bad = lintItem(item, rel)[0];
      if (bad) {
        skipped.push({ file: rel, reason: bad.message });
        continue;
      }
      text = serializeItem(item);
    } catch (e) {
      skipped.push({ file: rel, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    try {
      const imported = `${store}/imported`;
      await assertSafeWritePath(repoDir, imported);
      await mkdir(join(repoDir, imported), { recursive: true });
      const base = slugOf(rel);
      let slug = base;
      for (let n = 2; await exists(join(repoDir, imported, `${slug}.md`)); n++) slug = `${base}-${n}`;
      await createIfMissing(repoDir, `${imported}/${slug}.md`, text, created);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (!(e instanceof UnsafePathError) && code !== undefined && STORE_WIDE.includes(code)) throw e;
      skipped.push({ file: rel, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { created, skipped };
}
