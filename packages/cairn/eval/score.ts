import { readdirSync, readFileSync } from "node:fs";
import { isEntryPoint } from "../src/entry-point.ts";

export type Verdict = "built" | "not built" | "not found";
export type Key = { id: string; verdict: Verdict; points: { paths: string[] }[] }[];
type Answer = { caseId: string; answer: string };
type Run = { synthetic: boolean; answers: Answer[] };

const line = (label: string): RegExp =>
  new RegExp(`^[ \\t]*(?:[-*][ \\t]+)?(?:\\*\\*)?${label}(?:\\*\\*)?:(?:\\*\\*)?(.*)$`, "gim");

function bareVerdict(value: string): string {
  const v = value.replace(/[*`]/g, "").trim().replace(/\.$/, "");
  const note = /\([^()]*\)$/.exec(v);
  return (note ? v.slice(0, note.index).trimEnd() : v).toLowerCase();
}

function verdictOf(answer: string): Verdict | null {
  const found = new Set([...answer.matchAll(line("Verdict"))].map((m) => bareVerdict(m[1]!)));
  const [only, ...rest] = found;
  if (rest.length > 0 || (only !== "built" && only !== "not built" && only !== "not found")) return null;
  return only;
}

function pathForms(token: string): string[] {
  let end = token.length;
  while (end > 0 && token[end - 1] === ".") end--;
  const path = token.slice(0, end);
  if (!path.startsWith("/")) return [path.replace(/^(?:\.\/)?(?:code\/)?/, "")];
  return path
    .split("/code/")
    .slice(1)
    .map((_, i, parts) => parts.slice(i).join("/code/"));
}

function citedPaths(answer: string): Set<string> {
  const tokens = [...answer.matchAll(line("Evidence"))].flatMap((m) => m[1]!.match(/[\w./-]+/g) ?? []);
  return new Set(tokens.flatMap(pathForms));
}

function correctCases(run: Answer[], key: Key): Set<string> {
  const answers = new Map<string, string>();
  for (const { caseId, answer } of run) {
    if (!key.some((c) => c.id === caseId)) throw new Error(`unknown case id: ${caseId}`);
    if (answers.has(caseId)) throw new Error(`repeated case id: ${caseId}`);
    answers.set(caseId, answer);
  }
  const correct = key.filter((c) => {
    const given: unknown = answers.get(c.id);
    const answer = typeof given === "string" ? given : "";
    const cited = citedPaths(answer);
    return verdictOf(answer) === c.verdict && c.points.every((p) => p.paths.some((path) => cited.has(path)));
  });
  return new Set(correct.map((c) => c.id));
}

export function scoreRun(
  run: Answer[],
  key: Key,
  baseline?: Answer[],
): { correct: number; total: number; worse: string[] } {
  const correct = correctCases(run, key);
  const worse = baseline ? [...correctCases(baseline, key)].filter((id) => !correct.has(id)) : [];
  return { correct: correct.size, total: key.length, worse };
}

const readJson = (path: string | URL) => JSON.parse(readFileSync(path, "utf8"));

function readRun(path: string | URL): Run {
  const run = readJson(path);
  if (typeof run?.synthetic !== "boolean") throw new Error('a run file needs a boolean "synthetic" field');
  if (!Array.isArray(run.answers) || !run.answers.every((a: unknown) => typeof a === "object" && a !== null)) {
    throw new Error('a run file needs an "answers" array of objects');
  }
  return run;
}

function main(args: string[]): void {
  const casesDir = new URL("cases/", import.meta.url);
  const key: Key = readdirSync(casesDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => readJson(new URL(f, casesDir)));
  const paths = args.length
    ? args
    : ["runs/example-baseline.json", "runs/example-candidate.json"].map((p) => new URL(p, import.meta.url));
  if (paths.length > 2) throw new Error("usage: node eval/score.ts [run.json] | [baseline.json candidate.json]");
  const runs = paths.map(readRun);
  const names = runs.length === 1 ? ["run"] : ["baseline", "candidate"];
  const correct = runs.map((r) => correctCases(r.answers, key));

  const row = (first: string, ...cells: string[]): string =>
    [first.padEnd(16), ...cells.map((c) => c.padEnd(12))].join("").trimEnd();
  if (runs.some((r) => r.synthetic)) console.log("SYNTHETIC EXAMPLE, not a measurement");
  console.log(row("case", "expected", ...names));
  for (const c of key) console.log(row(c.id, c.verdict, ...correct.map((set) => (set.has(c.id) ? "ok" : "wrong"))));
  console.log(row("correct", "", ...correct.map((set) => `${set.size}/${key.length}`)));
  if (runs.length === 2) {
    const { worse } = scoreRun(runs[1]!.answers, key, runs[0]!.answers);
    console.log(`worse than baseline: ${worse.join(", ") || "none"}`);
  }
}

if (isEntryPoint(import.meta.url)) main(process.argv.slice(2));
