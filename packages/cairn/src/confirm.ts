import type { Item } from "./item.ts";
import { SHA } from "./text.ts";

export type Review = {
  id: number;
  user: string;
  state: string;
  type: "User" | "Bot";
  commit_id?: string;
  author_association?: string;
};
export type Confirmation = { item: string; ok: boolean; reason?: string; commit?: string; reviewer?: string };
export type Context = { repo: string; pr: number };

const REVIEW_URI = /^github:\/\/([^/]+\/[^/]+)\/pull\/(\d+)#pullrequestreview-(\d+)$/;
const ELIGIBLE = ["OWNER", "MEMBER", "COLLABORATOR"];
const DECIDING = ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"];

export function parseReviewUri(item: Item): { repo: string; pr: number; review: number } | null {
  const by = Object.hasOwn(item.extra, "confirmed-by") ? item.extra["confirmed-by"] : undefined;
  const m = typeof by === "string" ? REVIEW_URI.exec(by) : null;
  return m ? { repo: m[1] as string, pr: Number(m[2]), review: Number(m[3]) } : null;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function check(item: Item, reviews: Review[], drafterLogin: string, ctx: Context): Confirmation {
  const name = item.id;
  const fail = (reason: string): Confirmation => ({ item: name, ok: false, reason });
  if (drafterLogin === "") return fail("drafter unknown");
  const uri = parseReviewUri(item);
  if (uri === null) return fail("confirmed-by is not a review URI");
  if (!same(uri.repo, ctx.repo)) return fail("review is on a different repository");
  if (uri.pr !== ctx.pr) return fail("review is on a different pull request");
  const review = reviews.find((r) => r.id === uri.review);
  if (review === undefined) return fail("review not found");
  if (review.state !== "APPROVED") return fail("review is not an approval");
  if (review.type !== "User") return fail("reviewer is not a user account");
  if (typeof review.user !== "string" || review.user === "") return fail("reviewer unknown");
  if (same(review.user, drafterLogin)) return fail("reviewer is the drafter");
  if (!ELIGIBLE.includes(review.author_association ?? ""))
    return fail("reviewer is not an owner, member or collaborator");
  if (typeof review.commit_id !== "string" || !SHA.test(review.commit_id)) return fail("review has no valid commit");
  const latest = reviews
    .filter((r) => typeof r.user === "string" && same(r.user, review.user) && DECIDING.includes(r.state))
    .reduce((a, b) => (b.id > a.id ? b : a));
  if (latest.state !== "APPROVED") return fail("approval was superseded by a later review");
  return { item: name, ok: true, commit: review.commit_id, reviewer: review.user };
}

export function verifyConfirmations(
  items: Item[],
  reviews: Review[],
  drafterLogin: string,
  ctx: Context,
): Confirmation[] {
  return items.filter((i) => i.grade === "confirmed").map((i) => check(i, reviews, drafterLogin, ctx));
}
