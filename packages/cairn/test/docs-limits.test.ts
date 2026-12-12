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

test("LIMITS.md lists the MCP SDK's stdio input cap and the MCP server's caps with the values the code uses", async () => {
  const sdk = await read("../node_modules/@modelcontextprotocol/sdk/dist/esm/shared/stdio.js");
  assert.ok(sdk.includes("STDIO_DEFAULT_MAX_BUFFER_SIZE = 10 * 1024 * 1024"));
  const server = await read("../src/mcp/server.ts");
  for (const c of [
    "MAX_RESPONSE = 50 * 1024",
    "SUMMARY_RESERVE = 1024",
    "MAX_QUERY = 500",
    "DEFAULT_LIMIT = 5",
    "MAX_LIMIT = 20",
    "MAX_ID = 200",
    "MAX_CHECKS = 8 * 1024",
  ])
    assert.ok(server.includes(c), c);
  const limits = await read("../LIMITS.md");
  assert.match(limits, /^\| MCP stdio input +\| 10 MiB of unread input, so one message must be smaller /m);
  assert.match(limits, /^\| MCP response +\| 50 KiB, 1 KiB of it kept for the summary /m);
  assert.match(limits, /^\| MCP `checks` per item +\| 8 KiB /m);
  assert.match(limits, /^\| MCP `search_items` +\| query 500 characters; `limit` 1 to 20, default 5 /m);
  assert.match(limits, /^\| MCP `get_item` id +\| 200 characters /m);
});
