import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { digestOf } from "../src/digest.ts";
import { serializeItem } from "../src/item.ts";
import { lintItem, lintStore } from "../src/lint.ts";
import { defaultExec, FileSource, GitSource, GithubSource, type Exec, type Source } from "../src/sources.ts";
import { loadStore } from "../src/store.ts";
import { git, ID1, initRepo, inDir, mkItem } from "./git-helpers.ts";

const nested = (dir: string, rel: string, id: string) =>
  mkdir(join(dir, rel, ".."), { recursive: true }).then(() => id);

test("loadStore skips only the root index.md; a nested index.md is an item and is linted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-idx-"));
  await writeFile(join(dir, "index.md"), "# not an item\n");
  await nested(dir, "sub/index.md", ID1);
  await writeFile(join(dir, "sub", "index.md"), serializeItem(mkItem(ID1, { sources: [] })));
  const { items, errors } = await loadStore(dir);
  assert.deepEqual(
    items.map((i) => i.file),
    ["sub/index.md"],
  );
  assert.deepEqual(errors, []);
  const findings = await lintStore(dir);
  assert.ok(findings.some((f) => f.file === "sub/index.md" && f.rule === "sources-required"));
  await mkdir(join(dir, "bad"));
  await writeFile(join(dir, "bad", "index.md"), "no front matter");
  assert.ok((await loadStore(dir)).errors.some((f) => f.file === "bad/index.md" && f.rule === "parse-error"));
});

async function trackedRepo() {
  const dir = await initRepo();
  await writeFile(join(dir, "tracked.txt"), "hello");
  await writeFile(join(dir, ".gitignore"), ".env\n");
  await writeFile(join(dir, ".env"), "SECRET=1");
  await writeFile(join(dir, "untracked.txt"), "nope");
  git(dir, "add", "tracked.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "add");
  return dir;
}

test("FileSource reads a tracked file", async () => {
  const dir = await trackedRepo();
  assert.deepEqual(await new FileSource(dir).fetch("file:./tracked.txt"), {
    text: "hello",
    digest: digestOf(Buffer.from("hello")),
  });
});

test("FileSource: an untracked or gitignored file is unreachable (.env probe)", async () => {
  const dir = await trackedRepo();
  const s = new FileSource(dir);
  assert.deepEqual(await s.fetch("file:./.env"), { unreachable: "not tracked" });
  assert.deepEqual(await s.fetch("file:./untracked.txt"), { unreachable: "not tracked" });
  assert.deepEqual(await s.fetch("file:./missing.txt"), { unreachable: "not tracked" });
});

test("FileSource: a directory, a tracked symlink and a plain non-repo directory are unreachable", async () => {
  const dir = await trackedRepo();
  await mkdir(join(dir, "d"));
  await writeFile(join(dir, "d", "x.txt"), "x");
  await symlink("tracked.txt", join(dir, "link.txt"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "more");
  const s = new FileSource(dir);
  for (const uri of ["file:./d", "file:./link.txt"]) assert.ok("unreachable" in (await s.fetch(uri)), uri);
  const lone = await mkdtemp(join(tmpdir(), "cairn-lone-"));
  await writeFile(join(lone, "a.txt"), "a");
  const loneResult = await new FileSource(lone).fetch("file:./a.txt");
  assert.match(
    "unreachable" in loneResult ? loneResult.unreachable : "",
    /^git ls-files exited 128: fatal: not a git repository/,
  );
});

test("FileSource: a tracked file over 2 MiB is unreachable (too large); at the cap it is read", async () => {
  const dir = await trackedRepo();
  await writeFile(join(dir, "big.bin"), Buffer.alloc(2 * 1024 * 1024 + 1));
  await writeFile(join(dir, "edge.bin"), Buffer.alloc(2 * 1024 * 1024));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "big");
  const s = new FileSource(dir);
  assert.deepEqual(await s.fetch("file:./big.bin"), { unreachable: "too large" });
  assert.ok("digest" in (await s.fetch("file:./edge.bin")));
});

test("FileSource asks git with an argument array; git's exit 1 is not tracked, other failures keep their cause", async () => {
  const calls: string[][] = [];
  const ok: Exec = async (f, args) => {
    calls.push([f, ...args]);
    return { code: 0, stdout: new Uint8Array() };
  };
  const dir = await trackedRepo();
  await new FileSource(dir, ok).fetch("file:./tracked.txt");
  assert.equal(calls[0]?.[0], "git");
  assert.deepEqual(calls[0]?.slice(-4), ["ls-files", "--error-unmatch", "--", "tracked.txt"]);
  assert.ok(calls[0]?.includes(dir));
  const failing: Exec = async () => ({ code: 1, stdout: new Uint8Array() });
  assert.deepEqual(await new FileSource(dir, failing).fetch("file:./tracked.txt"), { unreachable: "not tracked" });
  const timeout: Exec = async () => {
    throw new Error("timeout");
  };
  assert.deepEqual(await new FileSource(dir, timeout).fetch("file:./tracked.txt"), {
    unreachable: "could not ask git: timeout",
  });
  const broken: Exec = async () => ({
    code: 128,
    stdout: new Uint8Array(),
    stderr: Buffer.from("fatal: not a git repository\n"),
  });
  assert.deepEqual(await new FileSource(dir, broken).fetch("file:./tracked.txt"), {
    unreachable: "git ls-files exited 128: fatal: not a git repository",
  });
});

test("the default runner returns stderr, and git and gh sources keep its first line", async () => {
  const r = await defaultExec("git", ["--no-such-option"]);
  assert.notEqual(r.code, 0);
  assert.match(Buffer.from(r.stderr ?? []).toString("utf8"), /unknown option/);
  const fails =
    (code: number, err: string): Exec =>
    async () => ({ code, stdout: new Uint8Array(), stderr: Buffer.from(err) });
  assert.deepEqual(
    await new GitSource("/r", fails(128, "fatal: invalid object name 'v9'.\nx")).fetch("git://a.md@v9"),
    {
      unreachable: "git show exited 128: fatal: invalid object name 'v9'.",
    },
  );
  assert.deepEqual(
    await new GithubSource(fails(1, "HTTP 404: Not Found (https://api.github.com/x)\n")).fetch("github://o/r/issues/1"),
    {
      unreachable: "gh api exited 1: HTTP 404: Not Found (https://api.github.com/x)",
    },
  );
  assert.deepEqual(await new GitSource("/r", fails(128, "bad\u202eline")).fetch("git://a.md@v9"), {
    unreachable: "git show exited 128: bad?line",
  });
});

test("FileSource: a glob-like path is matched literally, never as a pathspec", async () => {
  const dir = await trackedRepo();
  const s = new FileSource(dir);
  assert.deepEqual(await s.fetch("file:./*.txt"), { unreachable: "not tracked" });
  assert.deepEqual(await s.fetch("file:./:(glob)tracked.txt"), { unreachable: "not tracked" });
});

test("lint: more than 20 sources on an item is an error (sources-cap); 20 is fine", () => {
  const src = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ uri: `https://example.com/${i}`, retrieved: "2026-01-01" }));
  const rules = (n: number) => lintItem(mkItem(ID1, { sources: src(n) }), "a.md").map((f) => f.rule);
  assert.ok(rules(21).includes("sources-cap"));
  assert.ok(!rules(20).includes("sources-cap"));
  assert.equal(
    lintItem(mkItem(ID1, { sources: src(21) }), "a.md").find((f) => f.rule === "sources-cap")?.severity,
    "error",
  );
});

test("check: at most 200 source fetches per run; extra items are unreachable with 'run cap'", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-cap-"));
  const k = join(dir, "knowledge");
  await mkdir(k);
  const D = digestOf(Buffer.from("x"));
  for (let i = 0; i < 205; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const item = mkItem(id, { sources: [{ uri: `file:./f${i}.txt`, retrieved: "2026-01-01", digest: D }] });
    await writeFile(join(k, `i${String(i).padStart(3, "0")}.md`), serializeItem(item));
  }
  let fetches = 0;
  const counting = (): Source[] => [
    {
      scheme: "file",
      fetch: async () => {
        fetches++;
        return { text: "x", digest: D };
      },
    },
  ];
  let out = "";
  const w = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  try {
    assert.equal(await inDir(dir, () => main(["check", k], { makeSources: counting })), 0);
  } finally {
    process.stdout.write = w;
  }
  assert.equal(fetches, 200);
  assert.match(out, /^i204\.md: unreachable .*run cap/m);
  assert.match(out, /^i199\.md: unchanged /m);
  assert.match(out, /200 unchanged, 5 unreachable|0 changed, 200 unchanged, 5 unreachable/);
});
