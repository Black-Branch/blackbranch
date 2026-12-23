// Task 89 item 1, the button's half: what a person is told when PayPal or our capture refuses, and
// the one row each refused step leaves in site.client_errors (source "paypal"). The row carries the
// step and PayPal's code / message CLASS only — never PayPal's own text, which can name the payer.
// The sentence says "You were not charged" only where no money can have moved; otherwise it says
// to check PayPal (or Venmo) before trying again, so nobody pays twice.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/support/paypalOutcome.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { paypalErrorClass, paypalTrace, notChargedSentence, unsureSentence, captureCharged, captureHeld, heldSentence } from "./paypalOutcome.ts";

test("PayPal's error text becomes a class and, when it carries one, PayPal's UPPER_CASE code — nothing else", () => {
  assert.deepEqual(paypalErrorClass(new Error("Detected popup close")), { cls: "popup_closed", code: null });
  assert.deepEqual(paypalErrorClass(new Error("DETECTED POPUP CLOSE")), { cls: "popup_closed", code: null });
  assert.deepEqual(paypalErrorClass(new Error("Can not open popup window - blocked")), { cls: "popup_blocked", code: null });
  assert.deepEqual(paypalErrorClass(new Error("Order could not be captured: INSTRUMENT_DECLINED for Jane Doe")), { cls: "paypal_code", code: "INSTRUMENT_DECLINED" });
  assert.deepEqual(paypalErrorClass(new TypeError("Failed to fetch")), { cls: "network", code: null });
  assert.deepEqual(paypalErrorClass("someone@example.test said no"), { cls: "other", code: null });
  assert.deepEqual(paypalErrorClass(undefined), { cls: "other", code: null });
});

test("the trace row names the step, the outcome and the button — in a fixed shape", () => {
  assert.equal(paypalTrace({ step: "cancel", outcome: "cancel", via: "venmo", purpose: "tip" }), "paypal cancel: cancel via=venmo for=tip");
  assert.equal(
    paypalTrace({ step: "capture", outcome: "refused", via: "paypal", purpose: "points", status: 502, charged: "no" }),
    "paypal capture: refused status=502 charged=no via=paypal for=points",
  );
  assert.equal(
    paypalTrace({ step: "sdk", outcome: "error", via: "paypal", purpose: "tip", ...paypalErrorClass(new Error("x INSTRUMENT_DECLINED")) }),
    "paypal sdk: error class=paypal_code code=INSTRUMENT_DECLINED via=paypal for=tip",
  );
});

test("the person's sentence: not charged where that is known, else check PayPal first — Venmo named as Venmo", () => {
  assert.equal(notChargedSentence("paypal", true), "PayPal did not complete this payment. You were not charged. Try a card, or try again.");
  assert.equal(notChargedSentence("venmo", true), "Venmo did not complete this payment. You were not charged. Try a card, or try again.");
  assert.equal(notChargedSentence("paypal", false), "PayPal did not complete this payment. You were not charged. Try again.");
  assert.equal(unsureSentence("paypal"), "We couldn't confirm this payment with PayPal. Check your PayPal account before you try again, so you aren't charged twice.");
  assert.equal(unsureSentence("venmo"), "We couldn't confirm this payment with Venmo. Check your Venmo account before you try again, so you aren't charged twice.");
});

test("what the capture answer says about money: our own refusals and a PayPal 4xx are 'no'; anything we cannot read is 'unknown'", () => {
  assert.equal(captureCharged(400, null), "no", "a malformed order id: PayPal was never asked");
  assert.equal(captureCharged(429, null), "no", "throttled: PayPal was never asked");
  assert.equal(captureCharged(503, null), "no", "billing off: PayPal was never asked");
  assert.equal(captureCharged(502, { charged: "no" }), "no");
  assert.equal(captureCharged(502, { charged: "unknown" }), "unknown");
  assert.equal(captureCharged(502, null), "unknown", "an older server's 502 says nothing: unknown");
  assert.equal(captureCharged(500, { charged: "no" }), "unknown", "only our 502 speaks for PayPal");
  assert.equal(captureCharged(null, null), "unknown", "no answer at all (offline mid-capture)");
});

// Task 124: PayPal accepted a capture but held the money; the button said it worked and the payer
// paid again. Every done view now reads the capture route's `held` and shows one of two sentences.
test("a held capture is read from the route's answer: echeck or review, anything else is not held", () => {
  assert.equal(captureHeld({ ok: true, held: "echeck" }), "echeck");
  assert.equal(captureHeld({ ok: true, held: "review" }), "review");
  assert.equal(captureHeld({ ok: true }), null);
  assert.equal(captureHeld({ ok: true, held: "something else" }), null);
  assert.equal(captureHeld(null), null);
});

test("the two held sentences, word for word", () => {
  assert.equal(heldSentence("echeck"), "PayPal is holding this until your bank payment clears, usually a few days. It shows up here when it does. You do not need to send it again.");
  assert.equal(heldSentence("review"), "PayPal is reviewing this payment. It shows up here when PayPal releases it. You do not need to send it again.");
});
