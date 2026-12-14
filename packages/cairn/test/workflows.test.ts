import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { sha256Hex } from "../src/digest.ts";
import { parseFileUri } from "../src/source-uri.ts";
import { loadStore } from "../src/store.ts";
import { commitItems, git, initRepo, mkItem } from "./git-helpers.ts";

type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
type Workflow = { on: Record<string, unknown>; permissions: unknown; jobs: Record<string, { steps: Step[] }> };

const load = async (name: string): Promise<{ text: string; wf: Workflow }> => {
  const text = await readFile(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8");
  return { text, wf: parse(text) as Workflow };
};
const steps = (wf: Workflow): Step[] => Object.values(wf.jobs).flatMap((j) => j.steps);

for (const name of ["cairn.yml", "cairn-dco.yml"]) {
  test(`${name} is read-only, secret-free, pinned and never interpolates into a script`, async () => {
    const { text, wf } = await load(name);
    assert.deepEqual(wf.permissions, { contents: "read" });
    assert.ok(!text.includes("secrets."));
    assert.ok(!text.includes("pull_request_target"));
    for (const s of steps(wf)) {
      if (s.uses !== undefined) assert.match(s.uses, /^actions\/[a-z-]+@[0-9a-f]{40}$/);
      if (s.uses?.startsWith("actions/checkout@")) assert.equal(s.with?.["persist-credentials"], false);
      assert.ok(!(s.run ?? "").includes("${{"));
    }
  });

  test(`${name} pins checkout and setup-node to the SHAs QM's own cicd.yml uses`, async () => {
    const { text } = await load(name);
    const { text: qm } = await load("cicd.yml");
    for (const action of ["actions/checkout", "actions/setup-node"]) {
      const re = new RegExp(`${action}@[0-9a-f]{40}`, "g");
      const want = new Set(qm.match(re));
      assert.equal(want.size, 1, action);
      for (const used of text.match(re) ?? []) assert.ok(want.has(used), `${name}: ${used}`);
    }
  });
}

const QM_URL = "https://github.com/yc-software/qm.git";

const dcoCheck =
  (script: string, dir: string, upstream: string) =>
  (from: string, to: string): { status: number | null; stderr: string } =>
    spawnSync("bash", ["-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        BASE_SHA: from,
        HEAD_SHA: to,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${upstream}.insteadOf`,
        GIT_CONFIG_VALUE_0: QM_URL,
      },
    });

test("the DCO step fetches QM main from upstream", async () => {
  const { wf } = await load("cairn-dco.yml");
  const script = steps(wf).find((s) => s.run !== undefined)?.run as string;
  assert.ok(script.includes(`git fetch --no-tags --quiet ${QM_URL} main`));
});

test("the DCO step fails a commit without a matching sign-off and passes a signed one", async () => {
  const { wf } = await load("cairn-dco.yml");
  assert.deepEqual(Object.keys(wf.on), ["pull_request"]);
  const script = steps(wf).find((s) => s.run !== undefined)?.run as string;
  const dir = await initRepo();
  const base = git(dir, "rev-parse", "HEAD");
  const commit = (message: string): string => {
    git(dir, "commit", "-q", "--allow-empty", "-m", message);
    return git(dir, "rev-parse", "HEAD");
  };
  const check = dcoCheck(script, dir, await initRepo());

  const signed = commit("one\n\nSigned-off-by: T <T@example.com>");
  assert.equal(check(base, signed).status, 0);

  const other = commit("two\n\nSigned-off-by: Someone <other@example.com>");
  const r = check(base, other);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(execFileSync("git", ["-C", dir, "log", "-1", "--format=%h"]).toString().trim()));

  const unsigned = commit("three: no trailer, only a mention of Signed-off-by: <t@example.com> in the subject");
  assert.equal(check(other, unsigned).status, 1);

  assert.notEqual(check("0".repeat(40), unsigned).status, 0);
});

test("the DCO step skips commits on QM main and still checks the fork's own commits and merges", async () => {
  const { wf } = await load("cairn-dco.yml");
  const script = steps(wf).find((s) => s.run !== undefined)?.run as string;
  const upstream = await initRepo();
  const dir = await mkdtemp(join(tmpdir(), "cairn-fork-"));
  git(dir, "clone", "-q", upstream, ".");
  git(dir, "commit", "-q", "--allow-empty", "-m", "fork\n\nSigned-off-by: T <t@example.com>");
  const base = git(dir, "rev-parse", "HEAD");
  git(upstream, "commit", "-q", "--allow-empty", "-m", "upstream change without sign-off");
  git(upstream, "checkout", "-q", "-b", "side");
  git(upstream, "commit", "-q", "--allow-empty", "-m", "upstream side branch without sign-off");
  git(upstream, "checkout", "-q", "main");
  const check = dcoCheck(script, dir, upstream);
  const merge = (message: string): string => {
    git(dir, "checkout", "-q", "--detach", base);
    git(dir, "merge", "-q", "--no-ff", "-m", message, "FETCH_HEAD");
    return git(dir, "rev-parse", "HEAD");
  };

  git(dir, "fetch", "-q", upstream, "main");
  const signedMerge = merge("sync\n\nSigned-off-by: T <t@example.com>");
  assert.equal(check(base, signedMerge).status, 0);

  git(dir, "fetch", "-q", upstream, "main");
  const unsignedMerge = merge("sync without sign-off");
  const r = check(base, unsignedMerge);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sync without sign-off/);
  assert.doesNotMatch(r.stderr, /upstream change/);

  git(dir, "checkout", "-q", "--detach", signedMerge);
  git(dir, "commit", "-q", "--allow-empty", "-m", "fork change without sign-off");
  assert.equal(check(base, git(dir, "rev-parse", "HEAD")).status, 1);

  git(dir, "fetch", "-q", upstream, "side");
  const sideMerge = merge("side\n\nSigned-off-by: T <t@example.com>");
  const side = check(base, sideMerge);
  assert.equal(side.status, 1);
  assert.match(side.stderr, /upstream side branch/);

  const unreachable = dcoCheck(script, dir, join(dir, "missing"))(base, signedMerge);
  assert.notEqual(unreachable.status, 0);
  assert.doesNotMatch(unreachable.stderr, /missing Signed-off-by/);
});

test("cairn.yml paths cover every repository file the cairn tests read", async () => {
  const { wf } = await load("cairn.yml");
  const on = wf.on as Record<string, { paths: string[] }>;
  const testDir = fileURLToPath(new URL(".", import.meta.url));
  const read = new Set<string>();
  for (const f of await readdir(testDir))
    if (f.endsWith(".ts"))
      for (const m of (await readFile(join(testDir, f), "utf8")).matchAll(/["'`]\.\.\/\.\.\/\.\.\/([^"'`$]+)["'`]/g))
        read.add(m[1] as string);
  for (const doc of ["README-CAIRN.md", "docs/PLAN.md", "docs/deploy-with-qm.md", "SECURITY-CAIRN.md"])
    assert.ok(read.has(doc), doc);
  const covers = (pattern: string, path: string): boolean =>
    pattern.endsWith("/**") ? `${path}/`.startsWith(pattern.slice(0, -2)) : pattern === path;
  for (const event of ["pull_request", "push"])
    for (const file of read)
      assert.ok(
        on[event]?.paths.some((p) => covers(p, file)),
        `${event} paths do not cover ${file}`,
      );
});

test("the store step fails on a missing store and on a stale item, and passes a fresh one", async () => {
  const { wf } = await load("cairn.yml");
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const script = steps(wf)
    .map((s) => s.run ?? "")
    .find((run) => run.includes("cli.ts")) as string;
  const dir = await initRepo();
  const run = (): { status: number | null; stdout: string } =>
    spawnSync("bash", ["-e", "-c", script.replaceAll("packages/cairn/src/cli.ts", cli)], {
      cwd: dir,
      encoding: "utf8",
    });

  assert.notEqual(run().status, 0);

  await writeFile(join(dir, "plan.md"), "one\n");
  await mkdir(join(dir, "knowledge"));
  const source = { uri: "file:./plan.md", retrieved: "2026-01-01", digest: `sha256:${sha256Hex("one\n")}` };
  await commitItems(dir, { "knowledge/a.md": mkItem(undefined, { sources: [source] }) });
  assert.equal(run().status, 0);

  await writeFile(join(dir, "plan.md"), "two\n");
  const stale = run();
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /a\.md: changed/);
});

test("the store step's lint fails on an unparsable item", async () => {
  const { wf } = await load("cairn.yml");
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const script = steps(wf)
    .map((s) => s.run ?? "")
    .find((run) => run.includes("cli.ts")) as string;
  const dir = await initRepo();
  await mkdir(join(dir, "knowledge"));
  await writeFile(join(dir, "knowledge", "broken.md"), "no front matter\n");
  const r = spawnSync("bash", ["-e", "-c", script.replaceAll("packages/cairn/src/cli.ts", cli)], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /broken\.md: error parse-error/);
  assert.match(r.stdout, /1 error\(s\), 0 warning\(s\)/);
});

test("every file: source in knowledge/ is covered by both paths filters of cairn.yml", async () => {
  const { wf } = await load("cairn.yml");
  const on = wf.on as Record<string, { paths: string[] }>;
  const covers = (pattern: string, path: string): boolean =>
    pattern.endsWith("/**") ? path.startsWith(pattern.slice(0, -2)) : pattern === path;
  const { items } = await loadStore(fileURLToPath(new URL("../../../knowledge", import.meta.url)));
  const files = items.flatMap((e) => e.item.sources.flatMap((s) => parseFileUri(s.uri) ?? []));
  assert.ok(files.length > 0);
  for (const event of ["pull_request", "push"])
    for (const file of files)
      assert.ok(
        on[event]?.paths.some((p) => covers(p, file)),
        `${event} paths do not cover ${file}`,
      );
});
