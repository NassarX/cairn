import { sha256Hex } from "./digest.ts";

export const SHA = /^[0-9a-f]{40}$/;

export const CONTROLS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

const CONTROLS_ALL = new RegExp(CONTROLS.source, "g");

export const stripControls = (text: string): string => text.replace(CONTROLS_ALL, "?");

export const firstLine = (text: string): string => stripControls(text.trim().split(/\r?\n/)[0] ?? "");

export const errorText = (e: unknown): string => firstLine(e instanceof Error ? e.message : String(e)) || "error";

const MAX_SLUG = 80;

export function slugify(text: string, hashInput: string, keep: number): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= MAX_SLUG) return slug;
  return `${slug.slice(0, keep).replace(/-+$/, "")}-${sha256Hex(hashInput).slice(0, 8)}`;
}
