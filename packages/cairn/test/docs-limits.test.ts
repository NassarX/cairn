import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (rel: string): Promise<string> => readFile(new URL(rel, import.meta.url), "utf8");

test("LIMITS.md lists the output cap and timeout of every git and gh call, with the values the code uses", async () => {
  const src = await read("../src/sources.ts");
  assert.ok(src.includes("timeout: 15_000"));
  assert.ok(src.includes("maxBuffer: 8 * 1024 * 1024"));
  const limits = await read("../LIMITS.md");
  assert.match(limits, /^\| `git` and `gh` output +\| 8 MiB a call /m);
  assert.match(limits, /^\| `git` and `gh` run time +\| 15 s a call /m);
});
