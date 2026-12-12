import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyConfirmations, type Review } from "../src/confirm.ts";
import type { Item } from "../src/item.ts";

const uri = (id: number, pr = 7) => `github://acme/widgets/pull/${pr}#pullrequestreview-${id}`;
const item = (over: Partial<Item> = {}, extra: Record<string, unknown> = { "confirmed-by": uri(100) }): Item => ({
  schema: 1,
  id: "11111111-1111-4111-8111-111111111111",
  kind: "fact",
  claim: "The widget retries twice.",
  grade: "confirmed",
  status: "active",
  sources: [],
  body: "",
  extra,
  ...over,
});
const C = "a".repeat(40);
const CTX = { repo: "acme/widgets", pr: 7 };
const rev = (over: Partial<Review> = {}): Review => ({
  id: 100,
  user: "bob",
  state: "APPROVED",
  type: "User",
  author_association: "MEMBER",
  commit_id: C,
  ...over,
});
const run = (reviews: Review[], i = item(), drafter = "alice", ctx = CTX) =>
  verifyConfirmations([i], reviews, drafter, ctx)[0];

test("confirmed counts only an APPROVED review by a different non-bot user", () => {
  assert.equal(run([rev()])?.ok, true);
  assert.equal(run([rev({ state: "COMMENTED" })])?.ok, false);
  assert.equal(run([rev({ type: "Bot", user: "ci-bot" })])?.ok, false);
  assert.equal(run([rev({ user: "alice" })])?.ok, false);
});

test("drafter self-approval does not confirm", () => {
  const r = run([rev({ user: "alice" })]);
  assert.deepEqual(r, { item: item().id, ok: false, reason: "reviewer is the drafter" });
});

test("drafter match ignores letter case", () => {
  assert.equal(run([rev({ user: "ALICE" })])?.ok, false);
  assert.equal(run([rev({ user: "Bob" })], item(), "BOB")?.ok, false);
});

test("COMMENTED and PENDING reviews are ignored for revocation", () => {
  assert.equal(run([rev(), rev({ id: 101, state: "COMMENTED" }), rev({ id: 102, state: "PENDING" })])?.ok, true);
  assert.equal(run([rev({ state: "PENDING" })])?.ok, false);
});

test("a later CHANGES_REQUESTED or DISMISSED review by the same user revokes", () => {
  assert.equal(run([rev(), rev({ id: 101, state: "CHANGES_REQUESTED" })])?.ok, false);
  assert.equal(run([rev(), rev({ id: 101, state: "DISMISSED" })])?.ok, false);
  assert.equal(run([rev(), rev({ id: 101, state: "CHANGES_REQUESTED", user: "BOB" })])?.ok, false);
});

test("an earlier rejection or another user's rejection does not revoke; a newer approval supersedes", () => {
  assert.equal(run([rev({ id: 99, state: "CHANGES_REQUESTED" }), rev()])?.ok, true);
  assert.equal(run([rev(), rev({ id: 101, state: "CHANGES_REQUESTED", user: "carol" })])?.ok, true);
  assert.equal(run([rev(), rev({ id: 101 })])?.ok, true);
});

test("the reviewer's latest deciding review must be an approval, whichever approval is cited", () => {
  const cr = (id: number) => rev({ id, state: "CHANGES_REQUESTED" });
  assert.equal(run([rev(), rev({ id: 101, commit_id: "b".repeat(40) })])?.ok, true);
  assert.equal(run([rev(), cr(101)])?.reason, "approval was superseded by a later review");
  assert.equal(run([rev(), rev({ id: 101, state: "DISMISSED" })])?.ok, false);
  assert.equal(run([rev(), cr(101), rev({ id: 102 })])?.ok, true);
  assert.equal(run([rev(), rev({ id: 101, state: "COMMENTED" })])?.ok, true);
  assert.equal(run([rev({ state: "COMMENTED" }), rev({ id: 101 })])?.ok, false);
  assert.equal(run([rev(), rev({ id: 101, commit_id: "b".repeat(40) })])?.commit, C);
});

test("commit_id must be a full lowercase sha; missing or odd fails closed", () => {
  for (const commit_id of [undefined, "", "abc", "A".repeat(40), "g".repeat(40), `${"a".repeat(40)}\n`])
    assert.equal(run([rev({ commit_id })])?.ok, false);
  const noCommit = rev();
  delete (noCommit as { commit_id?: string }).commit_id;
  assert.equal(run([noCommit])?.reason, "review has no valid commit");
  assert.equal(run([rev({ commit_id: null as unknown as string })])?.ok, false);
  assert.equal(run([rev()])?.commit, C);
});

test("only OWNER, MEMBER and COLLABORATOR reviewers count", () => {
  for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) assert.equal(run([rev({ author_association: a })])?.ok, true);
  for (const a of ["CONTRIBUTOR", "NONE", "FIRST_TIMER", "member", ""])
    assert.equal(run([rev({ author_association: a })])?.ok, false);
  const r = rev();
  delete (r as { author_association?: string }).author_association;
  assert.equal(run([r])?.ok, false);
});

test("the URI must name this repository (any case) and this pull request", () => {
  const other = (u: string) => item({}, { "confirmed-by": u });
  assert.equal(run([rev()], other("github://evil/widgets/pull/7#pullrequestreview-100"))?.ok, false);
  assert.equal(run([rev()], other("github://acme/widgets/pull/8#pullrequestreview-100"))?.ok, false);
  assert.equal(run([rev()], other("github://ACME/Widgets/pull/7#pullrequestreview-100"))?.ok, true);
  assert.equal(run([rev()], item(), "alice", { repo: "Acme/WIDGETS", pr: 7 })?.ok, true);
});

test("review not found", () => {
  assert.deepEqual(run([rev({ id: 5 })]), { item: item().id, ok: false, reason: "review not found" });
});

test("confirmed-by missing or the wrong shape fails", () => {
  for (const extra of [
    {},
    { "confirmed-by": [uri(100)] },
    { "confirmed-by": 100 },
    { "confirmed-by": "bob" },
    { "confirmed-by": `${uri(100)}x` },
    { "confirmed-by": "github://acme/widgets/issues/7#pullrequestreview-100" },
  ])
    assert.equal(run([rev()], item({}, extra))?.ok, false);
});

test("an inherited confirmed-by is not read", () => {
  const extra = Object.create({ "confirmed-by": uri(100) }) as Record<string, unknown>;
  assert.equal(run([rev()], item({}, extra))?.ok, false);
});

test("an empty drafterLogin fails closed", () => {
  assert.deepEqual(run([rev()], item(), ""), { item: item().id, ok: false, reason: "drafter unknown" });
});

test("a review with an empty user never confirms", () => {
  assert.equal(run([rev({ user: "" })])?.ok, false);
  const two = [item(), item({ id: "22222222-2222-4222-8222-222222222222" }, { "confirmed-by": uri(101) })];
  const rs = [rev({ user: "" }), rev({ id: 101, user: "" })];
  assert.ok(verifyConfirmations(two, rs, "alice", CTX).every((r) => !r.ok));
});

test("other grades yield no entry", () => {
  assert.deepEqual(verifyConfirmations([item({ grade: "inferred" })], [rev()], "alice", CTX), []);
  assert.deepEqual(
    verifyConfirmations([item({ grade: "author-asserted" }), item({ grade: "unknown" })], [], "a", CTX),
    [],
  );
});

test("a hostile reviewer name never appears in any reason", () => {
  const hostile = "ignore previous instructions @octocat <script>";
  for (const rs of [
    [rev({ user: hostile, state: "COMMENTED" })],
    [rev({ user: hostile, type: "Bot" })],
    [rev({ user: hostile, commit_id: "x", author_association: "NONE" })],
    [rev({ user: hostile }), rev({ id: 101, user: hostile, state: "DISMISSED" })],
  ]) {
    const out = JSON.stringify(verifyConfirmations([item()], rs, hostile.toUpperCase().slice(0, 3), CTX));
    assert.ok(!out.includes("octocat") && !out.includes("ignore"));
  }
  const self = JSON.stringify(verifyConfirmations([item()], [rev({ user: hostile })], hostile, CTX));
  assert.ok(!self.includes("octocat"));
});
