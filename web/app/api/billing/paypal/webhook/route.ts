import { NextRequest } from "next/server";
import { paypalModuleOn, paypalWebhookConfigured, verifyPaypalWebhook } from "@/app/lib/paypalClient";
import { applyPaypalEvent, type PaypalEvent } from "@/app/lib/paypalWebhookApply";
import { keepMoneyEvent, keptProviderEvent } from "@/app/lib/moneyHold";
import { plausiblePaypalDelivery } from "@/app/lib/paypalSubscriptions";
import { createSlidingWindowLimiter, ipKey } from "@/app/lib/rateLimit";

export const runtime = "nodejs";

const isVerifyLimited = createSlidingWindowLimiter(60_000, 30);

// POST /api/billing/paypal/webhook — PayPal webhook receiver, the ONLY writer
// of PayPal payment state, and — through the PayPal subscription adapter
// (subscriptions/paypal.ts → the one transition function), only after the
// signature check below — of PayPal subscription state. The PayPal app's
// webhook registration must subscribe to PAYMENT.CAPTURE.COMPLETED,
// PAYMENT.CAPTURE.REFUNDED, CUSTOMER.DISPUTE.RESOLVED and
// PAYMENT.CAPTURE.REVERSED (tips), and for subscriptions to
// BILLING.SUBSCRIPTION.* (CREATED, ACTIVATED, UPDATED, EXPIRED, CANCELLED,
// SUSPENDED, PAYMENT.FAILED), PAYMENT.SALE.COMPLETED, PAYMENT.SALE.REFUNDED and
// PAYMENT.SALE.REVERSED — a type that is handled below but not subscribed is
// never delivered (a lost-dispute reversal, for one). An unsubscribed type
// that does arrive falls to the `default: break;` below, so nothing breaks
// either way.
export async function POST(req: NextRequest) {
  // PayPal switched off (Payments → Connections): "not found" before anything is read; PayPal retries a
  // non-2xx delivery 25 times over about three days, so switching back on in time loses nothing.
  if (!paypalModuleOn()) return new Response("Not found", { status: 404 });
  if (!paypalWebhookConfigured()) {
    console.error("[paypal] webhook not configured — PAYPAL_WEBHOOK_ID missing");
    return new Response("Webhook not configured", { status: 503 });
  }

  // Cheap refusals first: PayPal's verify endpoint is a network call per request, so a POST that
  // cannot be a PayPal delivery — no transmission headers, or a certificate URL that is not
  // PayPal's — is answered 400 before PayPal is ever asked (security review, 2026-10-21).
  if (!plausiblePaypalDelivery(req.headers)) {
    console.warn("[paypal] webhook refused before verification: missing transmission headers or a cert_url outside paypal.com");
    return new Response("bad signature", { status: 400 });
  }

  // A plausible delivery still costs a token fetch and a verify call at PayPal, so each address
  // gets 30 a minute — far above PayPal's own rate to one site. A limited one answers 429, which
  // PayPal retries like any non-2xx.
  if (isVerifyLimited(ipKey(req))) {
    console.warn("[paypal] webhook refused before verification: address over its verify limit");
    return new Response("slow down", { status: 429, headers: { "Retry-After": "60" } });
  }

  const raw = await req.text(); // RAW body — verification needs the exact bytes, never logged

  // verifyPaypalWebhook THROWS on a PayPal-side outage (a non-200 from
  // PayPal's own verify endpoint) and RETURNS false on an unparseable body or
  // a status that isn't exactly "SUCCESS". Those are different failures and
  // must answer differently — a throw is PayPal's own outage and must 500 so
  // PayPal retries; `false` is a forged or malformed delivery and must 400 so
  // PayPal stops. Kept in this one try/catch, apart from the handler
  // dispatch's own try/catch below, so neither failure can be mistaken for
  // the other.
  let verified: boolean;
  try {
    verified = await verifyPaypalWebhook({ headers: req.headers, rawBody: raw });
  } catch (e) {
    console.error("[paypal] webhook verification errored (PayPal-side failure): %s", (e as Error).message);
    return new Response("verification error", { status: 500 });
  }
  if (!verified) {
    console.warn("[paypal] webhook signature verification failed");
    return new Response("bad signature", { status: 400 });
  }

  const event = JSON.parse(raw) as PaypalEvent;

  // While an update has the front door closed (moneyHold.ts, task 79): the verified bytes are KEPT on
  // disk — nothing written, nothing announced — and PayPal is answered ok only once they are; the
  // replay applies them through applyPaypalEvent once the door opens. A line that cannot be written
  // answers 503 (PayPal retries a non-2xx).
  let kept;
  try { kept = keepMoneyEvent("paypal", `paypal:${event.id}`, () => ({ raw: keptProviderEvent(raw) })); }
  catch (e) {
    console.error("[money-hold] paypal %s %s could NOT be kept while the front door is closed (%s) — answered 503", event.event_type, event.id, (e as { code?: string }).code ?? "error");
    return new Response("Updating — try again later", { status: 503, headers: { "Retry-After": "120" } });
  }
  if (kept) return new Response("ok");

  try {
    await applyPaypalEvent(event);
  } catch (e) {
    // 500 so PayPal retries — never silently drop a tip, the same rule the
    // Stripe webhook runs on (app/api/billing/webhook/route.ts:112-116).
    console.error("[paypal] handler failed for %s: %s", event.event_type, (e as Error).message);
    return new Response("handler error", { status: 500 });
  }

  return new Response("ok");
}
