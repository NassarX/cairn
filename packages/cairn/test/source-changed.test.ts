import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { applySourceChanged, runSourceChanged } from "../src/checks/source-changed.ts";
import { digestOf } from "../src/digest.ts";
import type { Item } from "../src/item.ts";
import { parseItem, serializeItem } from "../src/item.ts";
import { findRepoRoot } from "../src/repo-root.ts";
import { git, inDir } from "./git-helpers.ts";
import { FileSource, GitSource, GithubSource, defaultExec, type Exec, type Source } from "../src/sources.ts";

const D1 = digestOf(Buffer.from("one"));
const D2 = digestOf(Buffer.from("two"));

const mkItem = (over: Partial<Item> = {}): Item => ({
  schema: 1,
  id: "11111111-1111-4111-8111-111111111111",
  kind: "fact",
  claim: "The widget retries twice.",
  grade: "confirmed",
  status: "active",
  sources: [{ uri: "file:./a.txt", retrieved: "2026-01-01", digest: D1 }],
  body: "Body text.\n",
  extra: { note: "keep" },
  ...over,
});

const fake = (scheme: string, result: Awaited<ReturnType<Source["fetch"]>>): Source => ({
  scheme,
  fetch: async () => result,
});
const NOW = () => new Date("2026-12-12T10:00:00Z");

test("unchanged when digest matches", async () => {
  const r = await runSourceChanged(mkItem(), [fake("file", { text: "one", digest: D1 })]);
  assert.equal(r.verdict, "unchanged");
});

test("changed sets status stale and records old and new digest", async () => {
  const item = mkItem();
  const r = await runSourceChanged(item, [fake("file", { text: "two", digest: D2 })]);
  assert.equal(r.verdict, "changed");
  assert.ok(r.evidence.includes(D1) && r.evidence.includes(D2) && r.evidence.includes("file:./a.txt"));
  assert.ok(!r.evidence.includes("\n"));
  const out = applySourceChanged(item, r, NOW);
  assert.equal(out.status, "stale");
  assert.deepEqual(out.checks?.["source-changed"], { verdict: "changed", evidence: r.evidence, checked: "2026-12-12" });
});

test("unreachable source gives verdict unreachable and leaves status alone", async () => {
  const item = mkItem();
  const r = await runSourceChanged(item, [fake("file", { unreachable: "gone" })]);
  assert.equal(r.verdict, "unreachable");
  assert.equal(applySourceChanged(item, r, NOW).status, "active");
});

test("check never changes grade or claim", async () => {
  const item = mkItem();
  const out = applySourceChanged(item, { verdict: "changed", evidence: "x" }, NOW);
  const { status: _s, checks: _c, ...rest } = out;
  const { status: _s2, checks: _c2, ...orig } = item;
  assert.deepEqual(rest, orig);
});

test("applySourceChanged keeps superseded, keeps checks keys and extra, does not mutate", () => {
  const item = mkItem({ status: "superseded", checks: { other: { a: 1 } } });
  const copy = structuredClone(item);
  const out = applySourceChanged(item, { verdict: "changed", evidence: "e" }, NOW);
  assert.equal(out.status, "superseded");
  assert.deepEqual((out.checks as Record<string, unknown>)["other"], { a: 1 });
  assert.deepEqual(out.extra, { note: "keep" });
  assert.deepEqual(item, copy);
  const open = applySourceChanged(mkItem({ status: "open" }), { verdict: "changed", evidence: "e" }, NOW);
  assert.equal(open.status, "stale");
  const un = applySourceChanged(mkItem(), { verdict: "unchanged", evidence: "e" }, NOW);
  assert.equal(un.status, "active");
});

test("runSourceChanged: mixed changed and unreachable gives changed; none or no digest handled", async () => {
  const item = mkItem({
    sources: [
      { uri: "file:./a.txt", retrieved: "2026-01-01", digest: D1 },
      { uri: "github://o/r/issues/1", retrieved: "2026-01-01", digest: D1 },
    ],
  });
  const r = await runSourceChanged(item, [
    fake("file", { text: "two", digest: D2 }),
    fake("github", { unreachable: "net down" }),
  ]);
  assert.equal(r.verdict, "changed");
  assert.equal((await runSourceChanged(mkItem({ sources: [] }), [])).evidence, "no sources");
  assert.equal((await runSourceChanged(mkItem({ sources: [] }), [])).verdict, "unchanged");
  const nod = mkItem({ sources: [{ uri: "file:./a.txt", retrieved: "2026-01-01" }] });
  const r2 = await runSourceChanged(nod, [fake("file", { text: "one", digest: D1 })]);
  assert.equal(r2.verdict, "unreachable");
  assert.match(r2.evidence, /no digest recorded/);
  const r3 = await runSourceChanged(nod, [fake("file", { text: "x", digest: D2 })]);
  assert.equal(r3.verdict, "unreachable");
  const r4 = await runSourceChanged(mkItem(), []);
  assert.equal(r4.verdict, "unreachable");
});

test("runSourceChanged never throws when a source throws", async () => {
  const bad: Source = {
    scheme: "file",
    fetch: async () => {
      throw new Error("boom");
    },
  };
  assert.equal((await runSourceChanged(mkItem(), [bad])).verdict, "unreachable");
});

async function repo(): Promise<string> {
  return mkdtemp(join(tmpdir(), "cairn-src-"));
}

const gitInit = (dir: string): void => void git(dir, "init", "-q", "-b", "main");
const track = (dir: string): void => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "files");
};

test("FileSource rejects symlink, .., .git/config and missing file without throwing", async () => {
  const dir = await repo();
  gitInit(dir);
  await writeFile(join(dir, "real.txt"), "hi");
  await symlink(join(dir, "real.txt"), join(dir, "link.txt"));
  track(dir);
  const s = new FileSource(dir);
  for (const uri of [
    "file:./link.txt",
    "file:./../x",
    "file:./.git/config",
    "file:./missing",
    "file:///etc/passwd",
    "file:./a\\b",
    "file:./a\0b",
  ]) {
    const r = await s.fetch(uri);
    assert.ok("unreachable" in r, uri);
  }
  const g = await s.fetch("file:./.git/config");
  assert.deepEqual(g, { unreachable: "refused: .git" });
  assert.ok("digest" in (await s.fetch("file:./real.txt")));
});

test("FileSource hashes raw bytes (CRLF and BOM preserved)", async () => {
  const dir = await repo();
  gitInit(dir);
  const bytes = Buffer.from("﻿line1\r\nline2\r\n");
  await writeFile(join(dir, "f.txt"), bytes);
  track(dir);
  const s = new FileSource(dir);
  const a = await s.fetch("file:./f.txt");
  assert.ok("digest" in a);
  assert.equal(a.digest, digestOf(bytes));
  assert.notEqual(a.digest, digestOf(Buffer.from("﻿line1\nline2\n")));
  await writeFile(join(dir, "f.txt"), Buffer.from("﻿line1\r\nline3\r\n"));
  const b = await s.fetch("file:./f.txt");
  assert.ok("digest" in b && b.digest !== a.digest);
});

test("GitSource refuses bad rev and path without calling exec", async () => {
  let calls = 0;
  const exec: Exec = async () => {
    calls++;
    return { code: 0, stdout: Buffer.from("x") };
  };
  const s = new GitSource("/tmp/x", exec);
  for (const uri of [
    "git://a.txt@--output=x",
    "git://a.txt@-x",
    "git://../x@main",
    "git:///etc/passwd@main",
    "git://a\\b@main",
    "git://a.txt@ma in",
    "git://a.txt",
    "git://a.txt@",
    "git://a\0b@main",
  ]) {
    assert.ok("unreachable" in (await s.fetch(uri)), uri);
  }
  assert.equal(calls, 0);
});

test("GitSource runs git show with an argument array and digests raw stdout", async () => {
  let seen: { file: string; args: string[] } | undefined;
  const out = Buffer.from("a\r\nb");
  const s = new GitSource("/repo", async (file, args) => {
    seen = { file, args };
    return { code: 0, stdout: out };
  });
  const r = await s.fetch("git://docs/a.md@v1.0");
  assert.deepEqual(seen, { file: "git", args: ["-C", "/repo", "show", "v1.0:docs/a.md"] });
  assert.ok("digest" in r && r.digest === digestOf(out));
  const f = await new GitSource("/repo", async () => ({ code: 128, stdout: Buffer.alloc(0) })).fetch("git://a@b");
  assert.ok("unreachable" in f);
  const t = await new GitSource("/repo", async () => {
    throw new Error("timeout");
  }).fetch("git://a@b");
  assert.ok("unreachable" in t);
});

const issue = (over: Record<string, unknown> = {}) =>
  Buffer.from(JSON.stringify({ title: "T", body: "B", state: "open", updated_at: "1", comments: 1, ...over }));

test("GithubSource validates URI, parses JSON, ignores comments and timestamps", async () => {
  const calls: string[][] = [];
  const mk = (b: Buffer, code = 0) =>
    new GithubSource(async (file, args) => {
      calls.push([file, ...args]);
      return { code, stdout: b };
    });
  for (const uri of [
    "github://owner/../x/issues/1",
    "github://o/r/issues/x",
    "github://o/r/issues/1/2",
    "github://o r/x/issues/1",
    "github://o/r/wiki/1",
    "github://-/r/issues/1x",
  ]) {
    assert.ok("unreachable" in (await mk(issue()).fetch(uri)), uri);
  }
  assert.equal(calls.length, 0);
  const a = await mk(issue()).fetch("github://o/r/issues/7");
  const b = await mk(issue({ updated_at: "2", comments: 9 })).fetch("github://o/r/pull/7");
  assert.ok("digest" in a && "digest" in b);
  assert.equal(a.digest, b.digest);
  assert.equal(a.digest, digestOf(Buffer.from("T\nB")));
  assert.deepEqual(calls[0], ["gh", "api", "repos/o/r/issues/7"]);
  const c = await mk(issue({ body: "B2" })).fetch("github://o/r/issues/7");
  assert.ok("digest" in c && c.digest !== a.digest);
  assert.ok("unreachable" in (await mk(issue(), 1).fetch("github://o/r/issues/7")));
  assert.ok("unreachable" in (await mk(Buffer.from("not json")).fetch("github://o/r/issues/7")));
  assert.ok("unreachable" in (await mk(Buffer.from("[]")).fetch("github://o/r/issues/7")));
});

test("hostile URIs never throw and never read outside repoDir", async () => {
  const dir = await repo();
  const outside = await repo();
  await writeFile(join(outside, "s.txt"), "secret");
  const s = new FileSource(dir);
  const evil = [
    "file:./../" + outside.split("/").pop() + "/s.txt",
    "file:./%2e%2e/x",
    `file:./${"a/".repeat(5000)}b`,
    "file:./\u0000",
    "",
  ];
  for (const uri of evil) {
    const r = await s.fetch(uri);
    assert.ok("unreachable" in r);
  }
  const item = mkItem({ sources: [{ uri: "file:./../../etc/passwd\n[x](y)", retrieved: "2026-01-01", digest: D1 }] });
  const r = await runSourceChanged(item, [s]);
  assert.equal(r.verdict, "unreachable");
  assert.ok(!r.evidence.includes("\n"));
});

const ITEM_TEXT = (id: string, uri: string, digest: string) =>
  `---\nschema: 1\nid: ${id}\nkind: fact\nclaim: Claim ${id}.\ngrade: confirmed\nstatus: active\nsources:\n  - uri: ${uri}\n    retrieved: "2026-01-01"\n    digest: ${digest}\n---\n\nBody ${id}.\n`;

async function cli(args: string[], makeSources?: (d: string) => Source[]) {
  let out = "";
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string) => ((out += s), true)) as typeof process.stdout.write;
  let code: number;
  try {
    const at = args[1] !== undefined && args[1].startsWith("/") ? dirname(args[1]) : process.cwd();
    code = await inDir(at, () => main(args, makeSources ? { makeSources } : undefined));
  } finally {
    process.stdout.write = orig;
  }
  return { code, out };
}

async function store() {
  const dir = await repo();
  const k = join(dir, "knowledge");
  await mkdir(k);
  await writeFile(join(k, "a.md"), ITEM_TEXT("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "file:./a.txt", D1));
  await writeFile(join(k, "b.md"), ITEM_TEXT("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "file:./b.txt", D1));
  await writeFile(join(k, "bad.md"), "no front matter");
  return { dir, k };
}
const byUri = (map: Record<string, string>) => (): Source[] => [
  {
    scheme: "file",
    fetch: async (uri) => {
      const t = map[uri];
      return t === undefined ? { unreachable: "missing" } : { text: t, digest: digestOf(Buffer.from(t)) };
    },
  },
];

test("cli check is read-only, reports bad files, exits 0", async () => {
  const { k } = await store();
  const before = await Promise.all(["a.md", "b.md", "bad.md"].map((f) => readFile(join(k, f))));
  const r = await cli(["check", k], byUri({ "file:./a.txt": "one", "file:./b.txt": "two" }));
  assert.equal(r.code, 0);
  assert.match(r.out, /^a\.md: unchanged /m);
  assert.match(r.out, /^b\.md: changed .*sha256:/m);
  assert.match(r.out, /bad\.md.*parse-error/);
  assert.match(r.out, /1 changed, 1 unchanged, 0 unreachable/);
  const after = await Promise.all(["a.md", "b.md", "bad.md"].map((f) => readFile(join(k, f))));
  assert.deepEqual(after, before);
});

test("cli check --write marks stale; --fail-on-stale exits 1 only on changed", async () => {
  const { k } = await store();
  await rm(join(k, "bad.md"));
  const same = byUri({ "file:./a.txt": "one", "file:./b.txt": "one" });
  assert.equal((await cli(["check", k, "--fail-on-stale"], same)).code, 0);
  const diff = byUri({ "file:./a.txt": "one", "file:./b.txt": "two" });
  assert.equal((await cli(["check", k, "--fail-on-stale"], diff)).code, 1);
  assert.equal((await cli(["check", k, "--write"], diff)).code, 0);
  const b = parseItem(await readFile(join(k, "b.md"), "utf8"));
  assert.equal(b.status, "stale");
  assert.equal((b.checks?.["source-changed"] as { verdict: string }).verdict, "changed");
  assert.equal(parseItem(await readFile(join(k, "a.md"), "utf8")).status, "active");
  assert.equal((await cli(["check", k, "--bogus"], diff)).code, 2);
  assert.equal((await cli(["check", k, k], diff)).code, 2);
});

test("FileSource refuses any .git segment, case-insensitively, and ancestor symlinks", async () => {
  const dir = await repo();
  const outside = await repo();
  await writeFile(join(outside, "s.txt"), "secret");
  await symlink(outside, join(dir, "docs"));
  await mkdir(join(dir, "sub", ".git"), { recursive: true });
  await writeFile(join(dir, "sub", ".git", "config"), "x");
  const s = new FileSource(dir);
  assert.deepEqual(await s.fetch("file:./sub/.git/config"), { unreachable: "refused: .git" });
  assert.deepEqual(await s.fetch("file:./.GIT/x"), { unreachable: "refused: .git" });
  assert.deepEqual(await s.fetch("file:./a/.Git"), { unreachable: "refused: .git" });
  const r = await s.fetch("file:./docs/s.txt");
  assert.ok("unreachable" in r);
});

test("more GitSource and GithubSource refusals never call exec", async () => {
  let calls = 0;
  const exec: Exec = async () => {
    calls++;
    return { code: 0, stdout: Buffer.from("{}") };
  };
  const g = new GitSource("/r", exec);
  for (const uri of [
    "git://a.txt@a..b",
    "git://a.txt@HEAD@{1}",
    "git://x:y@main",
    "git://a.txt@ma\nin",
    "git://a\n.txt@main",
    "git://-x@main",
  ]) {
    assert.ok("unreachable" in (await g.fetch(uri)), uri);
  }
  const h = new GithubSource(exec);
  for (const uri of ["github://../r/issues/1", "github://o/../issues/1", "github://o/r/issues/1\n"]) {
    assert.ok("unreachable" in (await h.fetch(uri)), uri);
  }
  assert.equal(calls, 0);
});

test("a no-digest source plus a changed source gives changed", async () => {
  const item = mkItem({
    sources: [
      { uri: "file:./a.txt", retrieved: "2026-01-01" },
      { uri: "github://o/r/issues/1", retrieved: "2026-01-01", digest: D1 },
    ],
  });
  const r = await runSourceChanged(item, [
    fake("file", { text: "one", digest: D1 }),
    fake("github", { text: "x", digest: D2 }),
  ]);
  assert.equal(r.verdict, "changed");
});

test("findRepoRoot: config beats .git, nearest wins, fallback to given dir", async () => {
  const base = await repo();
  await mkdir(join(base, "r", "knowledge", "deep"), { recursive: true });
  await mkdir(join(base, "r", ".git"));
  assert.equal(await findRepoRoot(join(base, "r", "knowledge", "deep"), "/fb"), join(base, "r"));
  await writeFile(join(base, "r", "knowledge", "cairn.config.json"), "{}");
  assert.equal(await findRepoRoot(join(base, "r", "knowledge", "deep"), "/fb"), join(base, "r", "knowledge"));
  const bare = await repo();
  assert.equal(await findRepoRoot(bare, "/fb"), "/fb");
});

test("cli check takes the repo root from the cwd, never from the store dir; --repo overrides the sources", async () => {
  const base = await repo();
  const root = join(base, "repo");
  await mkdir(join(root, "knowledge"), { recursive: true });
  await writeFile(join(root, "cairn.config.json"), "{}");
  await writeFile(join(root, "a.txt"), "one");
  await writeFile(
    join(root, "knowledge", "a.md"),
    ITEM_TEXT("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "file:./a.txt", digestOf(Buffer.from("one"))),
  );
  gitInit(root);
  track(root);
  const other = join(base, "other");
  await mkdir(other);
  await writeFile(join(other, "a.txt"), "DIFFERENT");
  gitInit(other);
  track(other);
  const real = (d: string) => [new FileSource(d)];
  const r = await cli(["check", join(root, "knowledge")], real);
  assert.match(r.out, /^a\.md: unchanged /m);
  assert.match(r.out, /0 changed, 1 unchanged/);
  const o = await cli(["check", join(root, "knowledge"), "--repo", other], real);
  assert.match(o.out, /1 changed/);
  assert.equal(await inDir(other, () => main(["check", join(root, "knowledge")], { makeSources: real })), 1);
  assert.equal((await cli(["check", join(root, "knowledge"), "--repo"], real)).code, 2);
  assert.equal((await cli(["check", join(root, "knowledge"), "--repo", join(base, "nope")], real)).code, 2);
});

test("cli: unreachable never fails or rewrites; --write keeps old digest, body and extra; second check still changed", async () => {
  const { k } = await store();
  const withExtra = ITEM_TEXT("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "file:./b.txt", D1).replace(
    "---\n\nBody",
    "custom: keepme\n---\n\nBody",
  );
  await writeFile(join(k, "b.md"), withExtra);
  const gone = byUri({});
  const beforeAll = await Promise.all(["a.md", "b.md", "bad.md"].map((f) => readFile(join(k, f))));
  const u = await cli(["check", k, "--write"], gone);
  assert.equal(u.code, 0);
  assert.match(u.out, /0 changed, 0 unchanged, 2 unreachable/);
  assert.deepEqual(await Promise.all(["a.md", "b.md", "bad.md"].map((f) => readFile(join(k, f)))), beforeAll);
  const diff = byUri({ "file:./a.txt": "one", "file:./b.txt": "two" });
  await cli(["check", k, "--write"], diff);
  assert.deepEqual(await readFile(join(k, "a.md")), beforeAll[0]);
  assert.deepEqual(await readFile(join(k, "bad.md")), beforeAll[2]);
  const b = parseItem(await readFile(join(k, "b.md"), "utf8"));
  assert.equal(b.sources[0]?.digest, D1);
  assert.equal(b.extra["custom"], "keepme");
  assert.equal(b.body, "Body bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.\n");
  assert.match((await cli(["check", k], diff)).out, /^b\.md: changed /m);
  await rm(join(k, "bad.md"));
  assert.equal((await cli(["check", k, "--fail-on-stale"], gone)).code, 0);
});

async function checkRepo(sources: Item["sources"]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cairn-check-"));
  git(dir, "init", "-q", "-b", "main");
  await mkdir(join(dir, "knowledge"));
  await writeFile(join(dir, "a.txt"), "two");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "a");
  await writeFile(join(dir, "knowledge", "a.md"), serializeItem(mkItem({ grade: "inferred", sources })));
  return dir;
}

async function checkIn(dir: string, ...flags: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const w = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  try {
    return { code: await inDir(dir, () => main(["check", ...flags])), out };
  } finally {
    process.stdout.write = w;
  }
}

test("check --fail-on-stale exits 1 when an item file could not be loaded", async () => {
  const dir = await checkRepo([{ uri: "file:./a.txt", retrieved: "2026-01-01", digest: D2 }]);
  assert.equal((await checkIn(dir, "--fail-on-stale")).code, 0);
  await writeFile(join(dir, "knowledge", "broken.md"), "no front matter\n");
  const r = await checkIn(dir, "--fail-on-stale");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /0 changed, 1 unchanged/);
  assert.match(r.out, /1 item file\(s\) could not be loaded/);
  assert.equal((await checkIn(dir)).code, 0);
});

test("check with the default sources reports a changed git:// source", async () => {
  const dir = await checkRepo([{ uri: "git://a.txt@HEAD", retrieved: "2026-01-01", digest: D1 }]);
  const r = await checkIn(dir, "--fail-on-stale");
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`a.md: changed git://a.txt@HEAD: ${D1} -> ${D2}`), r.out);
});

test("check with the default sources reads github:// through the gh on PATH", async () => {
  const dir = await checkRepo([{ uri: "github://o/r/issues/1", retrieved: "2026-01-01", digest: D1 }]);
  const bin = await mkdtemp(join(tmpdir(), "cairn-bin-"));
  await writeFile(join(bin, "gh"), `#!/bin/sh\necho '{"title":"t","body":"b","state":"open"}'\n`, { mode: 0o755 });
  const path = process.env["PATH"];
  process.env["PATH"] = `${bin}:${path}`;
  try {
    const r = await checkIn(dir, "--fail-on-stale");
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(`changed github://o/r/issues/1: ${D1} -> ${digestOf(Buffer.from("t\nb"))}`), r.out);
  } finally {
    process.env["PATH"] = path;
  }
});

test("defaultExec rejects on a missing binary and on a signal-killed child", async () => {
  await assert.rejects(defaultExec("cairn-no-such-binary", []), { code: "ENOENT" });
  await assert.rejects(defaultExec(process.execPath, ["-e", "process.kill(process.pid, 'SIGKILL')"]), {
    signal: "SIGKILL",
  });
});
