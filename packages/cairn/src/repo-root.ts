import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const exists = async (p: string): Promise<boolean> => {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
};

export async function findRepoRoot(startDir: string, fallback: string): Promise<string> {
  for (let cur = resolve(startDir); ; cur = dirname(cur)) {
    if ((await exists(join(cur, "cairn.config.json"))) || (await exists(join(cur, ".git")))) return cur;
    if (dirname(cur) === cur) return resolve(fallback);
  }
}
