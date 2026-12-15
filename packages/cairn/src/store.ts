import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { ItemError, MAX_ITEM_BYTES, parseItem, type Item } from "./item.ts";
import type { Finding } from "./findings.ts";

export const isItemFile = (rel: string): boolean => rel.endsWith(".md") && rel !== "index.md";

async function markdownFiles(dir: string, root: string, errors: Finding[]): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (dir === root && (code === "ENOENT" || code === "ENOTDIR")) return [];
    const message = `cannot read directory (${code ?? "unknown"}): ${(e as Error).message}`;
    errors.push({ file: relative(root, dir) || ".", rule: "read-error", severity: "error", message });
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await markdownFiles(path, root, errors)));
    else if (entry.isFile() && isItemFile(relative(root, path))) out.push(path);
    else if (entry.isSymbolicLink()) {
      const isDir = (await stat(path).catch(() => null))?.isDirectory() === true;
      if (!isDir && !isItemFile(relative(root, path))) continue;
      const message = isDir ? "symlinked directory was not read" : "symlinked item file was not read";
      errors.push({ file: relative(root, path), rule: "symlink-skipped", severity: "warn", message });
    }
  }
  return out;
}

export async function loadStore(dir: string): Promise<{ items: { file: string; item: Item }[]; errors: Finding[] }> {
  const items: { file: string; item: Item }[] = [];
  const errors: Finding[] = [];
  for (const path of (await markdownFiles(dir, dir, errors)).sort()) {
    const file = relative(dir, path);
    try {
      const size = (await stat(path)).size;
      if (size > MAX_ITEM_BYTES) {
        const message = `file is ${size} bytes; items larger than ${MAX_ITEM_BYTES} bytes are not read`;
        errors.push({ file, rule: "too-large", severity: "error", message });
        continue;
      }
      items.push({ file, item: parseItem(await readFile(path, "utf8")) });
    } catch (e) {
      const message =
        e instanceof ItemError
          ? `${e.code}: ${e.message}`
          : `unreadable: ${e instanceof Error ? e.message : String(e)}`;
      errors.push({ file, rule: "parse-error", severity: "error", message });
    }
  }
  return { items, errors };
}
