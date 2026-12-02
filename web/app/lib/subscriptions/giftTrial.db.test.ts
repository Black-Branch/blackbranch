// A card bought during a gift starts as a Stripe TRIAL that ends when the gift ends (checkout's
// trial_end, giftTrialEnd). A trial is not a payment: while the gift stands the gift entitles, and
// the trial must never entitle on its own — otherwise a refunded or disputed gift leaves the
// recipient Supporter until the gift's old end, perks nobody paid for (security read S5).
//
// End to end against the real schema: the gift is recorded by the gift recorder, the recipient's
// subscription goes through the Stripe adapter's mapping (stripeObservation) and the ONE writer
// (writeTransition), the refund/dispute through the gift reversal path, and entitlement is read
// through the one fragment — the same SQL getActiveTier, the badge map and /api/me ask.
//
// Runs on a replayed Postgres (CI sets SQL_PARSE_DATABASE_URL).
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import type Stripe from "stripe";
import type { Provider } from "./types.ts";

const PRICE = "price_gifttrial_test";
process.env.STRIPE_PRICE_SUPPORTER = PRICE; // tiers.ts reads it (the setting's env fallback)

const { writeTransition } = await import("./state.ts");
const { stripeObservation } = await import("./stripeRecords.ts");
const { VIEWER_TIERS_SQL, ENTITLED_VIEWERS_SQL, subscribedElsewhere } = await import("./entitlement.ts");
const { createGiftRecorder } = await import("../giftServer.ts");
const { giftTrialEnd } = await import("../supportStatus.ts");

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const RUN = `gt${process.pid}x${Date.now().toString(36)}`;
const SOURCES: Provider[] = ["stripe", "paypal"];
let seq = 0;

test("a gift recipient's card trial never entitles on its own", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.gift_subscriptions WHERE stripe_session_id LIKE $1`, [`cs_${RUN}%`]);
    await pool.query(`DELETE FROM site.gift_pending WHERE stripe_session_id LIKE $1`, [`cs_${RUN}%`]);
    await pool.query(`DELETE FROM site.gift_reversals WHERE stripe_session_id LIKE $1`, [`cs_${RUN}%`]);
    await pool.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1`, [`sub_${RUN}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const fresh = async () => {
    const n = ++seq;
    const who = `@${RUN}-r${n}:site.test`, gifter = `@${RUN}-g${n}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1), ($2)`, [who, gifter]);
    return { who, gifter, sub: `sub_${RUN}_${n}`, session: `cs_${RUN}_${n}` };
  };
  const recorder = () => createGiftRecorder({
    pool, grantBadge: async () => {}, announce: async () => {}, granted: () => {}, priceCurrency: async () => "usd",
  });
  /** A 12-month direct gift's completed Checkout session, as Stripe delivers it. */
  const giftSession = (session: string, gifter: string, who: string, months = 12) => ({
    id: session, object: "checkout.session", mode: "payment", payment_status: "paid", status: "complete",
    amount_total: 500 * months, currency: "usd",
    metadata: { kind: "gift", months: String(months), anonymous: "0", gift_type: "direct", gifter_matrix_id: gifter, recipient_matrix_id: who },
  }) as unknown as Stripe.Checkout.Session;
  const giftEnd = async (who: string) => (await pool.query<{ e: Date | null }>(
    `SELECT MAX(expires_at) AS e FROM site.gift_subscriptions WHERE recipient_matrix_id = $1 AND expires_at > now()`, [who])).rows[0]?.e ?? null;

  /** The recipient's card subscription as Stripe reports it. `trialEnd` = checkout's trial_end. */
  const stripeSub = (id: string, status: Stripe.Subscription.Status, periodEnd: number, trialEnd: number | null) => ({
    id, object: "subscription", status, customer: `cus_${id}`, cancel_at_period_end: false, cancel_at: null,
    trial_end: trialEnd, items: { data: [{ price: { id: PRICE }, current_period_end: periodEnd }] },
  }) as unknown as Stripe.Subscription;
  /** One Stripe webhook's reconcile: the adapter's mapping, written by the ONE writer. */
  const observe = async (who: string, sub: Stripe.Subscription, at: Date) => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await writeTransition(c, { via: "webhook", viewer: who, sources: SOURCES, observations: [stripeObservation(sub, at)] });
      await c.query("COMMIT");
    } finally { c.release(); }
  };
  /** The recipient checks out during the gift: the trial ends when the gift does. */
  const checkoutDuringGift = async (who: string, sub: string) => {
    const end = await giftEnd(who);
    const trialEnd = giftTrialEnd(end);
    assert.ok(trialEnd, "a 12-month gift is far enough ahead for Stripe's trial floor");
    const s = stripeSub(sub, "trialing", trialEnd!, trialEnd);
    await observe(who, s, new Date(Date.now() - 60_000));
    return s;
  };
  /** Records alone (getActiveTier's sub_tiers, VIEWER_TIERS_SQL) — what the trial gives by itself. */
  const recordsEntitle = async (who: string) => (await pool.query(VIEWER_TIERS_SQL, [who, SOURCES])).rows.length > 0;
  /** Supporter as getActiveTier answers it: an entitling record OR an unexpired gift. */
  const supporter = async (who: string) => {
    const gift = (await pool.query(`SELECT 1 FROM site.gift_subscriptions WHERE recipient_matrix_id = $1 AND expires_at > now()`, [who])).rows.length > 0;
    return gift || (await recordsEntitle(who));
  };
  const inBadgeMap = async (who: string) =>
    (await pool.query<{ matrix_id: string }>(ENTITLED_VIEWERS_SQL, [SOURCES])).rows.some((r) => r.matrix_id === who);
  const refund = (session: string, ref: string, amount: number, gross = 6000) =>
    ({ sessionId: session, ref, reason: "refund" as const, amount, gross, slots: 1 });

  await t.test("refunded gift, recipient had checked out: the trial does not keep them a Supporter", async () => {
    const { who, gifter, sub, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    await checkoutDuringGift(who, sub);
    assert.equal(await supporter(who), true, "while the gift stands they are a Supporter (through the gift)");
    assert.equal(await recordsEntitle(who), false, "the trial itself is not a paid period and entitles nothing");
    assert.deepEqual(await recorder().endGift(refund(session, `re_${session}`, 6000)), [who]);
    assert.equal(await supporter(who), false, "refunded: no perks nobody paid for");
    assert.equal(await inBadgeMap(who), false, "and no Supporter badge");
  });

  await t.test("refunded gift, no recipient checkout: perks end at once", async () => {
    const { who, gifter, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    assert.equal(await supporter(who), true);
    await recorder().endGift(refund(session, `re_${session}`, 6000));
    assert.equal(await supporter(who), false);
  });

  await t.test("a partial refund of a direct gift ends it, and the trial keeps nothing open", async () => {
    const { who, gifter, sub, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    await checkoutDuringGift(who, sub);
    assert.deepEqual(await recorder().endGift(refund(session, `re_${session}_p`, 1000)), [who]);
    assert.equal(await supporter(who), false);
  });

  await t.test("dispute opened, then won: perks end, then come back through the gift — never through the trial", async () => {
    const { who, gifter, sub, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    await checkoutDuringGift(who, sub);
    const ref = `dp_${session}`;
    await recorder().endGift({ sessionId: session, ref, reason: "dispute", amount: 6000, gross: 6000, slots: 1 });
    assert.equal(await supporter(who), false, "dispute open: not a Supporter");
    assert.deepEqual(await recorder().restoreGift(ref), [who], "dispute won: the gift stands again");
    assert.equal(await supporter(who), true, "entitled again");
    assert.equal(await recordsEntitle(who), false, "…by the gift, not the trial");
  });

  await t.test("retry: every webhook redelivered changes nothing", async () => {
    const { who, gifter, sub, session } = await fresh();
    const r = recorder();
    const cs = giftSession(session, gifter, who);
    await r.recordGift(cs);
    const s = await checkoutDuringGift(who, sub);
    const ref = `re_${session}`;
    await r.endGift(refund(session, ref, 6000));
    assert.deepEqual(await r.endGift(refund(session, ref, 6000)), [], "refund redelivered");
    await r.recordGift(cs); // the gift's checkout.session.completed redelivered
    await observe(who, s, new Date()); // customer.subscription.updated redelivered, a newer stamp
    await observe(who, s, new Date(Date.now() - 120_000)); // and an older one
    assert.equal(await supporter(who), false);
  });

  await t.test("restart: a new process reads the same answer", async () => {
    const { who, gifter, sub, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    await checkoutDuringGift(who, sub);
    await recorder().endGift(refund(session, `re_${session}`, 6000));
    // A fresh pool and a fresh recorder: nothing in memory carries the answer.
    const p2 = new Pool({ connectionString: DB_URL, max: 1 });
    try {
      assert.equal((await p2.query(VIEWER_TIERS_SQL, [who, SOURCES])).rows.length, 0);
      assert.deepEqual(await createGiftRecorder({ pool: p2, grantBadge: async () => {}, announce: async () => {}, granted: () => {}, priceCurrency: async () => "usd" })
        .endGift(refund(session, `re_${session}`, 6000)), []);
    } finally { await p2.end(); }
    assert.equal(await supporter(who), false);
  });

  // The second seat's S5 check: "you would be paying twice" is about HOLDING a subscription, not about
  // its perks — a card trial waiting to bill is one, so PayPal's subscribe must still see it.
  await t.test("a card trial waiting to bill still counts as a subscription elsewhere (PayPal's paying-twice check)", async () => {
    const { who, gifter, sub, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    await checkoutDuringGift(who, sub);
    const other = await subscribedElsewhere(pool, who, "paypal", SOURCES);
    assert.equal(other?.provider, "stripe", "a viewer with a card trial could start a PayPal subscription and pay twice");
    // …after a refund of the gift too: the card still bills on its date.
    await recorder().endGift(refund(session, `re_${session}`, 6000));
    assert.equal((await subscribedElsewhere(pool, who, "paypal", SOURCES))?.provider, "stripe");
    assert.equal(await supporter(who), false, "and still no perks from the trial");
  });

  // At the trial's end Stripe moves the subscription to `active` at once and charges about an hour
  // later (measured on a Stripe test clock in the sandbox, task 69); the record hears it with the
  // webhook. The gift ends at that same second, so until the webhook lands the viewer would be
  // nobody's Supporter. A trial whose end has just passed bridges that — for an hour at most.
  await t.test("no hole at the gift's end: a trial just past its end entitles until Stripe's word lands, an hour at most", async () => {
    const { who, sub } = await fresh();
    const now = Math.floor(Date.now() / 1000);
    await observe(who, stripeSub(sub, "trialing", now + 3 * 86_400, now + 3 * 86_400), new Date(Date.now() - 300_000));
    assert.equal(await recordsEntitle(who), false, "before its end a trial gives nothing");
    await observe(who, stripeSub(sub, "trialing", now - 5, now - 5), new Date(Date.now() - 200_000));
    assert.equal(await recordsEntitle(who), true, "a trial that ended seconds ago left a hole until the webhook");
    await observe(who, stripeSub(sub, "trialing", now - 2 * 3600, now - 2 * 3600), new Date(Date.now() - 100_000));
    assert.equal(await recordsEntitle(who), false, "a trial long past its end with no word from Stripe still entitles");
  });

  // The bridge is for a charge that is COMING (review of task 69): a trial cancelled before its end
  // ends without charging, and one Stripe cancels at its end for want of a card never charges.
  await t.test("no bridge for a trial nobody will pay for: cancelled during the trial, or cancelled at its end", async () => {
    const now = Math.floor(Date.now() / 1000);
    {
      const { who, sub } = await fresh();
      const s = { ...stripeSub(sub, "trialing", now - 5, now - 5), cancel_at_period_end: true } as Stripe.Subscription;
      await observe(who, s, new Date(Date.now() - 200_000));
      assert.equal(await recordsEntitle(who), false, "a trial cancelled before its end entitled after the gift ended");
    }
    {
      const { who, sub } = await fresh();
      const s = { ...stripeSub(sub, "trialing", now - 5, now - 5), cancel_at: now - 5 } as unknown as Stripe.Subscription;
      await observe(who, s, new Date(Date.now() - 200_000));
      assert.equal(await recordsEntitle(who), false, "a trial set to cancel at its end entitled");
    }
    {
      const { who, sub } = await fresh();
      await observe(who, stripeSub(sub, "trialing", now - 5, now - 5), new Date(Date.now() - 200_000));
      await observe(who, stripeSub(sub, "canceled", now - 5, now - 5), new Date(Date.now() - 100_000));
      assert.equal(await recordsEntitle(who), false, "a trial Stripe cancelled at its end (no card) entitled");
    }
  });

  await t.test("the trial ends and the first charge goes through: the card subscription entitles", async () => {
    const { who, gifter, sub, session } = await fresh();
    await recorder().recordGift(giftSession(session, gifter, who));
    const s = await checkoutDuringGift(who, sub);
    const trialEnd = s.trial_end!;
    await observe(who, stripeSub(sub, "active", trialEnd + 30 * 86_400, trialEnd), new Date());
    assert.equal(await recordsEntitle(who), true, "a paid period entitles as before");
    assert.equal(await inBadgeMap(who), true);
  });
});
