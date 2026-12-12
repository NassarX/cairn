import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
