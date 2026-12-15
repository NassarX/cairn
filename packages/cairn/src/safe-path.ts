import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { findRepoRoot } from "./repo-root.ts";

export const SYMLINK_REFUSAL = "symlink; not followed";

const UNSAFE_CHARS = /[\x00-\x1f\x7f\\]/;

export const isSafeRelPath = (p: string): boolean =>
  p !== "" &&
  !p.startsWith("/") &&
  !UNSAFE_CHARS.test(p) &&
  !p.split("/").some((x) => x === "" || x === "." || x === "..");

export class UnsafePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafePathError";
  }
}

export async function assertSafeWritePath(repoDir: string, relPath: string): Promise<void> {
  const root = resolve(repoDir);
  if (!resolve(root, relPath).startsWith(root + sep)) throw new UnsafePathError("path escapes the repository");
  let cur = root;
  for (const seg of relPath.split("/").filter(Boolean)) {
    cur = join(cur, seg);
    try {
      if ((await lstat(cur)).isSymbolicLink()) throw new UnsafePathError(SYMLINK_REFUSAL);
    } catch (e) {
      if (e instanceof UnsafePathError) throw e;
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }
}

export async function assertSafeReadPath(repoDir: string, relPath: string): Promise<void> {
  await assertSafeWritePath(repoDir, relPath);
}

export async function assertStoreIsDirectory(dir: string): Promise<void> {
  const found = await stat(dir).catch(() => null);
  if (found !== null && !found.isDirectory()) throw new Error("store is not a directory");
}

const DOTDOT_REFUSAL = "store path must not contain ..";
export const STORE_REFUSAL = "store must be inside the repository and must not be or pass through a symlink";

export async function assertSafeStoreDir(dir: string): Promise<string> {
  const refuse = (): UnsafePathError => new UnsafePathError(STORE_REFUSAL);
  if (dir.split(/[\\/]/).includes("..")) throw new UnsafePathError(DOTDOT_REFUSAL);
  const cwd = process.cwd();
  const rootReal = await realpath(await findRepoRoot(cwd, cwd)).catch(() => null);
  if (rootReal === null) throw refuse();
  const abs = resolve(dir);
  let anchor: string | null = null;
  let nearestReal: string | null = null;
  for (let cur = abs; ; cur = dirname(cur)) {
    const real = await realpath(cur).catch(() => null);
    if (real !== null) nearestReal ??= real;
    if (real === rootReal) {
      anchor = cur;
      break;
    }
    if (dirname(cur) === cur) break;
  }
  if (anchor === null || nearestReal === null) throw refuse();
  if (nearestReal !== rootReal && !nearestReal.startsWith(rootReal + sep)) throw refuse();
  const rel = relative(anchor, abs);
  try {
    if (rel === "") {
      if ((await lstat(abs).catch(() => null))?.isSymbolicLink()) throw refuse();
    } else await assertSafeReadPath(anchor, rel.split(sep).join("/"));
  } catch (e) {
    if (e instanceof UnsafePathError) throw refuse();
    throw e;
  }
  await assertStoreIsDirectory(abs);
  return abs;
}
