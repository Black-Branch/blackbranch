// Wiring guard — route.ts cannot be executed under node --test (the @/lib/db
// alias). Pins that each new event type has a case calling the right
// handler, inside the existing try/catch that 500s on any throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../../../lib/testSource.ts";

const raw = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
const route = stripComments(raw);
// The switch lives in the route's post-verification module since task 79 (the money hold's replay
// applies a kept event through it); the route verifies, keeps or applies.
const applyRaw = readFileSync(new URL("../../../lib/stripeWebhookApply.ts", import.meta.url), "utf8");
const src = stripComments(applyRaw);

test("route.ts and stripeWebhookApply.ts are whole — vacuity anchor for the positive assertions below", () => {
  assert.ok(raw.trimEnd().endsWith("}"), "webhook/route.ts truncated — pins below are vacuous");
  assert.ok(applyRaw.trimEnd().endsWith("}"), "stripeWebhookApply.ts truncated — pins below are vacuous");
  assert.match(src, /export async function applyStripeEvent\(event: Stripe\.Event\)/);
});

test("the six new event types are handled, one case each", () => {
  for (const type of [
    "payment_intent.payment_failed", "refund.created", "refund.updated",
    "charge.dispute.created", "charge.dispute.closed", "invoice.payment_failed",
  ]) {
    assert.match(src, new RegExp(`case "${type.replace(/\./g, "\\.")}":`), `missing case for ${type}`);
  }
});

test("each new case calls its handler", () => {
  const wiring: Array<[string, string]> = [
    ["payment_intent.payment_failed", "handlePaymentFailed"], ["refund.created", "handleRefund"],
    ["refund.updated", "handleRefund"], ["charge.dispute.created", "handleDispute"],
    ["charge.dispute.closed", "handleDispute"], ["invoice.payment_failed", "handleInvoicePaymentFailed"],
  ];
  for (const [type, fn] of wiring) {
    const caseAt = src.indexOf(`case "${type}":`);
    assert.ok(caseAt >= 0, `case "${type}" not found`);
    // Bound the scope at the first `break;` after the case label, not the
    // next `case `: a case that falls through to a sibling (refund.created →
    // refund.updated, charge.dispute.created → charge.dispute.closed) has its
    // handler call AFTER that next case label, so bounding there would cut
    // the call out of scope and false-fail a correctly wired fallthrough.
    const breakAt = src.indexOf("break;", caseAt);
    assert.ok(breakAt > caseAt, `no break; found after case "${type}"`);
    const scope = src.slice(caseAt, breakAt + 6);
    assert.ok(scope.includes(`${fn}(event)`), `case "${type}" must call ${fn}(event)`);
  }
});

test("the four new handlers are imported from paymentEventHandlers", () => {
  assert.match(
    src,
    /import \{[^}]*handlePaymentFailed[^}]*handleRefund[^}]*handleDispute[^}]*handleInvoicePaymentFailed[^}]*\} from "@\/app\/lib\/paymentEventHandlers"/
  );
});

test("the new cases sit inside the try/catch that 500s on any handler throw", () => {
  // The route calls the switch inside the try whose catch answers 500, and the switch swallows nothing.
  const callAt = route.indexOf("await applyStripeEvent(event);");
  const tryAt = route.lastIndexOf("try {", callAt);
  const catchAt = route.indexOf("} catch (e) {", callAt);
  assert.ok(callAt > 0 && tryAt >= 0 && tryAt < callAt && catchAt > callAt, "the switch must run inside the route's try");
  assert.match(route.slice(catchAt, catchAt + 250), /status: 500/, "handler errors must still 500 so Stripe retries");
  const fnAt = src.indexOf("export async function applyStripeEvent(");
  const lastCaseAt = src.lastIndexOf('case "invoice.payment_failed":');
  assert.ok(lastCaseAt > fnAt && fnAt >= 0, "the new cases are in applyStripeEvent");
  assert.doesNotMatch(src.slice(fnAt, src.indexOf("\n}\n", fnAt)), /catch/, "applyStripeEvent must not swallow a handler's throw");
});

test("recordDonation credits the tip BEFORE the donations INSERT: a retry must finish a missed credit and must never be stopped from reaching the announce path by the INSERT's replay guard", () => {
  // The recorder moved to donationRecorder.ts (task 96), with its credits as a dependency.
  const rec = readFileSync(new URL("../../../lib/donationRecorder.ts", import.meta.url), "utf8");
  assert.ok(rec.trimEnd().endsWith("export const recordDonation = recorder.recordDonation;"), "donationRecorder.ts truncated — pins below are vacuous");
  assert.match(src, /import \{ recordDonation \} from "@\/app\/lib\/donationRecorder";/, "the webhook records donations through it");
  const fnAt = rec.indexOf("async function recordDonation(");
  assert.ok(fnAt >= 0, "recordDonation not found — the pins below are vacuous");
  const creditAt = rec.indexOf("deps.credits.recordTipCredit(", fnAt);
  const insertAt = rec.indexOf("INSERT INTO site.donations", fnAt);
  assert.ok(creditAt >= 0, "recordDonation must call the credits' recordTipCredit");
  assert.ok(insertAt >= 0, "recordDonation must still INSERT INTO site.donations");
  assert.ok(creditAt < insertAt, "the tip credit must be ordered before the donations INSERT, not after");
});
