import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { serializeItem, type Item } from "../src/item.ts";
import { defaultExec, type Exec } from "../src/sources.ts";

export const ID1 = "11111111-1111-4111-8111-111111111111";

export const mkItem = (id: string = ID1, over: Partial<Item> = {}, extra: Record<string, unknown> = {}): Item => ({
  schema: 1,
  id,
  kind: "fact",
  claim: "The widget retries twice.",
  grade: "inferred",
  status: "open",
  sources: [{ uri: "https://example.com/doc", retrieved: "2026-01-01" }],
  body: "Body text.\n",
  extra: { "drafted-by": "agent", ...extra },
  ...over,
});

export const git = (dir: string, ...args: string[]): string =>
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" },
  ).trim();

export async function initRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cairn-git-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "root");
  return dir;
}

export async function commitItems(dir: string, items: Record<string, Item>, message = "change"): Promise<string> {
  for (const [rel, item] of Object.entries(items)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), serializeItem(item));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

export const confirmedBy = (review: number, pr = 7, repo = "acme/widgets"): Record<string, unknown> => ({
  "confirmed-by": `github://${repo}/pull/${pr}#pullrequestreview-${review}`,
});

export const confirmedDraft = (i: Item): Item => ({ ...i, grade: "confirmed", status: "active" });

export const withConfirmedBy = (i: Item, review = 100, pr = 7, repo = "acme/widgets"): Item => ({
  ...i,
  extra: { ...i.extra, ...confirmedBy(review, pr, repo) },
});

export const headCommit = (dir: string): string => git(dir, "rev-parse", "HEAD");
export const rootCommit = (dir: string): string => git(dir, "rev-list", "--max-parents=0", "HEAD");

export async function inDir<T>(dir: string, fn: () => Promise<T> | T): Promise<T> {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
}

export type Who = { author?: string | null; committer?: string | null };

export const prCommitsArgs = (repo = "acme/widgets", pr = 7): string[] => [
  "api",
  "--paginate",
  "--slurp",
  `repos/${repo}/pulls/${pr}/commits?per_page=100`,
];

export function prCommits(dir: string, base: string, who: (sha: string) => Who = () => ({})): unknown[] {
  let shas: string[];
  try {
    shas = git(dir, "rev-list", "--reverse", `${base}..HEAD`).split("\n").filter(Boolean);
  } catch {
    shas = [];
  }
  return shas.map((sha) => {
    const w = { author: "alice", committer: "alice", ...who(sha) };
    const account = (login: string | null) => (login === null ? null : { login, type: "User" });
    return { sha, author: account(w.author), committer: account(w.committer) };
  });
}

export function ghCommits(
  dir: string,
  base: () => string,
  who?: (sha: string) => Who,
  repo = "acme/widgets",
  pr = 7,
): Exec {
  return async (file, args) => {
    if (file !== "gh") return defaultExec(file, args);
    if (args.join(" ") !== prCommitsArgs(repo, pr).join(" ")) return { code: 9, stdout: new Uint8Array() };
    return { code: 0, stdout: Buffer.from(JSON.stringify([prCommits(dir, base(), who)])) };
  };
}
