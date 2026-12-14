import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (rel: string): Promise<string> => readFile(new URL(rel, import.meta.url), "utf8");
const flat = (s: string): string => s.replace(/\s+/g, " ");

test("README states the trust limits honestly and drops the old overclaim", async () => {
  const readme = flat(await read("../../../README-CAIRN.md"));
  assert.ok(!readme.includes("Only another person's approving review confirms an item."));
  assert.ok(
    readme.includes(
      "On `pull_request`, GitHub runs the PR's own copy of this workflow, so a PR that edits it can skip or fake the check.",
    ),
  );
  assert.ok(readme.includes("ONE approval of a commit confirms EVERY confirmed item in that commit"));
  assert.ok(
    readme.includes(
      "In CI, a `confirmed` item passes only with an approving review from an eligible account other than the PR author.",
    ),
  );
  assert.ok(readme.includes("Commit identity is self-declared"));
  assert.ok(readme.includes("The reviewer must also not have authored or committed any commit in the PR."));
  assert.ok(!readme.includes("that changed the item"));
  assert.ok(readme.includes("Nothing enforces this: run the agent with a tool allowlist."));
  assert.ok(readme.includes("File names are chosen by the PR author and are untrusted too."));
  assert.ok(readme.includes("Known limits"));
});

test("PR template and plan say what CI actually enforces", async () => {
  const tpl = await read("../templates/PULL_REQUEST_TEMPLATE.md");
  assert.ok(
    tpl.includes(
      "CI accepts `confirmed` only with an approving review from someone who is not the PR author and did not author or commit any commit in this PR.",
    ),
  );
  assert.ok(tpl.includes("so a reviewer who commits under someone else's email is not caught."));
  assert.ok(!tpl.includes("Only another person's approving review can confirm"));
  const plan = await read("../../../docs/PLAN.md");
  assert.ok(plan.includes("Design rules (enforced by CI where the workflow is protected):"));
  assert.ok(!plan.includes("Rules that never bend:"));
  assert.ok(!plan.includes("never quoted private text, names or handles"));
  assert.ok(!plan.includes("drafting is read-only"));
});

test("draft.ts does not claim to return no human-written text", async () => {
  const draft = await read("../src/draft.ts");
  assert.ok(!draft.includes("Never returns any text written by people"));
});

test("round A2 wording: re-approval, cd rule, symlink wording, skill and plan", async () => {
  const readme = flat(await read("../../../README-CAIRN.md"));
  assert.ok(
    readme.includes(
      'With "Require approval of the most recent reviewable push" on, the same or another eligible reviewer approves again after the `confirmed-by` push, and the citation stays valid',
    ),
  );
  assert.ok(readme.includes("To lint or check another repository, `cd` into it first."));
  assert.ok(
    readme.includes(
      "a symlink inside the store fails CI and only warns in `lint`; a symlinked store root or path segment is refused by every command",
    ),
  );
  assert.ok(!readme.includes("A symlink anywhere in the store fails the check (`cairn lint` only warns)"));
  const skill = await read("../skills/cairn-closing-note/SKILL.md");
  assert.ok(skill.includes("`<store>/proposed/`"));
  assert.ok(!skill.includes("`knowledge/proposed/`"));
  const plan = await read("../../../docs/PLAN.md");
  assert.ok(plan.includes("drafting reads through read-only commands"));
  assert.ok(!plan.includes("read-only drafting"));
});

test("README tells users a store path with .. is refused", async () => {
  const readme = flat(await read("../../../README-CAIRN.md"));
  assert.ok(
    readme.includes('A path with a `..` segment is refused ("store path must not contain .."); use a plain path.'),
  );
});

test("the MCP docs say the store is read on every call, the grade is trusted and what defends against injection", async () => {
  const readme = flat(await read("../../../README-CAIRN.md"));
  const deploy = flat(await read("../../../docs/deploy-with-qm.md"));
  const security = flat(await read("../../../SECURITY-CAIRN.md"));
  for (const doc of [readme, deploy]) {
    assert.ok(!doc.includes("read once"));
    assert.ok(!doc.includes("reads the store once"));
    assert.ok(doc.includes("The server reads the store again, through the same guards, on every tool call"));
  }
  const trust =
    "The MCP server trusts the grade written in the item file. It checks no review, so an item set to `confirmed` by hand is served as confirmed, under `proposed/` too.";
  const defence =
    "Against text written to instruct an agent, the untrusted-data header and `lint` are the only defence: the header asks the agent to treat item text as data, and `lint` rejects some instruction-like text. Neither stops an agent that follows the text anyway.";
  for (const doc of [readme, security]) {
    assert.ok(doc.includes(trust));
    assert.ok(doc.includes(defence));
  }
});
