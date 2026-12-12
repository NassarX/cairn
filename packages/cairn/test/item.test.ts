import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ItemError, parseItem, serializeItem } from "../src/item.ts";

const fixture = (name: string): string => readFileSync(join(import.meta.dirname, "fixtures/items", name), "utf8");
const FIXTURES = ["minimal.md", "full.md", "unknown-keys.md", "crlf-bom.md"];

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ItemError, `expected ItemError, got ${String(e)}`);
    return e.code;
  }
  return undefined;
}

const withLine = (from: string, to: string): string => fixture("minimal.md").replace(from, to);

test("round trip preserves unknown front-matter keys", () => {
  const item = parseItem(fixture("unknown-keys.md"));
  assert.deepEqual(item.extra, { "x-future": 1, "confirmed-by": "reviewer-one" });
  assert.deepEqual(Object.keys(item.extra), ["x-future", "confirmed-by"]);
  const out = serializeItem(item);
  assert.match(out, /^x-future: 1$/m);
  assert.match(out, /^ {2}jira:\n {4}key: A-1$/m);
  assert.deepEqual(parseItem(out), item);
  assert.equal((parseItem(out).ext as { jira: { key: string } }).jira.key, "A-1");
});

test("serialization is canonical and idempotent", () => {
  for (const name of FIXTURES) {
    const once = serializeItem(parseItem(fixture(name)));
    assert.deepEqual(parseItem(once), parseItem(fixture(name)), name);
    assert.equal(serializeItem(parseItem(once)), once, name);
    assert.ok(!once.includes("\r") && !once.startsWith("﻿"), name);
  }
  const keys = [...serializeItem(parseItem(fixture("full.md"))).matchAll(/^([a-z-]+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys, [
    "schema",
    "id",
    "kind",
    "claim",
    "grade",
    "status",
    "sources",
    "scope",
    "owner",
    "checks",
    "ext",
  ]);
  assert.match(serializeItem(parseItem(fixture("unknown-keys.md"))), /---\n\nBody text/);
});

test("parse reads every field of a full item", () => {
  const item = parseItem(fixture("full.md"));
  assert.equal(item.schema, 1);
  assert.equal(item.status, "superseded");
  assert.equal(item.sources.length, 2);
  assert.equal(item.sources[0]?.retrieved, "2026-11-02");
  assert.equal(item.sources[1]?.digest, undefined);
  assert.deepEqual(item.scope, { paths: ["services/reports/**"], areas: ["reporting"] });
  assert.equal(item.owner, "team-data");
  assert.deepEqual(item.checks, { "max-age-days": 90 });
  assert.match(item.body, /^# Reports read from the replica/);
  assert.deepEqual(item.extra, {});
});

test("parse rejects a missing claim", () => {
  const text = withLine("claim: The nightly export job runs at 02:00 UTC.\n", "");
  assert.equal(
    codeOf(() => parseItem(text)),
    "missing-claim",
  );
  assert.equal(
    codeOf(() => parseItem(withLine("The nightly export job runs at 02:00 UTC.", '""'))),
    "missing-claim",
  );
});

test("parse accepts CRLF and a BOM", () => {
  const raw = fixture("crlf-bom.md");
  assert.ok(raw.startsWith("﻿") && raw.includes("\r\n"));
  const item = parseItem(raw);
  assert.equal(item.claim, "Builds are cached per branch.");
  assert.equal(item.body, "First line.\nSecond line.\n");
});

test("grade must be one of four", () => {
  for (const g of ["confirmed", "author-asserted", "inferred", "unknown"]) {
    assert.equal(parseItem(withLine("author-asserted", g)).grade, g);
  }
  assert.equal(
    codeOf(() => parseItem(withLine("author-asserted", "certain"))),
    "invalid-grade",
  );
});

test("parse reports invalid-front-matter for a missing block or bad YAML", () => {
  assert.equal(
    codeOf(() => parseItem("just a body\n")),
    "invalid-front-matter",
  );
  assert.equal(
    codeOf(() => parseItem("---\nclaim: [unclosed\n---\n")),
    "invalid-front-matter",
  );
  assert.equal(
    codeOf(() => parseItem("---\nclaim: x\n")),
    "invalid-front-matter",
  );
});

test("parse reports invalid-schema with the validator message", () => {
  const bad = (from: string, to: string): ItemError => {
    try {
      parseItem(withLine(from, to));
    } catch (e) {
      assert.ok(e instanceof ItemError);
      return e;
    }
    throw new Error("expected a throw");
  };
  assert.equal(bad("id: 3f2b8c1e-5a47-4d9e-9b1a-0c6d2e7f8a10", "id: not-a-uuid").code, "invalid-schema");
  assert.equal(bad("schema: 1", "schema: 2").code, "invalid-schema");
  assert.equal(bad("status: active", "status: gone").code, "invalid-schema");
  const e = bad("sources: []", "sources:\n  - uri: https://example.com/a");
  assert.equal(e.code, "invalid-schema");
  assert.match(e.message, /retrieved/);
});

test("parse rejects a top-level __proto__ key", () => {
  const text = withLine("sources: []", "sources: []\n__proto__:\n  polluted: yes\n  confirmed-by: forged");
  assert.equal(
    codeOf(() => parseItem(text)),
    "invalid-front-matter",
  );
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
  assert.equal(Object.hasOwn(Object.prototype, "polluted"), false);
});

test("constructor and prototype keys round trip as own keys", () => {
  const text = withLine("sources: []", "sources: []\nconstructor: 1\nprototype: two");
  const item = parseItem(text);
  assert.deepEqual(Object.keys(item.extra), ["constructor", "prototype"]);
  const again = parseItem(serializeItem(item));
  assert.deepEqual(Object.keys(again.extra), ["constructor", "prototype"]);
  assert.equal(Object.hasOwn(again.extra, "constructor"), true);
  assert.equal(again.extra["constructor"], 1);
  assert.equal(again.extra["prototype"], "two");
});

test("ext.__proto__ round trips as an own key", () => {
  const text = withLine("sources: []", "sources: []\next:\n  __proto__:\n    k: v");
  const item = parseItem(text);
  assert.equal(Object.hasOwn(item.ext ?? {}, "__proto__"), true);
  const out = serializeItem(item);
  assert.match(out, /^ {2}__proto__:\n {4}k: v$/m);
  const again = parseItem(out);
  assert.equal(Object.hasOwn(again.ext ?? {}, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(again.ext), Object.prototype);
  assert.equal(Object.hasOwn(Object.prototype, "k"), false);
});

test("a rewrite keeps unknown keys but normalises numbers and drops YAML comments", () => {
  const front = [
    "schema: 1",
    "id: 3f2b8c1e-5a47-4d9e-9b1a-0c6d2e7f8a10",
    "kind: fact",
    "claim: Fine.",
    "grade: unknown",
    "status: open",
    "sources: []",
    "# a note",
    "big: 12345678901234567890",
    "ratio: 1.0",
    "mask: 0x1F # why",
  ].join("\n");
  const out = serializeItem(parseItem(`---\n${front}\n---\n`));
  assert.ok(out.includes("\nbig: 12345678901234567000\nratio: 1\nmask: 31\n"), out);
  assert.ok(!out.includes("#"), out);
});
