// The paid-invoice guards are RUN here — the webhook route cannot be loaded under
// node --test (pg + Stripe at import), so the decision lives in subRenewal.ts.
//
// Run: node --test app/lib/subRenewal.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { changePriceId, paidSubscriptionInvoice, tenureMonths } from "./subRenewal.ts";

type PaidInvoiceLike = Parameters<typeof paidSubscriptionInvoice>[0];

const cycle: PaidInvoiceLike = {
  id: "in_1",
  billing_reason: "subscription_cycle",
  amount_paid: 500,
  currency: "usd",
  customer: "cus_1",
  parent: { subscription_details: { subscription: "sub_1" } },
};

test("a subscription_cycle invoice with money paid is a renewal", () => {
  assert.deepEqual(paidSubscriptionInvoice(cycle), {
    kind: "renewal", invoiceId: "in_1", subscriptionId: "sub_1", customerId: "cus_1", amount: 500, currency: "usd",
  });
});

test("the FIRST paid invoice is month one — the one source of the first month's credit", () => {
  assert.deepEqual(paidSubscriptionInvoice({ ...cycle, billing_reason: "subscription_create" }), {
    kind: "first", invoiceId: "in_1", subscriptionId: "sub_1", customerId: "cus_1", amount: 500, currency: "usd",
  });
  assert.equal(paidSubscriptionInvoice({ ...cycle, billing_reason: "manual" }), null);
  assert.equal(paidSubscriptionInvoice({ ...cycle, billing_reason: null }), null);
});

test("a paid move up (subscription_update) is a change, credited by its own invoice; an unpaid or $0 one is nothing", () => {
  assert.deepEqual(paidSubscriptionInvoice({ ...cycle, id: "in_up", billing_reason: "subscription_update", amount_paid: 250 }), {
    kind: "change", invoiceId: "in_up", subscriptionId: "sub_1", customerId: "cus_1", amount: 250, currency: "usd",
  });
  // A move down's proration (none is billed: proration_behavior none) or a credit-only invoice.
  assert.equal(paidSubscriptionInvoice({ ...cycle, billing_reason: "subscription_update", amount_paid: 0 }), null);
});

test("a change invoice is labelled with the price it charges for: the largest positive line, either line shape", () => {
  assert.equal(changePriceId([
    { amount: -499, pricing: { price_details: { price: "price_low" } } },
    { amount: 999, pricing: { price_details: { price: "price_high" } } },
  ]), "price_high");
  assert.equal(changePriceId([{ amount: -100, price: { id: "price_low" } }, { amount: 300, price: { id: "price_high" } }]), "price_high");
  assert.equal(changePriceId([{ amount: -100, price: "price_low" }]), null, "a credit-only invoice names no tier");
  assert.equal(changePriceId([]), null);
});

test("a $0 invoice funds nothing — a trial's first invoice included", () => {
  assert.equal(paidSubscriptionInvoice({ ...cycle, amount_paid: 0 }), null);
  assert.equal(paidSubscriptionInvoice({ ...cycle, amount_paid: -1 }), null);
  assert.equal(paidSubscriptionInvoice({ ...cycle, billing_reason: "subscription_create", amount_paid: 0 }), null, "a trial is not a payment");
});

test("the subscription id is read from parent.subscription_details, expanded or not", () => {
  assert.equal(paidSubscriptionInvoice({ ...cycle, parent: { subscription_details: { subscription: { id: "sub_x" } } } })?.subscriptionId, "sub_x");
  assert.equal(paidSubscriptionInvoice({ ...cycle, parent: null }), null, "no subscription → not a month we can attribute");
  assert.equal(paidSubscriptionInvoice({ ...cycle, parent: { subscription_details: null } }), null);
  assert.equal(paidSubscriptionInvoice({ ...cycle, customer: { id: "cus_o" } })?.customerId, "cus_o");
  assert.equal(paidSubscriptionInvoice({ ...cycle, customer: null })?.customerId, null);
});

test("tenure floors at two — a cycle invoice means the first AND this one were paid", () => {
  assert.equal(tenureMonths(0), 2, "a failed listing must not announce a renewal as '1 month'");
  assert.equal(tenureMonths(1), 2);
  assert.equal(tenureMonths(2), 2);
  assert.equal(tenureMonths(7), 7);
  assert.equal(tenureMonths(NaN), 2);
});

// A subscription that started with a trial (a card bought during a gift: checkout's trial_end) has a
// $0 "paid" trial invoice first, and its first REAL charge is a subscription_cycle invoice — so a
// cycle invoice means only that this one was paid, and the trial invoice is not a month.
test("tenure after a trial: the $0 trial invoice is not a month, and the first charge is month one", () => {
  assert.equal(tenureMonths(2, true), 1, "trial invoice + first charge = 1 month");
  assert.equal(tenureMonths(3, true), 2);
  assert.equal(tenureMonths(0, true), 1, "a failed listing still announces month one, never 0");
  assert.equal(tenureMonths(NaN, true), 1);
  assert.equal(tenureMonths(2, false), 2, "no trial: unchanged");
});
