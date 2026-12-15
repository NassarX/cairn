import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import {
  commitItems,
  confirmedDraft,
  git,
  headCommit,
  initRepo,
  mkItem,
  prCommits,
  prCommitsArgs,
  withConfirmedBy,
  type Who,
} from "./git-helpers.ts";

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Workflow = { jobs: Record<string, { steps: Step[] }> };

const text = await readFile(new URL("../templates/cairn-ci.yml", import.meta.url), "utf8");
const steps = Object.values((parse(text) as Workflow).jobs).flatMap((j) => j.steps);
const step = (name: string): Step => {
  const found = steps.find((s) => s.name === name);
  assert.ok(found?.run, name);
  return found;
};

const NOTHING = "## Changed after the ticket?\n\nnothing changed\n";

async function workspace() {
  const origin = await initRepo();
  await writeFile(join(origin, "cairn.config.json"), JSON.stringify({ schema: 1, store: "kb" }));
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "-m", "base");
  const base = headCommit(origin);

  const work = await mkdtemp(join(tmpdir(), "cairn-template-"));
  const pr = join(work, "pr");
  git(work, "clone", "-q", origin, pr);
  git(pr, "checkout", "-q", "-b", "feature");
  const draft = confirmedDraft(mkItem());
  const reviewed = await commitItems(pr, { "kb/a.md": draft }, "draft");
  await commitItems(pr, { "kb/a.md": withConfirmedBy(draft) }, "confirm");

  await mkdir(join(work, "tool", "packages"), { recursive: true });
  await symlink(join(import.meta.dirname, ".."), join(work, "tool", "packages", "cairn"));
  await writeFile(join(work, "tool", "cairn.config.json"), JSON.stringify({ schema: 1, store: "kb" }));

  const bin = join(work, "bin");
  const runnerTemp = join(work, "tmp");
  await mkdir(bin);
  await mkdir(runnerTemp);
  const gh = [
    "#!/bin/sh",
    'if [ "$*" = "api repos/acme/widgets/pulls/7/reviews --paginate --slurp" ]; then cat "$FAKE_REVIEWS"; exit 0; fi',
    `if [ "$*" = "${prCommitsArgs().join(" ")}" ]; then cat "$FAKE_COMMITS"; exit 0; fi`,
    "exit 9",
    "",
  ].join("\n");
  await writeFile(join(bin, "gh"), gh);
  await chmod(join(bin, "gh"), 0o755);

  const review = (over: Record<string, unknown> = {}) => ({
    id: 100,
    state: "APPROVED",
    commit_id: reviewed,
    author_association: "MEMBER",
    user: { login: "bob", type: "User" },
    body: "looks right",
    ...over,
  });

  const run = async (reviews: unknown[], body = NOTHING, who?: (sha: string) => Who) => {
    const commits = join(work, "commits-pages.json");
    await writeFile(commits, JSON.stringify([prCommits(pr, base, who)]));
    const pages = join(work, "reviews-pages.json");
    await writeFile(pages, JSON.stringify([[{ ...review(), id: 1, state: "COMMENTED" }], reviews]));
    const values: Record<string, string> = {
      "github.event.pull_request.body": body,
      "github.event.pull_request.number": "7",
      "github.event.pull_request.base.ref": "main",
      "github.event.pull_request.base.sha": base,
      "github.event.pull_request.user.login": "alice",
      "secrets.GITHUB_TOKEN": "unused",
    };
    const exec = (s: Step) => {
      const env = Object.entries(s.env ?? {}).map(([k, v]) => {
        const value = values[v.slice("${{ ".length, -" }}".length)];
        assert.ok(value !== undefined, `${k}: ${v}`);
        return [k, value];
      });
      return spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", s.run as string], {
        cwd: work,
        encoding: "utf8",
        env: {
          PATH: `${bin}${delimiter}${process.env["PATH"]}`,
          HOME: work,
          RUNNER_TEMP: runnerTemp,
          GITHUB_REPOSITORY: "acme/widgets",
          FAKE_REVIEWS: pages,
          FAKE_COMMITS: commits,
          ...Object.fromEntries(env),
        },
      });
    };
    const collect = exec(step("Collect PR data"));
    assert.equal(collect.status, 0, collect.stderr);
    return exec(step("Run cairn ci"));
  };
  return { run, review, reviewed };
}

test("template scripts: a good review passes", async () => {
  const { run, review } = await workspace();
  const r = await run([review()]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok confirmation a\.md$/m);
  assert.match(r.stdout, /^all checks passed$/m);
});

for (const [name, over, reason] of [
  ["Bot", { user: { login: "ci-bot", type: "Bot" } }, "reviewer is not a user account"],
  ["CONTRIBUTOR", { author_association: "CONTRIBUTOR" }, "reviewer is not an owner, member or collaborator"],
  ["type-less", { user: { login: "bob" } }, "reviewer is not a user account"],
  ["Organization", { user: { login: "acme", type: "Organization" } }, "reviewer is not a user account"],
  ["PR author", { user: { login: "alice", type: "User" } }, "reviewer is the drafter"],
] as const) {
  test(`template scripts: a ${name} review makes the script exit non-zero`, async () => {
    const { run, review } = await workspace();
    const r = await run([review(over)]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(`fail confirmation a.md: ${reason}\n`), r.stdout);
  });
}

test("template scripts: a reviewer who authored the item's commit makes the script exit non-zero", async () => {
  const { run, review, reviewed } = await workspace();
  const r = await run([review()], NOTHING, (sha) => (sha === reviewed ? { author: "bob" } : {}));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(
    r.stdout.includes("fail confirmation a.md: reviewer authored or committed a commit in this pull request\n"),
    r.stdout,
  );
});

test("template scripts: a missing closing note makes the script exit non-zero", async () => {
  const { run, review } = await workspace();
  const r = await run([review()], "no block");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok confirmation a\.md$/m);
});

test("template: nothing is allowed to fail quietly, and the author comes from the pull request", () => {
  assert.ok(!text.includes("continue-on-error"));
  assert.equal(step("Run cairn ci").env?.["PR_AUTHOR"], "${{ github.event.pull_request.user.login }}");
  assert.equal(step("Run cairn ci").env?.["GH_TOKEN"], "${{ secrets.GITHUB_TOKEN }}");
});
