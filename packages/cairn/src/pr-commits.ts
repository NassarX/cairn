import type { ContentResult } from "./confirm-git.ts";
import { exitReason, type Exec } from "./sources.ts";
import { errorText, SHA } from "./text.ts";

export type PrCommit = { sha: string; author: string | null; committer: string | null };

const GITHUB_LISTS_AT_MOST = 250;
const WEB_FLOW = "web-flow";

const loginOf = (v: unknown): string | null | undefined => {
  if (v === null) return null;
  if (typeof v !== "object") return undefined;
  const login = (v as Record<string, unknown>)["login"];
  return typeof login === "string" && login !== "" ? login : undefined;
};

function toCommit(v: unknown): PrCommit | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  const author = loginOf(r["author"]);
  const committer = loginOf(r["committer"]);
  if (typeof r["sha"] !== "string" || !SHA.test(r["sha"]) || author === undefined || committer === undefined)
    return null;
  return { sha: r["sha"], author, committer };
}

export async function listPrCommits(exec: Exec, repo: string, pr: number): Promise<PrCommit[] | string> {
  const why = (reason: string): string => `could not list the pull request's commits: ${reason}`;
  let r;
  try {
    r = await exec("gh", ["api", "--paginate", "--slurp", `repos/${repo}/pulls/${pr}/commits?per_page=100`]);
  } catch (e) {
    return why(errorText(e));
  }
  if (r.code !== 0) return why(exitReason("gh", r));
  let pages: unknown;
  try {
    pages = JSON.parse(Buffer.from(r.stdout).toString("utf8"));
  } catch {
    return why("not valid JSON");
  }
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) return why("not a list of pages");
  const commits = (pages as unknown[][]).flat().map(toCommit);
  if (commits.some((c) => c === null)) return why("unexpected commit entry");
  if (commits.length >= GITHUB_LISTS_AT_MOST)
    return `GitHub lists at most ${GITHUB_LISTS_AT_MOST} commits of a pull request, so the commits cannot all be checked`;
  return commits as PrCommit[];
}

export function verifyNotCommitter(reviewer: string, commits: PrCommit[]): ContentResult {
  const fail = (reason: string): ContentResult => ({ ok: false, reason });
  if (commits.length === 0) return fail("the pull request lists no commits");
  const same = (login: string): boolean => login.toLowerCase() === reviewer.toLowerCase();
  for (const c of commits) {
    const short = c.sha.slice(0, 7);
    if (c.author === null) return fail(`commit ${short} has no linked GitHub author`);
    if (c.committer === null) return fail(`commit ${short} has no linked GitHub committer`);
    const committer = c.committer.toLowerCase() === WEB_FLOW ? null : c.committer;
    if (same(c.author) || (committer !== null && same(committer)))
      return fail("reviewer authored or committed a commit in this pull request");
  }
  return { ok: true };
}
