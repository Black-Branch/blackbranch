// Change tier (POST /api/billing/tier): a card subscriber moves to another tier. SERVER ONLY.
//
// This writes an INTENT at Stripe and nothing else: never tier or status here. The tier changes
// only when Stripe's subscription carries the new price, and the webhook's reconcile
// (subscriptionSync.ts → writeTransition) maps that price to the tier, as it does for every month.
//   • Up: the price changes with `proration_behavior: always_invoice` (the rest of the month at the
//     difference, charged at once) and `payment_behavior: pending_if_incomplete` — Stripe applies
//     the new price only once that invoice is paid; until then the subscription keeps the old one,
//     so a move up before payment gives nothing more. The paid invoice is credited once
//     (subRenewal.ts kind "change").
//   • Down: a subscription schedule whose next phase starts at the current period's end, so the
//     price paid for, and with it the tier, holds until then. end_behavior "release" hands the
//     subscription back once the new price is on.
//   • Back to the tier it is at: a pending move down is released (nothing else changes).
import type Stripe from "stripe";
import type { Tier } from "./tiers.ts";
import { stripeRenewalOff } from "./subscriptions/stripeRecords.ts";

export type ChangeResult =
  | { ok: true; kind: "up"; applied: boolean; payUrl: string | null }
  | { ok: true; kind: "down"; at: string }
  | { ok: true; kind: "kept" }
  | { ok: false; status: number; error: string };

type Deps = {
  stripe: () => Stripe;
  /** The viewer's own card subscription id (site.subscriptions), or null. */
  subscriptionOf: (matrixId: string) => Promise<string | null>;
  tiers: () => Tier[];
};

const refuse = (status: number, error: string): ChangeResult => ({ ok: false, status, error });
const idOf = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id ?? null);

/** The current period's end of a subscription (the item's, on newer API versions). */
function periodEnd(sub: Stripe.Subscription): number | null {
  return (sub.items.data[0] as { current_period_end?: number } | undefined)?.current_period_end
    ?? (sub as unknown as { current_period_end?: number }).current_period_end ?? null;
}

export function createTierChange(deps: Deps) {
  /** The viewer's card subscription's tier now, and a move down waiting for the period's end. */
  async function cardTier(matrixId: string): Promise<{ tier: string | null; next: { tier: string; at: string } | null } | null> {
    const subId = await deps.subscriptionOf(matrixId);
    if (!subId) return null;
    const stripe = deps.stripe();
    const sub = await stripe.subscriptions.retrieve(subId);
    // Renewal off: nothing to change (changeTier refuses), so the Support window offers no Change tier.
    if ((sub.status !== "active" && sub.status !== "past_due" && sub.status !== "trialing") || stripeRenewalOff(sub)) return null;
    const tiers = deps.tiers();
    const byPrice = (p: string | null | undefined) => tiers.find((t) => t.priceId === p)?.slug ?? null;
    const tier = byPrice(sub.items.data[0]?.price?.id);
    const scheduleId = idOf(sub.schedule as string | { id: string } | null);
    if (!scheduleId) return { tier, next: null };
    const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId);
    // The phase after the one paid for: by the subscription's own period, never this machine's clock
    // (a test clock, or a clock that drifts, would otherwise read the paid phase as "later").
    const end = periodEnd(sub);
    const later = end == null ? undefined : schedule.phases.find((p) => p.start_date >= end);
    const price = later?.items[0]?.price;
    const nextTier = byPrice(typeof price === "string" ? price : price?.id);
    return { tier, next: later && nextTier && nextTier !== tier ? { tier: nextTier, at: new Date(later.start_date * 1000).toISOString() } : null };
  }

  /** Move `matrixId`'s card subscription to tier `target` (an id from the list). */
  async function changeTier(matrixId: string, target: unknown): Promise<ChangeResult> {
    const tiers = deps.tiers();
    const to = typeof target === "string" ? tiers.find((t) => t.slug === target) : undefined;
    if (!to) return refuse(400, "bad_tier");
    const subId = await deps.subscriptionOf(matrixId);
    if (!subId) return refuse(404, "no_subscription");
    const stripe = deps.stripe();
    const sub = await stripe.subscriptions.retrieve(subId);
    if (sub.status !== "active") return refuse(409, sub.status === "trialing" ? "trialing" : "not_active");
    // Renewal switched off: the subscription ends at the period's end, so there is no next month to
    // move — a move up would charge for a tier that stops with it. Renewal goes back on first.
    if (stripeRenewalOff(sub)) return refuse(409, "renewal_off");
    if (sub.pending_update) return refuse(409, "change_pending");
    const item = sub.items.data[0];
    const currentPrice = item?.price?.id ?? null;
    const from = tiers.find((t) => t.priceId === currentPrice);
    if (!item || !from) return refuse(409, "unknown_price");
    const scheduleId = idOf(sub.schedule as string | { id: string } | null);

    if (to.slug === from.slug) {
      if (scheduleId) await stripe.subscriptionSchedules.release(scheduleId);
      return { ok: true, kind: "kept" };
    }
    if (to.hidden) return refuse(400, "bad_tier");
    if (!to.priceId) return refuse(409, "no_price");

    if (to.rank > from.rank) {
      const updated = await stripe.subscriptions.update(sub.id, {
        items: [{ id: item.id, price: to.priceId }],
        proration_behavior: "always_invoice",
        payment_behavior: "pending_if_incomplete",
        expand: ["latest_invoice"],
      });
      // A waiting move down is dropped once the move up is asked for (its next phase would undo
      // it), and only then: a move up Stripe refused leaves the move down standing.
      if (scheduleId) await stripe.subscriptionSchedules.release(scheduleId);
      const inv = updated.latest_invoice && typeof updated.latest_invoice === "object" ? updated.latest_invoice : null;
      const applied = !updated.pending_update;
      return { ok: true, kind: "up", applied, payUrl: applied ? null : inv?.hosted_invoice_url ?? null };
    }

    const end = periodEnd(sub);
    if (!end) return refuse(409, "unknown_period");
    const schedule = scheduleId
      ? await stripe.subscriptionSchedules.retrieve(scheduleId)
      : await stripe.subscriptionSchedules.create({ from_subscription: sub.id });
    // The phase in effect: the schedule's own answer (its clock, a test clock included), else the first.
    const start = schedule.current_phase?.start_date ?? schedule.phases[0]?.start_date;
    if (start == null) return refuse(409, "unknown_period");
    await stripe.subscriptionSchedules.update(schedule.id, {
      end_behavior: "release",
      phases: [
        { items: [{ price: currentPrice!, quantity: 1 }], start_date: start, end_date: end, proration_behavior: "none" },
        { items: [{ price: to.priceId, quantity: 1 }], duration: { interval: "month", interval_count: 1 }, proration_behavior: "none" },
      ],
    });
    return { ok: true, kind: "down", at: new Date(end * 1000).toISOString() };
  }

  return { cardTier, changeTier };
}
