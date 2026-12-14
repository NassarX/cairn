#!/usr/bin/env node
import { readFile, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ciCommand } from "./ci-run.ts";
import { applySourceChanged, runSourceChanged } from "./checks/source-changed.ts";
import { resolveStore } from "./config.ts";
import { isEntryPoint } from "./entry-point.ts";
import { assembleDraftContext, proposeItems, type DraftItem } from "./draft.ts";
import { init } from "./init.ts";
import { serializeItem } from "./item.ts";
import { findRepoRoot } from "./repo-root.ts";
import { displayText, formatFinding, lintStore } from "./lint.ts";
import { assertSafeStoreDir, assertSafeWritePath } from "./safe-path.ts";
import { defaultExec, defaultSources, type Exec, type Source } from "./sources.ts";
import { serveHttp } from "./mcp/http.ts";
import { serveStdio } from "./mcp/server.ts";
import { loadStore } from "./store.ts";

export const RUN_CAP = 200;

export const VERSION = "0.1.0";

const USAGE =
  "usage: cairn --version | cairn lint [dir] | cairn init [--import] [dir] | cairn check [dir] [--fail-on-stale] [--write] [--repo dir] | cairn draft-context --pr <github://owner/repo/pull/N> | cairn propose [--store dir] --drafted-by <agent|uri> [file|-] | cairn mcp [--http port] [--store dir] | cairn ci --pr <N> --repo <owner/repo> --store <dir> --base <sha> --drafter <login> --pr-body-file <f> --changed-files <f> --reviews-file <f> [--repo-dir dir]\n";

export type Deps = { makeSources?: (repoDir: string) => Source[]; exec?: Exec; readStdin?: () => Promise<string> };

export async function main(argv: string[], deps?: Deps): Promise<number> {
  try {
    return await run(argv, deps ?? {});
  } catch (e) {
    process.stderr.write(`cairn: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

async function run(argv: string[], deps: Deps): Promise<number> {
  if (argv.length === 1 && argv[0] === "--version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (argv[0] === "lint" && argv.length <= 2) {
    const cwd = process.cwd();
    const dir =
      argv[1] !== undefined
        ? await assertSafeStoreDir(argv[1])
        : relative(cwd, await resolveStore(await findRepoRoot(cwd, cwd))) || ".";
    const findings = await lintStore(dir);
    const errors = findings.filter((f) => f.severity === "error").length;
    const lines = findings.map(formatFinding);
    process.stdout.write(`${lines.join("")}${errors} error(s), ${findings.length - errors} warning(s)\n`);
    return errors > 0 ? 1 : 0;
  }
  if (argv[0] === "init") {
    const rest = argv.slice(1);
    const importExisting = rest.includes("--import");
    const args = rest.filter((a) => a !== "--import");
    if (args.length > 1 || args.some((a) => a.startsWith("-"))) {
      process.stderr.write(USAGE);
      return 2;
    }
    const target = await assertSafeStoreDir(args[0] ?? ".");
    const { created, skipped } = await init(target, { importExisting });
    const lines = [...created.map((p) => `created ${p}\n`), ...skipped.map((s) => `skipped ${s.file}: ${s.reason}\n`)];
    process.stdout.write(lines.join(""));
    return 0;
  }
  if (argv[0] === "check") return check(argv.slice(1), deps);
  if (argv[0] === "draft-context") return draftContext(argv.slice(1), deps);
  if (argv[0] === "ci") return ciCommand(argv.slice(1), USAGE, deps.exec);
  if (argv[0] === "propose") return propose(argv.slice(1), deps);
  if (argv[0] === "mcp") return mcp(argv.slice(1));
  process.stderr.write(USAGE);
  return 2;
}

async function mcp(rest: string[]): Promise<number> {
  let values: { store?: string; http?: string };
  try {
    ({ values } = parseArgs({ args: rest, options: { store: { type: "string" }, http: { type: "string" } } }));
  } catch {
    process.stderr.write(USAGE);
    return 2;
  }
  const port = values.http === undefined ? undefined : Number(values.http);
  if (port !== undefined && !(String(port) === values.http && Number.isInteger(port) && port >= 0 && port <= 65535)) {
    process.stderr.write(USAGE);
    return 2;
  }
  const given = values.store;
  const root = await findRepoRoot(process.cwd(), process.cwd());
  const store = given === undefined ? () => resolveStore(root) : () => assertSafeStoreDir(given);
  const dir = await store();
  if ((await stat(dir).catch(() => null)) === null)
    process.stderr.write(`cairn mcp: warning: no knowledge store at ${dir}\n`);
  if (port === undefined) {
    process.stderr.write(`cairn mcp: serving ${dir} (read-only)\n`);
    await serveStdio(store);
    return 0;
  }
  const token = process.env["CAIRN_MCP_TOKEN"];
  if (!token) throw new Error("CAIRN_MCP_TOKEN must be set to use --http");
  const http = await serveHttp(store, { port, token });
  const closed = new Promise((done) => http.once("close", done));
  const stop = (): void => {
    http.close();
    http.closeAllConnections();
  };
  process.once("SIGTERM", stop).once("SIGINT", stop);
  process.stderr.write(`cairn mcp: serving ${dir} on port ${(http.address() as AddressInfo).port} (read-only)\n`);
  await closed;
  process.off("SIGTERM", stop).off("SIGINT", stop);
  return 0;
}

async function draftContext(rest: string[], deps: Deps): Promise<number> {
  if (rest.length !== 2 || rest[0] !== "--pr" || (rest[1] as string).startsWith("-")) {
    process.stderr.write(USAGE);
    return 2;
  }
  const ctx = await assembleDraftContext({ pr: rest[1] as string, exec: deps.exec ?? defaultExec });
  process.stdout.write(`${JSON.stringify(ctx, null, 2)}\n`);
  return 0;
}

const MAX_INPUT = 1024 * 1024;

async function readInput(path: string): Promise<string> {
  if ((await stat(path)).size > MAX_INPUT) throw new Error("input too large (max 1 MiB)");
  return readFile(path, "utf8");
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of process.stdin) {
    size += (c as Buffer).length;
    if (size > MAX_INPUT) throw new Error("input too large (max 1 MiB)");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function propose(rest: string[], deps: Deps): Promise<number> {
  let store: string | undefined;
  let by: string | undefined;
  const args: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--store" || a === "--drafted-by") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("-")) {
        process.stderr.write(USAGE);
        return 2;
      }
      if (a === "--store") store = v;
      else by = v;
    } else if (a === "-" || !a.startsWith("-")) args.push(a);
    else {
      process.stderr.write(USAGE);
      return 2;
    }
  }
  if (by === undefined || args.length > 1) {
    process.stderr.write(USAGE);
    return 2;
  }
  const guarded = store !== undefined ? await assertSafeStoreDir(store) : undefined;
  const text =
    args[0] === undefined || args[0] === "-" ? await (deps.readStdin ?? readAllStdin)() : await readInput(args[0]);
  if (Buffer.byteLength(text) > MAX_INPUT) throw new Error("input too large (max 1 MiB)");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("drafts are not valid JSON");
  }
  if (!Array.isArray(parsed)) throw new Error("drafts must be a JSON array");
  const root = await findRepoRoot(process.cwd(), process.cwd());
  const configured = await resolveStore(root);
  const dir = guarded ?? configured;
  if (resolve(dir) !== resolve(configured)) {
    throw new Error(`--store must be the configured store (${configured}); got ${dir}`);
  }
  const { written, rejected, undigested } = await proposeItems(dir, parsed as DraftItem[], by, {
    repoDir: root,
    sources: (deps.makeSources ?? defaultSources)(root),
  });
  process.stdout.write(
    [
      ...written.map((p) => `${p}\n`),
      ...undigested.map((u) => `no digest for ${u.file} sources[${u.source}]: ${displayText(u.reason)}\n`),
      ...rejected.map((r) => `rejected ${r.index}: ${r.reason}\n`),
    ].join(""),
  );
  return rejected.length > 0 ? 1 : 0;
}

async function check(rest: string[], deps: Deps): Promise<number> {
  const failOnStale = rest.includes("--fail-on-stale");
  const write = rest.includes("--write");
  let repoFlag: string | undefined;
  const args: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--repo") {
      repoFlag = rest[++i];
      if (repoFlag === undefined || repoFlag.startsWith("-")) {
        process.stderr.write(USAGE);
        return 2;
      }
    } else if (a !== "--fail-on-stale" && a !== "--write") args.push(a);
  }
  if (args.length > 1 || args.some((a) => a.startsWith("-"))) {
    process.stderr.write(USAGE);
    return 2;
  }
  const cwd = process.cwd();
  const dir =
    args[0] !== undefined
      ? await assertSafeStoreDir(args[0])
      : relative(cwd, await resolveStore(await findRepoRoot(cwd, cwd))) || ".";
  let repoDir: string;
  if (repoFlag !== undefined) {
    if (!(await stat(repoFlag).catch(() => null))?.isDirectory()) {
      process.stderr.write(`cairn: --repo is not a directory: ${repoFlag}\n`);
      return 2;
    }
    repoDir = resolve(repoFlag);
  } else repoDir = await findRepoRoot(process.cwd(), process.cwd());
  const sources = (deps.makeSources ?? defaultSources)(repoDir);
  const { items, errors } = await loadStore(dir);
  const out = errors.map(formatFinding);
  const counts = { changed: 0, unchanged: 0, unreachable: 0 };
  let fetched = 0;
  for (const { file, item } of items) {
    const over = fetched + item.sources.length > RUN_CAP;
    if (!over) fetched += item.sources.length;
    const result = over
      ? { verdict: "unreachable" as const, evidence: "run cap" }
      : await runSourceChanged(item, sources);
    counts[result.verdict]++;
    out.push(`${displayText(file)}: ${result.verdict} ${displayText(result.evidence)}\n`);
    if (write && result.verdict === "changed") {
      await assertSafeWritePath(dir, file);
      await writeFile(join(dir, file), serializeItem(applySourceChanged(item, result, () => new Date())));
    }
  }
  const loadErrors = errors.filter((f) => f.severity === "error").length;
  out.push(`${counts.changed} changed, ${counts.unchanged} unchanged, ${counts.unreachable} unreachable\n`);
  if (loadErrors > 0) out.push(`${loadErrors} item file(s) could not be loaded\n`);
  process.stdout.write(out.join(""));
  return failOnStale && (counts.changed > 0 || loadErrors > 0) ? 1 : 0;
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
