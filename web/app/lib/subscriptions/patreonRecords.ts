// Patreon membership → subscription record: the Patreon adapter's mapping (task 71; subscription
// sources spec §5.3, with the money rules of 2026-11 in place of its D10). Pure. The adapter
// (patreon.ts) reads the member from Patreon with the creator's token and hands it here; the
// transition function writes what comes back. Nothing here reads a webhook body's state.
//
// The rule: ENTITLEMENT COMES FROM A PAID PERIOD, NEVER FROM INTENT.
//   • active_patron whose last charge is Paid → active until the end of the period that charge paid
//     for (the earlier of Patreon's next charge date and the charge date + its cadence), plus
//     RENEWAL_BRIDGE_DAYS: Patreon charges a renewal ON the next charge date and its "paid" reaches
//     the site some time after, so without the bridge every patron's perks would blink off at each
//     renewal. A renewal that is declined arrives as a decline and ends access at once (below).
//   • Pending, a free trial, a gifted membership with no charge, no charge at all → pending (never
//     entitles). (Spec D10 — free trials count — is superseded: a trial is not a payment.) A trial
//     started on top of a paid period keeps only that period, at the tier it was paid at (below).
//   • declined_patron → past_due with access that ended when the unpaid period began (the declined
//     charge's date) — not Stripe's dunning grace: Patreon reports the decline itself.
//   • Refunded / Fraud / Deleted last charge → ended.
//   • former_patron (cancelled) whose last charge is Paid → keeps the period it paid for, no bridge.
//   • A member Patreon no longer has → ended.
// The site tier comes ONLY from the streamer's map (`patreon.tierMap`: Patreon tier id → site tier);
// a tier the map does not name gives nothing, so an empty map — the default — gives no perks at all.
import { TIERS, highestTier, type TierSlug } from "../tiers.ts";
import type { NormalStatus, Observation } from "./types.ts";

/** A Patreon member as patreonApi.ts parses it (JSON:API → these fields; nothing else is kept). */
export type PatreonMember = {
  memberId: string;
  userId: string | null;
  campaignId: string | null;
  patronStatus: string | null;
  lastChargeStatus: string | null;
  lastChargeDate: string | null;
  nextChargeDate: string | null;
  pledgeCadence: number | null;
  isFreeTrial: boolean;
  isGifted: boolean;
  tierIds: string[];
};

/** Patreon tier id → site tier. */
export type PatreonTierMap = Partial<Record<string, TierSlug>>;

/** Days past a renewing patron's paid period that access runs while Patreon's word on the renewal
 *  charge is on its way (see the header).
 *  @test-only exported so the tests pin the bridge to its one value; patreonObservation (this file) adds it. */
export const RENEWAL_BRIDGE_DAYS = 3;

const DAY = 86_400_000;
const TIER_ID = /^[0-9]{1,20}$/;
const MAX_TIERS = 500;

const date = (s: string | null | undefined): Date | null => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** `months` calendar months later, the Postgres way (Jan 31 + 1 month = Feb 28). */
function plusMonths(d: Date, months: number): Date {
  const out = new Date(d.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** The `patreon.tierMap` value, checked: Patreon-shaped tier ids, known site tiers (own properties
 *  only), at most MAX_TIERS entries (more is refused whole). Accepts JSON text or the object.
 *  Anything else is an empty map, which gives nothing. */
export function parsePatreonTierMap(raw: unknown): PatreonTierMap {
  let v: unknown = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return {}; }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > MAX_TIERS) return {};
  const out: PatreonTierMap = {};
  for (const [id, slug] of entries) {
    if (!TIER_ID.test(id) || typeof slug !== "string" || !Object.hasOwn(TIERS, slug)) continue;
    out[id] = slug as TierSlug;
  }
  return out;
}

/** The highest site tier the member's Patreon tiers are mapped to, or null. `order` (lowest first)
 *  is the product's unless a test ranks a second tier. */
function mappedTier(tierIds: readonly string[], map: PatreonTierMap, order?: readonly string[]): TierSlug | null {
  return highestTier(tierIds.map((id) => (Object.hasOwn(map, id) ? map[id] : null)), order as readonly TierSlug[] | undefined);
}

/** A stored tier slug if it is one of the product's (or the test's `order`), else null. */
function knownTier(slug: string | null, order?: readonly string[]): TierSlug | null {
  return highestTier([slug], order as readonly TierSlug[] | undefined);
}

/** The end of the period a charge on `charged` paid for. */
function paidUntil(charged: Date, next: Date | null, cadence: number | null): Date {
  const months = Number.isInteger(cadence) && cadence! >= 1 && cadence! <= 12 ? cadence! : 1;
  const byCadence = plusMonths(charged, months);
  return next && next.getTime() > charged.getTime() && next.getTime() < byCadence.getTime() ? next : byCadence;
}

/**
 * One Patreon membership as an observation (see the header). `member` null = Patreon has no such
 * member any more. `prior` is the record as it stands (its period end is kept for display when the
 * member is gone).
 */
export function patreonObservation(
  member: PatreonMember | null,
  ctx: {
    memberId: string; tierMap: PatreonTierMap; observedAt: Date;
    /** The record as it stands: its paid period, and the tier and status that period was written with. */
    prior: { periodEnd: Date | null; tier?: string | null; status?: string } | null;
    order?: readonly string[];
  },
): Observation {
  const base = { provider: "patreon" as const, externalId: ctx.memberId, observedAt: ctx.observedAt };
  if (!member) {
    return { ...base, tier: null, status: "ended", providerStatus: "missing", renews: false,
      periodEnd: ctx.prior?.periodEnd ?? null, accessUntil: null };
  }
  const tier = mappedTier(member.tierIds, ctx.tierMap, ctx.order);
  const charge = (member.lastChargeStatus ?? "").toLowerCase();
  const charged = date(member.lastChargeDate);
  const next = date(member.nextChargeDate);
  const providerStatus = `${member.patronStatus ?? "none"}/${member.lastChargeStatus ?? "none"}${member.isFreeTrial ? "/trial" : ""}`;
  const out = (status: NormalStatus, renews: boolean, periodEnd: Date | null, accessUntil: Date | null, as: TierSlug | null = tier): Observation =>
    ({ ...base, accountRef: member.userId, tier: as, status, providerStatus, renews, periodEnd, accessUntil });

  if (charge === "refunded" || charge === "fraud" || charge === "deleted") return out("ended", false, null, null);
  const paid = charge === "paid" && charged !== null;

  if (member.patronStatus === "active_patron" && member.isFreeTrial) {
    // A FREE TRIAL is not a payment: the trial's tier gives nothing. Its last charge, if Paid, is
    // from before the trial, and Patreon's member read does not say which tier that charge paid for.
    // What is owed is the period that charge paid for, at the tier it was paid at — known only from
    // the record written before the trial (an active record whose period ends within this charge's
    // cycle): that record's tier — whatever the trial's tier maps to, higher or lower — to that
    // period's end, no bridge. Not known (linked during the trial; an earlier charge's record; a
    // record that did not entitle) → nothing: the lower, known entitlement, never the trial's.
    if (!paid) return out("pending", true, next, null, null);
    const cycleEnd = paidUntil(charged, null, member.pledgeCadence);
    const p = ctx.prior;
    const priorEnd = p?.periodEnd ? new Date(p.periodEnd) : null;
    const sameCharge = priorEnd !== null && priorEnd.getTime() > charged.getTime() && priorEnd.getTime() <= cycleEnd.getTime();
    const owed = sameCharge && p?.status === "active" ? knownTier(p.tier ?? null, ctx.order) : null;
    if (!owed) return out("pending", true, next, null, null);
    return out("active", true, priorEnd, priorEnd, owed);
  }
  // A charge that is NOT paid (an upgrade declined or pending mid-period) stacked on a period that
  // WAS paid: the record written from that paid charge still runs past the unpaid charge's date. Its
  // tier, to its end, no bridge — never the unpaid tier, never longer. A renewal declined at the
  // period's end leaves nothing (that period is over).
  const carried = (): { tier: TierSlug; end: Date } | null => {
    const p = ctx.prior;
    const end = p?.periodEnd ? new Date(p.periodEnd) : null;
    const known = p?.status === "active" ? knownTier(p.tier ?? null, ctx.order) : null;
    if (!end || !known) return null;
    return !charged || end.getTime() > charged.getTime() ? { tier: known, end } : null;
  };
  if (member.patronStatus === "active_patron") {
    if (!paid) {
      const c = carried();
      return c ? out("active", true, c.end, c.end, c.tier) : out("pending", true, next, null);
    }
    const end = paidUntil(charged, next, member.pledgeCadence);
    return out("active", true, end, new Date(end.getTime() + RENEWAL_BRIDGE_DAYS * DAY));
  }
  if (member.patronStatus === "declined_patron") {
    // The declined charge opened a period nobody paid for: access ends when it began — or, for a
    // declined upgrade, when the period paid before it ends.
    const c = carried();
    return c ? out("past_due", true, c.end, c.end, c.tier) : out("past_due", true, charged, charged ?? ctx.observedAt);
  }
  if (member.patronStatus === "former_patron" && paid) {
    const end = paidUntil(charged, next, member.pledgeCadence);
    return out("active", false, end, end);
  }
  return out("ended", false, null, null);
}
