import { NextRequest } from "next/server";
import pool from "@/lib/db";
import { auth } from "@/auth";
import { requireUser } from "@/app/lib/authGuard";
import { getStripe, stripeConfigured } from "@/app/lib/stripe";
import { tierList } from "@/app/lib/tiers";
import { tierPrice } from "@/app/lib/supporterPrice";
import { createTierChange } from "@/app/lib/tierChange";
import { createSlidingWindowLimiter } from "@/app/lib/rateLimit";
import { sameOriginRequest } from "@/app/lib/instanceAdminView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/billing/tier → { tiers: [{ id, name, amount, currency, perks }], card: { tier, next } | null }
//      The tiers a card subscription is sold at (not hidden, with a usable Stripe price, lowest
//      first) for the Support window; and, signed in, the tier the viewer's own card subscription
//      is at and a move down waiting for the period's end.
// POST /api/billing/tier { tier } → the change as tierChange.ts makes it. An intent at Stripe only:
//      tier and status are written by the webhook's reconcile, never here.

const isLimited = createSlidingWindowLimiter(60_000, 10);

const change = createTierChange({
  stripe: getStripe,
  tiers: tierList,
  subscriptionOf: async (matrixId) => {
    const { rows } = await pool.query<{ stripe_sub_id: string | null }>(
      `SELECT stripe_sub_id FROM site.subscriptions WHERE matrix_id = $1`, [matrixId]);
    return rows[0]?.stripe_sub_id ?? null;
  },
});

export async function GET() {
  if (!stripeConfigured()) return Response.json({ tiers: [], card: null }, { headers: { "Cache-Control": "no-store" } });
  const offered = await Promise.all(tierList().filter((t) => !t.hidden).map(async (t) => {
    const price = await tierPrice(t.slug);
    return price ? { id: t.slug, name: t.name, amount: price.amount, currency: price.currency, perks: [...t.perks] } : null;
  }));
  const session = await auth();
  const matrixId = session?.user?.id ?? null;
  const card = matrixId ? await change.cardTier(matrixId).catch(() => null) : null;
  return Response.json({ tiers: offered.filter((t) => t !== null), card }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  if (!stripeConfigured()) return new Response("Billing not configured", { status: 503 });
  // A move up charges the card at once: only this site's own pages may ask for one.
  if (!sameOriginRequest(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;
  if (isLimited(matrixId)) return new Response("Too many attempts — try again in a minute.", { status: 429, headers: { "Retry-After": "60" } });
  const body = (await req.json().catch(() => null)) as { tier?: unknown } | null;
  try {
    const r = await change.changeTier(matrixId, body?.tier);
    if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
    return Response.json(r);
  } catch (e) {
    const err = e as { type?: string; code?: string } | null;
    console.error("[billing] change tier: Stripe refused (%s %s)", err?.type ?? "error", err?.code ?? "");
    return Response.json({ error: "stripe" }, { status: 502 });
  }
}
