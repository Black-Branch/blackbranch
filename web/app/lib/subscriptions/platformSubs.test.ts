// Twitch, Kick and YouTube subscriptions through linked accounts, on the REAL schema (a replayed
// Postgres, SQL_PARSE_DATABASE_URL — the patreon.test.ts setup) with fake platforms and made-up
// people. What a person holds is read through the site's own entitlement SQL.
// Locally: SQL_PARSE_DATABASE_URL=… node --test app/lib/subscriptions/platformSubs.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createConcurrencyGate } from "../concurrencyGate.ts";
import { PLATFORM_PROVIDERS, platformCounts, platformLevels, type PlatformProvider } from "../countsAsLevels.ts";
import { transactionOn, unlinkPlatformAccount } from "../platformUnlink.ts";
import { createPlatformSubs, releasePlatformRecords } from "./platformSubs.ts";
import { readKickEvent } from "./kickSubs.ts";
import { entitlementOf, subscribedElsewhere } from "./entitlement.ts";
import { writeTransition } from "./state.ts";
import type { Provider } from "./types.ts";
import { createInstanceReader } from "../instanceConfigServer.ts";
import { tierHasPerk } from "../tiers.ts";
import { subscriptionSources } from "./entitlement.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const RUN = `ps${process.pid}x${Date.now().toString(36)}`;
/** Platform ids of this run: digits, as the platforms' are. */
const IDS = `77${process.pid}`;
const CHANNEL = "900";
const DAY = 86_400_000;
const TIERS = ["supporter", "gold"];
type Table = { twitch?: Record<string, string>; kick?: string; youtube?: Record<string, { usd: number; tier: string | null }> };
let seq = 0;

/** The site's settings, as saved in the Admin Panel: two tiers, and a Counts as table. */
async function settings(countsAs: unknown) {
  const tier = (id: string, perks: string[]) => ({ id, name: id, priceId: id === "supporter" ? null : "price_MadeUpGold", badgeId: null, perks, hidden: false });
  const plain = { "billing.tiers": [tier("supporter", ["badge"]), tier("gold", ["badge", "polls"])], "money.countsAs": countsAs };
  const r = createInstanceReader({
    env: () => ({}), queryPlain: async () => Object.entries(plain).map(([key, value]) => ({ key, value: JSON.stringify(value) })),
    fetchSecrets: async () => ({ values: {} }), queryChainBuilt: async () => false, now: () => Date.now(), log: { warn() {}, error() {}, log() {} },
  });
  assert.equal(await r.load(), true);
  (globalThis as { __instanceReader?: unknown }).__instanceReader = r;
}

test("platform subscriptions, on a real database", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 8 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1 OR matrix_id LIKE $2`, [`${IDS}%`, `@${RUN}%`]);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id LIKE $1`, [`${RUN}%`]);
    for (const table of ["prelink_marks", "platform_links", "accounts", "users"]) await pool.query(`DELETE FROM site.${table} WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM stream.users WHERE id LIKE $1`, [`${RUN}%`]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await settings({});

  await t.test("the saved table decides which platforms are a source, at once", async () => {
    assert.deepEqual(subscriptionSources(), []);
    await settings({ twitch: { levels: { tier2: { usd: 9.99, tier: "gold" } } }, kick: { levels: { sub: { usd: 4.99, tier: null } } }, youtube: { levels: { Fan: { usd: 1.99, tier: "supporter" } } } });
    assert.deepEqual(subscriptionSources(), ["twitch", "youtube"]);
    await settings({});
    assert.deepEqual(subscriptionSources(), []);
  });

  /** A person; `oauth` links have the site.accounts row, `chat` links the site.platform_links row. */
  const person = async () => {
    const who = `@${RUN}-${++seq}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
    return who;
  };
  const newId = () => `${IDS}${String(++seq).padStart(4, "0")}`;
  const linkOauth = (who: string, p: PlatformProvider, id: string) =>
    pool.query(`INSERT INTO site.accounts (matrix_id, provider, provider_account_id, type) VALUES ($1, $2, $3, 'oauth')`, [who, p, id]);
  const linkChat = async (who: string, p: PlatformProvider, id: string) => {
    const canonical = `${RUN}${++seq}`;
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Made-up viewer')`, [canonical]);
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, $2, $3, $4)`, [who, p, id, canonical]);
    return canonical;
  };
  const line = (canonical: string, at: Date, member = true) =>
    pool.query(`INSERT INTO stream.chat_log (user_id, username, platform, message, is_member, created_at) VALUES ($1, 'viewer', 'youtube', 'hi', $2, $3)`, [canonical, member, at]);

  /** One adapter — a "process" — with a table the test can change and a fake Twitch. */
  function site(table: Table) {
    const s = { table, subs: new Map<string, string>(), asked: [] as string[][], scope: true, down: false, clock: null as Date | null, effects: [] as string[], lines: [] as string[] };
    const keep = (...a: unknown[]) => { s.lines.push(a.map(String).join(" ")); };
    const levels = () => platformLevels({
      twitch: { levels: Object.fromEntries(Object.entries(s.table.twitch ?? {}).map(([k, tier]) => [k, { usd: 5, tier }])) },
      kick: { levels: { sub: { usd: 5, tier: s.table.kick ?? null } } },
      youtube: { levels: s.table.youtube ?? {} },
    }, TIERS);
    const sources = (): Provider[] => ["stripe", "paypal", "patreon", ...PLATFORM_PROVIDERS.filter((p) => platformCounts(levels(), p))];
    const a = createPlatformSubs({
      pool, levels, sources, budget: createConcurrencyGate({ maxConcurrent: 4, maxQueued: 50, maxWaitMs: 5000 }),
      now: () => s.clock ?? new Date(),
      twitch: async () => (s.scope ? async (ids) => {
        s.asked.push([...ids]);
        if (s.down) throw new Error("Twitch answered 503 for the subscriber list");
        return new Map([...s.subs].filter(([id]) => ids.includes(id)));
      } : null),
      effects: async (v) => { s.effects.push(v); },
      log: { log: keep, warn: keep, error: keep },
    });
    const holds = async (who: string) => (await entitlementOf(pool as never, who, sources())).tier;
    return { s, a, holds, sources };
  }
  const recordsOf = async (id: string) => (await pool.query(`SELECT provider, matrix_id, tier, status, provider_status, renews, period_end, access_until, updated_at FROM site.subscription_records WHERE external_id = $1`, [id])).rows;
  const kick = (over: Record<string, unknown> = {}, type = "channel.subscription.new") => readKickEvent(type, {
    broadcaster: { user_id: Number(CHANNEL) }, duration: 1, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 30 * DAY).toISOString(), ...over,
  })!;

  await t.test("Twitch: linked and mapped holds its tier, by either kind of link; the end of the sub ends it", async () => {
    const { s, a, holds } = site({ twitch: { tier1: "supporter", tier3: "gold" } });
    const [ann, bea, cat] = [await person(), await person(), await person()];
    const [x, y, z, stranger] = [newId(), newId(), newId(), newId()];
    await linkOauth(ann, "twitch", x);
    await linkChat(bea, "twitch", y);
    await linkOauth(cat, "twitch", z);
    s.subs = new Map([[x, "tier1"], [y, "tier3"], [stranger, "tier3"]]);
    await a.readTwitch([x, y, z, stranger]);
    assert.deepEqual(s.asked.flat().sort(), [x, y, z], "a stranger's id was asked about");
    assert.deepEqual([await holds(ann), await holds(bea), await holds(cat)], ["supporter", "gold", null]);
    assert.deepEqual([tierHasPerk(await holds(ann), "polls"), tierHasPerk(await holds(bea), "polls"), tierHasPerk(await holds(cat), "badge")], [false, true, false], "each tier's own perks");
    assert.deepEqual(s.effects.sort(), [ann, bea].sort());
    assert.deepEqual(await recordsOf(stranger), []);
    assert.deepEqual(await recordsOf(z), [], "somebody without a subscription was written down");
    // The daily read of the same state writes the window on, and touches no badge.
    await a.readTwitch([x, y, z]);
    assert.equal(s.effects.length, 2);
    s.subs.delete(x);
    await a.readTwitch([x]);
    assert.equal(await holds(ann), null, "absent from a complete answer = ended");
    assert.equal(await holds(bea), "gold");
    s.subs.set(x, "tier3");
    await a.readTwitch([x]);
    assert.equal(await holds(ann), "gold", "subscribed again, at another level");
  });

  await t.test("a failed Twitch read ends nobody, a missing permission asks nothing, and an unread week ends access", async () => {
    const { s, a, holds } = site({ twitch: { tier1: "supporter" } });
    const who = await person();
    const id = newId();
    await linkOauth(who, "twitch", id);
    s.subs.set(id, "tier1");
    s.clock = new Date(Date.now() - 6 * DAY);
    await a.readTwitch([id]);
    s.subs.clear(); s.down = true; s.clock = null;
    await assert.rejects(a.readTwitch([id]), /503/);
    assert.equal(await holds(who), "supporter");
    s.down = false; s.scope = false;
    const asked = s.asked.length;
    assert.equal(await a.readTwitch([id]), "no_scope");
    assert.equal(s.asked.length, asked);
    assert.equal(await holds(who), "supporter");
    await pool.query(`UPDATE site.subscription_records SET access_until = access_until - interval '2 days' WHERE external_id = $1`, [id]);
    assert.equal(await holds(who), null, "a permission gone for good does not leave access open");
  });

  await t.test("a level to Nothing ends it from the stored level, mapping back restores it, no platform asked", async () => {
    const { s, a, holds } = site({ twitch: { tier1: "supporter", tier2: "supporter" } });
    const who = await person();
    const id = newId();
    await linkOauth(who, "twitch", id);
    s.subs.set(id, "tier1");
    await a.readTwitch([id]);
    const asked = s.asked.length;
    s.table = { twitch: { tier2: "supporter" } };
    await a.retier("twitch");
    assert.equal(await holds(who), null);
    s.table = { twitch: { tier1: "gold" } };
    await a.retier("twitch");
    assert.equal(await holds(who), "gold");
    // Every level to Nothing: no source at all, the record kept as it was.
    const before = await recordsOf(id);
    s.table = {};
    assert.equal(await holds(who), null);
    await a.readTwitch(null); await a.readYouTube(); await a.kickEvent(kick({ subscriber: { user_id: Number(id) } }));
    assert.equal(s.asked.length, asked, "a platform was asked while it counts for nothing");
    assert.deepEqual(await recordsOf(id), before, "written while it counts for nothing");
    s.table = { twitch: { tier1: "gold" } };
    assert.equal(await holds(who), "gold");
  });

  await t.test("a tier the site no longer has is Nothing; Prime's own row and a dearer YouTube level give nothing", () => {
    const of = (v: unknown) => platformLevels(JSON.stringify(v), TIERS);
    assert.equal(platformCounts(of({ twitch: { levels: { tier1: { usd: 5, tier: "gone" } } } }), "twitch"), false);
    assert.equal(platformCounts(of({ twitch: { levels: { prime: { usd: 5, tier: "gold" } } } }), "twitch"), false);
    const yt = { youtube: { levels: { Big: { usd: 25, tier: "gold" }, Small: { usd: 2, tier: "supporter" } } } };
    assert.equal(of(yt).youtube.member, "supporter");
    assert.equal(platformCounts(of({ youtube: { levels: { Big: { usd: 25, tier: "gold" }, Small: { usd: 2, tier: null } } } }), "youtube"), false);
    for (const junk of [null, "", "{", 5, [], { twitch: 1 }]) for (const p of PLATFORM_PROVIDERS) assert.equal(platformCounts(platformLevels(junk, TIERS), p), false);
  });

  await t.test("Kick: a sub, a renewal and gifts reach linked people only; a repeat, a late or an older event changes nothing", async () => {
    const { s, a, holds } = site({ kick: "supporter" });
    const [dan, eve] = [await person(), await person()];
    const [x, y, stranger] = [newId(), newId(), newId()];
    await linkOauth(dan, "kick", x);
    await linkOauth(eve, "kick", y);
    const first = kick({ subscriber: { user_id: Number(x) } });
    assert.equal(await a.kickEvent(first), 1);
    assert.equal(await holds(dan), "supporter");
    const r = (await recordsOf(x))[0];
    assert.equal(r.renews, false);
    assert.equal(r.access_until.getTime() - r.period_end.getTime(), 3 * DAY);
    // Redelivered, and after a restart.
    assert.equal(await a.kickEvent(first), 0);
    assert.equal(await site({ kick: "supporter" }).a.kickEvent(first), 0);
    assert.deepEqual((await recordsOf(x))[0], r);
    const later = kick({ subscriber: { user_id: Number(x) }, expires_at: new Date(Date.now() + 60 * DAY).toISOString() }, "channel.subscription.renewal");
    await a.kickEvent(later);
    await a.kickEvent(first); // the older one arrives last
    assert.equal((await recordsOf(x))[0].period_end.getTime(), later.periodEnd.getTime());
    await a.kickEvent(kick({ giftees: [{ user_id: Number(y) }, { user_id: null }, { user_id: Number(stranger) }] }, "channel.subscription.gifts"));
    assert.equal(await holds(eve), "supporter");
    assert.deepEqual(await recordsOf(stranger), []);
    assert.ok(!s.lines.join().includes(stranger));
    await pool.query(`UPDATE site.subscription_records SET access_until = now() - interval '1 second' WHERE external_id = $1`, [y]);
    assert.equal(await holds(eve), null, "past its end and the three days");
    // The warning before a second subscription names the service, and no renewal it does not know of.
    assert.deepEqual(await subscribedElsewhere(pool as never, dan, "stripe", ["stripe", "kick"]), { provider: "kick", periodEnd: null });
  });

  await t.test("Kick events: the end named, else the months from when it was made; anything unreadable is nothing", () => {
    const b = { broadcaster: { user_id: 900 }, subscriber: { user_id: 5 }, created_at: "2026-01-31T00:00:00Z" };
    assert.equal(readKickEvent("channel.subscription.new", { ...b, duration: 1 })!.periodEnd.toISOString(), "2026-02-28T00:00:00.000Z");
    assert.equal(readKickEvent("channel.subscription.renewal", { ...b, duration: 3 })!.periodEnd.toISOString(), "2026-04-30T00:00:00.000Z");
    for (const [type, body] of [["channel.followed", b], ["channel.subscription.new", { ...b, subscriber: null }], ["channel.subscription.new", { ...b, created_at: "x" }],
      ["channel.subscription.gifts", b], ["channel.subscription.new", null], ["channel.subscription.new", { ...b, broadcaster: {} }]] as const) assert.equal(readKickEvent(type, body), null);
  });

  await t.test("YouTube: the member badge on a linked account's lines, 30 days from the last one, one write a day", async () => {
    const { s, a, holds } = site({ youtube: { Small: { usd: 2, tier: "supporter" } } });
    const [fay, gus] = [await person(), await person()];
    const [x, y] = [newId(), newId()];
    const c = await linkChat(fay, "youtube", x);
    const plain = await linkChat(gus, "youtube", y);
    const t0 = Date.now() - 40 * DAY;
    s.clock = new Date(t0);
    await line(c, new Date(t0 - 60_000));
    await line(plain, new Date(t0 - 60_000), false);
    await a.readYouTube();
    const [r] = await recordsOf(x);
    assert.equal(r.access_until.getTime(), t0 - 60_000 + 30 * DAY);
    assert.deepEqual(await recordsOf(y), [], "no badge, no record");
    assert.equal(s.effects.length, 0, "a window already past entitles nobody");
    // A burst through the day: not written again until a day has passed, then once.
    for (let i = 1; i <= 20; i++) { await line(c, new Date(t0 + i * 3_600_000)); s.clock = new Date(t0 + i * 3_600_000 + 1); await a.readYouTube(); }
    assert.deepEqual((await recordsOf(x))[0], r, "a burst was written");
    s.clock = new Date(t0 + DAY + 1);
    await a.readYouTube();
    const second = (await recordsOf(x))[0];
    assert.equal(second.access_until.getTime(), t0 + 20 * 3_600_000 + 30 * DAY);
    // No newer line: nothing more is written on any later day.
    s.clock = new Date(t0 + 5 * DAY);
    await a.readYouTube();
    assert.deepEqual((await recordsOf(x))[0], second);
    // Today: the last line is 39 days old, access is over; one new line brings it back.
    s.clock = null;
    await a.readYouTube();
    assert.equal(await holds(fay), null);
    await line(c, new Date());
    await a.readYouTube();
    assert.equal(await holds(fay), "supporter");
  });

  await t.test("YouTube: another account's earlier badge does not count for a newly linked one", async () => {
    const { a, holds } = site({ youtube: { Small: { usd: 2, tier: "supporter" } } });
    const who = await person();
    const [old, now] = [newId(), newId()];
    const c = await linkChat(who, "youtube", now);
    await line(c, new Date(Date.now() - DAY));
    await pool.query(`INSERT INTO site.prelink_marks (matrix_id, platform, platform_id, kind, marked_at) VALUES ($1, 'youtube', $2, 'unlinked', now() - interval '1 hour')`, [who, old]);
    await a.readYouTube();
    assert.equal(await holds(who), null);
    await line(c, new Date());
    await a.readYouTube();
    assert.equal(await holds(who), "supporter");
  });

  await t.test("two sources give the higher tier, and the lower stays when the higher ends", async () => {
    const { s, a, holds } = site({ twitch: { tier3: "gold" }, kick: "supporter" });
    const who = await person();
    const [x, y] = [newId(), newId()];
    await linkOauth(who, "twitch", x);
    await linkOauth(who, "kick", y);
    s.subs.set(x, "tier3");
    await a.kickEvent(kick({ subscriber: { user_id: Number(y) } }));
    await a.readTwitch([x]);
    assert.equal(await holds(who), "gold");
    s.subs.clear();
    await a.readTwitch([x]);
    assert.equal(await holds(who), "supporter");
  });

  await t.test("unlinking ends it in the same transaction; linking it again and reading restores it", async () => {
    const { s, a, holds } = site({ twitch: { tier1: "supporter" }, kick: "supporter" });
    const who = await person();
    const [x, y] = [newId(), newId()];
    await linkOauth(who, "twitch", x);
    await linkOauth(who, "kick", y);
    s.subs.set(x, "tier1");
    await a.readTwitch([x]);
    await a.kickEvent(kick({ subscriber: { user_id: Number(y) } }));
    const unlink = (fail = false) => unlinkPlatformAccount(who, "twitch", {
      query: (sql, params) => pool.query(sql, params), transaction: transactionOn(pool), streamUnlink: async () => 200, revoke: async () => {}, decrypt: (v) => v,
      releaseRecords: async (q) => { await releasePlatformRecords(q, who, "twitch"); if (fail) throw new Error("the database went away"); },
    });
    await assert.rejects(unlink(true));
    assert.equal((await recordsOf(x)).length, 1, "a failed unlink removed the record");
    assert.deepEqual(await unlink(), { ok: true });
    assert.deepEqual(await recordsOf(x), []);
    assert.equal((await recordsOf(y)).length, 1, "another platform's record went too");
    // An answer that arrives after the unlink writes nothing.
    await a.readTwitch([x]);
    assert.deepEqual(await recordsOf(x), []);
    await linkOauth(who, "twitch", x);
    await a.readTwitch([x], "link");
    assert.equal((await recordsOf(x))[0].matrix_id, who);
    assert.equal(await holds(who), "supporter");
  });

  await t.test("an unlink between the platform's answer and the write: nothing is written", async () => {
    const who = await person();
    const id = newId();
    await linkOauth(who, "twitch", id);
    const { s, a } = site({ twitch: { tier1: "supporter" } });
    s.subs.set(id, "tier1");
    // The viewer's lock is held by an unlink under way; the read answers meanwhile and waits for it.
    const c = await pool.connect();
    await c.query("BEGIN");
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${who}`]);
    const reading = a.readTwitch([id]);
    await new Promise((r) => setTimeout(r, 300));
    await c.query(`DELETE FROM site.accounts WHERE matrix_id = $1`, [who]);
    await c.query("COMMIT");
    c.release();
    await reading;
    assert.deepEqual(await recordsOf(id), []);
  });

  await t.test("a deleted account and one two people hold are written nowhere; a record never moves to somebody else", async () => {
    const { s, a } = site({ twitch: { tier1: "supporter" } });
    const [gone, one, two] = [await person(), await person(), await person()];
    const [x, y] = [newId(), newId()];
    await linkOauth(gone, "twitch", x);
    await pool.query(`UPDATE site.users SET deleted_at = now() WHERE matrix_id = $1`, [gone]);
    await linkOauth(one, "twitch", y);
    await linkChat(two, "twitch", y);
    s.subs = new Map([[x, "tier1"], [y, "tier1"]]);
    await a.readTwitch([x, y]);
    assert.deepEqual([...(await recordsOf(x)), ...(await recordsOf(y))], []);
  });

  await t.test("one person who cannot be written does not stop the rest, and the read says it is not finished", async () => {
    const { s, a, holds } = site({ twitch: { tier1: "supporter" } });
    const [hal, ivy] = [await person(), await person()];
    const [x, y] = [newId(), newId()];
    await linkOauth(hal, "twitch", x);
    await linkOauth(ivy, "twitch", y);
    s.subs = new Map([[x, "tier1"], [y, "tier1"]]);
    const c = await pool.connect();
    await c.query("BEGIN");
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${hal}`]);
    try { await assert.rejects(a.readTwitch([x, y]), /1 of 2 not written/); } finally { await c.query("ROLLBACK"); c.release(); }
    assert.equal(await holds(ivy), "supporter");
    await a.readTwitch([x, y]);
    assert.equal(await holds(hal), "supporter");
  });

  await t.test("the platform records never touch a payment record", async () => {
    const who = await person();
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await writeTransition(c, { via: "webhook", viewer: who, sources: ["stripe"], observations: [{ provider: "stripe", externalId: `${IDS}card`, tier: "supporter", status: "active", providerStatus: "active", renews: true, periodEnd: null, accessUntil: null, observedAt: new Date() }] });
      await releasePlatformRecords((sql, p) => c.query(sql, p), who, "stripe");
      await c.query("COMMIT");
    } finally { c.release(); }
    assert.equal((await recordsOf(`${IDS}card`)).length, 1);
  });
});
