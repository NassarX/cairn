import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { CST, Lexer, parse, stringify } from "yaml";

export type Grade = "confirmed" | "author-asserted" | "inferred" | "unknown";

export type Item = {
  schema: 1;
  id: string;
  kind: string;
  claim: string;
  grade: Grade;
  status: "active" | "open" | "superseded" | "stale" | "rejected";
  sources: { uri: string; retrieved: string; digest?: string }[];
  scope?: { paths?: string[]; areas?: string[] };
  owner?: string;
  checks?: Record<string, unknown>;
  ext?: Record<string, unknown>;
  body: string;
  extra: Record<string, unknown>;
  comments?: string[];
};

export type ItemErrorCode = "missing-claim" | "invalid-grade" | "invalid-front-matter" | "invalid-schema" | "too-large";

export const MAX_ITEM_BYTES = 64 * 1024;

export class ItemError extends Error {
  readonly code: ItemErrorCode;
  constructor(code: ItemErrorCode, message: string) {
    super(message);
    this.name = "ItemError";
    this.code = code;
  }
}

const GRADES: readonly string[] = ["confirmed", "author-asserted", "inferred", "unknown"];
const KNOWN = [
  "schema",
  "id",
  "kind",
  "claim",
  "grade",
  "status",
  "sources",
  "scope",
  "owner",
  "checks",
  "ext",
] as const;

const schemaPath = new URL("../schema/item.schema.json", import.meta.url);
const validate = new Ajv2020({ allErrors: true }).compile(JSON.parse(readFileSync(schemaPath, "utf8")));

function yamlComments(source: string): string[] {
  const out: string[] = [];
  let prev = "";
  for (const token of new Lexer().lex(source)) {
    if (token.startsWith("#") && prev !== CST.SCALAR) out.push(token.slice(1));
    prev = token;
  }
  return out;
}

const FRONT_MATTER = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/;

export function parseItem(text: string): Item {
  if (Buffer.byteLength(text) > MAX_ITEM_BYTES) {
    throw new ItemError("too-large", `item is larger than ${MAX_ITEM_BYTES} bytes`);
  }
  const normalized = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const match = FRONT_MATTER.exec(normalized);
  if (!match) throw new ItemError("invalid-front-matter", "expected a front matter block delimited by --- lines");

  let data: unknown;
  try {
    data = parse(match[1] ?? "", { logLevel: "error" });
  } catch (e) {
    const pos = (e as { linePos?: { line: number; col: number }[] }).linePos?.[0];
    const where = pos ? ` at line ${pos.line + 1}:${pos.col}` : "";
    throw new ItemError("invalid-front-matter", `invalid YAML in front matter${where}`);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new ItemError("invalid-front-matter", "front matter must be a YAML mapping");
  }
  const fm = data as Record<string, unknown>;

  if (typeof fm["claim"] !== "string" || fm["claim"].trim() === "") {
    throw new ItemError("missing-claim", "item has no claim");
  }
  if (fm["grade"] !== undefined && !GRADES.includes(fm["grade"] as string)) {
    throw new ItemError("invalid-grade", `grade must be one of ${GRADES.join(", ")}`);
  }
  if (!validate(fm)) {
    const msg = (validate.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message}`).join("; ");
    throw new ItemError("invalid-schema", msg);
  }

  const extra: Record<string, unknown> = {};
  const known: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fm)) {
    if (k === "__proto__") throw new ItemError("invalid-front-matter", 'front matter key "__proto__" is not allowed');
    ((KNOWN as readonly string[]).includes(k) ? known : extra)[k] = v;
  }
  const body = normalized.slice(match[0].length).replace(/^\n/, "");
  const comments = yamlComments(match[1] ?? "");
  return { ...(known as Omit<Item, "body" | "extra">), body, extra, ...(comments.length > 0 ? { comments } : {}) };
}

export function serializeItem(item: Item): string {
  for (const k of Object.keys(item.extra)) {
    if (k === "__proto__" || (KNOWN as readonly string[]).includes(k)) {
      throw new ItemError("invalid-front-matter", `extra key "${k}" would overwrite a known front matter key`);
    }
  }
  const doc: Record<string, unknown> = {};
  for (const k of KNOWN) if (item[k] !== undefined) doc[k] = item[k];
  Object.assign(doc, item.extra);
  const yaml = stringify(doc, { lineWidth: 0 });
  return `---\n${yaml}---\n${item.body === "" ? "" : `\n${item.body}`}`;
}
