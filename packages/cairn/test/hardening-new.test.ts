import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveStore } from "../src/config.ts";
import { digestOf } from "../src/digest.ts";
import type { Finding } from "../src/findings.ts";
import type { Item } from "../src/item.ts";
import { lintItem } from "../src/lint.ts";
import { parseFileUri, resolveRepoPath } from "../src/source-uri.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
const tmp = (): string => mkdtempSync(join(tmpdir(), "cairn-hard-"));
const item = (o: Partial<Item>): Item => ({
  schema: 1,
  id: "3f2b8c1e-5a47-4d9e-9b1a-0c6d2e7f8a10",
  kind: "fact",
  claim: "The nightly export job runs at 02:00 UTC.",
  grade: "author-asserted",
  status: "active",
  sources: [{ uri: "https://example.com/doc", retrieved: "2026-11-02" }],
  body: "",
  extra: {},
  ...o,
});
const rules = (fs: Finding[]): string[] => fs.map((f) => f.rule);
const withUri = (uri: string): Finding[] => lintItem(item({ sources: [{ uri, retrieved: "2026-11-02" }] }), "a.md");

test("parseFileUri accepts file:./<posix path> and rejects everything else", () => {
  assert.equal(parseFileUri("file:./docs/adr/0001-x.md"), "docs/adr/0001-x.md");
  for (const bad of [
    "file:./../../etc/passwd",
    "file:///etc/passwd",
    "file:./a\\b",
    "file:./",
    "file:./a//b",
    "file:./a\0b",
    "https://example.com",
  ]) {
    assert.equal(parseFileUri(bad), null, bad);
  }
});

test("resolveRepoPath resolves inside the repo and throws otherwise", () => {
  assert.equal(resolveRepoPath("/repo", "file:./a/b.md"), "/repo/a/b.md");
  assert.throws(() => resolveRepoPath("/repo", "file:./../x"));
  assert.throws(() => resolveRepoPath("/repo", "file:///etc/passwd"));
});

test("lint rule source-uri flags malformed file: URIs only", () => {
  assert.deepEqual(rules(withUri("file:./docs/adr/0001-x.md")), []);
  assert.deepEqual(rules(withUri("github://example-org/example-repo/pull/1")), []);
  for (const bad of ["file:./../../etc/passwd", "file:///etc/passwd", "file:./a\\b", "file:./"]) {
    assert.deepEqual(rules(withUri(bad)), ["source-uri"], bad);
  }
});

test("digestOf hashes raw bytes", () => {
  assert.equal(digestOf(new Uint8Array()), "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.notEqual(digestOf(Buffer.from("a\r\nb")), digestOf(Buffer.from("a\nb")));
});

test("resolveStore: default, configured, and rejected values", async () => {
  const dir = tmp();
  assert.equal(await resolveStore(dir), join(dir, "knowledge"));
  const set = (v: unknown) => writeFileSync(join(dir, "cairn.config.json"), JSON.stringify(v));
  set({ schema: 1 });
  assert.equal(await resolveStore(dir), join(dir, "knowledge"));
  set({ store: "notes/items" });
  assert.equal(await resolveStore(dir), join(dir, "notes/items"));
  for (const bad of [5, "/abs", "../up", "a/../../b", ""]) {
    set({ store: bad });
    await assert.rejects(resolveStore(dir), /store/);
  }
});

test("cairn lint with no dir uses the configured store", () => {
  const dir = tmp();
  writeFileSync(join(dir, "cairn.config.json"), JSON.stringify({ store: "notes" }));
  const r = spawnSync("node", [CLI, "lint"], { cwd: dir, encoding: "utf8" });
  assert.match(r.stdout, /directory does not exist: notes/);
});
