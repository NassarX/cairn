import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { resolveStore } from "../src/config.ts";
import { ItemError, parseItem } from "../src/item.ts";
import { loadStore } from "../src/store.ts";
import { findRepoRoot } from "../src/repo-root.ts";
import { ID1, mkItem } from "./git-helpers.ts";
import { serializeItem } from "../src/item.ts";

const SECRET = "TOP-SECRET-OUTSIDE-CONTENT";
const FIXED = /^cairn: store must be inside the repository and must not be or pass through a symlink\n$/;

async function cli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const w = process.stdout.write.bind(process.stdout);
  const we = process.stderr.write.bind(process.stderr);
  let out = "";
  let err = "";
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string) => ((err += c), true)) as typeof process.stderr.write;
  try {
    const code = await main(argv);
    return { code, out, err };
  } finally {
    process.stdout.write = w;
    process.stderr.write = we;
  }
}

async function symlinkedStore() {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-repo-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-sl-out-"));
  const broken = `---\nclaim: [unclosed ${SECRET}\n---\nbody\n`;
  await writeFile(join(outside, "x.md"), broken);
  await writeFile(
    join(outside, "ok.md"),
    serializeItem(mkItem(ID1, { sources: [{ uri: "file:./a.txt", retrieved: "2026-01-01", digest: "sha256:00" }] })),
  );
  await writeFile(join(repo, "a.txt"), "changed");
  await symlink(outside, join(repo, "kb"));
  await writeFile(join(repo, "cairn.config.json"), JSON.stringify({ schema: 1, store: "kb" }));
  return { repo, outside, broken };
}

test("resolveStore refuses a symlinked store root with a fixed message", async () => {
  const { repo } = await symlinkedStore();
  await assert.rejects(resolveStore(repo), (e: Error) => FIXED.test(`cairn: ${e.message}\n`));
});

test("resolveStore refuses a symlinked default store and `.` segments", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-repo-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-sl-out-"));
  await symlink(outside, join(repo, "knowledge"));
  await assert.rejects(resolveStore(repo), /symlink/);
  for (const bad of ["./kb", "a/./b", "a//b", "kb\0x", "kb\\x"]) {
    await writeFile(join(repo, "cairn.config.json"), JSON.stringify({ store: bad }));
    await assert.rejects(resolveStore(repo), /store/, bad);
  }
});

test("an intermediate symlink in an explicit dir argument is refused", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-repo-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-sl-out-"));
  await mkdir(join(outside, "store"));
  await writeFile(join(outside, "store", "x.md"), `---\nclaim: [unclosed ${SECRET}\n---\n`);
  await writeFile(join(repo, "cairn.config.json"), "{}");
  await symlink(outside, join(repo, "link"));
  const r = await cli(["lint", join(repo, "link", "store")]);
  assert.equal(r.code, 1);
  assert.match(r.err, FIXED);
});

test("a YAML error reports line:col only and never echoes file content", async () => {
  const text = `---\nid: x\nclaim: [unclosed ${SECRET}\n---\nbody\n`;
  let msg = "";
  try {
    parseItem(text);
  } catch (e) {
    assert.ok(e instanceof ItemError);
    msg = e.message;
  }
  assert.match(msg, /^invalid YAML in front matter at line \d+:\d+$/);
  assert.ok(!msg.includes(SECRET));
  const dir = await mkdtemp(join(tmpdir(), "cairn-yaml-"));
  await writeFile(join(dir, "bad.md"), text);
  const { errors } = await loadStore(dir);
  assert.equal(errors.length, 1);
  assert.ok(!JSON.stringify(errors).includes(SECRET));
  const r = await cli(["lint", dir]);
  assert.equal(r.code, 1);
  assert.ok(!(r.out + r.err).includes(SECRET));
});

test("an invalid cairn.config.json reports a fixed message and none of its bytes", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-cfg-"));
  await writeFile(join(repo, "cairn.config.json"), '{"store": "AWS_SECRET_ACCESS_KEY');
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    const r = await cli(["lint"]);
    assert.equal(r.code, 1);
    assert.equal(r.err, "cairn: cairn.config.json is not valid JSON\n");
  } finally {
    process.chdir(cwd);
  }
});

test("a cairn.config.json above the git repository does not widen the root", async () => {
  const outer = await mkdtemp(join(tmpdir(), "cairn-outer-"));
  await writeFile(join(outer, "cairn.config.json"), "{}");
  const repo = join(outer, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(repo, "sub"));
  await mkdir(join(outer, "kb"));
  assert.equal(await findRepoRoot(join(repo, "sub"), "/"), repo);
  assert.equal(await findRepoRoot(join(outer, "kb"), "/"), outer);
  const cwd = process.cwd();
  process.chdir(join(repo, "sub"));
  try {
    const r = await cli(["lint", join(outer, "kb")]);
    assert.equal(r.code, 1);
    assert.match(r.err, FIXED);
  } finally {
    process.chdir(cwd);
  }
});

test("a long trailing-slash run in the configured store is rejected quickly", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-cfg-"));
  await writeFile(join(repo, "cairn.config.json"), JSON.stringify({ store: `a${"/".repeat(200_000)}b` }));
  const t = performance.now();
  await assert.rejects(resolveStore(repo), /store must be a relative path/);
  assert.ok(performance.now() - t < 1000);
});
