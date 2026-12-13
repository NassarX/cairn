#!/usr/bin/env node
import { relative } from "node:path";
import { resolveStore } from "./config.ts";
import { isEntryPoint } from "./entry-point.ts";
import { formatFinding, lintStore } from "./lint.ts";
import { findRepoRoot } from "./repo-root.ts";
import { assertSafeStoreDir } from "./safe-path.ts";

export const VERSION = "0.1.0";

const USAGE = "usage: cairn --version | cairn lint [dir]\n";

export async function main(argv: string[]): Promise<number> {
  try {
    return await run(argv);
  } catch (e) {
    process.stderr.write(`cairn: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

async function run(argv: string[]): Promise<number> {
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
  process.stderr.write(USAGE);
  return 2;
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
