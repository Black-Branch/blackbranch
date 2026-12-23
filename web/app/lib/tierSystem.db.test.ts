// Tiers on the REAL schema: what getActiveTier answers when a person holds subscriptions at two
// tiers, a trial, a hidden tier or a Patreon tier whose Counts as is switched off and on; and the
// settings guard that keeps a tier somebody holds from being deleted. Records are written by the
// ONE writer (writeTransition) from observations, as every provider path writes them.
//
// Runs on a replayed Postgres (CI sets SQL_PARSE_DATABASE_URL). Made-up people only.
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import type { Observation, Provider } from "./subscriptions/types.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
// Never production: only a throwaway on this machine (a shell may carry DATABASE_URL = prod).
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// getActiveTier reads through the site's own pool (lib/db.ts), made from DATABASE_URL at import.
if (!unsafe) process.env.DATABASE_URL = DB_URL;

const { createInstanceReader } = await import("./instanceConfigServer.ts");
const { getActiveTier, invalidateTier } = await import("./entitlements.ts");
const { writeTransition } = await import("./subscriptions/state.ts");
const { patreonObservation, parsePatreonTierMap } = await import("./subscriptions/patreonRecords.ts");
const { tierListRefusal, tierSettingRefusal } = await import("./tierGuard.ts");
const { tierList } = await import("./tiers.ts");
const sitePool = (await import("../../lib/db.ts")).default;

const RUN = `tiersys${process.pid}x${Date.now().toString(36)}`;
const GOLD = `t_${process.pid.toString(36)}${Date.now().toString(36)}`.slice(0, 30);
const SOURCES: Provider[] = ["stripe", "paypal", "patreon"];
const R = globalThis as typeof globalThis & { __instanceReader?: ReturnType<typeof createInstanceReader> };
let seq = 0;

const SUPPORTER = { id: "supporter", name: "Supporter", priceId: null, badgeId: null, perks: ["badge", "chat"], hidden: false };
const GOLD_TIER = { id: GOLD, name: "Gold", priceId: "price_GoldTiersys", badgeId: null, perks: ["badge", "chat", "polls"], hidden: false };

/** The site's settings: the card and PayPal modules on, a Patreon client (made-up values), and `values`. */
async function settings(values: Record<string, unknown>) {
  const plain = { "modules.stripe": true, "modules.paypal": true, "patreon.clientId": "client-made-up", ...values };
  const r = createInstanceReader({
    env: () => ({}), queryPlain: async () => Object.entries(plain).map(([key, value]) => ({ key, value })),
    fetchSecrets: async () => ({ values: { "patreon.clientSecret": "made-up-secret-value", "patreon.creatorRefreshToken": "made-up-token-value" } }),
    queryChainBuilt: async () => false, now: () => Date.now(),
    log: { warn() {}, error() {}, log() {} },
  });
  assert.equal(await r.load(), true);
  R.__instanceReader = r;
}

const obs = (provider: Provider, externalId: string, over: Partial<Observation> = {}): Observation => ({
  provider, externalId, tier: "supporter", status: "active", providerStatus: "active",
  renews: true, periodEnd: new Date(Date.now() + 20 * 86400_000), accessUntil: null, accountRef: null, observedAt: new Date(), ...over,
});

test("tiers on a real database", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.subscription_events WHERE event_id LIKE $1`, [`${RUN}%`]);
    await pool.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1`, [`${RUN}%`]);
    await pool.query(`DELETE FROM site.gift_subscriptions WHERE stripe_session_id LIKE $1`, [`cs_${RUN}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); await sitePool.end(); });

  const person = async () => {
    const who = `@${RUN}-${++seq}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
    return who;
  };
  const write = async (who: string, o: Observation) => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await writeTransition(c, { via: "webhook", viewer: who, sources: SOURCES, observations: [o] });
      await c.query("COMMIT");
    } finally { c.release(); }
    invalidateTier(who);
  };
  const tierOf = async (who: string) => { invalidateTier(who); return getActiveTier(who); };
  const id = (s: string) => `${RUN}_${s}_${++seq}`;

  await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]), "modules.patreon": true });

  await t.test("one tier configured: a record gives Supporter, as before", async () => {
    await settings({});
    const who = await person();
    await write(who, obs("stripe", id("one")));
    assert.equal(await tierOf(who), "supporter");
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]) });
  });

  await t.test("two sources at two tiers give the higher, whichever is written first", async () => {
    const a = await person();
    await write(a, obs("stripe", id("card"), { tier: "supporter" }));
    await write(a, obs("paypal", id("pp"), { tier: GOLD }));
    assert.equal(await tierOf(a), GOLD);
    const b = await person();
    await write(b, obs("paypal", id("pp"), { tier: GOLD }));
    await write(b, obs("stripe", id("card"), { tier: "supporter" }));
    assert.equal(await tierOf(b), GOLD);
  });

  await t.test("a gift gives Supporter (what /api/me's supporter reads); with a Gold record, Gold", async () => {
    const who = await person();
    await pool.query(`INSERT INTO site.gift_subscriptions (stripe_session_id, recipient_matrix_id, months, starts_at, expires_at)
                      VALUES ($1, $2, 1, now() - interval '1 day', now() + interval '29 days')`, [`cs_${RUN}_${++seq}`, who]);
    assert.equal(await tierOf(who), "supporter");
    await write(who, obs("stripe", id("card"), { tier: GOLD }));
    assert.equal(await tierOf(who), GOLD, "a gift never lowers a paid tier");
  });

  await t.test("a trial at a higher tier never lifts a paid lower one", async () => {
    const who = await person();
    await write(who, obs("paypal", id("pp"), { tier: "supporter" }));
    await write(who, obs("stripe", id("trial"), { tier: GOLD, providerStatus: "trialing" }));
    assert.equal(await tierOf(who), "supporter");
  });

  await t.test("a hidden tier keeps its holders; a renamed or moved tier loses nobody", async () => {
    const who = await person();
    await write(who, obs("stripe", id("card"), { tier: GOLD }));
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, { ...GOLD_TIER, hidden: true }]) });
    assert.equal(await tierOf(who), GOLD);
    await settings({ "billing.tiers": JSON.stringify([{ ...GOLD_TIER, name: "Platinum" }, SUPPORTER]) });
    assert.equal(await tierOf(who), GOLD);
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]) });
  });

  await t.test("a Patreon tier switched to Nothing ends the perks; switched back, restores them", async () => {
    const who = await person();
    const member = { memberId: id("pm"), userId: "77001", campaignId: "1", patronStatus: "active_patron", lastChargeStatus: "Paid",
      lastChargeDate: new Date(Date.now() - 5 * 86400_000).toISOString(), nextChargeDate: new Date(Date.now() + 25 * 86400_000).toISOString(),
      pledgeCadence: 1, isFreeTrial: false, isGifted: false, tierIds: ["9001"] };
    // Counts as is the setting patreon.tierMap; the next read of the membership maps by it.
    const observe = async (map: Record<string, string>) => {
      await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]), "patreon.tierMap": JSON.stringify(map) });
      const prior = (await pool.query(`SELECT period_end, tier, status FROM site.subscription_records WHERE provider = 'patreon' AND external_id = $1`, [member.memberId])).rows[0];
      await write(who, patreonObservation(member, {
        memberId: member.memberId, tierMap: parsePatreonTierMap(JSON.stringify(map)), observedAt: new Date(),
        prior: prior ? { periodEnd: prior.period_end, tier: prior.tier, status: prior.status } : null, order: tierList().map((x) => x.slug),
      }));
    };
    await observe({ 9001: GOLD });
    assert.equal(await tierOf(who), GOLD);
    await observe({});
    assert.equal(await tierOf(who), null, "Counts as Nothing: no tier");
    await observe({ 9001: GOLD });
    assert.equal(await tierOf(who), GOLD);
  });

  await t.test("a tier somebody holds cannot be deleted, only hidden; once nobody holds it, it can", async () => {
    // A tier of this test's own: no other row holds it.
    const OWN = { ...GOLD_TIER, id: `${GOLD}d`, name: "Bronze", priceId: "price_BronzeTiersys" };
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER, OWN]) });
    const who = await person();
    const card = id("card");
    await write(who, obs("stripe", card, { tier: OWN.id }));
    const refusal = await tierListRefusal(pool, JSON.stringify([SUPPORTER, GOLD_TIER]));
    assert.ok(refusal?.startsWith("Bronze cannot be deleted: 1 person holds it"), String(refusal));
    assert.equal(await tierListRefusal(pool, JSON.stringify([SUPPORTER, GOLD_TIER, { ...OWN, hidden: true }])), null, "hiding is allowed");
    assert.ok(await tierListRefusal(pool, JSON.stringify([SUPPORTER, GOLD_TIER, { ...OWN, priceId: "price_OtherTiersys" }])), "a held price cannot change");
    await write(who, obs("stripe", card, { tier: OWN.id, status: "ended", providerStatus: "canceled", renews: false, periodEnd: new Date(Date.now() - 86400_000), observedAt: new Date(Date.now() + 1000) }));
    assert.equal(await tierListRefusal(pool, JSON.stringify([SUPPORTER, GOLD_TIER])), null);
    assert.ok(await tierListRefusal(pool, JSON.stringify([GOLD_TIER])), "Supporter itself never goes: gifts give it");
    // Kick and YouTube say no end: such a record holds the tier until its time runs out, then not.
    const kick = id("kick");
    const kickAt = (until: number, observed: number) => write(who, obs("kick", kick, { tier: OWN.id, status: "active", providerStatus: "sub", renews: false,
      periodEnd: new Date(until), accessUntil: new Date(until), observedAt: new Date(observed) }));
    await kickAt(Date.now() + 86400_000, Date.now() - 1000);
    assert.ok((await tierListRefusal(pool, JSON.stringify([SUPPORTER, GOLD_TIER])))?.startsWith("Bronze cannot be deleted: 1 person holds it"));
    await kickAt(Date.now() - 86400_000, Date.now());
    assert.equal(await tierListRefusal(pool, JSON.stringify([SUPPORTER, GOLD_TIER])), null, "a Kick month that ran out holds nothing");
    // A live channel set to it holds it too; one that is archived, or whose rule is another now, does not.
    const hub = (await pool.query<{ id: number }>(`INSERT INTO site.community_spaces (kind, name, order_key) VALUES ('category', $1, 'a0') RETURNING id`, [RUN])).rows[0]!.id;
    try {
      const channel = (await pool.query<{ id: number }>(`INSERT INTO site.community_rooms (space_id, kind, name, order_key, see_rule, post_rule, post_tier)
        VALUES ($1, 'text', $2, 'a0', 'everyone', 'supporters', $3) RETURNING id`, [hub, RUN, OWN.id])).rows[0]!.id;
      const without = JSON.stringify([SUPPORTER, GOLD_TIER]);
      assert.equal(await tierListRefusal(pool, without), "Bronze cannot be deleted: a channel is set to it.");
      await pool.query(`UPDATE site.community_rooms SET post_rule = 'mods' WHERE id = $1`, [channel]);
      assert.equal(await tierListRefusal(pool, without), null);
      await pool.query(`UPDATE site.community_rooms SET see_rule = 'supporters', see_tier = $2 WHERE id = $1`, [channel, OWN.id]);
      assert.equal(await tierListRefusal(pool, without), "Bronze cannot be deleted: a channel is set to it.");
      await pool.query(`UPDATE site.community_rooms SET archived = true WHERE id = $1`, [channel]);
      assert.equal(await tierListRefusal(pool, without), null);
    } finally {
      await pool.query(`DELETE FROM site.community_rooms WHERE space_id = $1`, [hub]);
      await pool.query(`DELETE FROM site.community_spaces WHERE id = $1`, [hub]);
    }
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]) });
  });

  await t.test("the Supporter price a tier falls to cannot move under its card subscribers either", async () => {
    await settings({ "stripe.supporterPriceId": "price_SupNowTiersys" });
    const who = await person();
    await write(who, obs("stripe", id("card"), { tier: "supporter" }));
    const none = () => null;
    assert.ok((await tierSettingRefusal(pool, "stripe.supporterPriceId", "price_SupNewTiersys", { stripe: none }))?.startsWith("Supporter's price cannot change"));
    assert.ok(await tierSettingRefusal(pool, "stripe.supporterPriceId", undefined, { stripe: none, envPrice: undefined }), "clearing it is a change too");
    assert.equal(await tierSettingRefusal(pool, "stripe.supporterPriceId", "price_SupNowTiersys", { stripe: none }), null, "the same price is no change");
    // Supporter with a price of its own does not fall to the setting: moving the setting moves nobody.
    await settings({ "stripe.supporterPriceId": "price_SupNowTiersys", "billing.tiers": JSON.stringify([{ ...SUPPORTER, priceId: "price_SupOwnTiersys" }, GOLD_TIER]) });
    assert.equal(await tierSettingRefusal(pool, "stripe.supporterPriceId", "price_SupNewTiersys", { stripe: none }), null);
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]) });
  });

  await t.test("a waiting move up or a scheduled move down holds a tier: it cannot be deleted", async () => {
    const OWN = { ...GOLD_TIER, id: `${GOLD}p`, name: "Copper", priceId: "price_CopperTiersys" };
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER, OWN]) });
    const gen = <T,>(items: T[]) => ({ async *[Symbol.asyncIterator]() { yield* items; } });
    const stripeWith = (subs: unknown[], schedules: unknown[]) => () =>
      ({ subscriptions: { list: () => gen(subs) }, subscriptionSchedules: { list: () => gen(schedules) } }) as never;
    const without = JSON.stringify([SUPPORTER, GOLD_TIER]);
    assert.equal(await tierListRefusal(pool, without, { stripe: stripeWith([], []) }), null, "nobody holds or is moving to Copper");
    const up = stripeWith([{ pending_update: { subscription_items: [{ price: { id: OWN.priceId } }] } }], []);
    assert.ok((await tierListRefusal(pool, without, { stripe: up }))?.startsWith("Copper cannot be deleted: 1 person"));
    const down = stripeWith([], [{ status: "active", current_phase: { start_date: 100 }, phases: [
      { start_date: 100, items: [{ price: GOLD_TIER.priceId }] }, { start_date: 200, items: [{ price: OWN.priceId }] }] }]);
    assert.ok(await tierListRefusal(pool, without, { stripe: down }));
    const released = stripeWith([], [{ status: "released", current_phase: null, phases: [{ start_date: 200, items: [{ price: OWN.priceId }] }] }]);
    assert.equal(await tierListRefusal(pool, without, { stripe: released }), null, "a released schedule commits nobody");
    const broken = () => ({ subscriptions: { list: () => { throw new Error("down"); } } }) as never;
    assert.ok(await tierListRefusal(pool, without, { stripe: broken }), "no answer from Stripe is not 'nobody'");
    await settings({ "billing.tiers": JSON.stringify([SUPPORTER, GOLD_TIER]) });
  });
});
