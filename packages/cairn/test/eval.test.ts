import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Key, scoreRun } from "../eval/score.ts";

const key: Key = [
  { id: "a", verdict: "built", points: [{ paths: ["src/x.py"] }, { paths: ["src/y.py", "src/z.py"] }] },
  { id: "b", verdict: "not built", points: [{ paths: ["src/x.py"] }] },
];

const answer = (verdict: string, ...evidence: string[]): string =>
  [`- Verdict: ${verdict}`, "- For each agreed point:", ...evidence.map((e) => `  - Evidence: ${e}`)].join("\n");

const right = [
  { caseId: "a", answer: answer("built", "src/x.py:3", "code/src/z.py:9.") },
  { caseId: "b", answer: answer("not built", "should be in `src/x.py`:1-4") },
];

const correctFor = (caseId: string, text: string): number => scoreRun([{ caseId, answer: text }], key).correct;

test("scoring counts a case correct only when verdict and evidence match", () => {
  assert.deepEqual(scoreRun(right, key), { correct: 2, total: 2, worse: [] });
  assert.equal(correctFor("a", answer("not built", "src/x.py", "src/y.py")), 0, "wrong verdict");
  assert.equal(correctFor("a", answer("built", "src/x.py")), 0, "one point not cited");
  assert.equal(correctFor("b", answer("not built", "lib/src/x.py, src/x.pyi")), 0, "look-alike paths");
  assert.equal(correctFor("b", `${answer("not built")}\n  - Point: src/x.py`), 0, "path outside an Evidence line");
});

test("an unparsable answer is incorrect, not a crash", () => {
  for (const text of [
    "",
    "It was built, see src/x.py.",
    "Evidence: src/x.py",
    answer("built | not built | not found", "src/x.py"),
    `${answer("not built", "src/x.py")}\n- Verdict: built`,
  ]) {
    assert.equal(correctFor("b", text), 0, JSON.stringify(text));
  }
  assert.equal(correctFor("b", "**Verdict:** Not built\n**Evidence:** src/x.py:2"), 1, "bold labels are fine");
});

test("a case worse than baseline is listed", () => {
  const candidate = [right[0]!, { caseId: "b", answer: answer("built", "src/x.py") }];
  assert.deepEqual(scoreRun(candidate, key, right), { correct: 1, total: 2, worse: ["b"] });
  assert.deepEqual(scoreRun(right, key, candidate).worse, [], "better than baseline is not listed");
  assert.deepEqual(scoreRun([], key, right).worse, ["a", "b"], "a missing answer is incorrect");
});

test("a run with an unknown or repeated case id is rejected", () => {
  assert.throws(() => scoreRun([{ caseId: "nope", answer: "" }], key), /unknown case id/);
  assert.throws(() => scoreRun([right[0]!, right[0]!], key), /repeated case id/);
});

const script = fileURLToPath(new URL("../eval/score.ts", import.meta.url));
const score = (...args: string[]): string => execFileSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("the script prints the pinned table for the example runs and says they are synthetic", () => {
  assert.deepEqual(score().trimEnd().split("\n"), [
    "SYNTHETIC EXAMPLE, not a measurement",
    "case            expected    baseline    candidate",
    "pytest-14942    built       ok          ok",
    "pytest-6881     not built   wrong       ok",
    "scrapy-2702     built       ok          wrong",
    "scrapy-5291     not built   wrong       wrong",
    "vite-13355      built       ok          ok",
    "correct                     3/5         3/5",
    "worse than baseline: scrapy-2702",
  ]);
});

test("the banner appears if any input run is synthetic, and only then", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-eval-"));
  try {
    const real = join(dir, "real.json");
    const fake = join(dir, "fake.json");
    await writeFile(real, JSON.stringify({ synthetic: false, answers: [] }));
    await writeFile(fake, JSON.stringify({ synthetic: true, answers: [] }));
    assert.doesNotMatch(score(real), /SYNTHETIC/);
    assert.doesNotMatch(score(real, real), /SYNTHETIC/);
    assert.match(score(real, fake), /SYNTHETIC EXAMPLE, not a measurement/);
    assert.match(score(fake), /SYNTHETIC EXAMPLE, not a measurement/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("decorated verdict values parse and conflicting ones stay unparsable", () => {
  for (const value of [
    "`not built`",
    "*not built*",
    "**not built**.",
    "not built (point 2)",
    "`not built` (point 2).",
    "**Not built** (see below)",
  ]) {
    assert.equal(correctFor("b", answer(value, "src/x.py")), 1, value);
  }
  const conflict = `${answer("`not built` (point 2)", "src/x.py")}\n- Verdict: **built**`;
  assert.equal(correctFor("b", conflict), 0);
});

test("an absolute evidence path is matched on the part after /code/", () => {
  for (const path of ["/tmp/run/code/src/x.py:3", "/home/u/code/run-1/code/src/x.py"]) {
    assert.equal(correctFor("b", answer("not built", path)), 1, path);
  }
  for (const path of ["/tmp/run/src/x.py", "lib/code/src/x.py"]) {
    assert.equal(correctFor("b", answer("not built", path)), 0, path);
  }
});

test("a non-string answer is an incorrect case", () => {
  for (const value of [undefined, null, 3, ["src/x.py"], { text: "x" }]) {
    assert.equal(correctFor("b", value as unknown as string), 0, JSON.stringify(value));
  }
});

test("a malformed run file fails with a fixed message", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cairn-eval-"));
  try {
    const file = join(dir, "run.json");
    const flag = /Error: a run file needs a boolean "synthetic" field/;
    const answers = /Error: a run file needs an "answers" array of objects/;
    for (const [run, message] of [
      [{ answers: [] }, flag],
      [{ synthetic: "true", answers: [] }, flag],
      [null, flag],
      [{ synthetic: false }, answers],
      [{ synthetic: false, answers: {} }, answers],
      [{ synthetic: false, answers: [null] }, answers],
    ] as const) {
      await writeFile(file, JSON.stringify(run));
      assert.throws(
        () => execFileSync(process.execPath, [script, file], { encoding: "utf8", stdio: "pipe" }),
        (error: { status: number; stdout: string; stderr: string }) => {
          assert.equal(error.status, 1);
          assert.equal(error.stdout, "", JSON.stringify(run));
          assert.match(error.stderr, message);
          assert.doesNotMatch(error.stderr, /TypeError/);
          return true;
        },
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the eval README cites no confidence score or label key that the case files lack", async () => {
  const readme = (await readFile(new URL("../eval/README.md", import.meta.url), "utf8")).replace(/\s+/g, " ");
  const cases = new URL("../eval/cases/", import.meta.url);
  const raw = (await Promise.all((await readdir(cases)).map((f) => readFile(new URL(f, cases), "utf8")))).join("\n");
  for (const absent of ["0.65", "confidence", "label key", "`gap`"]) {
    assert.ok(!raw.includes(absent.replaceAll("`", "")), absent);
    assert.ok(!readme.includes(absent), absent);
  }
  assert.ok(readme.includes("Five cases from scrapy, pytest and vite. Two are `not built`, three are `built`."));
});

test("case files hold labels, links, SHAs and paths only", async () => {
  const dir = new URL("../eval/cases/", import.meta.url);
  const files = await readdir(dir);
  assert.equal(files.length, 5);
  const verdicts = new Set<string>();
  const url = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+(#issuecomment-\d+)?$/;
  for (const file of files) {
    const item = JSON.parse(await readFile(new URL(file, dir), "utf8"));
    assert.deepEqual(Object.keys(item), ["id", "issue", "codeCommit", "verdict", "points"], file);
    assert.equal(`${item.id}.json`, file);
    assert.match(item.issue, url);
    assert.match(item.codeCommit, /^[0-9a-f]{40}$/);
    verdicts.add(item.verdict);
    assert.ok(item.points.length > 0);
    for (const point of item.points) {
      assert.deepEqual(Object.keys(point), ["inCode", "comment", "paths"], file);
      assert.ok(["yes", "no", "cannot tell"].includes(point.inCode));
      assert.match(point.comment, url);
      assert.ok(point.paths.length > 0);
      for (const path of point.paths) assert.match(path, /^[\w./-]+$/);
    }
  }
  assert.deepEqual([...verdicts].sort(), ["built", "not built"]);
});

test("scoring stays linear on long answers", () => {
  const n = 200_000;
  for (const text of [answer(`built${" ".repeat(n)}x(note`, "src/x.py"), answer("not built", `a${".".repeat(n)}b`)]) {
    const t = performance.now();
    correctFor("a", text);
    assert.ok(performance.now() - t < 1000);
  }
  assert.equal(correctFor("b", answer("not built (see notes)", "src/x.py...")), 1);
});
