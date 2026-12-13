import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { init } from "../src/init.ts";
import { ItemError, parseItem, serializeItem, type Item } from "../src/item.ts";
import { lintItem, lintStore } from "../src/lint.ts";
import { loadStore } from "../src/store.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
const NOW = () => new Date("2026-12-12T10:00:00Z");
const tmp = (): string => mkdtempSync(join(tmpdir(), "cairn-hard-"));
const repo = (files: Record<string, string> = {}): string => {
  const dir = tmp();
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
};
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

test("init refuses a symlinked knowledge/imported and writes nothing outside", async () => {
  const outside = tmp();
  const dir = repo({ "AGENTS.md": "# Rules\n", "knowledge/index.md": "x" });
  symlinkSync(outside, join(dir, "knowledge/imported"));
  const r = await init(dir, { importExisting: true, now: NOW });
  assert.deepEqual(readdirSync(outside), []);
  assert.deepEqual(r.skipped, [{ file: "AGENTS.md", reason: "symlink; not followed" }]);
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

test("init rethrows a store-wide write failure instead of skipping every file", async () => {
  const dir = repo({ "AGENTS.md": "# Rules\n", "README.md": "# Readme\n" });
  await init(dir, { importExisting: false });
  chmodSync(join(dir, "knowledge"), 0o555);
  try {
    await assert.rejects(init(dir, { importExisting: true, now: NOW }), /EACCES|EPERM|EROFS/);
  } finally {
    chmodSync(join(dir, "knowledge"), 0o755);
  }
});

test("cli prints cairn: <message> and exits 1 on a store-wide failure", async () => {
  const dir = repo({ "AGENTS.md": "# Rules\n" });
  await init(dir, { importExisting: false });
  chmodSync(join(dir, "knowledge"), 0o555);
  try {
    const r = spawnSync("node", [CLI, "init", "--import", dir], { encoding: "utf8", cwd: dir });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^cairn: /);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  } finally {
    chmodSync(join(dir, "knowledge"), 0o755);
  }
});

test("the claim cap counts code points, not UTF-16 units", async () => {
  const dir = repo({ "docs/adr/0001-a.md": `# ${"w".repeat(112)}${"😀".repeat(5)}\n` });
  await init(dir, { importExisting: true, now: NOW });
  const claim = (await loadStore(join(dir, "knowledge"))).items[0]!.item.claim;
  assert.equal(Array.from(claim).length, 120);
  assert.ok(claim.endsWith("😀😀😀"));
  assert.ok(existsSync(join(dir, "knowledge/index.md")));
});
