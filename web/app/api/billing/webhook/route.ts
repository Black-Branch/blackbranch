import { getStripe, stripeModuleOn } from "@/app/lib/stripe";
import { applyStripeEvent } from "@/app/lib/stripeWebhookApply";
import { keepMoneyEvent, keptProviderEvent } from "@/app/lib/moneyHold";
import { NextRequest } from "next/server";
import type Stripe from "stripe";
import { instanceString } from "@/app/lib/instanceConfigServer";

export const runtime = "nodejs";

// POST /api/billing/webhook — Stripe webhook receiver.
// Verifies the signature against STRIPE_WEBHOOK_SECRET, then hands Stripe's
// subscription state to the ONE transition function (subscriptions/state.ts
// writeTransition, through subscriptionSync.ts), the only writer of
// subscription tier/status, called only from provider-verified paths — this
// route, after the signature check, is Stripe's. The checkout redirect is never
// trusted to grant a sub.
export async function POST(req: NextRequest) {
  // Card payments switched off (Payments → Connections): "not found", before anything is read — Stripe
  // keeps a non-2xx event and retries it for about three days, so switching back on in time loses
  // nothing. On the owner's chain-built database an absent switch reads ON (instanceConfigServer).
  if (!stripeModuleOn()) return new Response("Not found", { status: 404 });
  const secret = instanceString("stripe.webhookSecret");
  if (!secret) return new Response("Webhook not configured", { status: 503 });
  const sig = req.headers.get("stripe-signature");
  if (!sig) return new Response("No signature", { status: 400 });

  const stripe = getStripe();
  const raw = await req.text(); // raw body required for signature verification
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(raw, sig, secret);
  } catch {
    return new Response("Bad signature", { status: 400 });
  }

  // While an update has the front door closed (moneyHold.ts, task 79): the verified bytes are KEPT on
  // disk — nothing written, nothing announced — and Stripe is answered ok only once they are; the
  // replay applies them through applyStripeEvent once the door opens. Kept means not written: a
  // rollback restores the database, never the journal. A line that cannot be written answers 503
  // (Stripe retries).
  let kept;
  try { kept = keepMoneyEvent("stripe", `stripe:${event.id}`, () => ({ raw: keptProviderEvent(raw) })); }
  catch (e) {
    console.error("[money-hold] stripe %s %s could NOT be kept while the front door is closed (%s) — answered 503", event.type, event.id, (e as { code?: string }).code ?? "error");
    return new Response("Updating — try again later", { status: 503, headers: { "Retry-After": "120" } });
  }
  if (kept) return Response.json({ received: true });

  try {
    await applyStripeEvent(event);
  } catch (e) {
    // 500 so Stripe retries — never silently drop a billing event.
    console.error("[billing webhook]", event.type, e);
    return new Response("Handler error", { status: 500 });
  }

  return Response.json({ received: true });
}
