import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/mcp/server.ts";
import { initRepo, rootCommit } from "./git-helpers.ts";

const PKG = join(import.meta.dirname, "..");

async function links(rel: string): Promise<{ viaDir: string; viaFile: string }> {
  const dir = await mkdtemp(join(tmpdir(), "cairn-link-"));
  await symlink(PKG, join(dir, "pkg"));
  await symlink(join(PKG, rel), join(dir, "entry"));
  return { viaDir: join(dir, "pkg", rel), viaFile: join(dir, "entry") };
}

test("the cli runs through a symlinked directory and a symlinked file", async () => {
  const repo = await initRepo();
  const scratch = await mkdtemp(join(tmpdir(), "cairn-link-in-"));
  const body = join(scratch, "body.md");
  const changed = join(scratch, "changed");
  const reviews = join(scratch, "reviews.json");
  await writeFile(body, "no block here\n");
  await writeFile(changed, "");
  await writeFile(reviews, "[]");
  const ci = [
    ["ci", "--pr", "1", "--repo", "a/b", "--store", "knowledge", "--base", rootCommit(repo)],
    ["--drafter", "d", "--pr-body-file", body, "--changed-files", changed, "--reviews-file", reviews],
  ].flat();
  for (const entry of Object.values(await links("src/cli.ts"))) {
    const run = (args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: repo, encoding: "utf8" });
    const version = run(["--version"]);
    assert.equal(version.status, 0, version.stderr);
    assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/, entry);
    const failing = run(ci);
    assert.equal(failing.status, 1, `${entry}: ${failing.stdout}${failing.stderr}`);
    assert.match(failing.stdout, /^fail closing-note: closing-note block missing$/m);
  }
});

test("the eval scorer runs through a symlinked directory and a symlinked file", async () => {
  for (const entry of Object.values(await links("eval/score.ts"))) {
    const r = spawnSync(process.execPath, [entry], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^SYNTHETIC EXAMPLE/, entry);
  }
});

test("the cli, package, lockfile and MCP server all say 0.1.0", async () => {
  const json = async (rel: string) => JSON.parse(await readFile(join(PKG, rel), "utf8"));
  const lock = await json("package-lock.json");
  const client = new Client({ name: "test", version: "0" });
  const [c, s] = InMemoryTransport.createLinkedPair();
  const empty = await mkdtemp(join(tmpdir(), "cairn-empty-"));
  const server = createServer(async () => empty);
  await Promise.all([client.connect(c), server.connect(s)]);
  const cli = spawnSync(process.execPath, [join(PKG, "src/cli.ts"), "--version"], { encoding: "utf8" });
  assert.deepEqual(
    [
      cli.stdout.trim(),
      (await json("package.json")).version,
      lock.version,
      lock.packages[""].version,
      client.getServerVersion()?.version,
    ],
    Array.from({ length: 5 }, () => "0.1.0"),
  );
});
