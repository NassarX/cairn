import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { digestOf } from "./digest.ts";
import { assertSafeReadPath } from "./safe-path.ts";
import { parseFileUri, parseGithubUri, resolveRepoPath } from "./source-uri.ts";
import { CONTROLS, errorText, firstLine } from "./text.ts";

export type FetchResult = { text: string; digest: string } | { unreachable: string };

export interface Source {
  scheme: string;
  fetch(uri: string): Promise<FetchResult>;
}

export type ExecResult = { code: number; stdout: Uint8Array; stderr?: Uint8Array };
export type Exec = (file: string, args: string[]) => Promise<ExecResult>;

export const defaultExec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, encoding: "buffer" }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      const e = err as { code?: unknown; killed?: boolean; signal?: string | null };
      if (typeof e.code === "number") return resolve({ code: e.code, stdout, stderr });
      if (e.code === undefined && e.killed)
        return reject(new Error(`timed out (${e.signal ?? "killed"})`, { cause: err }));
      reject(err);
    });
  });

export const stderrOf = (r: ExecResult): string =>
  firstLine(Buffer.from(r.stderr ?? new Uint8Array()).toString("utf8"));

export const exitReason = (what: string, r: ExecResult): string => {
  const line = stderrOf(r);
  return line === "" ? `${what} exited ${r.code}` : `${what} exited ${r.code}: ${line}`;
};

const fail = (reason: string): { unreachable: string } => ({ unreachable: reason });
const bytesResult = (bytes: Uint8Array): FetchResult => ({
  text: Buffer.from(bytes).toString("utf8"),
  digest: digestOf(bytes),
});

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class FileSource implements Source {
  readonly scheme = "file";
  private readonly repoDir: string;
  private readonly exec: Exec;
  constructor(repoDir: string, exec: Exec = defaultExec) {
    this.repoDir = repoDir;
    this.exec = exec;
  }
  async fetch(uri: string): Promise<FetchResult> {
    try {
      const rel = parseFileUri(uri);
      if (rel === null) return fail("invalid file URI");
      if (rel.split("/").some((seg) => seg.toLowerCase() === ".git")) return fail("refused: .git");
      const abs = resolveRepoPath(this.repoDir, uri);
      await assertSafeReadPath(this.repoDir, rel);
      let tracked: ExecResult;
      try {
        tracked = await this.exec("git", [
          "-C",
          this.repoDir,
          "--literal-pathspecs",
          "ls-files",
          "--error-unmatch",
          "--",
          rel,
        ]);
      } catch (e) {
        return fail(`could not ask git: ${errorText(e)}`);
      }
      if (tracked.code === 1) return fail("not tracked");
      if (tracked.code !== 0) return fail(exitReason("git ls-files", tracked));
      const st = await lstat(abs);
      if (!st.isFile()) return fail("not a regular file");
      if (st.size > MAX_FILE_BYTES) return fail("too large");
      return bytesResult(await readFile(abs));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return fail(code === "ENOENT" ? "file not found" : errorText(e));
    }
  }
}

const REV = /^[A-Za-z0-9._/-]{1,100}$/;

export class GitSource implements Source {
  readonly scheme = "git";
  private readonly repoDir: string;
  private readonly exec: Exec;
  constructor(repoDir: string, exec: Exec = defaultExec) {
    this.repoDir = repoDir;
    this.exec = exec;
  }
  async fetch(uri: string): Promise<FetchResult> {
    if (!uri.startsWith("git://")) return fail("invalid git URI");
    const rest = uri.slice("git://".length);
    const at = rest.lastIndexOf("@");
    if (at < 1) return fail("invalid git URI: expected git://<path>@<rev>");
    const path = rest.slice(0, at);
    const rev = rest.slice(at + 1);
    if (!REV.test(rev) || rev.startsWith("-") || rev.includes("..")) return fail("invalid git rev");
    if (parseFileUri(`file:./${path}`) === null || path.startsWith("-") || path.includes(":") || CONTROLS.test(path))
      return fail("invalid git path");
    try {
      const r = await this.exec("git", ["-C", this.repoDir, "show", `${rev}:${path}`]);
      return r.code === 0 ? bytesResult(r.stdout) : fail(exitReason("git show", r));
    } catch (e) {
      return fail(errorText(e));
    }
  }
}

export class GithubSource implements Source {
  readonly scheme = "github";
  private readonly exec: Exec;
  constructor(exec: Exec = defaultExec) {
    this.exec = exec;
  }
  async fetch(uri: string): Promise<FetchResult> {
    const p = parseGithubUri(uri);
    if (p === null) return fail("invalid github URI: expected github://owner/repo/issues/N");
    const { owner, repo, n: num } = p;
    try {
      const r = await this.exec("gh", ["api", `repos/${owner}/${repo}/issues/${num}`]);
      if (r.code !== 0) return fail(exitReason("gh api", r));
      let data: unknown;
      try {
        data = JSON.parse(Buffer.from(r.stdout).toString("utf8"));
      } catch {
        return fail("unexpected gh response");
      }
      if (data === null || typeof data !== "object" || Array.isArray(data)) return fail("unexpected gh response");
      const d = data as Record<string, unknown>;
      const text = `${String(d["title"] ?? "")}\n${String(d["body"] ?? "")}`;
      return { text, digest: digestOf(Buffer.from(text, "utf8")) };
    } catch (e) {
      return fail(errorText(e));
    }
  }
}

export const defaultSources = (repoDir: string): Source[] => [
  new FileSource(repoDir),
  new GitSource(repoDir),
  new GithubSource(),
];

export const schemeOf = (uri: string): string => (uri.includes(":") ? uri.slice(0, uri.indexOf(":")) : "");

export const sourceFor = (uri: string, sources: Source[]): Source | undefined =>
  sources.find((s) => uri.startsWith(`${s.scheme}:`));
