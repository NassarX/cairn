import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { verifyConfirmedContent } from "../src/confirm-git.ts";
import type { Item } from "../src/item.ts";
import type { Exec } from "../src/sources.ts";
import { parseItem, serializeItem } from "../src/item.ts";
import {
  commitItems,
  confirmedBy,
  confirmedDraft,
  git,
  headCommit,
  initRepo,
  mkItem,
  withConfirmedBy,
} from "./git-helpers.ts";

const F = "knowledge/a.md";
const R = "item changed after the review";

async function setup(draft: Item = confirmedDraft(mkItem())) {
  const dir = await initRepo();
  const base = headCommit(dir);
  const draftCommit = await commitItems(dir, { [F]: draft });
  const final = withConfirmedBy(draft);
  await commitItems(dir, { [F]: final }, "confirm");
  return { dir, base, draft, draftCommit, final };
}
const check = (dir: string, item: Item, reviewCommit: string, base: string) =>
  verifyConfirmedContent({ repoDir: dir, file: F, item, reviewCommit, base });

test("happy path: a new item approved as confirmed, then only confirmed-by added", async () => {
  const { dir, base, draftCommit, final } = await setup();
  assert.deepEqual(await check(dir, final, draftCommit, base), { ok: true });
});

test("an item changed in the PR relative to base is covered by the approval", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem() }, "pre-existing inferred item");
  const base = headCommit(dir);
  const draft = confirmedDraft(mkItem(undefined, { claim: "A better claim." }));
  const draftCommit = await commitItems(dir, { [F]: draft });
  const final = withConfirmedBy(draft);
  await commitItems(dir, { [F]: final }, "confirm");
  assert.deepEqual(await check(dir, final, draftCommit, base), { ok: true });
});

for (const [name, edit] of [
  ["claim", (i: Item): Item => ({ ...i, claim: "The widget retries thrice." })],
  ["body", (i: Item): Item => ({ ...i, body: "Different body.\n" })],
  ["sources", (i: Item): Item => ({ ...i, sources: [{ uri: "https://example.com/other", retrieved: "2026-01-02" }] })],
  ["scope", (i: Item): Item => ({ ...i, scope: { areas: ["billing"] } })],
  ["other extra key", (i: Item): Item => ({ ...i, extra: { ...i.extra, note: "added" } })],
  ["status", (i: Item): Item => ({ ...i, status: "stale" })],
  ["grade", (i: Item): Item => ({ ...i, grade: "author-asserted" })],
] as const) {
  test(`${name} edited after approval fails`, async () => {
    const { dir, base, draftCommit, final } = await setup();
    const edited = edit(final);
    await commitItems(dir, { [F]: edited }, "edit");
    assert.deepEqual(await check(dir, edited, draftCommit, base), { ok: false, reason: R });
  });
}

test("grade flipped inferred to confirmed after the approval fails", async () => {
  const { dir, base, draftCommit, final } = await setup(mkItem());
  assert.equal(final.grade, "inferred");
  const flipped = { ...final, grade: "confirmed" as const };
  await commitItems(dir, { [F]: flipped }, "flip");
  assert.deepEqual(await check(dir, flipped, draftCommit, base), { ok: false, reason: R });
});

test("status changed after approval fails", async () => {
  const { dir, base, draftCommit, final } = await setup({
    ...mkItem(undefined, { status: "open" }),
    grade: "confirmed",
  });
  const flipped = { ...final, status: "active" as const };
  await commitItems(dir, { [F]: flipped }, "flip");
  assert.deepEqual(await check(dir, flipped, draftCommit, base), { ok: false, reason: R });
});

test("probe: a pre-existing rejected item flipped to confirmed with an unrelated earlier approval fails", async () => {
  const dir = await initRepo();
  await commitItems(dir, { [F]: mkItem(undefined, { status: "rejected" }) }, "old rejected item");
  const base = headCommit(dir);
  const reviewCommit = await commitItems(
    dir,
    { "docs/unrelated.md": mkItem("33333333-1111-4111-8111-111111111111") },
    "unrelated",
  );
  const final = withConfirmedBy({ ...mkItem(undefined, { status: "active" }), grade: "confirmed" });
  await commitItems(dir, { [F]: final }, "flip");
  assert.deepEqual(await check(dir, final, reviewCommit, base), { ok: false, reason: R });
});

test("an item unchanged since base but approved fails", async () => {
  const dir = await initRepo();
  const pre = confirmedDraft(mkItem());
  await commitItems(dir, { [F]: pre }, "pre-existing confirmed-shaped item");
  const base = headCommit(dir);
  const reviewCommit = await commitItems(
    dir,
    { "docs/unrelated.md": mkItem("33333333-1111-4111-8111-111111111111") },
    "unrelated",
  );
  const final = withConfirmedBy(pre);
  await commitItems(dir, { [F]: final }, "add confirmed-by");
  assert.deepEqual(await check(dir, final, reviewCommit, base), {
    ok: false,
    reason: "approval does not cover a change to this item",
  });
});

test("a review commit that is an ancestor of base fails", async () => {
  const dir = await initRepo();
  const draft = confirmedDraft(mkItem());
  const reviewCommit = await commitItems(dir, { [F]: draft });
  const base = await commitItems(dir, { "docs/other.md": mkItem("33333333-1111-4111-8111-111111111111") }, "more base");
  const final = withConfirmedBy(draft);
  await commitItems(dir, { [F]: final }, "confirm");
  assert.deepEqual(await check(dir, final, reviewCommit, base), {
    ok: false,
    reason: "review is not on this pull request",
  });
});

test("a file absent at the review commit fails", async () => {
  const dir = await initRepo();
  const base = headCommit(dir);
  const reviewCommit = await commitItems(dir, { "docs/other.md": mkItem("33333333-1111-4111-8111-111111111111") });
  const final = withConfirmedBy(confirmedDraft(mkItem()));
  await commitItems(dir, { [F]: final });
  const r = await check(dir, final, reviewCommit, base);
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /^item file not present at the review commit: fatal: /);
});

test("a review commit that is not an ancestor of HEAD fails", async () => {
  const { dir, base, final } = await setup();
  git(dir, "checkout", "-q", "-b", "side", "HEAD~1");
  const side = await commitItems(dir, { [F]: mkItem(undefined, { claim: "Side branch claim." }) }, "side");
  git(dir, "checkout", "-q", "main");
  const r = await check(dir, final, side, base);
  assert.deepEqual(r, { ok: false, reason: "review commit is not an ancestor of HEAD" });
});

test("a commit id or base that is not 40 lowercase hex fails before git runs", async () => {
  const calls: string[][] = [];
  const exec: Exec = async (f, a) => (calls.push([f, ...a]), { code: 0, stdout: new Uint8Array() });
  const ok = "a".repeat(40);
  for (const c of ["", "abc", "A".repeat(40), "--upload-pack=x", `${"a".repeat(39)};`]) {
    const base = { repoDir: "/r", file: F, item: mkItem(), exec };
    assert.equal((await verifyConfirmedContent({ ...base, reviewCommit: c, base: ok })).ok, false);
    assert.equal((await verifyConfirmedContent({ ...base, reviewCommit: ok, base: c })).ok, false);
  }
  assert.equal(calls.length, 0);
});

test("an unsafe repo-relative path fails before git runs", async () => {
  const calls: string[][] = [];
  const exec: Exec = async (f, a) => (calls.push([f, ...a]), { code: 0, stdout: new Uint8Array() });
  for (const file of ["", "/etc/x.md", "../x.md", "a/../x.md", "a\\b.md", "a\nb.md", "a//b.md"])
    assert.equal(
      (
        await verifyConfirmedContent({
          repoDir: "/r",
          file,
          item: mkItem(),
          reviewCommit: "a".repeat(40),
          base: "b".repeat(40),
          exec,
        })
      ).ok,
      false,
    );
  assert.equal(calls.length, 0);
});

test("git is called with argument arrays and failures fail closed", async () => {
  const sha = "a".repeat(40);
  const base = "b".repeat(40);
  const calls: string[][] = [];
  const mk =
    (codes: number[], boom = false): Exec =>
    async (f, a) => {
      calls.push([f, ...a]);
      if (boom) throw new Error("spawn failed");
      return { code: codes.shift() ?? 0, stdout: new Uint8Array(), stderr: Buffer.from("fatal: bad object\nmore") };
    };
  const run = (exec: Exec) =>
    verifyConfirmedContent({ repoDir: "/r", file: F, item: mkItem(), reviewCommit: sha, base, exec });
  const unchecked = "git could not check the review commit";
  assert.equal((await run(mk([128]))).reason, `${unchecked}: fatal: bad object`);
  assert.equal((await run(mk([], true))).reason, `${unchecked}: spawn failed`);
  assert.equal((await run(mk([0, 0]))).reason, "review is not on this pull request");
  assert.equal((await run(mk([0, 128]))).reason, `${unchecked}: fatal: bad object`);
  assert.equal((await run(mk([0, 1, 128]))).reason, "item file not present at the review commit: fatal: bad object");
  assert.equal((await run(mk([0, 1, 0]))).reason, "item at the review commit could not be read");
  assert.ok(calls.every((c) => c[0] === "git" && c[1] === "-C" && c[2] === "/r"));
  assert.ok(
    calls.some((c) => c.includes("merge-base") && c.includes("--is-ancestor") && c.includes(sha) && c.includes("HEAD")),
  );
  assert.ok(
    calls.some((c) => c.includes("merge-base") && c.includes("--is-ancestor") && c.includes(sha) && c.includes(base)),
  );
  assert.ok(calls.some((c) => c.includes("show") && c.includes(`${sha}:${F}`)));
});

type Reply = { code: number; stdout?: string } | "throw";
function fakeGit(r: { ancHead?: number; ancBase?: number; showReview: Reply; lsTree: Reply; showBase?: Reply }) {
  const calls: string[][] = [];
  const exec: Exec = async (_f, args) => {
    calls.push(args);
    const pick = (x: Reply | undefined) => {
      if (x === "throw") throw new Error("timeout");
      return { code: x?.code ?? 0, stdout: Buffer.from(x?.stdout ?? "") };
    };
    if (args.includes("merge-base"))
      return { code: args.includes("HEAD") ? (r.ancHead ?? 0) : (r.ancBase ?? 1), stdout: new Uint8Array() };
    if (args.includes("ls-tree")) return pick(r.lsTree);
    if (args.includes("show") && args.some((a) => a.startsWith("HEAD:"))) {
      const shown = pick(r.showReview);
      const text = Buffer.from(shown.stdout).toString("utf8").replace("---\n", "---\nconfirmed-by: x\n");
      return { code: shown.code, stdout: Buffer.from(text) };
    }
    if (args.includes("show")) return pick(args.some((a) => a.startsWith("b".repeat(40))) ? r.showBase : r.showReview);
    throw new Error("unexpected git call");
  };
  return { exec, calls };
}

const A = "a".repeat(40);
const B = "b".repeat(40);
const atBase = (r: Parameters<typeof fakeGit>[0]) => {
  const item = mkItem();
  const { exec, calls } = fakeGit(r);
  return verifyConfirmedContent({ repoDir: "/r", file: F, item, reviewCommit: A, base: B, exec }).then((res) => ({
    res,
    calls,
  }));
};
const reviewed: Reply = { code: 0, stdout: serializeItem(mkItem()) };
const READ = "cannot read item at base";

test("ls-tree failing at base fails closed", async () => {
  const { res } = await atBase({ showReview: reviewed, lsTree: { code: 128 } });
  assert.deepEqual(res, { ok: false, reason: `${READ}: git exited 128` });
});

test("ls-tree timing out or failing to run fails closed", async () => {
  const { res } = await atBase({ showReview: reviewed, lsTree: "throw" });
  assert.deepEqual(res, { ok: false, reason: `${READ}: timeout` });
});

test("present at base but git show fails fails closed", async () => {
  const lsTree = { code: 0, stdout: `100644 blob ${"c".repeat(40)}\t${F}\n` };
  assert.deepEqual((await atBase({ showReview: reviewed, lsTree, showBase: { code: 128 } })).res, {
    ok: false,
    reason: `${READ}: git exited 128`,
  });
  assert.deepEqual((await atBase({ showReview: reviewed, lsTree, showBase: "throw" })).res, {
    ok: false,
    reason: `${READ}: timeout`,
  });
});

test("absent at base (ls-tree succeeds with empty output) is new and ok", async () => {
  const { res, calls } = await atBase({ showReview: reviewed, lsTree: { code: 0, stdout: "" } });
  assert.deepEqual(res, { ok: true });
  const ls = calls.find((c) => c.includes("ls-tree")) as string[];
  assert.deepEqual(ls.slice(-3), [B, "--", F]);
  assert.ok(!calls.some((c) => c.includes("show") && c.some((a) => a.startsWith(B))));
});

test("present but unparsable at base counts as changed", async () => {
  const lsTree = { code: 0, stdout: `100644 blob ${"c".repeat(40)}\t${F}\n` };
  const { res } = await atBase({ showReview: reviewed, lsTree, showBase: { code: 0, stdout: "not an item" } });
  assert.deepEqual(res, { ok: true });
});

test("present at base and equal to the reviewed item fails", async () => {
  const lsTree = { code: 0, stdout: `100644 blob ${"c".repeat(40)}\t${F}\n` };
  const { res } = await atBase({ showReview: reviewed, lsTree, showBase: reviewed });
  assert.deepEqual(res, { ok: false, reason: "approval does not cover a change to this item" });
});

async function rawSetup() {
  const { writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const dir = await initRepo();
  const base = headCommit(dir);
  const draft = confirmedDraft(mkItem());
  const draftText = serializeItem(draft);
  await commitItems(dir, { [F]: draft });
  const draftCommit = headCommit(dir);
  const line = Object.entries(withConfirmedBy(draft).extra)
    .filter(([k]) => k === "confirmed-by")
    .map(([k, v]) => `${k}: ${String(v)}`)[0] as string;
  const final = withConfirmedBy(draft);
  const commitRaw = async (text: string, message = "raw"): Promise<void> => {
    await writeFile(join(dir, F), text);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
  };
  return { dir, base, draft, draftText, draftCommit, line, final, commitRaw };
}

test("raw: a YAML comment line added after the approval fails even though the parsed item is equal", async () => {
  const { dir, base, draftText, draftCommit, line, final, commitRaw } = await rawSetup();
  await commitRaw(draftText.replace("\nkind:", `\n# sneaky comment\nkind:`).replace("---\n", `---\n${line}\n`));
  assert.deepEqual(await check(dir, final, draftCommit, base), { ok: false, reason: R });
});

test("raw: only the confirmed-by line added (at any position) is ok", async () => {
  const { dir, base, draftText, draftCommit, line, final, commitRaw } = await rawSetup();
  await commitRaw(draftText.replace("---\n", `---\n${line}\n`));
  assert.deepEqual(await check(dir, final, draftCommit, base), { ok: true });
});

test("raw: CRLF throughout is ok when the review commit was CRLF too", async () => {
  const { dir, base, draftText, line, final, commitRaw } = await rawSetup();
  const crlf = (t: string): string => t.replace(/\n/g, "\r\n");
  await commitRaw(crlf(draftText), "crlf draft");
  const crlfDraft = headCommit(dir);
  await commitRaw(crlf(draftText.replace("---\n", `---\n${line}\n`)), "crlf confirm");
  assert.deepEqual(await check(dir, final, crlfDraft, base), { ok: true });
});

test("raw: a CRLF or BOM change after the approval fails", async () => {
  const a = await rawSetup();
  await a.commitRaw(a.draftText.replace("---\n", `---\n${a.line}\n`).replace(/\n/g, "\r\n"));
  assert.deepEqual(await check(a.dir, a.final, a.draftCommit, a.base), { ok: false, reason: R });
  const b = await rawSetup();
  await b.commitRaw(`\ufeff${b.draftText.replace("---\n", `---\n${b.line}\n`)}`);
  assert.deepEqual(await check(b.dir, b.final, b.draftCommit, b.base), { ok: false, reason: R });
});

test("raw: zero or more than one confirmed-by line at HEAD fails", async () => {
  const a = await rawSetup();
  await a.commitRaw(a.draftText.replace("---\n", `---\n"${a.line.replace(": ", '": ')}\n`));
  assert.deepEqual(await check(a.dir, a.final, a.draftCommit, a.base), { ok: false, reason: R });
  const b = await rawSetup();
  await b.commitRaw(`${b.draftText.replace("---\n", `---\n${b.line}\n`)}${b.line}\n`);
  assert.deepEqual(await check(b.dir, b.final, b.draftCommit, b.base), { ok: false, reason: R });
});

async function accepted() {
  const dir = await initRepo();
  const old = withConfirmedBy(confirmedDraft(mkItem()), 100, 5);
  await commitItems(dir, { [F]: old }, "accepted earlier");
  return { dir, base: headCommit(dir), old };
}
const repoint = (i: Item): Item => ({ ...i, extra: { ...i.extra, ...confirmedBy(200) } });

test("an edited confirmed item is re-confirmed: the old confirmed-by line is present at the review commit", async () => {
  const { dir, base, old } = await accepted();
  const edited = { ...old, claim: "The widget retries thrice." };
  const reviewed = await commitItems(dir, { [F]: edited }, "edit");
  const final = repoint(edited);
  await commitItems(dir, { [F]: final }, "cite the new approval");
  assert.deepEqual(await check(dir, final, reviewed, base), { ok: true });
});

test("an item moved out of proposed/ is confirmed by a new approval", async () => {
  const dir = await initRepo();
  const from = "knowledge/proposed/a.md";
  const old = withConfirmedBy(confirmedDraft(mkItem()), 100, 5);
  await commitItems(dir, { [from]: old }, "accepted earlier");
  const base = headCommit(dir);
  git(dir, "mv", from, F);
  git(dir, "commit", "-q", "-m", "move");
  const reviewed = headCommit(dir);
  const final = repoint(old);
  await commitItems(dir, { [F]: final }, "cite the new approval");
  assert.deepEqual(await check(dir, final, reviewed, base), { ok: true });
});

test("re-confirming still fails on any other edit after the approval", async () => {
  const { dir, base, old } = await accepted();
  const edited = { ...old, claim: "The widget retries thrice." };
  const reviewed = await commitItems(dir, { [F]: edited }, "edit");
  const final = repoint(edited);
  await writeFile(join(dir, F), `${serializeItem(final)}one more line\n`);
  git(dir, "commit", "-q", "-am", "sneak");
  assert.deepEqual(await check(dir, parseItem(`${serializeItem(final)}one more line\n`), reviewed, base), {
    ok: false,
    reason: R,
  });
  const commented = serializeItem(final).replace("---\n", "---\n# added\n");
  await writeFile(join(dir, F), commented);
  git(dir, "commit", "-q", "-am", "comment");
  assert.deepEqual(await check(dir, parseItem(commented), reviewed, base), { ok: false, reason: R });
});

test("only the front matter confirmed-by line may differ, not one in the body", async () => {
  const dir = await initRepo();
  const base = headCommit(dir);
  const draft = confirmedDraft(mkItem(undefined, { body: "Text.\n" }));
  const reviewed = await commitItems(dir, { [F]: draft });
  const final = withConfirmedBy(draft);
  await commitItems(dir, { [F]: final }, "confirm");
  assert.deepEqual(await check(dir, final, reviewed, base), { ok: true });
  const bodyOnly = `${serializeItem(draft)}confirmed-by: someone\n`;
  await writeFile(join(dir, F), bodyOnly);
  git(dir, "commit", "-q", "-am", "body line");
  assert.deepEqual(await check(dir, parseItem(bodyOnly), reviewed, base), { ok: false, reason: R });
});

test("a HEAD item with no confirmed-by line still fails", async () => {
  const { dir, base, draft, draftCommit } = await setup();
  await commitItems(dir, { [F]: draft }, "drop the citation");
  assert.deepEqual(await check(dir, draft, draftCommit, base), { ok: false, reason: R });
});
