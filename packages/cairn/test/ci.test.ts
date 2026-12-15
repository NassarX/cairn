import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse } from "yaml";
import { verifyClosingNote } from "../src/ci.ts";
import type { Finding } from "../src/findings.ts";

const H = "## Changed after the ticket?";
const err = (rule = "sources-required"): Finding => ({ file: "a.md", rule, severity: "error", message: "x" });
const warn: Finding = { file: "a.md", rule: "empty-store", severity: "warn", message: "x" };

test("ok when block says nothing changed", () => {
  assert.deepEqual(verifyClosingNote(`${H}\n\nnothing changed\n`, null), { ok: true });
});

test("fails when block missing", () => {
  const r = verifyClosingNote("## Summary\n\nnothing changed\n", null);
  assert.deepEqual(r, { ok: false, reason: "closing-note block missing" });
});

test("fails when a note item has no sources", () => {
  const r = verifyClosingNote(`${H}\n\nAdded an item.\n`, [err("sources-required")]);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "1 lint error(s) in changed knowledge items");
});

test("lint errors fail even when the block says nothing changed", () => {
  assert.equal(verifyClosingNote(`${H}\nnothing changed`, [err()]).ok, false);
});

test("changed items with only warnings pass; empty findings pass", () => {
  assert.equal(verifyClosingNote(`${H}\nAdded.`, [warn]).ok, true);
  assert.equal(verifyClosingNote(`${H}\nAdded.`, []).ok, true);
});

test("no knowledge change and no declaration fails", () => {
  assert.deepEqual(verifyClosingNote(`${H}\n\nSome words.\n`, null), {
    ok: false,
    reason: "no knowledge change and no 'nothing changed' declaration",
  });
});

test("an HTML comment containing nothing changed does not satisfy", () => {
  assert.equal(verifyClosingNote(`${H}\n<!-- nothing changed -->\n`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\n<!--\nnothing changed\n-->\n`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\n<!-- unterminated\nnothing changed\n`, null).ok, false);
});

test("a comment around text does not hide a real declaration", () => {
  assert.equal(verifyClosingNote(`${H}\n<!-- hint -->\nnothing changed\n`, null).ok, true);
  assert.equal(verifyClosingNote(`${H}\n<!-- a -->nothing changed<!-- b -->\n`, null).ok, true);
});

test("a heading inside a comment is not the heading", () => {
  assert.equal(verifyClosingNote(`<!--\n${H}\nnothing changed\n-->\n`, null).reason, "closing-note block missing");
});

test("the block ends at the next heading", () => {
  assert.equal(verifyClosingNote(`${H}\n\n## Notes\nnothing changed\n`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\nnothing changed\n## Notes\nmore\n`, null).ok, true);
});

test("CRLF body, different heading case and level", () => {
  assert.equal(verifyClosingNote(`## summary\r\n\r\n${H}\r\n\r\nnothing changed\r\n`, null).ok, true);
  assert.equal(verifyClosingNote("### CHANGED AFTER THE TICKET?  \nNothing Changed", null).ok, true);
  assert.equal(verifyClosingNote("#Changed after the ticket?\nnothing changed", null).ok, true);
});

test("checkbox form and trailing period", () => {
  assert.equal(verifyClosingNote(`${H}\n- [x] nothing changed\n`, null).ok, true);
  assert.equal(verifyClosingNote(`${H}\n- [ ] nothing changed\n`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\nNothing changed.\n`, null).ok, true);
});

test("extra words after nothing changed fail", () => {
  assert.equal(verifyClosingNote(`${H}\nnothing changed, but also lol\n`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\nnothing changed\nand more\n`, null).ok, false);
});

test("a 1 MB body does not hang and text past the cap is ignored", () => {
  const big = "x".repeat(1_000_000);
  const t = Date.now();
  assert.equal(verifyClosingNote(`${big}\n${H}\nnothing changed`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\n${"<!--".repeat(250_000)}`, null).ok, false);
  assert.ok(Date.now() - t < 2000);
});

test("reasons never include PR text", () => {
  const r = verifyClosingNote(`${H}\nSECRET-TEXT-xyz`, null);
  assert.ok(!JSON.stringify(r).includes("SECRET"));
});

const tpl = (name: string) => readFile(new URL(`../templates/${name}`, import.meta.url), "utf8");

test("the PR template as-is fails when no knowledge changed, and passes after nothing changed", async () => {
  const t = await tpl("PULL_REQUEST_TEMPLATE.md");
  assert.ok(t.includes("## Changed after the ticket?"));
  assert.equal(verifyClosingNote(t, null).ok, false);
  const filled = t.replace("## Changed after the ticket?\n", "## Changed after the ticket?\n\nnothing changed\n");
  assert.equal(verifyClosingNote(filled, null).ok, true);
});

test("workflow template: trigger, permissions, secrets", async () => {
  const text = await tpl("cairn-ci.yml");
  const wf = parse(text) as Record<string, any>;
  assert.ok(!text.includes("pull_request_target"));
  assert.deepEqual(Object.keys(wf["on"]), ["pull_request", "pull_request_review"]);
  assert.deepEqual(wf["on"]["pull_request"], { types: ["opened", "synchronize", "reopened", "edited"] });
  assert.deepEqual(wf["concurrency"], {
    group: "cairn-${{ github.event.pull_request.number }}",
    "cancel-in-progress": true,
  });
  assert.deepEqual(wf["on"]["pull_request_review"], { types: ["submitted", "dismissed"] });
  assert.deepEqual(wf["permissions"], { contents: "read", "pull-requests": "read" });
  const secrets = text.match(/secrets\.[A-Za-z_]+/g) ?? [];
  assert.ok(secrets.every((s) => s === "secrets.GITHUB_TOKEN"));
  assert.ok(!/api[_-]?key|anthropic|openai/i.test(text));
  assert.equal(wf["jobs"]["cairn"]["timeout-minutes"], 10);
});

test("workflow template: event data reaches the shell only through env", async () => {
  const text = await tpl("cairn-ci.yml");
  const wf = parse(text) as Record<string, any>;
  const steps = Object.values(wf["jobs"]).flatMap((j: any) => j.steps) as any[];
  const runs = steps.map((s) => s.run).filter((r) => typeof r === "string") as string[];
  assert.ok(runs.length > 0);
  for (const r of runs) {
    assert.ok(!r.includes("${{ github.event") && !r.includes("${{ github.head_ref"));
    assert.ok(!r.includes("${{"));
  }
  assert.ok(runs.some((r) => r.includes(`printf '%s' "$PR_BODY" > "$RUNNER_TEMP/pr-body.md"`)));
  assert.ok(runs.some((r) => r.includes("gh api repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews --paginate")));
  assert.ok(
    runs.some((r) =>
      r.includes('git -c core.quotePath=false diff --name-only --no-renames -z "origin/${BASE_REF}...HEAD"'),
    ),
  );
  assert.ok(runs.some((r) => r.includes("node tool/packages/cairn/src/cli.ts ci ")));
  const checkouts = steps.filter((s) => String(s.uses).startsWith("actions/checkout"));
  assert.equal(checkouts.length, 2);
  for (const co of checkouts) assert.equal(co.with["persist-credentials"], false);
  const pr = checkouts.find((c) => c.with.path === "pr");
  assert.equal(pr.with["fetch-depth"], 0);
  const tool = checkouts.find((c) => c.with.path === "tool");
  assert.equal(tool.with.ref, "${{ github.event.pull_request.base.sha }}");
  assert.ok(runs.some((r) => r.includes("npm ci --ignore-scripts --omit=dev")));
  assert.ok(runs.every((r) => !r.includes("${{")));
  assert.ok(runs.filter((r) => r.includes("\n")).every((r) => r.includes("set -euo pipefail")));
  assert.ok(text.includes("core.quotePath=false") && text.includes(" -z "));
  assert.equal(wf["defaults"]["run"]["shell"], "bash");
  const withBase = steps.find((s) => typeof s.run === "string" && s.run.includes('--base "$BASE_SHA"'));
  assert.ok(withBase);
  assert.equal(withBase.env["BASE_SHA"], "${{ github.event.pull_request.base.sha }}");
  assert.ok(runs.some((r) => r.includes('--repo-dir pr --repo "$GITHUB_REPOSITORY" --store "$STORE"')));
  assert.ok(runs.some((r) => r.includes("jq -r '.store // \"knowledge\"' tool/cairn.config.json")));
  assert.ok(!/pin to a commit SHA/i.test(text));
});

test("workflow template: actions are pinned to full commit SHAs, node to an exact version", async () => {
  const text = await tpl("cairn-ci.yml");
  const wf = parse(text) as Record<string, any>;
  const steps = Object.values(wf["jobs"]).flatMap((j: any) => j.steps) as any[];
  const uses = steps.map((s) => s.uses).filter((u) => typeof u === "string") as string[];
  assert.equal(uses.length, 3);
  for (const u of uses) assert.match(u, /^actions\/[a-z-]+@[0-9a-f]{40}$/, u);
  const qm = await readFile(new URL("../../../.github/workflows/cicd.yml", import.meta.url), "utf8");
  const pin = (action: string): string => {
    const found = new Set(qm.match(new RegExp(`${action}@[0-9a-f]{40}`, "g")));
    assert.equal(found.size, 1, action);
    return [...found][0] as string;
  };
  assert.equal(uses.filter((u) => u === pin("actions/checkout")).length, 2);
  assert.ok(uses.includes(pin("actions/setup-node")));
  assert.ok(!/@v\d/.test(text.replace(/# v\d/g, "")));
  const node = steps.find((s) => String(s.uses).startsWith("actions/setup-node"));
  assert.equal(node.with["node-version"], "24.24.0");
});

test("workflow template: both events read PR number, body, author and base from github.event.pull_request", async () => {
  const text = await tpl("cairn-ci.yml");
  assert.ok(!text.includes("pull_request_target"));
  const refs = text.match(/github\.event\.[A-Za-z_.]+/g) ?? [];
  assert.ok(refs.length > 0);
  for (const r of refs) assert.ok(r.startsWith("github.event.pull_request."), r);
  assert.ok(!text.includes("github.event.review"));
});

test("a heading or declaration inside a code fence does not count", () => {
  assert.equal(verifyClosingNote(`\`\`\`\n${H}\nnothing changed\n\`\`\`\n`, null).reason, "closing-note block missing");
  assert.equal(verifyClosingNote(`${H}\n~~~\nnothing changed\n~~~\n`, null).ok, false);
  assert.equal(verifyClosingNote(`${H}\n\`\`\`\nunterminated\nnothing changed\n`, null).ok, false);
  assert.equal(verifyClosingNote(`\`\`\`\ncode\n\`\`\`\n${H}\nnothing changed\n`, null).ok, true);
});
