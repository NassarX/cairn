import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.ts";
import { resolveStore } from "../src/config.ts";
import { ItemError, parseItem } from "../src/item.ts";
import { loadStore } from "../src/store.ts";
import { findRepoRoot } from "../src/repo-root.ts";
import { ID1, inDir, mkItem } from "./git-helpers.ts";
import { serializeItem } from "../src/item.ts";

const SECRET = "TOP-SECRET-OUTSIDE-CONTENT";
const FIXED = /^cairn: store must be inside the repository and must not be or pass through a symlink\n$/;

async function cli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const w = process.stdout.write.bind(process.stdout);
  const we = process.stderr.write.bind(process.stderr);
  let out = "";
  let err = "";
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string) => ((err += c), true)) as typeof process.stderr.write;
  try {
    const code = await main(argv);
    return { code, out, err };
  } finally {
    process.stdout.write = w;
    process.stderr.write = we;
  }
}

async function symlinkedStore() {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-repo-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-sl-out-"));
  const broken = `---\nclaim: [unclosed ${SECRET}\n---\nbody\n`;
  await writeFile(join(outside, "x.md"), broken);
  await writeFile(
    join(outside, "ok.md"),
    serializeItem(mkItem(ID1, { sources: [{ uri: "file:./a.txt", retrieved: "2026-01-01", digest: "sha256:00" }] })),
  );
  await writeFile(join(repo, "a.txt"), "changed");
  await symlink(outside, join(repo, "kb"));
  await writeFile(join(repo, "cairn.config.json"), JSON.stringify({ schema: 1, store: "kb" }));
  return { repo, outside, broken };
}

const snapshot = async (dir: string): Promise<string> => {
  const names = (await readdir(dir)).sort();
  const parts = await Promise.all(
    names.map(async (n) => `${n}:${(await stat(join(dir, n))).mtimeMs}:${await readFile(join(dir, n), "utf8")}`),
  );
  return parts.join("|");
};

test("resolveStore refuses a symlinked store root with a fixed message", async () => {
  const { repo } = await symlinkedStore();
  await assert.rejects(resolveStore(repo), (e: Error) => FIXED.test(`cairn: ${e.message}\n`));
});

test("resolveStore refuses a symlinked default store and `.` segments", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-repo-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-sl-out-"));
  await symlink(outside, join(repo, "knowledge"));
  await assert.rejects(resolveStore(repo), /symlink/);
  for (const bad of ["./kb", "a/./b", "a//b", "kb\0x", "kb\\x"]) {
    await writeFile(join(repo, "cairn.config.json"), JSON.stringify({ store: bad }));
    await assert.rejects(resolveStore(repo), /store/, bad);
  }
});

test("lint, check and check --write on a symlinked store exit 1 with a fixed message and touch nothing outside", async () => {
  const { repo, outside } = await symlinkedStore();
  const before = await snapshot(outside);
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    for (const argv of [
      ["lint"],
      ["check"],
      ["check", "--write"],
      ["lint", "kb"],
      ["check", "kb"],
      ["check", "kb", "--write"],
    ]) {
      const r = await cli(argv);
      assert.equal(r.code, 1, argv.join(" "));
      assert.match(r.err, FIXED, argv.join(" "));
      assert.ok(!(r.out + r.err).includes(SECRET), argv.join(" "));
    }
  } finally {
    process.chdir(cwd);
  }
  for (const argv of [
    ["lint", join(repo, "kb")],
    ["check", join(repo, "kb"), "--write"],
    ["check", join(repo, "kb"), "--repo", repo, "--write"],
  ]) {
    const r = await cli(argv);
    assert.equal(r.code, 1, argv.join(" "));
    assert.match(r.err, FIXED);
    assert.ok(!(r.out + r.err).includes(SECRET));
  }
  assert.equal(await snapshot(outside), before);
});

test("init and propose refuse a symlinked target directory or store", async () => {
  const { repo, outside } = await symlinkedStore();
  const before = await snapshot(outside);
  const link = await mkdtemp(join(tmpdir(), "cairn-sl-link-"));
  const target = join(link, "proj");
  await symlink(outside, target);
  const i = await cli(["init", target]);
  assert.equal(i.code, 1);
  assert.match(i.err, FIXED);
  const draftFile = join(repo, "drafts.json");
  await writeFile(draftFile, "[]");
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    const p = await cli(["propose", "--store", join(repo, "kb"), "--drafted-by", "agent", draftFile]);
    assert.equal(p.code, 1);
    assert.match(p.err, FIXED);
    const q = await cli(["propose", "--drafted-by", "agent", draftFile]);
    assert.equal(q.code, 1);
    assert.match(q.err, FIXED);
  } finally {
    process.chdir(cwd);
  }
  assert.equal(await snapshot(outside), before);
});

test("an intermediate symlink in an explicit dir argument is refused", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-repo-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-sl-out-"));
  await mkdir(join(outside, "store"));
  await writeFile(join(outside, "store", "x.md"), `---\nclaim: [unclosed ${SECRET}\n---\n`);
  await writeFile(join(repo, "cairn.config.json"), "{}");
  await symlink(outside, join(repo, "link"));
  const r = await cli(["lint", join(repo, "link", "store")]);
  assert.equal(r.code, 1);
  assert.match(r.err, FIXED);
});

test("a real store inside the repo still lints, checks and inits", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sl-ok-"));
  await mkdir(join(repo, "knowledge"));
  await writeFile(join(repo, "knowledge", "a.md"), serializeItem(mkItem()));
  await inDir(repo, async () => {
    assert.equal((await cli(["lint", join(repo, "knowledge")])).code, 0);
    assert.equal((await cli(["check", join(repo, "knowledge")])).code, 0);
    assert.equal((await cli(["init", repo])).code, 0);
  });
});

test("a YAML error reports line:col only and never echoes file content", async () => {
  const text = `---\nid: x\nclaim: [unclosed ${SECRET}\n---\nbody\n`;
  let msg = "";
  try {
    parseItem(text);
  } catch (e) {
    assert.ok(e instanceof ItemError);
    msg = e.message;
  }
  assert.match(msg, /^invalid YAML in front matter at line \d+:\d+$/);
  assert.ok(!msg.includes(SECRET));
  const dir = await mkdtemp(join(tmpdir(), "cairn-yaml-"));
  await writeFile(join(dir, "bad.md"), text);
  const { errors } = await loadStore(dir);
  assert.equal(errors.length, 1);
  assert.ok(!JSON.stringify(errors).includes(SECRET));
  const r = await cli(["lint", dir]);
  assert.equal(r.code, 1);
  assert.ok(!(r.out + r.err).includes(SECRET));
});

const tree = async (dir: string): Promise<string> => {
  const { readdir, lstat } = await import("node:fs/promises");
  const out: string[] = [];
  const walk = async (d: string): Promise<void> => {
    for (const n of (await readdir(d)).sort()) {
      const p = join(d, n);
      const st = await lstat(p);
      if (st.isDirectory()) await walk(p);
      else out.push(`${p}:${st.mtimeMs}:${st.isSymbolicLink() ? "link" : await readFile(p, "utf8")}`);
    }
  };
  await walk(dir);
  return out.join("\n");
};

async function sibling() {
  const { writeFile: wf } = await import("node:fs/promises");
  const priv = await mkdtemp(join(tmpdir(), "cairn-priv-"));
  await mkdir(join(priv, "knowledge"));
  await wf(join(priv, "cairn.config.json"), JSON.stringify({ schema: 1 }));
  await wf(join(priv, "a.txt"), "now different");
  const item = mkItem(ID1, { sources: [{ uri: "file:./a.txt", retrieved: "2026-01-01", digest: "sha256:00" }] });
  await wf(join(priv, "knowledge", "a.md"), serializeItem({ ...item, grade: "confirmed", status: "active" }));
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["-C", priv, "init", "-q"]);
  execFileSync("git", ["-C", priv, "add", "-A"]);
  execFileSync("git", [
    "-C",
    priv,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@e.x",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "x",
  ]);
  const atk = await mkdtemp(join(tmpdir(), "cairn-atk-"));
  await symlink(priv, join(atk, "evil"));
  const work = await mkdtemp(join(tmpdir(), "cairn-work-"));
  return { priv, atk, work };
}

test("probe B2: a marker behind an attacker symlink never becomes the root (lint, check, check --write, propose, init)", async () => {
  const { priv, atk, work } = await sibling();
  const before = await tree(priv);
  const drafts = join(work, "d.json");
  await writeFile(drafts, "[]");
  const cwd = process.cwd();
  process.chdir(work);
  try {
    const target = join(atk, "evil", "knowledge");
    for (const argv of [
      ["lint", target],
      ["check", target],
      ["check", target, "--write"],
      ["check", target, "--write", "--repo", join(atk, "evil")],
      ["propose", "--store", target, "--drafted-by", "agent", drafts],
      ["init", join(atk, "evil")],
      ["init", join(atk, "evil", "new")],
    ]) {
      const r = await cli(argv);
      assert.equal(r.code, 1, argv.join(" "));
      assert.match(r.err, FIXED, argv.join(" "));
    }
  } finally {
    process.chdir(cwd);
  }
  assert.equal(await tree(priv), before);
});

test("a symlinked parent that contains both the cwd and the root still works (macOS /tmp style)", async () => {
  const real = await mkdtemp(join(tmpdir(), "cairn-real-"));
  const repo = join(real, "repo");
  await mkdir(join(repo, "knowledge"), { recursive: true });
  await writeFile(join(repo, "cairn.config.json"), "{}");
  await writeFile(join(repo, "knowledge", "a.md"), serializeItem(mkItem()));
  const holder = await mkdtemp(join(tmpdir(), "cairn-alias-"));
  await symlink(real, join(holder, "alias"));
  const cwd = process.cwd();
  process.chdir(join(holder, "alias", "repo"));
  try {
    assert.equal((await cli(["lint", join(holder, "alias", "repo", "knowledge")])).code, 0);
    assert.equal((await cli(["lint", "knowledge"])).code, 0);
    assert.equal((await cli(["lint"])).code, 0);
    assert.equal((await cli(["check", join(holder, "alias", "repo", "knowledge")])).code, 0);
  } finally {
    process.chdir(cwd);
  }
});

test("init works on a not-yet-existing directory inside the repo and refuses one outside it", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-init-in-"));
  await writeFile(join(repo, "cairn.config.json"), "{}");
  const outside = await mkdtemp(join(tmpdir(), "cairn-init-out-"));
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    assert.equal((await cli(["init", join(repo, "sub", "proj")])).code, 0);
    assert.equal((await cli(["init", "other"])).code, 0);
    const r = await cli(["init", outside]);
    assert.equal(r.code, 1);
    assert.match(r.err, FIXED);
  } finally {
    process.chdir(cwd);
  }
});

test("a symlinked cairn.config.json is refused with a fixed message and no content", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-cfg-"));
  const outside = await mkdtemp(join(tmpdir(), "cairn-cfg-out-"));
  await writeFile(join(outside, "secret.json"), "AWS_SECRET_ACCESS_KEY=abcdef");
  await symlink(join(outside, "secret.json"), join(repo, "cairn.config.json"));
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    for (const argv of [["lint"], ["check"], ["check", "--write"]]) {
      const r = await cli(argv);
      assert.equal(r.code, 1, argv.join(" "));
      assert.equal(r.err, "cairn: cairn.config.json must not be a symlink\n");
      assert.ok(!(r.out + r.err).includes("AWS_SECRET"));
    }
  } finally {
    process.chdir(cwd);
  }
  await assert.rejects(resolveStore(repo), /^Error: cairn\.config\.json must not be a symlink$/);
});

test("an invalid cairn.config.json reports a fixed message and none of its bytes", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-cfg-"));
  await writeFile(join(repo, "cairn.config.json"), '{"store": "AWS_SECRET_ACCESS_KEY');
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    const r = await cli(["lint"]);
    assert.equal(r.code, 1);
    assert.equal(r.err, "cairn: cairn.config.json is not valid JSON\n");
  } finally {
    process.chdir(cwd);
  }
});

test("propose reports invalid JSON drafts with a fixed message", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-pj-"));
  await writeFile(join(repo, "cairn.config.json"), "{}");
  const f = join(repo, "d.json");
  await writeFile(f, '[{"claim": "AWS_SECRET_ACCESS_KEY');
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    const r = await cli(["propose", "--drafted-by", "agent", f]);
    assert.equal(r.code, 1);
    assert.equal(r.err, "cairn: drafts are not valid JSON\n");
  } finally {
    process.chdir(cwd);
  }
});

const DOTDOT = /^cairn: store path must not contain \.\.\n$/;

test("probe: `evil/../x` and `evil/x/../../x` are refused and list nothing from outside the root", async () => {
  const { priv, atk } = await sibling();
  const parent = join(atk, "..");
  const marker = `outside-${Date.now()}.md`;
  const x = join(parent, `x-${process.pid}`);
  await mkdir(x, { recursive: true });
  await writeFile(join(x, marker), `---\nclaim: [unclosed ${SECRET}\n---\n`);
  await writeFile(join(atk, "cairn.config.json"), "{}");
  const before = await tree(priv);
  const xName = `x-${process.pid}`;
  const cwd = process.cwd();
  process.chdir(atk);
  try {
    for (const argv of [
      ["lint", `evil/../${xName}`],
      ["check", `evil/../${xName}`],
      ["check", `evil/../${xName}`, "--write"],
      ["lint", `evil/${xName}/../../${xName}`],
      ["init", `evil/../${xName}`],
    ]) {
      const r = await cli(argv);
      assert.equal(r.code, 1, argv.join(" "));
      assert.match(r.err, DOTDOT, argv.join(" "));
      assert.ok(!(r.out + r.err).includes(marker) && !(r.out + r.err).includes(SECRET), argv.join(" "));
    }
  } finally {
    process.chdir(cwd);
  }
  assert.equal(await tree(priv), before);
});

test("any `..` segment in a store argument is refused, `.` and trailing slashes are fine", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-dd-"));
  await mkdir(join(repo, "knowledge"));
  await writeFile(join(repo, "cairn.config.json"), "{}");
  await writeFile(join(repo, "knowledge", "a.md"), serializeItem(mkItem()));
  await inDir(repo, async () => {
    const r = await cli(["lint", "./knowledge/../knowledge"]);
    assert.equal(r.code, 1);
    assert.match(r.err, DOTDOT);
    for (const ok of [
      "knowledge",
      "knowledge/",
      "./knowledge",
      join(repo, "knowledge"),
      `${join(repo, "knowledge")}/`,
    ]) {
      assert.equal((await cli(["lint", ok])).code, 0, ok);
      assert.equal((await cli(["check", ok])).code, 0, ok);
    }
  });
});

test("propose checks the store before it parses the drafts", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-pg-"));
  await writeFile(join(repo, "cairn.config.json"), "{}");
  const f = join(repo, "d.json");
  await writeFile(f, "{not json");
  await inDir(repo, async () => {
    const r = await cli(["propose", "--store", "a/../b", "--drafted-by", "agent", f]);
    assert.equal(r.code, 1);
    assert.match(r.err, DOTDOT);
    const outside = await mkdtemp(join(tmpdir(), "cairn-pg-out-"));
    const o = await cli(["propose", "--store", outside, "--drafted-by", "agent", f]);
    assert.match(o.err, FIXED);
  });
});

test("a cairn.config.json above the git repository does not widen the root", async () => {
  const outer = await mkdtemp(join(tmpdir(), "cairn-outer-"));
  await writeFile(join(outer, "cairn.config.json"), "{}");
  const repo = join(outer, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(repo, "sub"));
  await mkdir(join(outer, "kb"));
  assert.equal(await findRepoRoot(join(repo, "sub"), "/"), repo);
  assert.equal(await findRepoRoot(join(outer, "kb"), "/"), outer);
  const cwd = process.cwd();
  process.chdir(join(repo, "sub"));
  try {
    const r = await cli(["lint", join(outer, "kb")]);
    assert.equal(r.code, 1);
    assert.match(r.err, FIXED);
  } finally {
    process.chdir(cwd);
  }
});

test("a long trailing-slash run in the configured store is rejected quickly", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-cfg-"));
  await writeFile(join(repo, "cairn.config.json"), JSON.stringify({ store: `a${"/".repeat(200_000)}b` }));
  const t = performance.now();
  await assert.rejects(resolveStore(repo), /store must be a relative path/);
  assert.ok(performance.now() - t < 1000);
});

test("check from a subdirectory reads the repository's store, and a file store fails", async () => {
  const repo = await mkdtemp(join(tmpdir(), "cairn-sub-"));
  await mkdir(join(repo, ".git"));
  await mkdir(join(repo, "knowledge"));
  await mkdir(join(repo, "sub"));
  await writeFile(join(repo, "knowledge", "bad\u001b[2J.md"), "---\nclaim: [unclosed\n---\n");
  await writeFile(join(repo, "item.md"), "x");
  await inDir(join(repo, "sub"), async () => {
    const r = await cli(["check", "--fail-on-stale"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^bad\?\[2J\.md: error parse-error: /m);
    assert.match(r.out, /^1 item file\(s\) could not be loaded$/m);
  });
  await inDir(repo, async () => {
    const r = await cli(["check", "item.md"]);
    assert.equal(r.code, 1);
    assert.equal(r.err, "cairn: store is not a directory\n");
  });
});
