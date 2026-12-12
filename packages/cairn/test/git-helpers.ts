import { type Item } from "../src/item.ts";

export const ID1 = "11111111-1111-4111-8111-111111111111";

export const mkItem = (id: string = ID1, over: Partial<Item> = {}, extra: Record<string, unknown> = {}): Item => ({
  schema: 1,
  id,
  kind: "fact",
  claim: "The widget retries twice.",
  grade: "inferred",
  status: "open",
  sources: [{ uri: "https://example.com/doc", retrieved: "2026-01-01" }],
  body: "Body text.\n",
  extra: { "drafted-by": "agent", ...extra },
  ...over,
});
