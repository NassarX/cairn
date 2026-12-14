import { parseItem, serializeItem, type Item } from "./item.ts";
import { isSafeRelPath } from "./safe-path.ts";
import { defaultExec, stderrOf, type Exec, type ExecResult } from "./sources.ts";
import { errorText, SHA } from "./text.ts";

export type ContentResult = { ok: boolean; reason?: string };

const GIT_OPTS = ["-c", "core.fsmonitor=false"];

const runGit = (exec: Exec, repoDir: string, rest: string[]): Promise<ExecResult | string> =>
  exec("git", ["-C", repoDir, ...GIT_OPTS, ...rest]).catch((e: unknown) => errorText(e));

const detail = (r: ExecResult | string): string => (typeof r === "string" ? r : stderrOf(r) || `git exited ${r.code}`);

function masked(item: Item): string {
  const extra = { ...item.extra };
  delete extra["confirmed-by"];
  return serializeItem({ ...item, extra });
}

function maskedIfValid(raw: Uint8Array): string | null {
  try {
    return masked(parseItem(Buffer.from(raw).toString("utf8")));
  } catch {
    return null;
  }
}

const FENCE = /^(?:\xef\xbb\xbf)?---[ \t]*\r?\n?$/;

function withoutConfirmedBy(text: string): { text: string; found: number } {
  const lines = text.split(/(?<=\n)/);
  const end = lines.findIndex((l, i) => i > 0 && FENCE.test(l));
  const at = lines.flatMap((l, i) => (i < end && /^confirmed-by:[^\r\n]*\r?\n?$/.test(l) ? [i] : []));
  return { text: at.length === 1 ? lines.filter((_, i) => i !== at[0]).join("") : text, found: at.length };
}

export async function presentAtBase(
  repoDir: string,
  base: string,
  file: string,
  exec: Exec = defaultExec,
): Promise<boolean | string> {
  const r = await runGit(exec, repoDir, ["ls-tree", base, "--", file]);
  return typeof r === "string" || r.code !== 0 ? detail(r) : r.stdout.length > 0;
}

export async function verifyConfirmedContent(args: {
  repoDir: string;
  file: string;
  item: Item;
  reviewCommit: string;
  base: string;
  exec?: Exec;
}): Promise<ContentResult> {
  const { repoDir, file, item, reviewCommit, base } = args;
  const exec = args.exec ?? defaultExec;
  const fail = (reason: string): ContentResult => ({ ok: false, reason });
  if (!SHA.test(reviewCommit) || !SHA.test(base)) return fail("review commit is not a full commit id");
  if (!isSafeRelPath(file)) return fail("item path is not a safe repo-relative path");
  const git = (rest: string[]) => runGit(exec, repoDir, rest);
  const unchecked = (r: ExecResult | string) => fail(`git could not check the review commit: ${detail(r)}`);
  const inHead = await git(["merge-base", "--is-ancestor", reviewCommit, "HEAD"]);
  if (typeof inHead === "string" || (inHead.code !== 0 && inHead.code !== 1)) return unchecked(inHead);
  if (inHead.code === 1) return fail("review commit is not an ancestor of HEAD");
  const inBase = await git(["merge-base", "--is-ancestor", reviewCommit, base]);
  if (typeof inBase === "string" || (inBase.code !== 0 && inBase.code !== 1)) return unchecked(inBase);
  if (inBase.code === 0) return fail("review is not on this pull request");
  const shown = await git(["show", `${reviewCommit}:${file}`]);
  if (typeof shown === "string" || shown.code !== 0)
    return fail(`item file not present at the review commit: ${detail(shown)}`);
  let then: Item;
  try {
    then = parseItem(Buffer.from(shown.stdout).toString("utf8"));
  } catch {
    return fail("item at the review commit could not be read");
  }
  if (masked(then) !== masked(item)) return fail("item changed after the review");
  const head = await git(["show", `HEAD:${file}`]);
  if (typeof head === "string" || head.code !== 0) return fail(`cannot read item at HEAD: ${detail(head)}`);
  const stripped = withoutConfirmedBy(Buffer.from(head.stdout).toString("latin1"));
  const reviewed = withoutConfirmedBy(Buffer.from(shown.stdout).toString("latin1"));
  if (stripped.found !== 1 || stripped.text !== reviewed.text) return fail("item changed after the review");
  const unreadable = (why: string) => fail(`cannot read item at base: ${why}`);
  const present = await presentAtBase(repoDir, base, file, exec);
  if (typeof present === "string") return unreadable(present);
  if (present) {
    const old = await git(["show", `${base}:${file}`]);
    if (typeof old === "string" || old.code !== 0) return unreadable(detail(old));
    if (maskedIfValid(old.stdout) === masked(then)) return fail("approval does not cover a change to this item");
  }
  return { ok: true };
}
