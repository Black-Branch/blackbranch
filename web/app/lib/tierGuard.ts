// The settings route's guard on `billing.tiers` (Admin Panel › Payments › Tiers). SERVER ONLY.
//
// A tier somebody holds cannot be deleted, only hidden: a record (any service) not ended, or an
// unexpired gift (gifts give Supporter, which cannot be removed at all). Nor can one a live channel
// is set to (Community › Channels). Nor can its Stripe price
// change while Stripe subscribers pay it: their subscriptions keep the old price at Stripe, and a
// price the list no longer names gives no tier — they would lose what they pay for.
import type Stripe from "stripe";
import { tierList } from "./tiers.ts";
import { instanceResolve, instanceString } from "./instanceConfigServer.ts";
import { getStripe, stripeConfigured } from "./stripe.ts";
import { parseTierList, tierListProblem, SUPPORTER_ID } from "./tierList.ts";
import { PLATFORM_PROVIDERS } from "./countsAsLevels.ts";

type Queryable = { query: <R extends object>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

/** Holders per tier id among `ids`: records not ended (or still open), and for Supporter the gifts.
 *  A Twitch, Kick or YouTube record holds while its access is open, whatever its status: Kick and
 *  YouTube never say a subscription ended, its time runs out (subscriptions/platformSubs.ts).
 *  `provider` null = every service. Also the Tiers place's holder counts (api/admin/tiers). */
export async function tierHolders(db: Queryable, ids: readonly string[], provider: string | null): Promise<Map<string, number>> {
  const { rows } = await db.query<{ tier: string; n: number }>(
    `SELECT tier, count(DISTINCT COALESCE(matrix_id, external_id))::int AS n FROM site.subscription_records
      WHERE tier = ANY($1::text[]) AND ($2::text IS NULL OR provider = $2)
        AND (access_until > now() OR (status IN ('pending', 'active', 'past_due', 'paused') AND provider <> ALL($3::text[])))
      GROUP BY tier`,
    [ids, provider, PLATFORM_PROVIDERS]);
  const out = new Map(rows.map((r) => [r.tier, r.n]));
  if (provider === null && ids.includes(SUPPORTER_ID)) {
    const g = await db.query<{ n: number }>(`SELECT count(DISTINCT recipient_matrix_id)::int AS n FROM site.gift_subscriptions WHERE expires_at > now()`);
    const n = g.rows[0]?.n ?? 0;
    if (n) out.set(SUPPORTER_ID, (out.get(SUPPORTER_ID) ?? 0) + n);
  }
  return out;
}

const people = (n: number) => (n === 1 ? "1 person holds it" : `${n} people hold it`);

/** A Stripe client for the commitments read, or null when Stripe is not set up (then there are none). */
export type StripeFor = () => Stripe | null;
const realStripe: StripeFor = () => (stripeConfigured() ? getStripe() : null);

/**
 * Subscriptions committed to each of `priceIds` but not yet at it — a move up waiting for its
 * payment (the subscription's pending_update) and a move down scheduled for the period's end (an
 * active schedule's later phase). Change tier writes these at Stripe only (tierChange.ts), so they
 * are read there: every active subscription and every live schedule, paged. Admin-only and only
 * when a priced tier is deleted or repriced. A failed read throws: no answer is not "nobody".
 */
async function committedAt(stripe: Stripe | null, priceIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!stripe || !priceIds.length) return out;
  const want = new Set(priceIds);
  const bump = (p: string | null | undefined, seen: Set<string>) => { if (p && want.has(p) && !seen.has(p)) { seen.add(p); out.set(p, (out.get(p) ?? 0) + 1); } };
  const idOf = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id ?? null);
  for await (const sub of stripe.subscriptions.list({ status: "active", limit: 100 })) {
    const seen = new Set<string>();
    for (const i of sub.pending_update?.subscription_items ?? []) bump(idOf(i.price as string | { id: string } | null), seen);
  }
  for await (const s of stripe.subscriptionSchedules.list({ limit: 100 })) {
    if (s.status !== "active" && s.status !== "not_started") continue;
    const seen = new Set<string>();
    const from = s.current_phase?.start_date ?? 0;
    for (const ph of s.phases) if (ph.start_date > from) for (const i of ph.items) bump(idOf(i.price as string | { id: string } | null), seen);
  }
  return out;
}

/** Why `next` (the value to store; undefined = the setting cleared, back to the one Supporter tier)
 *  cannot replace the list as it stands, or null. `supporterPrice` = stripe.supporterPriceId after
 *  the save (default: as it is now), the price a Supporter entry without its own falls to.
 *  @test-only exported for tierSystem.db.test.ts, which drives it with made-up lists; the route
 *  reaches it through tierSettingRefusal below. */
export async function tierListRefusal(db: Queryable, next: unknown, opts: { supporterPrice?: string | undefined; stripe?: StripeFor } = {}): Promise<string | null> {
  if (next !== undefined) {
    const problem = tierListProblem(next);
    if (problem) return problem;
  }
  const supporterPrice = "supporterPrice" in opts ? opts.supporterPrice?.trim() || undefined : instanceString("stripe.supporterPriceId")?.trim() || undefined;
  const now = tierList();
  const after = parseTierList(next ?? null);
  const kept = new Map(after.map((t) => [t.id, t]));
  const removed = now.filter((t) => !kept.has(t.slug));
  // The effective price after the save (Supporter's null still falls to stripe.supporterPriceId).
  const repriced = now.filter((t) => {
    const n = kept.get(t.slug);
    if (!n || !t.priceId) return false;
    const nextPrice = n.priceId ?? (n.id === SUPPORTER_ID ? supporterPrice : undefined);
    return nextPrice !== t.priceId;
  });
  if (!removed.length && !repriced.length) return null;
  // A channel set to a tier (community_rooms.see_tier, post_tier) would be left open to staff alone.
  if (removed.length) {
    const { rows } = await db.query<{ tier: string }>(
      `SELECT DISTINCT t.tier FROM site.community_rooms r
         CROSS JOIN LATERAL (VALUES (CASE WHEN r.see_rule = 'supporters' THEN r.see_tier END),
                                    (CASE WHEN r.post_rule = 'supporters' THEN r.post_tier END)) AS t(tier)
        WHERE NOT r.archived AND t.tier = ANY($1::text[])`, [removed.map((t) => t.slug)]);
    const set = removed.find((t) => rows.some((r) => r.tier === t.slug));
    if (set) return `${set.name} cannot be deleted: a channel is set to it.`;
  }
  // A waiting move up or a scheduled move down to a tier holds it as surely as a record does.
  const prices = [...removed, ...repriced].flatMap((t) => (t.priceId ? [t.priceId] : []));
  let committed: Map<string, number>;
  try { committed = await committedAt((opts.stripe ?? realStripe)(), prices); } catch { return "Stripe unreachable: try again"; }
  const pending = (t: { priceId?: string }) => (t.priceId ? committed.get(t.priceId) ?? 0 : 0);
  if (removed.length) {
    const held = await tierHolders(db, removed.map((t) => t.slug), null);
    const first = removed.find((t) => (held.get(t.slug) ?? 0) + pending(t) > 0);
    if (first) return `${first.name} cannot be deleted: ${people((held.get(first.slug) ?? 0) + pending(first))}. Hide it instead.`;
  }
  if (repriced.length) {
    const held = await tierHolders(db, repriced.map((t) => t.slug), "stripe");
    const first = repriced.find((t) => (held.get(t.slug) ?? 0) + pending(t) > 0);
    if (first) return `${first.name}'s price cannot change: ${people((held.get(first.slug) ?? 0) + pending(first))} at it. Add a new tier instead.`;
  }
  return null;
}

/** The settings route's guard for the keys that move a tier: the list itself, and the Supporter
 *  price a Supporter entry without its own price falls to. `value` undefined = the setting cleared
 *  (for the price: back to the environment's, which wins anyway when set). */
export async function tierSettingRefusal(db: Queryable, key: string, value: unknown, opts: { stripe?: StripeFor; envPrice?: string } = {}): Promise<string | null> {
  if (key === "billing.tiers") return tierListRefusal(db, value, { stripe: opts.stripe });
  if (key !== "stripe.supporterPriceId") return null;
  const envPrice = "envPrice" in opts ? opts.envPrice : process.env.STRIPE_PRICE_SUPPORTER;
  const nextPrice = value === undefined ? envPrice : typeof value === "string" ? value : undefined;
  // The list as it stands, with only the fallback price moved.
  const list = JSON.stringify(parseTierList(instanceResolve("billing.tiers").value));
  return tierListRefusal(db, list, { supporterPrice: nextPrice, stripe: opts.stripe });
}
