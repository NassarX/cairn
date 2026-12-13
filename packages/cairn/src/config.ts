import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { UnsafePathError, assertSafeReadPath, assertStoreIsDirectory, STORE_REFUSAL } from "./safe-path.ts";

const UNSAFE_PATH = /[\x00-\x1f\x7f\\]/;

function cleanStore(store: string): string | null {
  const segs = store.split("/");
  while (segs.length > 1 && segs.at(-1) === "") segs.pop();
  const bad = store.startsWith("/") || UNSAFE_PATH.test(store) || segs.some((x) => x === "" || x === "." || x === "..");
  return bad ? null : segs.join("/");
}

export async function resolveStore(repoDir: string): Promise<string> {
  const store = await configuredStore(repoDir);
  try {
    await assertSafeReadPath(repoDir, store);
  } catch (e) {
    if (e instanceof UnsafePathError) throw new UnsafePathError(STORE_REFUSAL);
    throw e;
  }
  await assertStoreIsDirectory(join(repoDir, store));
  return join(repoDir, store);
}

async function configuredStore(repoDir: string): Promise<string> {
  let text: string;
  const path = join(repoDir, "cairn.config.json");
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error("cairn.config.json must not be a symlink");
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "knowledge";
    throw e;
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    throw new Error("cairn.config.json is not valid JSON");
  }
  const store =
    typeof config === "object" && config !== null ? (config as Record<string, unknown>)["store"] : undefined;
  if (store === undefined) return "knowledge";
  const clean = typeof store === "string" ? cleanStore(store) : null;
  if (clean === null) throw new Error("cairn.config.json: store must be a relative path without '.' or '..' segments");
  return clean;
}
