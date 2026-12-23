// Subscription tiers: the install's ordered list (`billing.tiers`, parsed by tierList.ts), read at
// call time like every other setting. Each tier has an id that never changes, a name, the Stripe
// recurring Price id it is sold at, a badge and the perks it unlocks (tierList.ts PERKS). Rank =
// position in the list, lowest first; a viewer holding several subscriptions is at the highest.
//
// Unset = exactly one tier, Supporter, with every perk — its price the setting
// stripe.supporterPriceId (Admin Panel → Stripe; env STRIPE_PRICE_SUPPORTER is its install-tier
// fallback), its badge the Subscriber badge — so an install with one tier behaves as before.
// What a price costs is read from Stripe (supporterPrice.ts).
//
// "Does this person's tier carry perk X" has ONE answer: hasPerk below. Staff and the bot keep every
// perk (their comp), however the tiers are set.

import { instanceResolve, instanceString } from "./instanceConfigServer.ts";
import { isStaff } from "./staff.ts";
import { parseTierList, SUPPORTER_ID, type Perk, type TierDef } from "./tierList.ts";

/** A tier id from the list (validated where it enters: isTierId). */
export type TierSlug = string;

export interface Tier {
  slug: TierSlug;
  name: string;
  /** Position in the list, 1 = lowest. */
  rank: number;
  /** Stripe Price ID; undefined while unset. */
  priceId: string | undefined;
  /** The badge holders wear; null = the Subscriber badge. */
  badgeId: number | null;
  perks: readonly Perk[];
  hidden: boolean;
}

function toTier(d: TierDef, i: number): Tier {
  const priceId = d.priceId ?? (d.id === SUPPORTER_ID ? instanceString("stripe.supporterPriceId")?.trim() || undefined : undefined);
  return { slug: d.id, name: d.name, rank: i + 1, priceId, badgeId: d.badgeId, perks: d.perks, hidden: d.hidden };
}

/** Every tier, lowest first, read now. */
export function tierList(): Tier[] {
  return parseTierList(instanceResolve("billing.tiers").value).map(toTier);
}

/** The tier with this id, or null (an inherited name is not a tier). */
export function tierById(id: string | null | undefined): Tier | null {
  if (typeof id !== "string") return null;
  return tierList().find((t) => t.slug === id) ?? null;
}

export function isTierId(id: unknown): id is TierSlug {
  return typeof id === "string" && tierById(id) !== null;
}

/** The highest-ranked of `slugs` by `order` (lowest first); null when none is a known tier. Pure
 *  over `order`, which defaults to the list read now. */
export function highestTier<S extends string = TierSlug>(slugs: readonly (string | null | undefined)[], order: readonly S[] = tierList().map((t) => t.slug) as unknown as readonly S[]): S | null {
  let best = -1;
  for (const s of slugs) best = Math.max(best, order.indexOf(s as S));
  return best >= 0 ? order[best]! : null;
}

export function tierByPriceId(priceId: string | null | undefined): Tier | null {
  if (!priceId) return null;
  return tierList().find((t) => t.priceId === priceId) ?? null;
}

/** Does tier `tier` carry `perk`? A tier no longer in the list carries nothing. */
export function tierHasPerk(tier: string | null | undefined, perk: Perk): boolean {
  return tierById(tier)?.perks.includes(perk) ?? false;
}

/** THE perk answer: does this person, holding `tier` (getActiveTier's answer), have `perk`? */
export function hasPerk(matrixId: string, tier: string | null | undefined, perk: Perk): boolean {
  return isStaff(matrixId) || tierHasPerk(tier, perk);
}

/** The ids of the tiers carrying `perk`: the parameter SQL readers filter a record's tier by. */
export function tiersWithPerk(perk: Perk): string[] {
  return tierList().filter((t) => t.perks.includes(perk)).map((t) => t.slug);
}

// The legacy row's "the viewer has their own subscription to manage" set: active, trialing,
// past_due (past_due until Stripe finally cancels). It is the BILLING question (/api/me `tier`, the
// Manage button) — perks are asked of subscriptions/entitlement.ts, where a trial entitles nothing.
const ACTIVE_SUB_STATUSES = ["active", "trialing", "past_due"] as const;

export function isActiveStatus(status: string | null | undefined): boolean {
  return (ACTIVE_SUB_STATUSES as readonly string[]).includes(status ?? "");
}
