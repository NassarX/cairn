import assert from "node:assert/strict";
import { mkdtempSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ItemError, parseItem, serializeItem, type Item } from "../src/item.ts";
import { lintItem, lintStore } from "../src/lint.ts";
import { loadStore } from "../src/store.ts";
const tmp = (): string => mkdtempSync(join(tmpdir(), "cairn-hard-"));
const base: Item = {
  schema: 1,
  id: "3f2b8c1e-5a47-4d9e-9b1a-0c6d2e7f8a10",
  kind: "fact",
  claim: "The nightly export job runs at 02:00 UTC.",
  grade: "author-asserted",
  status: "active",
  sources: [{ uri: "https://example.com/doc", retrieved: "2026-11-02" }],
  body: "",
  extra: {},
};
const ruleIds = (o: Partial<Item>): string[] => lintItem({ ...base, ...o }, "a.md").map((f) => f.rule);

test("serializeItem refuses an extra key that shadows a known key or __proto__", () => {
  for (const k of ["grade", "claim", "sources", "ext"]) {
    assert.throws(
      () => serializeItem({ ...base, extra: { [k]: "confirmed" } }),
      (e: unknown) => e instanceof ItemError && e.code === "invalid-front-matter",
    );
  }
  const extra = JSON.parse('{"__proto__": 1}') as Record<string, unknown>;
  assert.throws(() => serializeItem({ ...base, extra }), ItemError);
});

test("drafted-by-shape and no-people cover drafted-by and confirmed-by", () => {
  assert.deepEqual(ruleIds({ extra: { "drafted-by": "agent" } }), []);
  assert.deepEqual(ruleIds({ extra: { "drafted-by": "github://example-org/example-repo/pull/12" } }), []);
  assert.deepEqual(ruleIds({ extra: { "drafted-by": "a person" } }), ["drafted-by-shape"]);
  assert.deepEqual(ruleIds({ extra: { "drafted-by": 5 } }), ["drafted-by-shape"]);
  assert.deepEqual(ruleIds({ extra: { "drafted-by": "@someone" } }), ["no-people", "drafted-by-shape"]);
  assert.ok(ruleIds({ extra: { "confirmed-by": "@someone" } }).includes("no-people"));
});

test("loadStore: an oversized file is a too-large error and is not read", async () => {
  const dir = tmp();
  const big = join(dir, "big.md");
  writeFileSync(big, "");
  truncateSync(big, 64 * 1024 + 1);
  const { items, errors } = await loadStore(dir);
  assert.deepEqual(items, []);
  assert.deepEqual(
    errors.map((e) => [e.file, e.rule, e.severity]),
    [["big.md", "too-large", "error"]],
  );
});

test("an item at the 64 KiB cap with unique keys lints quickly; parseItem refuses larger text", async () => {
  const dir = tmp();
  const head =
    "---\nschema: 1\nid: 3f2b8c1e-5a47-4d9e-9b1a-0c6d2e7f8a10\nkind: fact\nclaim: x\ngrade: unknown\nstatus: open\nsources: []\n";
  let keys = "";
  for (let i = 0; Buffer.byteLength(`${head}${keys}k${i}: 1\n---\n`) <= 64 * 1024; i++) keys += `k${i}: 1\n`;
  writeFileSync(join(dir, "a.md"), `${head}${keys}---\n`);
  const t = performance.now();
  const f = await lintStore(dir);
  assert.ok(performance.now() - t < 2000);
  assert.deepEqual(
    f.map((x) => x.rule),
    ["field-caps"],
  );
  assert.throws(() => parseItem(`${head}${keys}k: 1\n${"x".repeat(64 * 1024)}\n---\n`), /larger than/);
  assert.throws(() => parseItem(`${head}a: 1\na: 2\n---\n`), /invalid YAML/);
});
