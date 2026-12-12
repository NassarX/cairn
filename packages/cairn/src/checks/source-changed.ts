import type { Item } from "../item.ts";
import { schemeOf, sourceFor, type Source } from "../sources.ts";
import { stripControls } from "../text.ts";

type Verdict = "unchanged" | "changed" | "unreachable";
export type SourceChangedResult = { verdict: Verdict; evidence: string };

export async function runSourceChanged(item: Item, sources: Source[]): Promise<SourceChangedResult> {
  if (item.sources.length === 0) return { verdict: "unchanged", evidence: "no sources" };
  const changed: string[] = [];
  const unreachable: string[] = [];
  for (const s of item.sources) {
    const uri = stripControls(s.uri);
    const scheme = schemeOf(s.uri);
    const source = sourceFor(s.uri, sources);
    if (!source) {
      unreachable.push(`${uri}: no source for scheme "${stripControls(scheme)}"`);
      continue;
    }
    let got;
    try {
      got = await source.fetch(s.uri);
    } catch (e) {
      got = { unreachable: e instanceof Error ? e.message : String(e) };
    }
    if ("unreachable" in got) unreachable.push(`${uri}: unreachable (${stripControls(got.unreachable)})`);
    else if (s.digest === undefined) unreachable.push(`${uri}: no digest recorded`);
    else if (got.digest !== s.digest) changed.push(`${uri}: ${s.digest} -> ${got.digest}`);
  }
  if (changed.length > 0) return { verdict: "changed", evidence: changed.join("; ") };
  if (unreachable.length > 0) return { verdict: "unreachable", evidence: unreachable.join("; ") };
  return { verdict: "unchanged", evidence: item.sources.map((s) => `${stripControls(s.uri)}: ${s.digest}`).join("; ") };
}

export function applySourceChanged(item: Item, result: SourceChangedResult, now: () => Date): Item {
  const out = structuredClone(item);
  out.checks = {
    ...out.checks,
    "source-changed": { verdict: result.verdict, evidence: result.evidence, checked: now().toISOString().slice(0, 10) },
  };
  if (result.verdict === "changed" && (out.status === "active" || out.status === "open")) out.status = "stale";
  return out;
}
