import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import type { Item } from "../src/item.ts";
import type { Exec } from "../src/sources.ts";
import {
  ID1,
  commitItems,
  ghCommits,
  git,
  inDir,
  confirmedBy,
  confirmedDraft,
  initRepo,
  mkItem,
  rootCommit,
  type Who,
} from "./git-helpers.ts";

const ID2 = "22222222-2222-4222-8222-222222222222";
const NC = "## Changed after the ticket?\n\nnothing changed\n";
const ADDED = "## Changed after the ticket?\nAdded.\n";
const F = "knowledge/a.md";
const nul = (...paths: string[]): string => `${paths.join("\0")}\0`;
const rv = (id: number, login: string, over: Record<string, unknown> = {}) => ({
  id,
  user: { login, type: "User" },
  state: "APPROVED",
  author_association: "MEMBER",
  ...over,
});
const confirmedOf = (i: Item, review = 100, pr = 7, repo = "acme/widgets"): Item => ({
  ...i,
  grade: "confirmed",
  status: "active",
  extra: { ...i.extra, ...confirmedBy(review, pr, repo) },
});

type Setup = {
  dir?: string;
  body?: string;
  changed?: string;
  reviews?: unknown;
  args?: string[];
  flags?: Record<string, string>;
  who?: (sha: string) => Who;
  exec?: Exec;
};

async function run(s: Setup): Promise<{ code: number; out: string; err: string }> {
  const dir = s.dir ?? (await initRepo());
  const scratch = await mkdtemp(join(tmpdir(), "cairn-in-"));
  const body = join(scratch, "body.md");
  const ch = join(scratch, "changed.txt");
  const rf = join(scratch, "reviews.json");
  await writeFile(body, s.body ?? NC);
  await writeFile(ch, s.changed ?? "");
  await writeFile(rf, JSON.stringify(s.reviews ?? []));
  const flags: Record<string, string> = {
    "--pr": "7",
    "--drafter": "alice",
    "--repo": "acme/widgets",
    "--repo-dir": dir,
    "--base": rootCommit(dir),
    "--store": "knowledge",
    "--pr-body-file": body,
    "--changed-files": ch,
    "--reviews-file": rf,
    ...s.flags,
  };
  const args = s.args ?? Object.entries(flags).flatMap(([k, v]) => [k, v]);
  const w = process.stdout.write.bind(process.stdout);
  const we = process.stderr.write.bind(process.stderr);
  let out = "";
  let err = "";
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string) => ((err += c), true)) as typeof process.stderr.write;
  try {
    const exec = s.exec ?? ghCommits(flags["--repo-dir"] as string, () => flags["--base"] as string, s.who);
    const code = await main(["ci", ...args], { exec });
    return { code, out, err };
  } finally {
    process.stdout.write = w;
    process.stderr.write = we;
  }
}

async function confirmedRepo(file = F, review = 100, pr = 7, repo = "acme/widgets") {
  const dir = await initRepo();
  const draft = confirmedDraft(mkItem());
  const draftCommit = await commitItems(dir, { [file]: draft });
  const confirmed = confirmedOf(draft, review, pr, repo);
  await commitItems(dir, { [file]: confirmed }, "confirm");
  return { dir, draft, draftCommit, confirmed };
}

test("ci: no changed knowledge files and nothing changed exits 0", async () => {
  const r = await run({});
  assert.equal(r.code, 0);
  assert.match(r.out, /^ok closing-note$/m);
  assert.match(r.out, /^ok changed-files$/m);
});

test("ci: no changed knowledge files and no declaration exits 1", async () => {
  const r = await run({ body: "## Changed after the ticket?\n" });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail closing-note: /m);
});

test("ci: a lint error in a changed file exits 1, in an unchanged file does not", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem(ID1, { sources: [], grade: "inferred" }) });
  const bad = await run({ dir, changed: nul(F), body: ADDED });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /1 lint error/);
  assert.equal((await run({ dir, changed: nul("src/x.ts") })).code, 0);
});

test("ci: a clean changed item exits 0", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem() });
  assert.equal((await run({ dir, changed: nul(F), body: ADDED })).code, 0);
});

test("ci: a duplicate id touching a changed file fails", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem(), "knowledge/b.md": mkItem() });
  assert.equal((await run({ dir, changed: nul(F), body: ADDED })).code, 1);
});

test("ci: an empty store with a deleted changed file is handled", async () => {
  const r = await run({ changed: nul("knowledge/gone.md"), body: "## Changed after the ticket?\nRemoved.\n" });
  assert.equal(r.code, 0, r.out);
});

test("ci: a changed confirmed item approved on the draft commit by another member exits 0", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const r = await run({ dir, changed: nul(F), body: ADDED, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok confirmation a\.md$/m);
});

test("ci: a non-ASCII changed path is read with NUL delimiters", async () => {
  const f = "knowledge/café.md";
  const { dir, draftCommit } = await confirmedRepo(f);
  const r = await run({ dir, changed: nul(f), body: ADDED, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
  assert.equal(r.code, 0, r.out);
});

test("ci: the drafter approving, a bot, or an empty drafter exit 1 with the reason", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const c = { dir, changed: nul(F), body: ADDED };
  const self = await run({ ...c, reviews: [rv(100, "alice", { commit_id: draftCommit })] });
  assert.equal(self.code, 1);
  assert.match(self.out, /^fail confirmation a\.md: reviewer is the drafter$/m);
  const bot = await run({
    ...c,
    reviews: [rv(100, "ci-bot", { commit_id: draftCommit, user: { login: "ci-bot", type: "Bot" } })],
  });
  assert.equal(bot.code, 1);
  const empty = await run({ ...c, flags: { "--drafter": "" }, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
  assert.equal(empty.code, 1);
  assert.match(empty.out, /fail confirmation a\.md: drafter unknown/);
});

test("ci: a reviewer who is only a contributor or has no commit exits 1", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const c = { dir, changed: nul(F), body: ADDED };
  assert.equal(
    (await run({ ...c, reviews: [rv(100, "bob", { commit_id: draftCommit, author_association: "CONTRIBUTOR" })] }))
      .code,
    1,
  );
  assert.equal((await run({ ...c, reviews: [rv(100, "bob")] })).code, 1);
  assert.equal((await run({ ...c, reviews: [rv(100, "bob", { commit_id: null })] })).code, 1);
});

test("ci: confirmed-by on a different pull request or repository fails", async () => {
  for (const [pr, repo, re] of [
    [8, "acme/widgets", /different pull request/],
    [7, "evil/widgets", /different repository/],
  ] as const) {
    const { dir, draftCommit } = await confirmedRepo(F, 100, pr, repo);
    const r = await run({ dir, changed: nul(F), body: ADDED, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
    assert.equal(r.code, 1);
    assert.match(r.out, re);
  }
});

test("ci: the repo comparison ignores letter case", async () => {
  const { dir, draftCommit } = await confirmedRepo(F, 100, 7, "ACME/Widgets");
  const r = await run({ dir, changed: nul(F), body: ADDED, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
  assert.equal(r.code, 0, r.out);
});

test("ci: an item edited after the approval exits 1", async () => {
  const { dir, draftCommit, confirmed } = await confirmedRepo();
  await commitItems(dir, { [F]: { ...confirmed, claim: "Something else entirely." } }, "sneak");
  const r = await run({ dir, changed: nul(F), body: ADDED, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
  assert.equal(r.code, 1);
  assert.match(r.out, /item changed after the review/);
});

test("ci: an unchanged confirmed item citing this PR is still verified", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: confirmedOf(mkItem()) });
  const r = await run({ dir, changed: "" });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail confirmation a\.md: review not found$/m);
});

test("ci: an unchanged confirmed item citing another PR is not re-verified", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: confirmedOf(mkItem(), 100, 3) });
  assert.equal((await run({ dir, changed: "" })).code, 0);
});

test("ci: forged confirmed items behind quoted, non-ASCII and backslash names fail (probe B)", async () => {
  const dir = await initRepo();
  const names = ["knowledge/café.md", "knowledge/we\\ird.md", 'knowledge/q"uote.md'];
  await commitItems(
    dir,
    Object.fromEntries(
      names.map((n, i) => [n, confirmedOf(mkItem(`3333333${i}-1111-4111-8111-111111111111`), 900 + i)]),
    ),
  );
  const quoted = ['"knowledge/caf\\303\\251.md"', '"knowledge/we\\\\ird.md"', '"knowledge/q\\"uote.md"'];
  const r = await run({ dir, changed: `${quoted.join("\n")}\n`, reviews: [] });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail changed-files: 1 unsafe/m);
  const r2 = await run({ dir, changed: nul(...quoted), reviews: [] });
  assert.equal(r2.code, 1);
  assert.match(r2.out, /^fail changed-files: 3 unsafe/m);
  const r3 = await run({ dir, changed: "", reviews: [] });
  assert.equal(r3.code, 1);
  assert.equal(r3.out.match(/^fail confirmation /gm)?.length, 3);
});

test("ci: unsafe changed paths fail the changed-files check with a fixed reason", async () => {
  for (const p of [
    "../knowledge/a.md",
    "/etc/passwd.md",
    "knowledge/../x.md",
    "knowledge\\a.md",
    "knowledge/a\u0007.md",
    '"x.md"',
  ]) {
    const r = await run({ changed: nul(p) });
    assert.equal(r.code, 1, p);
    assert.match(r.out, /^fail changed-files: 1 unsafe or unparsable path\(s\)$/m);
    assert.ok(!r.out.includes("passwd") && !r.out.includes("\u0007"));
  }
  assert.equal((await run({ changed: "a.md\0\0b.md\0" })).code, 1);
});

test("ci: a reviews file that is not an array exits 1", async () => {
  const r = await run({ reviews: { a: 1 } });
  assert.equal(r.code, 1);
  assert.match(r.err, /cairn: reviews file is not a JSON array/);
});

test("ci: malformed review entries are dropped and counted", async () => {
  const r = await run({ reviews: [null, 5, { id: "x" }, rv(1, "bob")] });
  assert.equal(r.code, 0);
  assert.match(r.out, /warn dropped 3 malformed/);
});

test("ci: input files over 1 MiB, or not regular files, exit 1", async () => {
  const big = await run({ body: "x".repeat(1024 * 1024 + 1) });
  assert.equal(big.code, 1);
  assert.match(big.err, /too large/);
  const t = tmpdir();
  const r = await run({ flags: { "--pr-body-file": t, "--changed-files": t, "--reviews-file": t } });
  assert.equal(r.code, 1);
});

test("ci: missing flags and a bad --pr or --repo exit 2", async () => {
  assert.equal((await run({ args: ["--pr", "7"] })).code, 2);
  assert.equal((await run({ args: [] })).code, 2);
  assert.equal((await run({ args: ["--pr", "7", "--bogus", "1"] })).code, 2);
  for (const pr of ["x7", "0", "007", "1e3", "+7", " 7", "-7", "7.5", ""])
    assert.equal((await run({ flags: { "--pr": pr } })).code, 2, JSON.stringify(pr));
  for (const repo of ["acme", "a/b/c", "", "acme/ w"]) assert.equal((await run({ flags: { "--repo": repo } })).code, 2);
  const all = [
    "--pr",
    "7",
    "--drafter",
    "a",
    "--repo",
    "a/b",
    "--store",
    "knowledge",
    "--base",
    "a".repeat(40),
    "--pr-body-file",
    "x",
    "--changed-files",
    "x",
    "--reviews-file",
    "x",
  ];
  for (const flag of [
    "--pr",
    "--drafter",
    "--repo",
    "--store",
    "--pr-body-file",
    "--changed-files",
    "--reviews-file",
  ]) {
    const i = all.indexOf(flag);
    assert.equal((await run({ args: all.filter((_, j) => j !== i && j !== i + 1) })).code, 2, flag);
  }
});

test("ci: a store that is the repo root, outside it, or absolute exits 1", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: confirmedOf(mkItem()) });
  for (const store of [".", "..", "../x", "/etc", "/", "", "a/../..", "./knowledge", "knowledge//x", "knowledge\\x"]) {
    const r = await run({ dir, flags: { "--store": store }, changed: nul("README.md") });
    assert.equal(r.code, 1, JSON.stringify(store));
    assert.match(r.err, /^cairn: --store must be a relative path inside the repository/);
  }
});

test("ci: a store with a trailing slash works and a missing store is an empty store", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem() });
  const r = await run({ dir, flags: { "--store": "knowledge/" }, changed: nul(F), body: ADDED });
  assert.equal(r.code, 0, r.out);
  const { writeFile: wf } = await import("node:fs/promises");
  await wf(join(dir, "cairn.config.json"), `${JSON.stringify({ schema: 1, store: "nope" })}\n`);
  assert.equal((await run({ dir, flags: { "--store": "nope" } })).code, 0);
  assert.equal((await run({ dir, flags: { "--store": "knowledge" } })).code, 1);
});

test("ci: a store that is a symlink is refused", async () => {
  const { symlink } = await import("node:fs/promises");
  const dir = await initRepo();
  const outside = await mkdtemp(join(tmpdir(), "cairn-out-"));
  await symlink(outside, join(dir, "ks"));
  assert.equal((await run({ dir, flags: { "--store": "ks" } })).code, 1);
});

test("ci: --repo-dir selects the checkout; the cwd is not used", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const flags = { "--repo-dir": dir, "--base": rootCommit(dir) };
  const r = await run({ flags, changed: nul(F), body: ADDED, reviews: [rv(100, "bob", { commit_id: draftCommit })] });
  assert.equal(r.code, 0, r.out);
});

test("ci: printed labels strip bidi and zero-width controls", async () => {
  const f = "knowledge/a\u202e\u200b.md";
  const dir = await initRepo();
  await commitItems(dir, { [f]: confirmedOf(mkItem()) });
  const r = await run({ dir, changed: nul(f), body: ADDED });
  assert.equal(r.code, 1);
  assert.ok(!/[\u202e\u200b]/.test(r.out));
});

void ID2;

test("ci: --base must be 40 lowercase hex (exit 1) and is required (exit 2)", async () => {
  for (const base of ["abc", "A".repeat(40), `${"a".repeat(39)}z`, "--x", "a".repeat(41)])
    assert.equal((await run({ flags: { "--base": base } })).code, base === "--x" ? 2 : 1, base);
  assert.equal((await run({ flags: { "--base": "a".repeat(40) } })).code, 0);
});

test("ci: an unchanged-since-base item, an old approval, or an approval from before base exit 1 with the exact reason", async () => {
  const dir = await initRepo();
  const pre = confirmedDraft(mkItem());
  await commitItems(dir, { [F]: pre });
  const base = (await import("./git-helpers.ts")).headCommit(dir);
  const reviewCommit = await commitItems(dir, { "docs/x.md": mkItem("33333333-1111-4111-8111-111111111111") });
  await commitItems(dir, { [F]: { ...pre, extra: { ...pre.extra, ...confirmedBy(100) } } });
  const r = await run({
    dir,
    changed: nul(F),
    body: ADDED,
    flags: { "--base": base },
    reviews: [rv(100, "bob", { commit_id: reviewCommit })],
  });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail confirmation a\.md: approval does not cover a change to this item$/m);
});

test("ci: a symlinked item file in the store fails (probe)", async () => {
  const { symlink, writeFile: wf, mkdir } = await import("node:fs/promises");
  const { serializeItem } = await import("../src/item.ts");
  const dir = await initRepo();
  await mkdir(join(dir, "knowledge"));
  await wf(join(dir, "forged.txt"), serializeItem(confirmedOf(mkItem())));
  await symlink("../forged.txt", join(dir, "knowledge", "x.md"));
  const r = await run({ dir, changed: nul("README.md") });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail symlinks: symlink in store$/m);
});

test("ci: a symlinked directory in the store fails, and lint only warns", async () => {
  const { symlink, mkdir } = await import("node:fs/promises");
  const dir = await initRepo();
  const outside = await mkdtemp(join(tmpdir(), "cairn-out-"));
  await mkdir(join(dir, "knowledge"));
  await commitItems(dir, { [F]: mkItem() });
  await symlink(outside, join(dir, "knowledge", "sub"));
  const r = await run({ dir, changed: "" });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail symlinks: symlink in store$/m);
  const w = process.stdout.write.bind(process.stdout);
  let out = "";
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  let code: number;
  try {
    code = await inDir(dir, () => main(["lint", join(dir, "knowledge")]));
  } finally {
    process.stdout.write = w;
  }
  assert.equal(code, 0);
  assert.match(out, /sub: warn symlink-skipped/);
});

test("ci: a non-.md symlink in the store is ignored by design", async () => {
  const { symlink, writeFile: wf, mkdir } = await import("node:fs/promises");
  const dir = await initRepo();
  await mkdir(join(dir, "knowledge"));
  await wf(join(dir, "forged.txt"), "not an item");
  await symlink("../forged.txt", join(dir, "knowledge", "notes.txt"));
  const r = await run({ dir });
  assert.equal(r.code, 0, r.out);
});

const cfg = (store: string): string => `${JSON.stringify({ schema: 1, store })}\n`;

async function configSwapRepo() {
  const { writeFile: wf, mkdir } = await import("node:fs/promises");
  const dir = await initRepo();
  await wf(join(dir, "cairn.config.json"), cfg("knowledge"));
  await commitItems(dir, { [F]: mkItem() }, "base");
  const base = (await import("./git-helpers.ts")).headCommit(dir);
  await wf(join(dir, "cairn.config.json"), cfg("kb2"));
  await mkdir(join(dir, "kb2"), { recursive: true });
  await commitItems(dir, { "kb2/forged.md": { ...confirmedDraft(mkItem(ID2)), extra: {} } }, "pr");
  return { dir, base };
}

test("ci: config swap probe (store -> kb2 plus a forged confirmed item, no reviews) exits 1", async () => {
  const { dir, base } = await configSwapRepo();
  const r = await run({
    dir,
    body: "## Changed after the ticket?\nnothing changed\n",
    changed: nul("cairn.config.json", "kb2/forged.md"),
    flags: { "--base": base },
  });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^fail config: cairn\.config\.json changed; needs owner review$/m);
  assert.match(r.out, /^fail store: store differs from base$/m);
});

test("ci: a PR checkout whose own store differs from --store fails even if the changed list omits the config", async () => {
  const { dir, base } = await configSwapRepo();
  const r = await run({ dir, changed: nul("kb2/forged.md"), flags: { "--base": base } });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^fail store: store differs from base$/m);
  assert.doesNotMatch(r.out, /fail config/);
});

test("ci: any change to cairn.config.json fails, even one that keeps the same store", async () => {
  const { writeFile: wf } = await import("node:fs/promises");
  const dir = await initRepo();
  await wf(join(dir, "cairn.config.json"), cfg("knowledge"));
  await commitItems(dir, { [F]: mkItem() });
  const r = await run({ dir, changed: nul("cairn.config.json"), body: NC });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^fail config: cairn\.config\.json changed; needs owner review$/m);
  assert.match(r.out, /^ok store$/m);
});

test("ci: an unchanged config naming the same store (or none at all) passes the config and store checks", async () => {
  const { writeFile: wf } = await import("node:fs/promises");
  const dir = await initRepo();
  await wf(join(dir, "cairn.config.json"), cfg("knowledge"));
  const r = await run({ dir, changed: nul("README.md") });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok config$/m);
  assert.match(r.out, /^ok store$/m);
});

test("ci: an unreadable or hostile config in the PR checkout names the problem without echoing the file", async () => {
  const { writeFile: wf } = await import("node:fs/promises");
  for (const text of ["{not json SECRET", cfg("../up"), cfg("./knowledge"), cfg("knowledge/../x")]) {
    const dir = await initRepo();
    await wf(join(dir, "cairn.config.json"), text);
    const r = await run({ dir, changed: nul("README.md") });
    assert.equal(r.code, 1, text);
    assert.match(r.out, /^fail store: cairn\.config\.json(:| is) /m);
    assert.doesNotMatch(r.out + r.err, /SECRET/);
  }
});

test("ci: a nested cairn.config.json in the changed files fails (probe A4)", async () => {
  const r = await run({ changed: nul("knowledge/cairn.config.json", "knowledge/a.txt"), body: NC });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^fail nested-config: nested cairn\.config\.json changed; needs owner review$/m);
  assert.match(r.out, /^ok config$/m);
  assert.equal((await run({ changed: nul("knowledge/notcairn.config.json"), body: NC })).code, 0);
});

test("ci: touching only the store's index.md is not a knowledge change", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem() });
  await writeFile(join(dir, "knowledge", "index.md"), "# Knowledge\n");
  const only = await run({ dir, changed: nul("knowledge/index.md"), body: ADDED });
  assert.equal(only.code, 1, only.out);
  assert.match(only.out, /^fail closing-note: no knowledge change and no 'nothing changed' declaration$/m);
  assert.equal((await run({ dir, changed: nul("knowledge/index.md", F), body: ADDED })).code, 0);
  assert.equal((await run({ dir, changed: nul("knowledge/sub/index.md"), body: ADDED })).code, 0);
});

test("ci: a review with no user type is not a user account", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const reviews = [rv(100, "bob", { commit_id: draftCommit, user: { login: "bob" } })];
  const r = await run({ dir, changed: nul(F), body: ADDED, reviews });
  assert.equal(r.code, 1);
  assert.match(r.out, /^fail confirmation a\.md: reviewer is not a user account$/m);
});

const TOUCHED = /^fail confirmation a\.md: reviewer authored or committed a commit in this pull request$/m;

async function approved(who: (draft: string, confirm: string) => Who, more: Partial<Setup> = {}) {
  const { dir, draftCommit } = await confirmedRepo();
  const confirm = git(dir, "rev-parse", "HEAD");
  return run({
    dir,
    changed: nul(F),
    body: ADDED,
    reviews: [rv(100, "bob", { commit_id: draftCommit })],
    who: (sha) => (sha === draftCommit || sha === confirm ? who(draftCommit, confirm) : {}),
    ...more,
  });
}

test("ci: a reviewer who authored a commit in the pull request exits 1", async () => {
  const r = await approved(() => ({ author: "bob" }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, TOUCHED);
});

test("ci: a reviewer who committed a commit in the pull request exits 1, in any letter case", async () => {
  const r = await approved(() => ({ author: "alice", committer: "BOB" }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, TOUCHED);
});

test("ci: GitHub's web-flow committer is not a person and passes", async () => {
  const r = await approved(() => ({ author: "alice", committer: "web-flow" }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^ok confirmation a\.md$/m);
});

test("ci: any commit by the reviewer in the pull request blocks, even one that did not change the item", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const other = await commitItems(dir, { "docs/x.md": mkItem(ID2) }, "unrelated");
  const r = await run({
    dir,
    changed: nul(F),
    body: ADDED,
    reviews: [rv(100, "bob", { commit_id: draftCommit })],
    who: (sha) => (sha === other ? { author: "bob", committer: "bob" } : {}),
  });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, TOUCHED);
});

test("ci: a reviewer who wrote the item under another path and had the author move it is blocked", async () => {
  const dir = await initRepo();
  const draft = confirmedDraft(mkItem());
  const written = await commitItems(dir, { "knowledge/proposed/a.md": draft }, "bob writes it");
  git(dir, "mv", "knowledge/proposed/a.md", F);
  git(dir, "commit", "-q", "-m", "alice moves it");
  const moved = git(dir, "rev-parse", "HEAD");
  await commitItems(dir, { [F]: confirmedOf(draft) }, "confirm");
  const r = await run({
    dir,
    changed: nul(F),
    body: ADDED,
    reviews: [rv(100, "bob", { commit_id: moved })],
    who: (sha) => (sha === written ? { author: "bob", committer: "bob" } : {}),
  });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, TOUCHED);
});

test("ci: any commit in the pull request with no linked GitHub account fails closed", async () => {
  for (const w of [{ author: null }, { committer: null }] as Who[]) {
    const { dir, draftCommit } = await confirmedRepo();
    const other = await commitItems(dir, { "docs/x.md": mkItem(ID2) }, "unrelated");
    const r = await run({
      dir,
      changed: nul(F),
      body: ADDED,
      reviews: [rv(100, "bob", { commit_id: draftCommit })],
      who: (sha) => (sha === other ? w : {}),
    });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^fail confirmation a\.md: commit [0-9a-f]{7} has no linked GitHub (author|committer)$/m);
  }
});

test("ci: a commit list that cannot be fetched or read fails closed with the cause", async () => {
  const replies: [string, string, RegExp][] = [
    ["1", "", /could not list the pull request's commits: gh exited 1: HTTP 502 Bad Gateway/],
    ["0", "not json", /could not list the pull request's commits: not valid JSON/],
    ["0", JSON.stringify([[{ sha: "x" }]]), /could not list the pull request's commits: unexpected commit entry/],
  ];
  for (const [code, out, re] of replies) {
    const { dir, draftCommit } = await confirmedRepo();
    const exec: Exec = async (file, args) => {
      if (file === "gh")
        return { code: Number(code), stdout: Buffer.from(out), stderr: Buffer.from("HTTP 502 Bad Gateway\nmore\n") };
      return (await import("../src/sources.ts")).defaultExec(file, args);
    };
    const r = await run({
      dir,
      changed: nul(F),
      body: ADDED,
      reviews: [rv(100, "bob", { commit_id: draftCommit })],
      exec,
    });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
  }
});

test("ci: a commit list GitHub may have cut at 250 fails closed", async () => {
  const { dir, draftCommit } = await confirmedRepo();
  const exec: Exec = async (file, args) => {
    if (file !== "gh") return (await import("../src/sources.ts")).defaultExec(file, args);
    const page = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        sha: i.toString(16).padStart(40, "0"),
        author: { login: "alice" },
        committer: { login: "alice" },
      }));
    return { code: 0, stdout: Buffer.from(JSON.stringify([page(100), page(100), page(50)])) };
  };
  const r = await run({
    dir,
    changed: nul(F),
    body: ADDED,
    reviews: [rv(100, "bob", { commit_id: draftCommit })],
    exec,
  });
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /^fail confirmation a\.md: GitHub lists at most 250 commits of a pull request, so the commits cannot all be checked$/m,
  );
});
