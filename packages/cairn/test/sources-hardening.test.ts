import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serializeItem } from "../src/item.ts";
import { lintItem, lintStore } from "../src/lint.ts";
import { loadStore } from "../src/store.ts";
import { ID1, mkItem } from "./git-helpers.ts";

const nested = (dir: string, rel: string, id: string) =>
  mkdir(join(dir, rel, ".."), { recursive: true }).then(() => id);

test("loadStore skips only the root index.md; a nested index.md is an item and is linted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-idx-"));
  await writeFile(join(dir, "index.md"), "# not an item\n");
  await nested(dir, "sub/index.md", ID1);
  await writeFile(join(dir, "sub", "index.md"), serializeItem(mkItem(ID1, { sources: [] })));
  const { items, errors } = await loadStore(dir);
  assert.deepEqual(
    items.map((i) => i.file),
    ["sub/index.md"],
  );
  assert.deepEqual(errors, []);
  const findings = await lintStore(dir);
  assert.ok(findings.some((f) => f.file === "sub/index.md" && f.rule === "sources-required"));
  await mkdir(join(dir, "bad"));
  await writeFile(join(dir, "bad", "index.md"), "no front matter");
  assert.ok((await loadStore(dir)).errors.some((f) => f.file === "bad/index.md" && f.rule === "parse-error"));
});

test("lint: more than 20 sources on an item is an error (sources-cap); 20 is fine", () => {
  const src = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ uri: `https://example.com/${i}`, retrieved: "2026-01-01" }));
  const rules = (n: number) => lintItem(mkItem(ID1, { sources: src(n) }), "a.md").map((f) => f.rule);
  assert.ok(rules(21).includes("sources-cap"));
  assert.ok(!rules(20).includes("sources-cap"));
  assert.equal(
    lintItem(mkItem(ID1, { sources: src(21) }), "a.md").find((f) => f.rule === "sources-cap")?.severity,
    "error",
  );
});
