import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

test("cli prints version", () => {
  const out = execFileSync("node", [join(import.meta.dirname, "../src/cli.ts"), "--version"], { encoding: "utf8" });
  assert.equal(out, "0.1.0\n");
});
