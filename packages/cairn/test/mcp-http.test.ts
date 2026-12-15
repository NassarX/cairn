import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { request, type Server } from "node:http";
import { connect as dial, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serializeItem } from "../src/item.ts";
import { serveHttp } from "../src/mcp/http.ts";
import { ID1, mkItem } from "./git-helpers.ts";

const TOKEN = "t0ken-0123456789abcdef0123456789";
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

let dir: string;
let http: Server;
let port: number;
let reads = 0;
let gate: Promise<unknown> = Promise.resolve();

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "cairn-http-"));
  await writeFile(join(dir, "a.md"), serializeItem(mkItem(ID1, { status: "active", claim: "Invoices retry twice." })));
  const store = async (): Promise<string> => {
    reads++;
    await gate;
    return dir;
  };
  http = await serveHttp(store, { port: 0, token: TOKEN });
  port = (http.address() as AddressInfo).port;
});

after(() => {
  http.closeAllConnections();
  http.close();
});

async function connect(at: number, authorization?: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  const headers: Record<string, string> = authorization === undefined ? {} : { Authorization: authorization };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${at}/mcp`), { requestInit: { headers } }),
  );
  return client;
}

async function search(client: Client): Promise<string> {
  const r = await client.callTool({ name: "search_items", arguments: { query: "invoices" } });
  assert.ok(!r.isError);
  return (r.content as { text: string }[]).map((c) => c.text).join("\n");
}

type Reply = { status: number; body: string };

async function stderrOf(run: () => Promise<unknown>): Promise<string> {
  const write = process.stderr.write;
  let text = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    text += String(chunk);
    return true;
  }) as typeof write;
  try {
    await run();
  } finally {
    process.stderr.write = write;
  }
  return text;
}

function send(method: string, path: string, headers: Record<string, string>, chunks: string[] = []): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    for (const c of chunks) req.write(c);
    req.end();
  });
}

const authed = {
  Authorization: `Bearer ${TOKEN}`,
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

test("the right token lists the two tools and finds the seeded item", async () => {
  const client = await connect(port, `Bearer ${TOKEN}`);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["get_item", "search_items"]);
  assert.match(await search(client), /Invoices retry twice\./);
  await client.close();
});

test("a missing or wrong token is refused with 401 and no token in the body", async () => {
  const bad = [undefined, "Bearer wrong", `Bearer ${TOKEN.slice(0, -1)}`, TOKEN];
  for (const authorization of bad) {
    await assert.rejects(connect(port, authorization), (e: Error & { code?: number }) => {
      assert.equal(e.code, 401, String(authorization));
      assert.ok(!e.message.includes(TOKEN.slice(0, -1)));
      assert.ok(!e.message.includes("wrong"));
      return true;
    });
    const headers: Record<string, string> = authorization === undefined ? {} : { Authorization: authorization };
    const r = await send("POST", "/mcp", headers, ["{}"]);
    assert.equal(r.status, 401, String(authorization));
    assert.ok(!r.body.includes(TOKEN.slice(0, -1)));
    assert.ok(!r.body.includes("wrong"));
  }
});

test("auth is checked before the body is read", async () => {
  const r = await send("POST", "/mcp", {}, ["x".repeat(65537)]);
  assert.equal(r.status, 401);
});

test("a batch of 100 calls with the longest queries is served", async () => {
  const query = "é".repeat(500);
  const batch = JSON.stringify(
    Array.from({ length: 100 }, (_, id) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "search_items", arguments: { query } },
    })),
  );
  assert.ok(Buffer.byteLength(batch) > 64 * 1024);
  const r = await send("POST", "/mcp", authed, [batch]);
  assert.equal(r.status, 200, r.body.slice(0, 200));
  const answers = JSON.parse(r.body) as { result?: { isError?: boolean } }[];
  assert.equal(answers.length, 100);
  assert.ok(answers.every((x) => x.result && !x.result.isError));
});

test("a body that is not JSON gets 400 and the cause on stderr, without the token", async () => {
  let r: Reply = { status: 0, body: "" };
  const logged = await stderrOf(async () => (r = await send("POST", "/mcp", authed, ["{nope"])));
  assert.equal(r.status, 400);
  assert.equal(JSON.parse(r.body).error.code, -32700);
  assert.match(logged, /^cairn mcp: .*Parse error/m);
  assert.ok(!logged.includes(TOKEN));
});

test("only POST /mcp is served", async () => {
  assert.equal((await send("GET", "/mcp", authed)).status, 405);
  assert.equal((await send("DELETE", "/mcp", authed)).status, 405);
  assert.equal((await send("POST", "/other", authed, ["{}"])).status, 404);
});

function raw(sent: string, within: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let received = "";
    const socket = dial(port, "127.0.0.1", () => socket.write(sent));
    const timer = setTimeout(() => {
      reject(new Error(`socket still open after ${within} ms: ${received.split("\r\n")[0]}`));
      socket.destroy();
    }, within);
    socket.setEncoding("utf8");
    socket.on("data", (d: string) => (received += d));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(received);
    });
  });
}

const head = (line: string, headers: Record<string, string>): string =>
  [`${line} HTTP/1.1`, "Host: x", ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "", ""].join("\r\n");

test("a refused request with an unfinished body has its socket closed", async () => {
  const length = { "Content-Length": "100000000" };
  const auth = { ...authed, ...length };
  const cases: [string, string][] = [
    ["401", `${head("POST /mcp", length)}x`],
    ["404", `${head("POST /other", auth)}x`],
    ["405", `${head("PUT /mcp", auth)}x`],
    ["413", `${head("POST /mcp", { ...authed, "Content-Length": "4194305" })}x`],
  ];
  for (const [status, sent] of cases) {
    const reply = await raw(sent, 3000);
    assert.match(reply, new RegExp(`^HTTP/1.1 ${status} `), status);
  }
});

test("a request that never finishes its headers is dropped, and the drop is logged", { timeout: 20_000 }, async () => {
  const logged = await stderrOf(() => raw(`POST /mcp HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKEN}\r\n`, 8000));
  assert.match(logged, /^cairn mcp: dropped a connection: /m);
  assert.ok(!logged.includes(TOKEN));
});

test("a request Node cannot accept gets the status Node would send, and is logged", { timeout: 30_000 }, async () => {
  const chunked = head("POST /mcp", { ...authed, "Transfer-Encoding": "chunked" });
  const cases: [string, string, string][] = [
    ["bad method", "FOO /mcp HTTP/1.1\r\n\r\n", "400 Bad Request"],
    ["large header", head("POST /mcp", { "X-Big": "a".repeat(20_000) }), "431 Request Header Fields Too Large"],
    ["large chunk extension", `${chunked}1;${"a".repeat(20_000)}`, "413 Payload Too Large"],
    ["unfinished headers", "POST /mcp HTTP/1.1\r\nHost: x\r\n", "408 Request Timeout"],
    ["unfinished body", head("POST /mcp", { ...authed, "Content-Length": "5" }), "408 Request Timeout"],
  ];
  const logged = await stderrOf(async () => {
    const replies = await Promise.all(cases.map(([, sent]) => raw(sent, 14_000)));
    cases.forEach(([name, , status], i) =>
      assert.equal(replies[i], `HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`, name),
    );
  });
  assert.equal(logged.match(/^cairn mcp: dropped a connection: /gm)?.length, cases.length);
  assert.ok(!logged.includes(TOKEN));
});

test("receive time is capped", () => {
  assert.equal(http.headersTimeout, 5000);
  assert.equal(http.requestTimeout, 10_000);
});

test("ten concurrent searches from two clients share one store read, and the next search reads again", async () => {
  const clients = [await connect(port, `Bearer ${TOKEN}`), await connect(port, `Bearer ${TOKEN}`)];
  reads = 0;
  gate = delay(300);
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => search(clients[i % 2] as Client)));
  assert.equal(results.length, 10);
  for (const r of results) assert.match(r, /Invoices retry twice\./);
  assert.equal(reads, 1);
  gate = Promise.resolve();
  await search(clients[0] as Client);
  assert.equal(reads, 2);
  await Promise.all(clients.map((c) => c.close()));
});

test("a store read failure is logged with its cause, and the caller gets a plain error", async () => {
  const failing = await serveHttp(
    async () => {
      throw new Error("disk is gone");
    },
    { port: 0, token: TOKEN },
  );
  try {
    const client = await connect((failing.address() as AddressInfo).port, `Bearer ${TOKEN}`);
    let r: unknown;
    const logged = await stderrOf(
      async () => (r = await client.callTool({ name: "search_items", arguments: { query: "x" } })),
    );
    assert.deepEqual((r as { content: unknown }).content, [{ type: "text", text: "error: cannot read the store" }]);
    assert.match(logged, /^cairn mcp: cannot read the store: disk is gone$/m);
    await client.close();
  } finally {
    failing.closeAllConnections();
    failing.close();
  }
});

test("serveHttp rejects a token shorter than 32 characters", async () => {
  await assert.rejects(
    serveHttp(async () => dir, { port: 0, token: "a".repeat(31) }),
    (e: Error) => e.message.includes("32 characters") && !e.message.includes("aaaa"),
  );
});

const spaced = [`${TOKEN}\n`, ` ${TOKEN}`, `${TOKEN.slice(0, 16)} ${TOKEN.slice(16)}`, `${TOKEN}\t`];

test("serveHttp rejects a token that contains whitespace", async () => {
  for (const token of spaced) {
    await assert.rejects(
      async () => {
        const open = await serveHttp(async () => dir, { port: 0, token });
        open.close();
      },
      (e: Error) => /CAIRN_MCP_TOKEN.*whitespace/.test(e.message) && !e.message.includes(TOKEN.slice(0, 16)),
      JSON.stringify(token),
    );
  }
});

test("serveHttp rejects a port that is in use", async () => {
  await assert.rejects(
    serveHttp(async () => dir, { port, token: TOKEN }),
    { code: "EADDRINUSE" },
  );
});

function cli(args: string[], token?: string, cwd = dir) {
  const env = { ...process.env };
  delete env["CAIRN_MCP_TOKEN"];
  if (token !== undefined) env["CAIRN_MCP_TOKEN"] = token;
  return spawn(process.execPath, [CLI, ...args], {
    cwd,
    env,
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
}

function exit(args: string[], token?: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = cli(args, token);
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

test("cairn mcp --http without CAIRN_MCP_TOKEN exits 1 and names the variable", { timeout: 20_000 }, async () => {
  const r = await exit(["mcp", "--http", "0"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /CAIRN_MCP_TOKEN/);
});

test("cairn mcp --http with a token holding a newline exits 1", { timeout: 20_000 }, async () => {
  const r = await exit(["mcp", "--http", "0"], `${TOKEN}\n`);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /CAIRN_MCP_TOKEN/);
  assert.ok(!r.stderr.includes(TOKEN));
});

test("cairn mcp --http with a bad port exits 2", { timeout: 60_000 }, async () => {
  for (const args of [["abc"], ["70000"], [], ["-1"]]) {
    const r = await exit(["mcp", "--http", ...args], TOKEN);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.stderr, /^usage: /);
  }
});

function firstLine(child: ReturnType<typeof cli>): Promise<string> {
  return new Promise((resolve, reject) => {
    createInterface({ input: child.stderr }).once("line", resolve);
    child.once("close", () => reject(new Error("exited before serving")));
  });
}

const SERVING = /^cairn mcp: serving (.+) on port (\d+) \(read-only\)$/;

test("cairn mcp --http serves the given store and says where on one stderr line", { timeout: 30_000 }, async () => {
  const child = cli(["mcp", "--http", "0", "--store", "."], TOKEN);
  try {
    const line = await firstLine(child);
    const m = SERVING.exec(line);
    assert.ok(m, line);
    assert.ok(!line.includes(TOKEN));
    const client = await connect(Number(m[2]), `Bearer ${TOKEN}`);
    assert.match(await search(client), /Invoices retry twice\./);
    await client.close();
  } finally {
    child.kill("SIGKILL");
  }
});

test("cairn mcp warns on stderr when the store it resolves is missing", { timeout: 30_000 }, async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-nostore-"));
  await writeFile(join(repo, "cairn.config.json"), '{"store":"kb"}');
  const child = cli(["mcp", "--http", "0"], TOKEN, repo);
  try {
    assert.equal(await firstLine(child), `cairn mcp: warning: no knowledge store at ${join(repo, "kb")}`);
  } finally {
    child.kill("SIGKILL");
  }
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`cairn mcp --http exits 0 on ${signal}, with a connection still open`, { timeout: 30_000 }, async () => {
    const child = cli(["mcp", "--http", "0", "--store", "."], TOKEN);
    try {
      const m = SERVING.exec(await firstLine(child));
      assert.ok(m);
      const socket = dial(Number(m[2]), "127.0.0.1");
      socket.on("error", () => undefined);
      await new Promise((resolve) => socket.once("connect", resolve));
      socket.write("POST /mcp HTTP/1.1\r\n");
      const exited = new Promise((resolve) => child.once("exit", (code, killed) => resolve({ code, killed })));
      const sent = Date.now();
      child.kill(signal);
      assert.deepEqual(await exited, { code: 0, killed: null });
      assert.ok(Date.now() - sent < 3000);
      socket.destroy();
    } finally {
      child.kill("SIGKILL");
    }
  });
}
