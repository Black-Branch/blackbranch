import { NextRequest } from "next/server";
import { auth } from "@/auth";
import { paypalConfigured, capturePaypalOrder, paypalRefusalOf } from "@/app/lib/paypalClient";
import { createSlidingWindowLimiter, ipKey } from "@/app/lib/rateLimit";
import { logPaypalRefusal, logPaypalCapture } from "@/app/lib/paypalTrace";

export const runtime = "nodejs";

// Module scope, like isPaypalOrderLimited in ../order/route.ts — a limiter
// created per-request would start from an empty map every time and never
// actually limit anything.
const isPaypalCaptureLimited = createSlidingWindowLimiter(10 * 60_000, 10);

// POST /api/billing/paypal/capture { orderId } → { ok: true } | { ok: true, held: "echeck" | "review" }
//
// createPaypalOrder mints an order with intent:"CAPTURE", but approving it in
// the browser does NOT capture it — PayPal requires a separate, credentialed
// call. `onApprove` on the client posts here, and this route makes that call
// server-side (the credentials stay on our side, so a failed capture is
// something we can see and log rather than something that dies in a tab).
//
// This route writes NOTHING to the database. No status flip, no grant, no
// celebration, no payment_events row. The webhook
// (app/api/billing/paypal/webhook/route.ts) is the ONLY writer of PayPal
// payment state — this route's only job is to tell PayPal to take the money
// the order route already promised; the webhook records the tip once PayPal
// confirms it. Pinned by captureRoute.test.ts's source scan (no pool.query,
// no INSERT, no UPDATE, no broadcastChatEvent).
//
// Every refusal it answers leaves one `[paypal]` journal line (lib/paypalTrace.ts — task 89: five
// refused tips in a night left not one): which check refused, PayPal's order id once it is known to
// be one, and PayPal's status, issue code and debug id when PayPal answered. A failed capture also
// tells the button whether money can have moved (`charged`: "no" | "unknown"), so the tipper is
// told "you were not charged" only where that is true.
export async function POST(req: NextRequest) {
  if (!paypalConfigured()) return new Response("Billing not configured", { status: 503 });

  const body = await req.json().catch(() => null);
  const orderId = typeof body?.orderId === "string" ? body.orderId : "";
  // 17 uppercase-alnum characters — the shape of real PayPal order ids.
  // Reject anything else before it costs rate-limit budget or a call to PayPal.
  if (!/^[A-Z0-9]{17}$/.test(orderId)) {
    logPaypalRefusal("capture", "bad_order_id", {});
    return new Response("Bad order id", { status: 400 });
  }

  const session = await auth();
  const matrixId = session?.user?.id ?? null;

  // Same throttle shape as the order route: guests are accepted, keyed on
  // the signed-in user else the client IP.
  if (isPaypalCaptureLimited(matrixId ?? ipKey(req))) {
    logPaypalRefusal("capture", "rate_limited", { order: orderId });
    return new Response("Too many attempts — try again in a few minutes.", { status: 429 });
  }

  let result: Awaited<ReturnType<typeof capturePaypalOrder>>;
  try {
    result = await capturePaypalOrder(orderId);
  } catch (e) {
    // Never the caught error's message, and never the response body
    // capturePaypalOrder read — both can carry payer fields. Only the order
    // id and what paypalRefusalOf keeps (status, a shape-checked issue code
    // and debug id).
    const r = paypalRefusalOf(e);
    logPaypalRefusal("capture", "paypal_refused", { order: orderId, call: r.call, paypal_status: r.status, issue: r.issue, debug_id: r.debugId, charged: r.charged });
    return Response.json({ error: "capture_failed", charged: r.charged }, { status: 502 });
  }

  // A 2xx can still be a refusal or a hold (task 124): PayPal answered, so its capture status says
  // what happened. DECLINED/FAILED: no money moved. PENDING: PayPal holds it; the webhook completes
  // it when PayPal releases it. COMPLETED, or a status we cannot read, answers as before.
  const fields = { order: orderId, capture_status: result.status, reason: result.reason };
  if (result.status === "DECLINED" || result.status === "FAILED") {
    logPaypalRefusal("capture", "capture_declined", { ...fields, charged: "no" });
    return Response.json({ error: "capture_failed", charged: "no" }, { status: 502 });
  }
  logPaypalCapture(fields);
  if (result.status === "PENDING") return Response.json({ ok: true, held: result.reason === "ECHECK" ? "echeck" : "review" });
  return Response.json({ ok: true });
}
