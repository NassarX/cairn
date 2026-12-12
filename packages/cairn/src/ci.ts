import type { Finding } from "./findings.ts";
import { maskFences } from "./markdown.ts";

const MAX_SCAN = 100_000;
const HEADING = /^#{1,6}\s*Changed after the ticket\?\s*$/i;
const ANY_HEADING = /^#{1,6}\s/;
const NOTHING_CHANGED = /^(?:- \[[xX]\] )?nothing changed\.?$/i;

function stripComments(text: string): string {
  let out = "";
  let pos = 0;
  for (;;) {
    const start = text.indexOf("<!--", pos);
    if (start < 0) return out + text.slice(pos);
    out += text.slice(pos, start);
    const end = text.indexOf("-->", start + 4);
    if (end < 0) return out;
    pos = end + 3;
  }
}

function closingBlock(prBody: string): string | null {
  const lines = maskFences(stripComments(prBody.slice(0, MAX_SCAN)).split(/\r?\n/));
  const start = lines.findIndex((l) => HEADING.test(l));
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => ANY_HEADING.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

export function verifyClosingNote(
  prBody: string,
  changedItemFindings: Finding[] | null,
): { ok: boolean; reason?: string } {
  const block = closingBlock(prBody);
  if (block === null) return { ok: false, reason: "closing-note block missing" };
  const errors = (changedItemFindings ?? []).filter((f) => f.severity === "error").length;
  if (errors > 0) return { ok: false, reason: `${errors} lint error(s) in changed knowledge items` };
  if (NOTHING_CHANGED.test(block)) return { ok: true };
  if (changedItemFindings === null)
    return { ok: false, reason: "no knowledge change and no 'nothing changed' declaration" };
  return { ok: true };
}
