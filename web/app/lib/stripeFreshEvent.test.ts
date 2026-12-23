// A Stripe event is a trigger: the webhook reads the object it names from Stripe before deciding
// anything (stripeFreshEvent.ts). Every event the webhook handles has a reader; a failed read throws
// (the route answers 500 and Stripe redelivers).
import { test } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import { freshStripeEvent } from "./stripeFreshEvent.ts";
import { HANDLED_EVENTS } from "./stripeWebhookEvents.ts";

/** A fake Stripe answering each resource's retrieve from `held` (the object as Stripe holds it now). */
function fakeStripe(held: Record<string, { id: string; object: string } & Record<string, unknown>>, calls: string[] = []) {
  const retrieve = (resource: string) => async (id: string) => {
    calls.push(`${resource}:${id}`);
    const o = held[id];
    if (!o) throw new Error(`No such ${resource}: '${id}'`);
    return structuredClone(o);
  };
  return {
    checkout: { sessions: { retrieve: retrieve("checkout.sessions") } },
    invoices: { retrieve: retrieve("invoices") },
    paymentIntents: { retrieve: retrieve("paymentIntents") },
    refunds: { retrieve: retrieve("refunds") },
    disputes: { retrieve: retrieve("disputes") },
  } as unknown as Stripe;
}

const event = (type: string, object: Record<string, unknown>) =>
  ({ id: `evt_${type}`, object: "event", type, created: 1_790_000_000, data: { object } }) as unknown as Stripe.Event;

// The object an event of each handled type carries. A new handled event whose object is not listed
// here fails below, until it is given a reader.
const OBJECT_OF: Array<[RegExp, string, string]> = [
  [/^customer\.subscription\./, "subscription", "sub_1"],
  [/^checkout\.session\./, "checkout.session", "cs_1"],
  [/^invoice\./, "invoice", "in_1"],
  [/^payment_intent\./, "payment_intent", "pi_1"],
  [/^refund\./, "refund", "re_1"],
  [/^charge\.dispute\./, "dispute", "du_1"],
];

test("every handled event acts on the object as Stripe holds it now, not the event's copy", async () => {
  for (const type of HANDLED_EVENTS) {
    const kind = OBJECT_OF.find(([re]) => re.test(type));
    assert.ok(kind, `${type}: no object kind known — give it a reader in stripeFreshEvent.ts`);
    const [, object, id] = kind;
    const stale = { id, object, status: "stale-copy" };
    const now = { id, object, status: "as-held-now" };
    const calls: string[] = [];
    const fresh = await freshStripeEvent(() => fakeStripe({ [id]: now }, calls), event(type, stale));
    if (object === "subscription" || type === "payment_intent.payment_failed") {
      // A subscription's handler (subscriptionSync.ts) reads every subscription the viewer holds
      // under the lock; a failed attempt's own copy is the record of that attempt.
      assert.equal((fresh.data.object as { status: string }).status, "stale-copy", type);
      assert.deepEqual(calls, [], `${type}: not read`);
    } else {
      assert.equal((fresh.data.object as { status: string }).status, "as-held-now", type);
      assert.equal(calls.length, 1, `${type}: one read`);
      assert.equal(fresh.id, `evt_${type}`, "the event's own id and type stay");
      assert.equal(fresh.type, type);
    }
  }
});

test("a read that fails throws — nothing is decided on the stale copy", async () => {
  await assert.rejects(freshStripeEvent(() => fakeStripe({}), event("refund.updated", { id: "re_gone", object: "refund", status: "pending" })), /No such refunds/);
  const down = { refunds: { retrieve: async () => { throw new Error("connection reset"); } } } as unknown as Stripe;
  await assert.rejects(freshStripeEvent(() => down, event("refund.created", { id: "re_x", object: "refund" })), /connection reset/);
});

test("an answer for another object throws", async () => {
  await assert.rejects(
    freshStripeEvent(() => fakeStripe({ in_1: { id: "in_2", object: "invoice" } }), event("invoice.paid", { id: "in_1", object: "invoice" })),
    /answered invoice in_2/);
});

test("an event no handler acts on needs no key and no read", async () => {
  const noKey = () => { throw new Error("STRIPE_SECRET_KEY is not set"); };
  const e = event("customer.created", { id: "cus_1", object: "customer" });
  assert.ok((await freshStripeEvent(noKey, e)) === e);
});
