import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { main, type Deps } from "../src/cli.ts";
import { digestOf } from "../src/digest.ts";
import { parseItem } from "../src/item.ts";
import { FileSource, GitSource, GithubSource, type Exec } from "../src/sources.ts";
import { git, inDir, initRepo } from "./git-helpers.ts";

const gh: Exec = async (_file, args) => {
  if (args[1] !== "repos/o/r/issues/1") return { code: 1, stdout: Buffer.from("LEAKED-SOURCE-TEXT") };
  return { code: 0, stdout: Buffer.from(JSON.stringify({ title: "t", body: "b", state: "closed" })) };
};
const makeSources: Deps["makeSources"] = (dir) => [new FileSource(dir), new GitSource(dir), new GithubSource(gh)];

async function run(dir: string, argv: string[], deps: Deps): Promise<{ code: number; out: string }> {
  let out = "";
  const w = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((c: string) => ((out += c), true)) as typeof process.stdout.write;
  try {
    return { code: await inDir(dir, () => main(argv, deps)), out };
  } finally {
    process.stdout.write = w;
  }
}

test("propose records its own digest for each source, and check then sees a change", async () => {
  const dir = await initRepo();
  await writeFile(join(dir, "plan.md"), "one\n");
  await mkdir(join(dir, "knowledge"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "plan");
  const source = (uri: string) => ({ uri, retrieved: "2026-12-12", digest: "sha256:made-up" });
  const drafts = [
    {
      kind: "fact",
      claim: "The plan has one line.",
      grade: "inferred",
      sources: ["file:./plan.md", "github://o/r/issues/1", "github://o/r/issues/2", "https://example.com/x"].map(
        source,
      ),
    },
  ];
  const proposed = await run(dir, ["propose", "--drafted-by", "agent", "-"], {
    makeSources,
    readStdin: async () => JSON.stringify(drafts),
  });
  assert.equal(proposed.code, 0, proposed.out);
  const file = proposed.out.split("\n")[0] as string;
  assert.equal(
    proposed.out,
    `${file}\nno digest for ${file} sources[2]: gh api exited 1\nno digest for ${file} sources[3]: no source for scheme "https"\n`,
  );
  const item = parseItem(await readFile(join(dir, file), "utf8"));
  assert.deepEqual(
    item.sources.map((s) => s.digest),
    [digestOf(Buffer.from("one\n")), digestOf(Buffer.from("t\nb")), undefined, undefined],
  );

  await writeFile(join(dir, "plan.md"), "two\n");
  const checked = await run(dir, ["check", "--fail-on-stale"], { makeSources });
  assert.equal(checked.code, 1, checked.out);
  assert.match(checked.out, /: changed file:\.\/plan\.md: sha256:/);
});

test("propose uses the same default sources as check", async () => {
  const dir = await initRepo();
  await writeFile(join(dir, "plan.md"), "one\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "plan");
  const drafts = [
    {
      kind: "fact",
      claim: "The plan has one line.",
      grade: "inferred",
      sources: [
        { uri: "file:./plan.md", retrieved: "2026-12-12" },
        { uri: "git://plan.md@HEAD", retrieved: "2026-12-12" },
      ],
    },
  ];
  const r = await run(dir, ["propose", "--drafted-by", "agent", "-"], {
    readStdin: async () => JSON.stringify(drafts),
  });
  assert.equal(r.code, 0, r.out);
  const item = parseItem(await readFile(join(dir, r.out.trim()), "utf8"));
  assert.deepEqual(
    item.sources.map((s) => s.digest),
    [digestOf(Buffer.from("one\n")), digestOf(Buffer.from("one\n"))],
  );
});

test("an item drafted on an open PR stays unchanged once it is merged, until the title or body is edited", async () => {
  const dir = await initRepo();
  let pr: Record<string, unknown> = { title: "t", body: "b", state: "open" };
  const exec: Exec = async () => ({ code: 0, stdout: Buffer.from(JSON.stringify(pr)) });
  const sources: Deps["makeSources"] = () => [new GithubSource(exec)];
  const drafts = [
    {
      kind: "fact",
      claim: "The retry limit is two.",
      grade: "inferred",
      sources: [{ uri: "github://o/r/pull/1", retrieved: "2026-12-12" }],
    },
  ];
  const proposed = await run(dir, ["propose", "--drafted-by", "agent", "-"], {
    makeSources: sources,
    readStdin: async () => JSON.stringify(drafts),
  });
  assert.equal(proposed.code, 0, proposed.out);
  const check = () => run(dir, ["check", "--fail-on-stale"], { makeSources: sources });

  pr = { ...pr, state: "closed", merged: true };
  const merged = await check();
  assert.equal(merged.code, 0, merged.out);
  assert.match(merged.out, /0 changed, 1 unchanged, 0 unreachable/);

  for (const edit of [{ title: "t2" }, { body: "b2" }]) {
    const before = pr;
    pr = { ...pr, ...edit };
    const edited = await check();
    assert.equal(edited.code, 1, edited.out);
    assert.match(edited.out, /1 changed, 0 unchanged/);
    pr = before;
  }
});
