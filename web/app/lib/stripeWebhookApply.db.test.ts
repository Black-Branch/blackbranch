// The Stripe webhook's apply path (stripeWebhookApply.ts), run as production runs it — the real
// bound modules, the real schema — with only Stripe faked:
//   • an event is a trigger: what is written is the object as Stripe holds it NOW, not the event's copy;
//   • a read of it that fails throws (the route answers 500, Stripe redelivers) and writes nothing;
//   • each recorded fixture replays with the same rows whether Stripe answers in the shape of the API
//     version it was recorded at or of the library's pinned version;
//   • a paid payment that matches no account is kept (one durable row, listed in Admin Panel ›
//     Payments, a redelivery adds none) and entitles nobody; a subscription with no account is one
//     unclaimed record.
// Runs in CI (the web job sets SQL_PARSE_DATABASE_URL); locally point it at a throwaway replayed
// database (migrations/replay-into.sh). The module pool is pointed at that database before import.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type Stripe from "stripe";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
// Never production: only a throwaway on this machine (a shell may carry DATABASE_URL = prod).
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const PRICE = "price_test_supporter";
process.env.STRIPE_PRICE_SUPPORTER = PRICE; // tiers.ts reads it at import
process.env.STRIPE_SECRET_KEY = "sk_test_apply_db_000000000000";
if (!unsafe) process.env.DATABASE_URL = DB_URL; // lib/db.ts reads it at import

const { applyStripeEvent } = await import("./stripeWebhookApply.ts");
const { getStripe } = await import("./stripe.ts");
const { createUnmatchedPayments } = await import("./unmatchedPayments.ts");
const { ENTITLED_VIEWERS_SQL } = await import("./subscriptions/entitlement.ts");
const { default: modulePool } = await import("../../lib/db.ts");

const RUN = `applydb${process.pid}x${Date.now().toString(36)}`;
const FIXTURES = join(import.meta.dirname, "../api/billing/__fixtures__/stripe");
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Stripe.Event;

type Obj = { id: string; object: string } & Record<string, unknown>;
/** What Stripe holds now, by id; the fake answers every retrieve from here. */
const held = new Map<string, Obj>();
/** Payment intents whose Checkout session a list finds. */
const sessionOfPI = new Map<string, string>();
let failReads = false;

// The real client getStripe() builds, with every call the apply path makes answered here. Anything
// else would go to a closed local port, never to Stripe.
function fakeStripe(): void {
  type Resources = "invoices" | "paymentIntents" | "refunds" | "disputes" | "subscriptions" | "customers" | "invoicePayments";
  const s = getStripe() as unknown as Record<Resources, object> & { _api: object; checkout: { sessions: object } };
  Object.assign(s._api, { host: "127.0.0.1", port: 9, protocol: "http", maxNetworkRetries: 0 });
  const retrieve = (object: string, fallback?: (id: string) => Obj) => async (id: string) => {
    if (failReads) throw new Error("Stripe is unreachable");
    const o = held.get(id) ?? fallback?.(id);
    if (!o || o.object !== object) throw Object.assign(new Error(`No such ${object}: '${id}'`), { code: "resource_missing", statusCode: 404, type: "StripeInvalidRequestError" });
    return structuredClone(o);
  };
  const list = (data: (q: Record<string, unknown>) => unknown[]) => async (q: Record<string, unknown>) => ({ object: "list", data: data(q), has_more: false });
  Object.assign(s.checkout.sessions as object, {
    retrieve: retrieve("checkout.session"),
    list: list((q) => { const id = sessionOfPI.get(String(q.payment_intent)); return id ? [{ id, object: "checkout.session", mode: "payment", metadata: {} }] : []; }),
  });
  Object.assign(s.invoices, { retrieve: retrieve("invoice"), list: list(() => []) });
  Object.assign(s.paymentIntents, { retrieve: retrieve("payment_intent", (id) => ({ id, object: "payment_intent", metadata: {} })) });
  Object.assign(s.refunds, { retrieve: retrieve("refund") });
  Object.assign(s.disputes, { retrieve: retrieve("dispute") });
  Object.assign(s.subscriptions, { retrieve: retrieve("subscription"), list: list(() => []) });
  Object.assign(s.customers, { retrieve: async (id: string) => ({ id, object: "customer", metadata: {} }) });
  Object.assign(s.invoicePayments, { list: list(() => []) });
}

const event = (type: string, object: Obj, id = `evt_${RUN}_${type}_${object.id}`) =>
  ({ id, object: "event", type, created: 1_790_000_000, data: { object } }) as unknown as Stripe.Event;

/** The object as the library's pinned API version (2026-11-18.endive) returns it, from one recorded
 *  at 2026-06-24.dahlia. Of the fields the handlers read, none moved between the two (Stripe's
 *  changelog): the one response reshape on these objects in that range is Checkout Session
 *  `collected_information.tax_ids` (a list) → `tax_id` (one or null). */
function atPinnedVersion(o: Obj): Obj {
  const c = structuredClone(o);
  const ci = c.collected_information as { tax_ids?: unknown[]; tax_id?: unknown } | null | undefined;
  if (c.object === "checkout.session" && ci && "tax_ids" in ci) {
    ci.tax_id = ci.tax_ids?.[0] ?? null;
    delete ci.tax_ids;
  }
  return c;
}

function subscription(id: string, customer: string, metadata: Record<string, string> = {}, price = PRICE): Obj {
  return {
    id, object: "subscription", status: "active", customer, created: 1_789_000_000, cancel_at_period_end: false, cancel_at: null,
    trial_end: null, metadata, items: { object: "list", data: [{ price: { id: price }, current_period_end: 1_792_000_000 }] },
  };
}

function paidInvoice(id: string, sub: string, customer: string): Obj {
  return {
    id, object: "invoice", billing_reason: "subscription_create", amount_paid: 500, amount_due: 500, currency: "usd",
    customer, customer_email: "payer@example.test", status: "paid", status_transitions: { paid_at: 1_789_999_000 },
    parent: { subscription_details: { subscription: sub } },
  };
}

function session(id: string, meta: Record<string, string>, over: Record<string, unknown> = {}): Obj {
  return {
    id, object: "checkout.session", mode: "payment", payment_status: "paid", status: "complete", amount_total: 500,
    currency: "usd", payment_intent: `pi_${id}`, customer_details: { email: "payer@example.test" },
    collected_information: { tax_ids: [] }, metadata: meta, ...over,
  };
}

test("the Stripe webhook's apply path, on the real schema", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  fakeStripe();
  const db = modulePool;
  const like = `%${RUN}%`;
  const clean = async () => {
    await db.query(`DELETE FROM site.payment_events WHERE event_id LIKE $1 OR session_id LIKE $1`, [like]);
    await db.query(`DELETE FROM site.subscription_payments WHERE payment_id LIKE $1`, [like]);
    await db.query(`DELETE FROM site.subscription_events WHERE external_id LIKE $1`, [like]);
    await db.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1`, [like]);
    await db.query(`DELETE FROM site.payment_reversals WHERE ref LIKE $1`, [like]);
    await db.query(`DELETE FROM site.coin_ledger WHERE matrix_id LIKE $1`, [like]);
    await db.query(`DELETE FROM site.coin_wallets WHERE matrix_id LIKE $1`, [like]);
    await db.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [like]);
  };
  await clean();
  t.after(async () => { await clean(); await db.end(); });

  const eventsFor = async (sessionId: string) =>
    (await db.query(`SELECT event_id, outcome, kind, amount_cents, currency, matrix_id FROM site.payment_events WHERE session_id = $1`, [sessionId])).rows;
  const unmatched = createUnmatchedPayments({ pool: db, stripe: () => getStripe() });
  const listed = async (id: string) => (await unmatched.listUnmatched()).filter((u) => u.paymentId === id);

  await t.test("an event's stale copy is not what is applied: the object as Stripe holds it now is", async () => {
    const id = `cs_${RUN}_stale`;
    // The event was made while the session was unpaid, for 1.00; Stripe now holds it paid, for 5.00.
    const copy = session(id, { kind: "coin_purchase", coins: "500" }, { payment_status: "unpaid", amount_total: 100 });
    held.set(id, session(id, { kind: "coin_purchase", coins: "500" }));
    await applyStripeEvent(event("checkout.session.completed", copy));
    const rows = await eventsFor(id);
    assert.equal(rows.length, 1, "the paid session is kept — its stale unpaid copy would have been ignored");
    assert.equal(rows[0].amount_cents, 500, "the amount Stripe holds now, not the copy's");
  });

  await t.test("a read of the object that fails throws (the route answers 500) and writes nothing", async () => {
    const id = `cs_${RUN}_down`;
    held.set(id, session(id, { kind: "coin_purchase" }));
    failReads = true;
    try {
      await assert.rejects(applyStripeEvent(event("checkout.session.completed", session(id, { kind: "coin_purchase" }))), /unreachable/);
    } finally { failReads = false; }
    assert.deepEqual(await eventsFor(id), []);
    // An object Stripe no longer holds is a failed read too, never "nothing to do".
    await assert.rejects(applyStripeEvent(event("refund.created", { id: `re_${RUN}_none`, object: "refund", amount: 100 })), /No such refund/);
  });

  await t.test("each recorded fixture replays with the same rows at its recorded version and at the library's", async () => {
    const names = ["charge.dispute.created", "charge.dispute.closed", "invoice.payment_failed",
      "payment_intent.payment_failed.customer", "payment_intent.payment_failed.guest", "refund.created"];
    for (const name of names) {
      const e = fixture(name);
      const o = structuredClone(e.data.object) as unknown as Obj;
      o.id = `${o.id}_${RUN}`; // this file's own rows
      const subDetails = (o.parent as { subscription_details?: { subscription: string } } | undefined)?.subscription_details;
      if (subDetails) {
        subDetails.subscription = `${subDetails.subscription}_${RUN}`;
        held.set(subDetails.subscription, subscription(subDetails.subscription, String(o.customer)));
      }
      if (o.object === "payment_intent") sessionOfPI.set(o.id, `cs_${RUN}_${name}`);
      const rowsAt = async (shape: Obj) => {
        held.set(o.id, shape);
        await applyStripeEvent({ ...e, id: `${e.id}_${RUN}`, data: { object: structuredClone(o) } } as unknown as Stripe.Event);
        const r = await db.query(
          `SELECT event_type, session_id, payment_intent_id, charge_id, subscription_id, matrix_id, kind, amount_cents, currency,
                  outcome, reason_code, decline_code, reason_text, occurred_at FROM site.payment_events WHERE event_id = $1`, [`${e.id}_${RUN}`]);
        const rec = await db.query(`SELECT matrix_id, status, tier FROM site.subscription_records WHERE external_id = $1`, [subDetails?.subscription ?? ""]);
        await db.query(`DELETE FROM site.payment_events WHERE event_id = $1`, [`${e.id}_${RUN}`]);
        await db.query(`DELETE FROM site.payment_reversals WHERE ref LIKE $1`, [like]);
        return { events: r.rows, records: rec.rows };
      };
      const recorded = await rowsAt(o);
      const pinned = await rowsAt(atPinnedVersion(o));
      assert.equal(recorded.events.length, 1, `${name}: one row`);
      assert.deepEqual(pinned, recorded, `${name}: the same rows at both versions`);
      // The row is the fixture's own payment, as the event's copy always recorded it.
      const amount = (o.amount ?? o.amount_due) as number;
      assert.equal(recorded.events[0].amount_cents, amount, name);
      assert.equal(recorded.events[0].currency, o.currency, name);
      if (subDetails) assert.deepEqual(recorded.records, [{ matrix_id: null, status: "active", tier: "supporter" }], `${name}: its subscription has no account — kept unclaimed`);
    }
  });

  await t.test("a recorded-shape and a pinned-shape Checkout session apply alike", async () => {
    for (const [tag, shape] of [["dahlia", (o: Obj) => o], ["endive", atPinnedVersion]] as const) {
      const id = `cs_${RUN}_shape_${tag}`;
      const s = session(id, { kind: "coin_purchase" }, { collected_information: { tax_ids: [{ type: "eu_vat", value: "XX000" }] } });
      held.set(id, shape(s));
      await applyStripeEvent(event("checkout.session.completed", s));
      assert.deepEqual((await eventsFor(id)).map((r) => [r.outcome, r.amount_cents]), [["unmatched", 500]], tag);
    }
  });

  await t.test("a paid one-time session with no account: one durable row, listed, never granted; a redelivery adds none", async () => {
    const coin = `cs_${RUN}_coin`;
    held.set(coin, session(coin, { kind: "coin_purchase", coins: "500", matrix_id: "" }));
    await applyStripeEvent(event("checkout.session.completed", held.get(coin)!));
    await applyStripeEvent(event("checkout.session.completed", held.get(coin)!, `evt_${RUN}_redelivered`));
    await applyStripeEvent(event("checkout.session.async_payment_succeeded", held.get(coin)!));
    assert.deepEqual((await eventsFor(coin)).map((r) => [r.outcome, r.kind, r.amount_cents, r.matrix_id]), [["unmatched", "coin_purchase", 500, null]]);
    assert.deepEqual((await listed(coin)).map((u) => [u.provider, u.amountCents, u.currency, u.email]), [["stripe", 500, "usd", "payer@example.test"]]);

    // A direct gift with no recipient is the same; a community gift and a guest donation are not.
    const gift = `cs_${RUN}_gift`;
    held.set(gift, session(gift, { kind: "gift", gift_type: "direct", months: "1", anonymous: "0" }, { amount_total: 600 }));
    await applyStripeEvent(event("checkout.session.completed", held.get(gift)!));
    assert.deepEqual((await eventsFor(gift)).map((r) => [r.outcome, r.kind, r.amount_cents]), [["unmatched", "gift", 600]]);
    assert.equal((await listed(gift)).length, 1);
  });

  await t.test("nothing changes for a matched one: a points purchase with an account credits the wallet", async () => {
    const who = `@${RUN}-buyer:site.test`;
    await db.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
    const id = `cs_${RUN}_matched`;
    held.set(id, session(id, { kind: "coin_purchase", coins: "500", matrix_id: who }));
    await applyStripeEvent(event("checkout.session.completed", held.get(id)!));
    assert.deepEqual(await eventsFor(id), [], "not unmatched");
    const credited = await db.query(`SELECT delta FROM site.coin_ledger WHERE matrix_id = $1 AND ref = $2`, [who, id]);
    assert.deepEqual(credited.rows.map((r) => Number(r.delta)), [500]);
    assert.equal((await listed(id)).length, 0);
  });

  await t.test("a paid invoice with no account: an unclaimed record and one payment row, listed, entitling nobody", async () => {
    const sub = `sub_${RUN}_paid`;
    const inv = `in_${RUN}_paid`;
    held.set(sub, subscription(sub, `cus_${RUN}_nobody`));
    held.set(inv, paidInvoice(inv, sub, `cus_${RUN}_nobody`));
    await applyStripeEvent(event("invoice.paid", held.get(inv)!));
    await applyStripeEvent(event("invoice.paid", held.get(inv)!, `evt_${RUN}_paid_again`)); // a redelivery
    const pay = await db.query(
      `SELECT sp.amount_cents, sp.currency, sp.paid_at, r.matrix_id FROM site.subscription_payments sp
         JOIN site.subscription_records r ON r.id = sp.record_id WHERE sp.provider = 'stripe' AND sp.payment_id = $1`, [inv]);
    assert.deepEqual(pay.rows.map((r) => [r.amount_cents, r.currency, new Date(r.paid_at).getTime() / 1000, r.matrix_id]), [[500, "usd", 1_789_999_000, null]]);
    assert.deepEqual((await listed(inv)).map((u) => [u.amountCents, u.email]), [[500, "payer@example.test"]]);
    const entitled = await db.query<{ matrix_id: string | null }>(ENTITLED_VIEWERS_SQL, [["stripe"]]);
    assert.ok(!entitled.rows.some((r) => r.matrix_id === null), "an unclaimed record entitles nobody");
  });

  await t.test("a subscription with no account: one unclaimed record, no payment, entitling nobody", async () => {
    const sub = `sub_${RUN}_state`;
    held.set(sub, subscription(sub, `cus_${RUN}_nobody2`));
    await applyStripeEvent(event("customer.subscription.created", held.get(sub)!));
    await applyStripeEvent(event("customer.subscription.updated", held.get(sub)!)); // a second event for it
    const rec = await db.query(`SELECT matrix_id, status, tier FROM site.subscription_records WHERE provider = 'stripe' AND external_id = $1`, [sub]);
    assert.deepEqual(rec.rows, [{ matrix_id: null, status: "active", tier: "supporter" }]);
    const pays = await db.query(`SELECT 1 FROM site.subscription_payments sp JOIN site.subscription_records r ON r.id = sp.record_id WHERE r.external_id = $1`, [sub]);
    assert.equal(pays.rowCount, 0, "a state event is no payment");
    const entitled = await db.query<{ matrix_id: string | null }>(ENTITLED_VIEWERS_SQL, [["stripe"]]);
    assert.ok(!entitled.rows.some((r) => r.matrix_id === null));
  });

  await t.test("a subscription to a price this site does not sell, with no account: nothing kept, nothing listed", async () => {
    const sub = `sub_${RUN}_other`;
    const inv = `in_${RUN}_other`;
    held.set(sub, subscription(sub, `cus_${RUN}_other`, {}, "price_other"));
    held.set(inv, paidInvoice(inv, sub, `cus_${RUN}_other`));
    await applyStripeEvent(event("customer.subscription.created", held.get(sub)!));
    await applyStripeEvent(event("invoice.paid", held.get(inv)!));
    const rec = await db.query(`SELECT 1 FROM site.subscription_records WHERE external_id = $1`, [sub]);
    assert.equal(rec.rowCount, 0, "no unclaimed record");
    const pay = await db.query(`SELECT 1 FROM site.subscription_payments WHERE payment_id = $1`, [inv]);
    assert.equal(pay.rowCount, 0, "no payment row");
    assert.equal((await listed(inv)).length, 0, "not listed");
  });

  await t.test("a failed payment is recorded from the event's own copy, even when Stripe has since been paid", async () => {
    const pi = `pi_${RUN}_retried`;
    sessionOfPI.set(pi, `cs_${RUN}_retried`);
    const attempt: Obj = {
      id: pi, object: "payment_intent", amount: 500, currency: "usd", customer: null, status: "requires_payment_method",
      metadata: { kind: "donation", matrix_id: "" }, latest_charge: `ch_${RUN}_declined`,
      last_payment_error: { code: "card_declined", decline_code: "insufficient_funds" },
    };
    // The buyer tried another card and paid: the PaymentIntent Stripe holds now carries no error.
    held.set(pi, { ...attempt, status: "succeeded", latest_charge: `ch_${RUN}_paid`, last_payment_error: null });
    const e = event("payment_intent.payment_failed", attempt);
    await applyStripeEvent(e);
    const rows = (await db.query(`SELECT outcome, reason_code, decline_code, charge_id, session_id FROM site.payment_events WHERE event_id = $1`, [e.id])).rows;
    assert.deepEqual(rows, [{ outcome: "failed", reason_code: "card_declined", decline_code: "insufficient_funds", charge_id: `ch_${RUN}_declined`, session_id: `cs_${RUN}_retried` }]);
  });
});
