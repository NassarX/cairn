import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { commitItems, git, initRepo, mkItem } from "./git-helpers.ts";

const SCRIPT = fileURLToPath(new URL("../templates/qm/plugins/cairn/sync.sh", import.meta.url));
const MCP_TOKEN = "m".repeat(32);
const LIMIT = { timeout: 60_000 };
const real = (cmd: string): string => execFileSync("sh", ["-c", `command -v ${cmd}`], { encoding: "utf8" }).trim();

const STUB = `#!/bin/sh
printf '%s\\n' "$@" > "$STUB_OUT/argv"
env > "$STUB_OUT/env"
pwd > "$STUB_OUT/cwd.tmp"
mv "$STUB_OUT/cwd.tmp" "$STUB_OUT/cwd"
exec ${real("sleep")} 120
`;
const FAST_SYNC = { sleep: `#!/bin/sh\nexec ${real("sleep")} 1\n` };
const SHORT_STALL = {
  git: `#!/bin/sh\nn=$#\nfor a; do [ "$a" = http.lowSpeedTime=300 ] && a=http.lowSpeedTime=2; set -- "$@" "$a"; done\nshift $n\nexec ${real("git")} "$@"\n`,
};

async function repos(): Promise<{ work: string; bare: string }> {
  const work = await initRepo();
  await commitItems(work, { "knowledge/first.md": mkItem() });
  const bare = join(await mkdtemp(join(tmpdir(), "cairn-bare-")), "repo.git");
  git(work, "clone", "-q", "--bare", work, bare);
  return { work, bare };
}

async function push(work: string, bare: string, name: string): Promise<void> {
  await commitItems(work, { [`knowledge/${name}`]: mkItem() }, name);
  git(work, "push", "-q", bare, "main");
}

async function sandbox(
  env: Record<string, string>,
  shims: Record<string, string> = {},
): Promise<{ out: string; env: NodeJS.ProcessEnv }> {
  const home = await mkdtemp(join(tmpdir(), "cairn-sync-"));
  const bin = join(home, "bin");
  const out = join(home, "out");
  await mkdir(bin);
  await mkdir(out);
  for (const [name, text] of Object.entries({ cairn: STUB, ...shims })) {
    await writeFile(join(bin, name), text);
    await chmod(join(bin, name), 0o755);
  }
  return { out, env: { PATH: `${bin}:${process.env["PATH"]}`, HOME: home, TMPDIR: home, STUB_OUT: out, ...env } };
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined> | T | undefined): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await probe();
    if (value !== undefined) return value;
    await delay(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const read = (path: string): Promise<string | undefined> => readFile(path, "utf8").catch(() => undefined);

async function start(t: TestContext, extra: Record<string, string>, shims: Record<string, string> = {}) {
  const { out, env } = await sandbox(extra, shims);
  const child = spawn("sh", [SCRIPT], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const logs = { stdout: "", stderr: "" };
  child.stdout.on("data", (d) => (logs.stdout += d));
  child.stderr.on("data", (d) => (logs.stderr += d));
  t.after(() => {
    try {
      process.kill(-(child.pid as number), "SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  });
  const clone = await waitFor("the cairn stub to start", async () => {
    if (child.exitCode !== null) throw new Error(`sync.sh exited ${child.exitCode}: ${logs.stderr}`);
    return (await read(join(out, "cwd")))?.trim();
  });
  return { child, logs, clone, out };
}

const synced = (clone: string, name: string): Promise<string> =>
  waitFor(`${name} to be synced`, () => read(join(clone, "knowledge", name)));

test("sync.sh clones the repository and serves it over HTTP on port 8080", LIMIT, async (t) => {
  const { bare } = await repos();
  const run = await start(t, { CAIRN_KNOWLEDGE_REPO: `file://${bare}`, CAIRN_MCP_TOKEN: MCP_TOKEN });
  assert.equal(await read(join(run.out, "argv")), "mcp\n--http\n8080\n");
  assert.match((await read(join(run.clone, "knowledge", "first.md"))) ?? "", /The widget retries twice\./);
  assert.equal(git(run.clone, "rev-parse", "--is-shallow-repository"), "true");
});

test("sync.sh serves on PORT when it is set", LIMIT, async (t) => {
  const { bare } = await repos();
  const run = await start(t, { CAIRN_KNOWLEDGE_REPO: `file://${bare}`, CAIRN_MCP_TOKEN: MCP_TOKEN, PORT: "9123" });
  assert.equal(await read(join(run.out, "argv")), "mcp\n--http\n9123\n");
});

test("sync.sh picks up a commit pushed after the clone", LIMIT, async (t) => {
  const { work, bare } = await repos();
  const run = await start(t, { CAIRN_KNOWLEDGE_REPO: `file://${bare}`, CAIRN_MCP_TOKEN: MCP_TOKEN }, FAST_SYNC);
  await push(work, bare, "second.md");
  await synced(run.clone, "second.md");
});

test("sync.sh keeps serving the last files when a fetch fails", LIMIT, async (t) => {
  const { bare } = await repos();
  const run = await start(t, { CAIRN_KNOWLEDGE_REPO: `file://${bare}`, CAIRN_MCP_TOKEN: MCP_TOKEN }, FAST_SYNC);
  await rm(bare, { recursive: true });
  await waitFor("two failed fetches", () =>
    run.logs.stderr.split("cairn sync: fetch failed: exit status 128\n").length > 2 ? true : undefined,
  );
  assert.equal(run.child.exitCode, null);
  assert.equal(run.child.signalCode, null);
  assert.ok(await read(join(run.clone, "knowledge", "first.md")));
});

for (const [name, env] of [
  ["CAIRN_KNOWLEDGE_REPO", { CAIRN_MCP_TOKEN: MCP_TOKEN }],
  ["CAIRN_MCP_TOKEN", { CAIRN_KNOWLEDGE_REPO: "file:///nonexistent" }],
] as const) {
  test(`sync.sh exits non-zero naming ${name} when it is missing`, LIMIT, async () => {
    const box = await sandbox(env);
    const result = spawnSync("sh", [SCRIPT], { env: box.env, encoding: "utf8", timeout: 20_000 });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, `cairn sync: ${name} is not set\n`);
    assert.equal(await read(join(box.out, "argv")), undefined);
  });
}

test("sync.sh exits non-zero when the first clone fails", LIMIT, async () => {
  const box = await sandbox({ CAIRN_KNOWLEDGE_REPO: "file:///nonexistent", CAIRN_MCP_TOKEN: MCP_TOKEN });
  const result = spawnSync("sh", [SCRIPT], { env: box.env, encoding: "utf8", timeout: 20_000 });
  assert.notEqual(result.status, 0);
  assert.notEqual(result.status, null);
  assert.match(result.stderr, /^cairn sync: clone failed: exit status 128$/m);
  assert.equal(await read(join(box.out, "argv")), undefined);
});

function gitHttp(root: string, authorization: string | undefined) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    if (authorization !== undefined && req.headers.authorization !== authorization) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' }).end();
      return;
    }
    const url = new URL(req.url as string, "http://localhost");
    const backend = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: req.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
        REMOTE_USER: "git",
      },
    });
    const chunks: Buffer[] = [];
    backend.stdout.on("data", (d: Buffer) => chunks.push(d));
    backend.on("close", () => {
      const out = Buffer.concat(chunks);
      const end = out.indexOf("\r\n\r\n");
      let status = 200;
      for (const line of out.subarray(0, end).toString().split("\r\n")) {
        const colon = line.indexOf(": ");
        const [key, value] = [line.slice(0, colon), line.slice(colon + 2)];
        if (key === "Status") status = Number.parseInt(value, 10);
        else res.setHeader(key, value);
      }
      res.writeHead(status).end(out.subarray(end + 4));
    });
    req.pipe(backend.stdin);
  };
}

test("sync.sh authenticates with CAIRN_GIT_TOKEN and leaves it nowhere", LIMIT, async (t) => {
  const { work, bare } = await repos();
  const secret = "sekret-value";
  const expected = `Basic ${Buffer.from(`x-access-token:${secret}`).toString("base64")}`;
  const server = createServer(gitHttp(dirname(bare), expected));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const run = await start(
    t,
    {
      CAIRN_KNOWLEDGE_REPO: `http://127.0.0.1:${(server.address() as AddressInfo).port}/repo.git`,
      CAIRN_MCP_TOKEN: MCP_TOKEN,
      CAIRN_GIT_TOKEN: secret,
      GIT_TRACE: "1",
    },
    FAST_SYNC,
  );
  await push(work, bare, "second.md");
  await synced(run.clone, "second.md");
  assert.ok(run.logs.stderr.includes('"$CAIRN_GIT_TOKEN"'));
  for (const [where, text] of Object.entries({
    stdout: run.logs.stdout,
    stderr: run.logs.stderr,
    config: await readFile(join(run.clone, ".git", "config"), "utf8"),
    argv: await readFile(join(run.out, "argv"), "utf8"),
    "cairn env": await readFile(join(run.out, "env"), "utf8"),
  }))
    assert.ok(!text.includes(secret), where);
});

async function listen(t: TestContext, server: Server): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => sockets.add(socket));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  return (server.address() as AddressInfo).port;
}

async function exit(t: TestContext, extra: Record<string, string>, shims: Record<string, string> = {}) {
  const { out, env } = await sandbox(extra, shims);
  const child = spawn("sh", [SCRIPT], { env, detached: true, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  t.after(() => {
    try {
      process.kill(-(child.pid as number), "SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  });
  const status = await waitFor("sync.sh to exit", () => child.exitCode ?? undefined);
  return { status, stderr, argv: await read(join(out, "argv")) };
}

test("sync.sh does not follow a redirect, so the git token stays with the configured host", LIMIT, async (t) => {
  const received: (string | undefined)[] = [];
  const other = await listen(
    t,
    createServer((req, res) => {
      received.push(req.headers.authorization);
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' }).end();
    }),
  );
  const first = await listen(
    t,
    createServer((req, res) => {
      res.writeHead(302, { Location: `http://localhost:${other}${req.url}` }).end();
    }),
  );
  const result = await exit(t, {
    CAIRN_KNOWLEDGE_REPO: `http://127.0.0.1:${first}/repo.git`,
    CAIRN_MCP_TOKEN: MCP_TOKEN,
    CAIRN_GIT_TOKEN: "sekret-value",
  });
  assert.deepEqual(received, []);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /^cairn sync: clone failed: exit status 128$/m);
});

test("sync.sh gives up on a server that accepts and never replies", LIMIT, async (t) => {
  const port = await listen(
    t,
    createTcpServer(() => {}),
  );
  const result = await exit(
    t,
    { CAIRN_KNOWLEDGE_REPO: `http://127.0.0.1:${port}/repo.git`, CAIRN_MCP_TOKEN: MCP_TOKEN },
    SHORT_STALL,
  );
  assert.match(result.stderr, /Operation too slow/);
  assert.match(result.stderr, /^cairn sync: clone failed: exit status 128$/m);
  assert.equal(result.argv, undefined);
});

test("sync.sh does not cut off a slow clone that keeps moving for longer than the stall time", LIMIT, async (t) => {
  const { bare } = await repos();
  const backend = gitHttp(dirname(bare), undefined);
  const port = await listen(
    t,
    createServer((req, res) => {
      if (req.method !== "POST") return backend(req, res);
      const end = res.end.bind(res);
      res.end = ((body: Buffer) => {
        const step = Math.ceil(body.length / 20);
        let sent = 0;
        const timer = setInterval(() => {
          res.write(body.subarray(sent, (sent += step)));
          if (sent < body.length) return;
          clearInterval(timer);
          end();
        }, 200);
        return res;
      }) as typeof res.end;
      backend(req, res);
    }),
  );
  const began = Date.now();
  const run = await start(
    t,
    { CAIRN_KNOWLEDGE_REPO: `http://127.0.0.1:${port}/repo.git`, CAIRN_MCP_TOKEN: MCP_TOKEN },
    SHORT_STALL,
  );
  assert.ok(Date.now() - began > 6000);
  assert.ok(await read(join(run.clone, "knowledge", "first.md")));
});

test("sync.sh reports a fetch that hangs and syncs again afterwards", LIMIT, async (t) => {
  const { work, bare } = await repos();
  const backend = gitHttp(dirname(bare), undefined);
  let hang = false;
  const port = await listen(
    t,
    createServer((req, res) => {
      if (!hang) backend(req, res);
    }),
  );
  const run = await start(
    t,
    { CAIRN_KNOWLEDGE_REPO: `http://127.0.0.1:${port}/repo.git`, CAIRN_MCP_TOKEN: MCP_TOKEN },
    { ...FAST_SYNC, ...SHORT_STALL },
  );
  hang = true;
  await waitFor("the hung fetch to be reported", () =>
    run.logs.stderr.includes("cairn sync: fetch failed: exit status 128\n") ? true : undefined,
  );
  assert.match(run.logs.stderr, /Operation too slow/);
  hang = false;
  await push(work, bare, "second.md");
  await synced(run.clone, "second.md");
});

test("sync.sh reports the exit status of a failed reset", LIMIT, async (t) => {
  const { bare } = await repos();
  const git = `#!/bin/sh\ncase " $* " in *" reset "*) exit 7 ;; esac\nexec ${real("git")} "$@"\n`;
  const env = { CAIRN_KNOWLEDGE_REPO: `file://${bare}`, CAIRN_MCP_TOKEN: MCP_TOKEN };
  const run = await start(t, env, { ...FAST_SYNC, git });
  await waitFor("the failed reset to be reported", () =>
    run.logs.stderr.includes("cairn sync: reset failed: exit status 7\n") ? true : undefined,
  );
});

test("sync.sh logs neither the git token nor credentials in the URL when a clone fails", LIMIT, async (t) => {
  const port = await listen(
    t,
    createServer((req, res) => {
      res.writeHead(404).end();
    }),
  );
  const result = await exit(t, {
    CAIRN_KNOWLEDGE_REPO: `http://someone:url-secret@127.0.0.1:${port}/repo.git`,
    CAIRN_MCP_TOKEN: MCP_TOKEN,
    CAIRN_GIT_TOKEN: "sekret-value",
  });
  assert.match(result.stderr, /^cairn sync: clone failed: exit status 128$/m);
  for (const secret of ["url-secret", "sekret-value", MCP_TOKEN]) assert.ok(!result.stderr.includes(secret), secret);
});

test("sync.sh stops stalled transfers, keeps git in the foreground and scopes the token", LIMIT, async (t) => {
  const { work, bare } = await repos();
  const port = await listen(t, createServer(gitHttp(dirname(bare), undefined)));
  const git = `#!/bin/sh\nprintf '%s\\n' "$*" >> "$STUB_OUT/git"\nexec ${real("git")} "$@"\n`;
  const run = await start(
    t,
    { CAIRN_KNOWLEDGE_REPO: `http://127.0.0.1:${port}/repo.git`, CAIRN_MCP_TOKEN: MCP_TOKEN },
    { ...FAST_SYNC, git },
  );
  await push(work, bare, "second.md");
  await synced(run.clone, "second.md");
  const calls = await waitFor("clone, fetch and reset", async () => {
    const lines = (await read(join(run.out, "git")))?.trim().split("\n") ?? [];
    return ["clone", "fetch", "reset"].every((c) => lines.some((l) => l.includes(` ${c} -q`))) ? lines : undefined;
  });
  for (const call of calls) {
    assert.ok(call.includes("-c maintenance.autoDetach=false -c gc.autoDetach=false"), call);
    if (!/ (clone|fetch) -q/.test(call)) continue;
    assert.ok(call.includes("-c http.followRedirects=false"), call);
    assert.ok(call.includes("-c http.lowSpeedLimit=1 -c http.lowSpeedTime=300"), call);
    assert.ok(call.includes(`-c credential.http://127.0.0.1:${port}.helper=!f()`), call);
    assert.ok(!call.includes("-c credential.helper=!f()"), call);
  }
});

test("sync.sh clones into one fixed directory, replacing what an earlier run left", LIMIT, async (t) => {
  const { bare } = await repos();
  const tmp = await mkdtemp(join(tmpdir(), "cairn-fixed-"));
  await mkdir(join(tmp, "cairn-knowledge", "knowledge"), { recursive: true });
  await writeFile(join(tmp, "cairn-knowledge", "stale"), "x");
  const run = await start(t, {
    CAIRN_KNOWLEDGE_REPO: `file://${bare}`,
    CAIRN_MCP_TOKEN: MCP_TOKEN,
    TMPDIR: tmp,
  });
  assert.equal(run.clone, join(tmp, "cairn-knowledge"));
  assert.equal(await read(join(run.clone, "stale")), undefined);
  assert.ok(await read(join(run.clone, "knowledge", "first.md")));
});
