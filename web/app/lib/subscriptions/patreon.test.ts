// The Patreon adapter on the REAL schema (task 71). Patreon is a fake; the database is a replayed
// Postgres (SQL_PARSE_DATABASE_URL, the paypal.test.ts setup), because the link table, the locks,
// the stamp rule and the entitlement fragment are SQL a mock pool could not check. Every money rule
// has a case that fails when it is broken; the restart and retry cases are named so.
// Locally: SQL_PARSE_DATABASE_URL=… node --test app/lib/subscriptions/patreon.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createConcurrencyGate } from "../concurrencyGate.ts";
import { createPatreonSubscriptions, patreonHousekeep, readPatreonStatus } from "./patreon.ts";
import { parsePatreonTierMap, RENEWAL_BRIDGE_DAYS, type PatreonMember } from "./patreonRecords.ts";
import { subscribedElsewhere, viewerEntitledSql } from "./entitlement.ts";
import { writeTransition } from "./state.ts";
import type { Provider } from "./types.ts";
import { memberTag } from "../patreonLogTag.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const RUN = `pt${process.pid}x${Date.now().toString(36)}`;
const CAMPAIGN = "77";
const TIER = "1001";
const PERKS: Provider[] = ["stripe", "paypal", "patreon"];
const NO_PERKS: Provider[] = ["stripe", "paypal"];
const DAY = 86_400_000;
const roomy = () => createConcurrencyGate({ maxConcurrent: 4, maxQueued: 10, maxWaitMs: 5000 });
let seq = 0;

/** A fake Patreon (the creator token's view of the campaign) and what was asked of it. */
function fakePatreon() {
  const members = new Map<string, PatreonMember>();
  const asked: string[] = [];
  /** A member whose read always fails, and how. */
  const failFor = new Map<string, Error>();
  let down = false;
  const api = {
    getMember: async (id: string) => {
      asked.push(`member:${id}`);
      if (down) throw new (await import("../patreonApi.ts")).PatreonUnavailable("down");
      const f = failFor.get(id);
      if (f) throw f;
      return members.has(id) ? structuredClone(members.get(id)!) : null;
    },
    listMembers: async (cursor: string | null) => {
      asked.push(`list:${cursor ?? ""}`);
      const all = [...members.values()];
      const at = cursor ? Number(cursor) : 0;
      return { members: all.slice(at, at + 2).map((m) => structuredClone(m)), next: at + 2 < all.length ? String(at + 2) : null };
    },
    campaignId: async () => CAMPAIGN,
  };
  return { api, members, asked, failFor, setDown: (v: boolean) => { down = v; } };
}

function paidMember(memberId: string, userId: string, over: Partial<PatreonMember> = {}): PatreonMember {
  const charged = new Date(Date.now() - 2 * DAY);
  return {
    memberId, userId, campaignId: CAMPAIGN, patronStatus: "active_patron", lastChargeStatus: "Paid",
    lastChargeDate: charged.toISOString(), nextChargeDate: new Date(charged.getTime() + 30 * DAY).toISOString(),
    pledgeCadence: 1, isFreeTrial: false, isGifted: false, tierIds: [TIER], ...over,
  };
}

test("the Patreon adapter, on a real database", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL, max: 8 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.subscription_events WHERE event_id LIKE $1`, [`${RUN}%`]);
    await pool.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1`, [`${RUN}%`]);
    await pool.query(`DELETE FROM site.subscription_accounts WHERE provider_user_id LIKE $1`, [`9${process.pid}%`]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
    await pool.query(`DELETE FROM stream.links WHERE platform = 'patreon' AND platform_id LIKE $1`, [`9${process.pid}%`]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${RUN}%`]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const viewer = async () => {
    const who = `@${RUN}-${++seq}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
    return who;
  };
  const ids = () => ({ memberId: `${RUN}-m${++seq}`, userId: `9${process.pid}${String(++seq).padStart(4, "0")}` });
  const entitled = async (who: string, sources: Provider[] = PERKS) =>
    (await pool.query(`SELECT ${viewerEntitledSql("$1", "$2")} AS e`, [who, sources])).rows[0].e as boolean;
  const record = async (memberId: string) =>
    (await pool.query(`SELECT matrix_id, tier, status, provider_status, renews, access_until, account_ref FROM site.subscription_records
      WHERE provider = 'patreon' AND external_id = $1`, [memberId])).rows[0];

  /** One adapter — a "process". A restart is a fresh one over a fresh pool. */
  function adapter(p = fakePatreon(), over: { db?: Pool; tierMap?: Record<string, string>; sources?: Provider[]; unlinkStream?: () => Promise<{ ok: true } | { ok: false; status: 409 | 503; error: string }> } = {}) {
    const effects: string[] = [];
    const lines: string[] = [];
    const keep = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    const a = createPatreonSubscriptions({
      pool: over.db ?? pool, api: async () => p.api,
      tierMap: () => parsePatreonTierMap(over.tierMap ?? { [TIER]: "supporter" }),
      sources: () => over.sources ?? PERKS,
      effects: async (v) => { effects.push(v); },
      unlinkStream: over.unlinkStream ?? (async () => ({ ok: true })),
      linkBudget: roomy(), webhookBudget: roomy(),
      log: { log: keep, warn: keep, error: keep },
    });
    return { a, p, effects, lines };
  }
  const inbox = async (memberId: string, received = new Date()) => {
    const id = `${RUN}-ev${++seq}`;
    await pool.query(`INSERT INTO site.subscription_events (provider, event_id, event_type, received_at, external_id, body)
      VALUES ('patreon', $1, 'members:update', $2, $3, $4)`, [id, received, memberId, JSON.stringify({ member: memberId })]);
    return id;
  };
  const event = async (id: string) => (await pool.query(`SELECT applied_at, outcome, body FROM site.subscription_events WHERE event_id = $1`, [id])).rows[0];

  await t.test("link: a paid patron in a mapped tier is a Supporter, read with the creator's token", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p, effects } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    assert.deepEqual(await a.link({ matrixId: who, userId, memberIds: [memberId] }), { ok: true, checked: true });
    assert.deepEqual(p.asked, [`member:${memberId}`], "the membership is read by the creator's token, once");
    const r = await record(memberId);
    assert.equal(r.matrix_id, who);
    assert.equal(r.tier, "supporter");
    assert.equal(r.status, "active");
    assert.equal(r.account_ref, userId);
    assert.equal(await entitled(who), true);
    assert.deepEqual(effects, [who]);
  });

  await t.test("perks are OFF by default: no map → linked, never a Supporter; Patreon out of the sources → nothing either", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter(fakePatreon(), { tierMap: {} });
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal((await record(memberId)).tier, null);
    assert.equal(await entitled(who), false);
    // Mapped, but the switch (sources) leaves Patreon out: still nothing.
    const mapped = adapter(p);
    await mapped.a.observe(memberId, { via: "recheck", budget: roomy() });
    assert.equal(await entitled(who, NO_PERKS), false);
    assert.equal(await entitled(who, PERKS), true);
  });

  await t.test("not paid → no entitlement: pending, a free trial, a decline, a refund", async () => {
    for (const over of [
      { lastChargeStatus: "Pending" }, { lastChargeStatus: null, lastChargeDate: null, isFreeTrial: true },
      // A free trial whose last charge is Paid (an earlier pledge's), linked during the trial: nothing known is owed.
      { isFreeTrial: true },
      { patronStatus: "declined_patron", lastChargeStatus: "Declined" }, { lastChargeStatus: "Refunded" }, { lastChargeStatus: "Fraud" },
    ] as Partial<PatreonMember>[]) {
      const who = await viewer();
      const { memberId, userId } = ids();
      const { a, p } = adapter();
      p.members.set(memberId, paidMember(memberId, userId, over));
      await a.link({ matrixId: who, userId, memberIds: [memberId] });
      assert.equal(await entitled(who), false, JSON.stringify(over));
    }
  });

  await t.test("a free trial on a tier mapped to Supporter, over a paid tier that gives nothing: never a Supporter (the reviewer's sequence)", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter(fakePatreon(), { tierMap: { [TIER]: "supporter" } });
    // Paid for tier 3003, which the streamer did not map: linked, nothing.
    p.members.set(memberId, paidMember(memberId, userId, { tierIds: ["3003"] }));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal(await entitled(who), false);
    // A free trial starts on tier 1001 (mapped to Supporter); the last charge is still the Paid one.
    p.members.set(memberId, paidMember(memberId, userId, { tierIds: [TIER], isFreeTrial: true }));
    await inbox(memberId);
    await a.drain();
    assert.equal(await entitled(who), false, "a free trial made a Supporter");
  });

  await t.test("a free trial over a paid Supporter period: the paid period is kept, to its end and no further", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    const paid = paidMember(memberId, userId);
    p.members.set(memberId, paid);
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const before = await record(memberId);
    p.members.set(memberId, paidMember(memberId, userId, { isFreeTrial: true, tierIds: ["4004"], nextChargeDate: new Date(Date.now() + 5 * DAY).toISOString() }));
    await inbox(memberId);
    await a.drain();
    const r = await record(memberId);
    assert.equal(await entitled(who), true, "the period they paid for was lost when a trial started");
    assert.equal(r.tier, "supporter");
    assert.equal(new Date(r.access_until).getTime(), Date.parse(paid.nextChargeDate!), "kept beyond the paid period (no bridge in a trial)");
    assert.ok(before.access_until, "vacuity: the record was entitled before the trial");
  });

  await t.test("a refund AFTER the patron was entitled ends it at the next read (webhook → inbox → drain)", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal(await entitled(who), true);
    p.members.set(memberId, paidMember(memberId, userId, { lastChargeStatus: "Refunded" }));
    const ev = await inbox(memberId);
    assert.ok((await a.drain()).rows >= 1);
    assert.equal(await entitled(who), false);
    const row = await event(ev);
    assert.equal(row.outcome, "applied");
    assert.equal(row.body, null, "an applied inbox body is cleared");
  });

  await t.test("a cancelled pledge keeps the period it paid for, then ends", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId, { patronStatus: "former_patron", nextChargeDate: null }));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal(await entitled(who), true);
    const r = await record(memberId);
    assert.equal(r.renews, false);
    // Its paid month is the charge + 1 month, with no renewal bridge.
    const charged = Date.parse(p.members.get(memberId)!.lastChargeDate!);
    assert.ok(Math.abs(new Date(r.access_until).getTime() - charged) < 32 * DAY && new Date(r.access_until).getTime() - charged > 27 * DAY);
  });

  await t.test("a renewing patron's access runs to the paid period's end + the bridge, no further", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    const m = paidMember(memberId, userId);
    p.members.set(memberId, m);
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const until = new Date((await record(memberId)).access_until).getTime();
    assert.equal(until, Date.parse(m.nextChargeDate!) + RENEWAL_BRIDGE_DAYS * DAY);
  });

  await t.test("the drain ignores a member nobody linked: nothing is written for them", async () => {
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    const ev = await inbox(memberId);
    await a.drain();
    assert.equal(await record(memberId), undefined);
    assert.equal((await event(ev)).outcome, "ignored");
  });

  await t.test("a member of another campaign is refused, never written", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId, { campaignId: "999" }));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal(await record(memberId), undefined);
    assert.equal(await entitled(who), false);
  });

  await t.test("one Patreon user ↔ one site account: another account's Patreon is refused, and a second Patreon for one account", async () => {
    const one = await viewer();
    const two = await viewer();
    const first = ids();
    const second = ids();
    const { a, p } = adapter();
    p.members.set(first.memberId, paidMember(first.memberId, first.userId));
    await a.link({ matrixId: one, ...first, memberIds: [first.memberId] });
    assert.deepEqual(await a.link({ matrixId: two, userId: first.userId, memberIds: [first.memberId] }), { ok: false, reason: "taken" });
    assert.equal(await entitled(two), false, "the refused link gave nothing");
    assert.deepEqual(await a.link({ matrixId: one, userId: second.userId, memberIds: [] }), { ok: false, reason: "other_account" });
    const rows = (await pool.query(`SELECT matrix_id FROM site.subscription_accounts WHERE provider = 'patreon' AND provider_user_id = ANY($1)`, [[first.userId, second.userId]])).rows;
    assert.deepEqual(rows.map((r) => r.matrix_id), [one]);
  });

  await t.test("unlink: the link is MARKED first (under the viewer's and the Patreon user's locks), then the stream side, then the link and the records go; a failure on the stream side leaves the intent, not a half", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const markedNow = async () => (await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1 AND unlinking_at IS NOT NULL`, [who])).rows.length;
    let seenByStream = -1;
    const failing = adapter(fakePatreon(), { unlinkStream: async () => { seenByStream = await markedNow(); return { ok: false, status: 503, error: "x" }; } });
    failing.p.members.set(memberId, paidMember(memberId, userId));
    await failing.a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal((await failing.a.unlink(who)).ok, false);
    assert.equal(seenByStream, 1, "the stream side ran before the unlink was recorded — a restart then would leave a half nobody can see");
    assert.equal(await markedNow(), 1, "a failed stream unlink dropped the intent");
    const { a } = adapter(failing.p);
    assert.deepEqual(await a.unlink(who), { ok: true });
    assert.equal(await entitled(who), false);
    assert.equal(await record(memberId), undefined);
    assert.equal((await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows.length, 0);
    // A webhook for the member after the unlink writes nothing.
    await inbox(memberId);
    await a.drain();
    assert.equal(await record(memberId), undefined);
    // …and the same Patreon can now be linked by another account.
    const other = await viewer();
    assert.deepEqual(await a.link({ matrixId: other, userId, memberIds: [memberId] }), { ok: true, checked: true });
    assert.equal(await entitled(other), true);
  });

  await t.test("linking binds an identity Patreon credits were already written to, and writes no ledger row", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const canonical = `pt${seq}`.padEnd(12, "0").slice(0, 12);
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'A patron') ON CONFLICT DO NOTHING`, [canonical]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('patreon', $1, $2)`, [userId, canonical]);
    const ledger = async () => (await pool.query(`SELECT count(*)::int AS n, COALESCE(sum(amount_usd), 0)::text AS s FROM stream.support_events`)).rows[0];
    const before = await ledger();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const bound = (await pool.query(`SELECT canonical_id FROM site.platform_links WHERE matrix_id = $1 AND platform = 'patreon' AND platform_id = $2`, [who, userId])).rows;
    assert.deepEqual(bound.map((r) => r.canonical_id), [canonical]);
    assert.deepEqual(await ledger(), before, "linking never writes or changes money");
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [who]);
    await pool.query(`DELETE FROM stream.links WHERE platform = 'patreon' AND platform_id = $1`, [userId]);
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [canonical]);
  });

  await t.test("RETRY: the same inbox row twice, and the drain run twice, leave one record and the same state", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [] });
    await inbox(memberId);
    await inbox(memberId);
    await a.drain();
    await a.drain();
    const n = (await pool.query(`SELECT count(*)::int AS n FROM site.subscription_records WHERE provider = 'patreon' AND external_id = $1`, [memberId])).rows[0].n;
    assert.equal(n, 1);
    assert.equal(await entitled(who), true);
    assert.equal(p.asked.filter((x) => x === `member:${memberId}`).length, 1, "two rows for one member in a tick are one read");
  });

  await t.test("RESTART: rows a process left unapplied (Patreon was down) are applied by the next process", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const first = adapter();
    first.p.members.set(memberId, paidMember(memberId, userId));
    await first.a.link({ matrixId: who, userId, memberIds: [] });
    const ev = await inbox(memberId);
    first.p.setDown(true);
    await first.a.drain();
    assert.equal((await event(ev)).applied_at, null, "a read that failed leaves the row for later");
    const fresh = new Pool({ connectionString: DB_URL, max: 2 });
    try {
      first.p.setDown(false);
      // The process stops; by the time the next one runs, the row's wait is over.
      await pool.query(`UPDATE site.subscription_events SET next_attempt_at = now() - interval '1 second' WHERE event_id = $1`, [ev]);
      const second = adapter(first.p, { db: fresh });
      await second.a.drain();
      assert.equal((await event(ev)).outcome, "applied");
      assert.equal(await entitled(who), true);
    } finally { await fresh.end(); }
  });

  await t.test("ORDER: an older read never overwrites a newer one", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId, { lastChargeStatus: "Refunded" }));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    // A read made BEFORE that one (a slow sweep page), carrying the old Paid state, arrives late.
    const r = await a.observe(memberId, { via: "recheck", budget: roomy(), preRead: paidMember(memberId, userId), stamp: new Date(Date.now() - 60_000) });
    assert.equal(r.outcome, "stale");
    assert.equal(await entitled(who), false);
  });

  await t.test("check again: re-reads now, once a minute; a patron with no membership yet is looked for in the campaign", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    let clock = Date.now();
    const p = fakePatreon();
    const a = createPatreonSubscriptions({
      pool, api: async () => p.api, tierMap: () => parsePatreonTierMap({ [TIER]: "supporter" }), sources: () => PERKS,
      now: () => new Date(clock), effects: async () => {}, unlinkStream: async () => ({ ok: true }),
      linkBudget: roomy(), webhookBudget: roomy(), log: { log: () => {}, warn: () => {}, error: () => {} } });
    assert.deepEqual(await a.check(who), { ok: false, reason: "not_linked" });
    await a.link({ matrixId: who, userId, memberIds: [] });
    // They pledge after linking: a webhook was missed. Check again finds them in the campaign.
    p.members.set(`${RUN}-other1`, paidMember(`${RUN}-other1`, "1"));
    p.members.set(`${RUN}-other2`, paidMember(`${RUN}-other2`, "2"));
    p.members.set(memberId, paidMember(memberId, userId));
    assert.deepEqual(await a.check(who), { ok: true });
    assert.equal(await entitled(who), true);
    assert.ok(p.asked.includes("list:2"), "the search read past the first page");
    const again = await a.check(who);
    assert.equal(again.ok, false);
    assert.equal((again as { reason: string }).reason, "too_soon");
    clock += 61_000;
    p.members.set(memberId, paidMember(memberId, userId, { lastChargeStatus: "Refunded" }));
    assert.deepEqual(await a.check(who), { ok: true });
    assert.equal(await entitled(who), false);
    await pool.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1`, [`${RUN}-other%`]);
  });

  await t.test("the sweep re-reads every linked patron (a changed tier map applies), and a member Patreon dropped ends", async () => {
    const one = await viewer();
    const two = await viewer();
    const a1 = ids();
    const a2 = ids();
    const p = fakePatreon();
    const off = adapter(p, { tierMap: {} });
    p.members.set(a1.memberId, paidMember(a1.memberId, a1.userId));
    p.members.set(a2.memberId, paidMember(a2.memberId, a2.userId));
    await off.a.link({ matrixId: one, ...a1, memberIds: [a1.memberId] });
    await off.a.link({ matrixId: two, ...a2, memberIds: [a2.memberId] });
    assert.equal(await entitled(one), false);
    // The streamer maps the tier: the sweep applies it to everyone linked.
    const on = adapter(p);
    p.members.delete(a2.memberId);
    assert.ok((await on.a.sweep()).written >= 2);
    assert.equal(await entitled(one), true);
    assert.equal(await entitled(two), false, "a member Patreon no longer lists is ended");
    assert.equal((await record(a2.memberId)).status, "ended");
  });

  await t.test("paying twice is visible: a Supporter through Patreon is 'subscribed elsewhere' for the card checkout", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const e = await subscribedElsewhere(pool, who, "stripe", PERKS);
    assert.equal(e?.provider, "patreon");
    assert.equal(await subscribedElsewhere(pool, who, "stripe", NO_PERKS), null, "perks off: Patreon is not a subscription here");
  });

  // ── One member that always fails must not stop the rest (reviewer, round 1, finding 3) ──────────
  const { PatreonRefused, PatreonUnavailable } = await import("../patreonApi.ts");
  const row = async (id: string) => (await pool.query(`SELECT applied_at, outcome, attempts, next_attempt_at FROM site.subscription_events WHERE event_id = $1`, [id])).rows[0];
  const twoLinked = async () => {
    const x = { who: await viewer(), ...ids() };
    const y = { who: await viewer(), ...ids() };
    const h = adapter();
    h.p.members.set(x.memberId, paidMember(x.memberId, x.userId));
    h.p.members.set(y.memberId, paidMember(y.memberId, y.userId));
    await h.a.link({ matrixId: x.who, userId: x.userId, memberIds: [] });
    await h.a.link({ matrixId: y.who, userId: y.userId, memberIds: [] });
    return { x, y, h };
  };

  await t.test("a member Patreon REFUSES is marked failed and the drain goes on to the rows behind it, in the same tick", async () => {
    const { x, y, h } = await twoLinked();
    h.p.failFor.set(x.memberId, new PatreonRefused("member", 403));
    const ex = await inbox(x.memberId, new Date(Date.now() - 60_000));
    const ey = await inbox(y.memberId);
    await h.a.drain();
    assert.equal((await row(ex)).outcome, "failed:refused");
    assert.equal((await row(ey)).outcome, "applied", "the row behind a refused member was not applied");
    assert.equal(await entitled(y.who), true);
    assert.ok(h.lines.some((l) => l.includes("[patreon-inbox-failed]") && l.includes(memberTag(x.memberId))), "nobody is told");
    assert.ok(!h.lines.some((l) => l.includes(x.memberId)), "a log line names the member id in the clear");
  });

  await t.test("a member Patreon cannot answer is tried again later with a growing wait, and never holds up the rows behind it", async () => {
    const { x, y, h } = await twoLinked();
    h.p.failFor.set(x.memberId, new PatreonUnavailable("member answered 503"));
    const ex = await inbox(x.memberId, new Date(Date.now() - 60_000));
    const ey = await inbox(y.memberId);
    await h.a.drain();
    await h.a.drain();
    const r = await row(ex);
    assert.equal(r.applied_at, null, "a transient failure was given up at once");
    assert.equal(r.attempts, 1, "the failed row was retried at once instead of waiting");
    assert.ok(new Date(r.next_attempt_at).getTime() > Date.now(), "no wait before the next try");
    assert.equal((await row(ey)).outcome, "applied", "the row behind a failing member was starved");
    // Once Patreon answers and the wait is over, it applies.
    h.p.failFor.delete(x.memberId);
    await pool.query(`UPDATE site.subscription_events SET next_attempt_at = now() - interval '1 second' WHERE event_id = $1`, [ex]);
    await h.a.drain();
    assert.equal((await row(ex)).outcome, "applied");
  });

  await t.test("any other error for one member (a database fault in its write) is retried later; the rest go on", async () => {
    const { x, y, h } = await twoLinked();
    h.p.failFor.set(x.memberId, new Error("boom in one record"));
    const ex = await inbox(x.memberId, new Date(Date.now() - 60_000));
    const ey = await inbox(y.memberId);
    await h.a.drain();
    assert.equal((await row(ex)).attempts, 1);
    assert.equal((await row(ey)).outcome, "applied");
  });

  await t.test("after the last try a row is given up on, with a journal line a person can find", async () => {
    const { x, h } = await twoLinked();
    h.p.failFor.set(x.memberId, new PatreonUnavailable("member answered 503"));
    const ex = await inbox(x.memberId);
    await pool.query(`UPDATE site.subscription_events SET attempts = 9 WHERE event_id = $1`, [ex]);
    await h.a.drain();
    assert.equal((await row(ex)).outcome, "failed:gave up");
    assert.ok(h.lines.some((l) => l.includes("[patreon-inbox-gave-up]") && l.includes(memberTag(x.memberId))));
    assert.ok(!h.lines.some((l) => l.includes(x.memberId)), "a log line names the member id in the clear");
  });

  await t.test("a refusal of the creator's token (site-wide) stops the drain and marks nothing — every row waits for the fix", async () => {
    const { x, h } = await twoLinked();
    h.p.failFor.set(x.memberId, new PatreonRefused("creator token renewal", 400, true));
    const ex = await inbox(x.memberId);
    await assert.rejects(h.a.drain(), (e: unknown) => e instanceof PatreonRefused && e.siteWide);
    const r = await row(ex);
    assert.equal(r.outcome, null);
    assert.equal(r.attempts, 0);
    h.p.failFor.delete(x.memberId);
    await h.a.drain();
  });

  await t.test("the sweep goes past a member that fails, and reports itself unfinished when one could not be read", async () => {
    const { x, y, h } = await twoLinked();
    await h.a.observe(x.memberId, { via: "recheck", budget: roomy() });
    await h.a.observe(y.memberId, { via: "recheck", budget: roomy() });
    // Patreon lists neither (both read alone); X's read fails, Y is gone.
    h.p.members.clear();
    h.p.failFor.set(x.memberId, new PatreonUnavailable("member answered 503"));
    const r = await h.a.sweep();
    assert.equal((await record(y.memberId)).status, "ended", "the sweep stopped at the failing member");
    assert.ok(r.failed >= 1, "an unfinished sweep reported itself finished");
    h.p.failFor.set(x.memberId, new PatreonRefused("member", 403));
    const r2 = await h.a.sweep();
    assert.equal(r2.failed, 0, "a refused member is not a retry");
    assert.ok(r2.refused >= 1);
  });

  await t.test("F3: with linking NOT set up, unread inbox rows are marked ignored (no Patreon read) and go after 30 days; set up, they are left for the drain", async () => {
    const { memberId } = ids();
    const fresh = await inbox(memberId);
    const old = await inbox(memberId, new Date(Date.now() - 31 * DAY));
    await patreonHousekeep(pool, true);
    assert.equal((await event(fresh)).outcome, null, "housekeeping took a row the drain should apply");
    await patreonHousekeep(pool, false);
    assert.equal((await event(fresh)).outcome, "ignored");
    assert.equal(await event(old), undefined, "an old unread row piled up");
  });

  await t.test("what the person is shown: what Patreon gives now, perks off, and paying twice (card + Patreon)", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    assert.equal((await readPatreonStatus(pool, who, { offered: true, perksOn: true, billedSources: ["stripe"] })).linkedAt, null);
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const on = await readPatreonStatus(pool, who, { offered: true, perksOn: true, billedSources: ["stripe"] });
    assert.ok(on.linkedAt);
    assert.equal(on.membership?.entitles, true);
    assert.equal(on.payingTwice, false);
    const off = await readPatreonStatus(pool, who, { offered: true, perksOn: false, billedSources: ["stripe"] });
    assert.equal(off.membership?.entitles, false, "perks switched off: the same membership gives nothing");
    // A card subscription on top: told, never silently charged for nothing.
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await writeTransition(c, { via: "webhook", viewer: who, sources: PERKS, observations: [{
        provider: "stripe", externalId: `${RUN}-sub${++seq}`, tier: "supporter", status: "active", providerStatus: "active", renews: true,
        periodEnd: new Date(Date.now() + 20 * DAY), accessUntil: new Date(Date.now() + 27 * DAY), observedAt: new Date() }] });
      await c.query("COMMIT");
    } finally { c.release(); }
    assert.equal((await readPatreonStatus(pool, who, { offered: true, perksOn: true, billedSources: ["stripe"] })).payingTwice, true);
    assert.equal((await readPatreonStatus(pool, who, { offered: true, perksOn: false, billedSources: ["stripe"] })).payingTwice, false, "perks off: not paying twice for perks");
  });

  await t.test("the transition function stays the only writer: a direct observation for another viewer's record is refused", async () => {
    const who = await viewer();
    const thief = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const r = await writeTransition(c, { via: "link", viewer: thief, sources: PERKS, observations: [{
        provider: "patreon", externalId: memberId, tier: "supporter", status: "active", providerStatus: "x", renews: true,
        periodEnd: null, accessUntil: null, observedAt: new Date() }] });
      await c.query("COMMIT");
      assert.equal(r.refused.length, 1);
    } finally { c.release(); }
    assert.equal(await entitled(thief), false);
  });

  // ── A deletion in progress (config/deletion-in-progress.mjs): one fact, read under the viewer's lock ──
  const startDeletionOf = (who: string) => pool.query(`INSERT INTO site.account_deletions (matrix_id, attempt_started_at) VALUES ($1, now())
    ON CONFLICT (matrix_id) DO UPDATE SET attempt_started_at = now(), attempt_ended_at = NULL, attempt_outcome = NULL`, [who]);
  /** A transaction held open with the viewer's lock and `steps` run (what a deletion's site transaction does). */
  const heldViewer = async (who: string, steps: [string, unknown[]][]) => {
    const c = await pool.connect();
    await c.query("BEGIN");
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${who}`]);
    for (const [sql, params] of steps) await c.query(sql, params);
    return { commit: async () => { await c.query("COMMIT"); c.release(); } };
  };

  await t.test("P2: a membership write in flight waits for the deletion's site transaction, and then writes nothing", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [] });
    await startDeletionOf(who);
    // The deletion's site transaction: the viewer's lock first, then the person's Patreon rows go.
    const site = await heldViewer(who, [
      [`DELETE FROM site.subscription_accounts WHERE matrix_id = $1`, [who]],
      [`UPDATE site.account_deletions SET site_erased_at = now(), attempt_ended_at = now(), attempt_outcome = 'done' WHERE matrix_id = $1`, [who]],
    ]);
    const writing = a.observe(memberId, { via: "webhook", budget: roomy() });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await record(memberId), undefined, "the write did not wait for the deletion");
    await site.commit();
    assert.equal((await writing).outcome, "unlinked");
    assert.equal(await record(memberId), undefined, "a membership record was written for a deleted account");
  });

  await t.test("P2: while a deletion is in progress, no membership is written (inbox, sweep, Check again all go through observe)", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [] });
    await startDeletionOf(who);
    assert.equal((await a.observe(memberId, { via: "recheck", budget: roomy() })).outcome, "unlinked");
    assert.equal(await record(memberId), undefined);
    // The attempt fails (the person still exists): writes come back.
    await pool.query(`UPDATE site.account_deletions SET attempt_ended_at = now(), attempt_outcome = 'failed:stream' WHERE matrix_id = $1`, [who]);
    assert.equal((await a.observe(memberId, { via: "recheck", budget: roomy() })).outcome, "written");
  });

  await t.test("P5: Link Patreon refuses while the account's deletion is in progress", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await startDeletionOf(who);
    assert.deepEqual(await a.link({ matrixId: who, userId, memberIds: [memberId] }), { ok: false, reason: "deleting" });
    assert.equal((await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows.length, 0);
  });

  await t.test("the lock order: two writers taking viewer → Patreon user, held at once, never deadlock", async () => {
    const who = await viewer();
    const { userId } = ids();
    const take = async () => {
      const c = await pool.connect();
      await c.query("BEGIN");
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${who}`]);
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`link:patreon:${userId}`]);
      return c;
    };
    const first = await take();
    const second = take();
    await new Promise((r) => setTimeout(r, 300));
    await first.query("COMMIT"); first.release();
    const c2 = await Promise.race([second, new Promise<null>((r) => setTimeout(() => r(null), 5_000))]);
    assert.ok(c2, "the second writer never got the locks");
    await c2!.query("COMMIT"); c2!.release();
  });

  await t.test("finding 4: Unlink is one durable intent — a restart between its steps leaves it marked (shown, resolving to nobody), and the site finishes it", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    let crash = true;
    const dying = adapter(fakePatreon(), { unlinkStream: async () => { if (crash) throw new Error("the process died here"); return { ok: true }; } });
    dying.p.members.set(memberId, paidMember(memberId, userId));
    await dying.a.link({ matrixId: who, userId, memberIds: [memberId] });
    await assert.rejects(dying.a.unlink(who), /died here/);
    const row = (await pool.query(`SELECT unlinking_at IS NOT NULL AS marked FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows[0];
    assert.deepEqual(row, { marked: true }, "the intent was not recorded before the stream side");
    const st = await readPatreonStatus(pool, who, { offered: true, perksOn: true, billedSources: [] });
    assert.ok(st.linkedAt && st.unlinking, "the panel would not show the unfinished unlink");
    // A membership write for the marked link writes nothing (the link resolves to nobody).
    assert.equal((await dying.a.observe(memberId, { via: "webhook", budget: roomy() })).outcome, "unlinked");
    // RESTART: a fresh process finishes it (after its grace).
    crash = false;
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = now() - interval '1 minute' WHERE matrix_id = $1`, [who]);
    const fresh = adapter(dying.p);
    assert.equal(await fresh.a.finishUnlinks(), 1);
    assert.equal((await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows.length, 0);
    assert.equal(await record(memberId), undefined, "the person's Patreon records were not released");
    // RETRY: nothing left to finish.
    assert.equal(await fresh.a.finishUnlinks(), 0);
  });

  // ── Round 9 (the reviewer's SHIP with should-fix, the second seat's U1) ──
  /** An unlink whose stream step waits until release() — held between its steps. */
  const heldUnlink = (p = fakePatreon()) => {
    let release!: () => void;
    let entered!: () => void;
    const inStream = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    // The stream step as platformUnlink.ts does it: the person's Patreon binding is removed, then it waits.
    const h = adapter(p, { unlinkStream: async () => {
      await pool.query(`DELETE FROM site.platform_links WHERE platform = 'patreon' AND matrix_id IN (SELECT matrix_id FROM site.subscription_accounts WHERE unlinking_at IS NOT NULL)`);
      entered(); await gate; return { ok: true };
    } });
    return { ...h, release, inStream };
  };

  await t.test("U1/finding 4: another account linking during an unfinished unlink is told 'taken' and nothing is bound", async () => {
    const a1 = await viewer();
    const b1 = await viewer();
    const { memberId, userId } = ids();
    const A = heldUnlink();
    A.p.members.set(memberId, paidMember(memberId, userId));
    await A.a.link({ matrixId: a1, userId, memberIds: [] });
    const unlinking = A.a.unlink(a1);
    await A.inStream;
    const { a: B } = adapter(A.p);
    assert.deepEqual(await B.link({ matrixId: b1, userId, memberIds: [] }), { ok: false, reason: "taken" }, "B linked a Patreon account another account was still unlinking");
    assert.equal((await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [b1])).rows.length, 0);
    assert.equal((await pool.query(`SELECT 1 FROM site.platform_links WHERE matrix_id = $1 AND platform = 'patreon'`, [b1])).rows.length, 0, "B was bound with no link row");
    A.release();
    assert.deepEqual(await unlinking, { ok: true });
    // Now free: B links.
    assert.deepEqual(await B.link({ matrixId: b1, userId, memberIds: [] }), { ok: true, checked: true });
  });

  await t.test("finding 2: a re-link by the same account during its unlink wins — the unlink's later steps act on nothing, the records stay", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const A = heldUnlink();
    A.p.members.set(memberId, paidMember(memberId, userId));
    await A.a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal(await entitled(who), true);
    const unlinking = A.a.unlink(who);
    await A.inStream;
    const { a: again } = adapter(A.p);
    assert.equal((await again.link({ matrixId: who, userId, memberIds: [memberId] })).ok, true, "the re-link was refused");
    A.release();
    const out = await unlinking;
    assert.equal(out.ok, false, "the overtaken unlink claimed success");
    assert.equal(await entitled(who), true, "the overtaken unlink released the re-linked person's records");
    assert.deepEqual((await pool.query(`SELECT unlinking_at IS NULL AS live FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows, [{ live: true }]);
  });

  await t.test("finding 3: a refused unlink (a ban) writes no mark; a marked link still ENDS access on a refund and never grants", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter(fakePatreon(), {});
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    // The ban refusal comes BEFORE the mark.
    const refusing = createPatreonSubscriptions({
      pool, api: async () => p.api, tierMap: () => parsePatreonTierMap({ [TIER]: "supporter" }), sources: () => PERKS,
      effects: async () => {}, unlinkStream: async () => ({ ok: true }), linkBudget: roomy(), webhookBudget: roomy(),
      unlinkRefusal: async () => ({ ok: false, status: 409, error: "You can unlink this account when your ban ends." }),
      log: { log() {}, warn() {}, error() {} },
    });
    assert.equal((await refusing.unlink(who)).ok, false);
    assert.deepEqual((await pool.query(`SELECT unlinking_at IS NULL AS live FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows, [{ live: true }], "a refused unlink left a mark");
    // A marked link (an unlink under way): a refund on Patreon still ends the perks…
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = now() WHERE matrix_id = $1`, [who]);
    p.members.set(memberId, { ...paidMember(memberId, userId), lastChargeStatus: "Refunded", patronStatus: "declined_patron" });
    await a.observe(memberId, { via: "webhook", budget: roomy() });
    assert.equal(await entitled(who), false, "a refund on a link being unlinked left the perks running");
    // …and good news does not grant.
    p.members.set(memberId, paidMember(memberId, userId));
    await a.observe(memberId, { via: "webhook", budget: roomy() });
    assert.equal(await entitled(who), false, "a link being unlinked was granted perks");
  });

  // ── Round 11 (the reviewer's should-fix on 78de29c0): a stuck mark, the words after it, the race ──
  const banned = { ok: false as const, status: 409 as const, error: "You can unlink this account when your ban ends." };
  const withDeps = (p: ReturnType<typeof fakePatreon>, over: { unlinkRefusal?: () => Promise<typeof banned | null>; unlinkStream?: () => Promise<{ ok: true } | { ok: false; status: 409 | 503; error: string }>; pool?: typeof pool }) =>
    createPatreonSubscriptions({
      pool: over.pool ?? pool, api: async () => p.api, tierMap: () => parsePatreonTierMap({ [TIER]: "supporter" }), sources: () => PERKS,
      effects: async () => {}, unlinkStream: over.unlinkStream ?? (async () => ({ ok: true })), linkBudget: roomy(), webhookBudget: roomy(),
      unlinkRefusal: over.unlinkRefusal ?? (async () => null), log: { log() {}, warn() {}, error() {} },
    });
  const markOf = async (who: string) => (await pool.query(`SELECT unlinking_at IS NOT NULL AS marked FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows[0];

  await t.test("a marked link is still a link: a refund delivered through the inbox while the unlink is stuck ends the perks at once (webhook → inbox → drain)", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.equal(await entitled(who), true);
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = now() WHERE matrix_id = $1`, [who]); // stuck mid-unlink
    p.members.set(memberId, paidMember(memberId, userId, { lastChargeStatus: "Refunded" }));
    await inbox(memberId); // stream-api writes it for a marked link too (patreon-link.db.test.js case 2)
    await a.drain();
    assert.equal(await entitled(who), false, "a refund on a link stuck mid-unlink left the refunded period's perks");
  });

  // Round 12 (the reviewer's should-fix on 1f87294c): a refusal never takes a mark out from under a
  // run in flight. The ban is asked BEFORE the first mark only; a marked unlink was accepted, and every
  // run of it (the press, the loop) carries it to the end — stream-api carries an active ban onto the
  // identity it separates (identity.js, the 'carried' mark), so finishing one opens no way out of a ban.
  const removedAll = async (who: string) => (await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows.length === 0;

  await t.test("the reviewer's interleaving: run A past the chat-side step, a ban, run B refused — the unlink is FINISHED, never half done", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    let banNow = false;
    const refusal = async () => (banNow ? banned : null);
    let bSaid: unknown = null;
    const runB = withDeps(p, { unlinkRefusal: refusal });
    const runA = withDeps(p, { unlinkRefusal: refusal, unlinkStream: async () => {
      // A's chat-side step has run; now a mod bans the account and run B (the loop or a second press) comes.
      banNow = true;
      bSaid = await runB.unlink(who);
      return { ok: true };
    } });
    const aSaid = await runA.unlink(who);
    assert.ok(aSaid.ok && (bSaid as { ok?: boolean })?.ok, `the two runs were told ${JSON.stringify(aSaid)} / ${JSON.stringify(bSaid)} — not "done"`);
    assert.equal(await removedAll(who), true, "a refused run took the mark from a run past the chat-side step: the link is left half undone");
    assert.equal(await entitled(who), false, "the finished unlink kept the records");
    // RETRY: the loop and a press afterwards find nothing to do and change nothing.
    assert.equal(await runB.finishUnlinks(), 0);
    assert.equal(await removedAll(who), true);
  });

  await t.test("RESTART: the process dies between A's chat-side step and its last step, a ban is placed, the finisher runs — it finishes the unlink", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const dies = withDeps(p, { unlinkStream: async () => { throw new Error("process killed after the chat-side step"); } });
    await assert.rejects(dies.unlink(who));
    assert.deepEqual(await markOf(who), { marked: true });
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = unlinking_at - interval '1 minute' WHERE matrix_id = $1`, [who]);
    // The new process: the account is banned now.
    const after = withDeps(p, { unlinkRefusal: async () => banned });
    assert.equal(await after.finishUnlinks(), 1, "the finisher refused an unlink accepted before the ban (it stays half done)");
    assert.equal(await removedAll(who), true);
    // RETRY: nothing left to finish; a press while banned with nothing linked is refused and writes nothing.
    assert.equal(await after.finishUnlinks(), 0);
    assert.deepEqual(await after.unlink(who), banned);
    assert.equal(await removedAll(who), true);
  });

  await t.test("round 13 (the re-reviewer's race): a finisher that saw a stuck mark, then a re-link and a ban before its mark write — the ban is asked and the unlink refused, nothing written", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = now() - interval '1 minute' WHERE matrix_id = $1`, [who]); // stuck
    let banNow = false;
    let fired = false;
    // Between the run's "is there a mark?" and its mark write: the person re-links (the mark comes off)
    // and a mod bans the account. The hook fires after a mark read made OUTSIDE the lock returns, or —
    // when there is none — just before the run's first locked step (where the read now is).
    const interleave = async () => {
      if (fired) return;
      fired = true;
      assert.equal((await a.link({ matrixId: who, userId, memberIds: [memberId] })).ok, true, "the re-link failed");
      assert.deepEqual(await markOf(who), { marked: false }, "vacuity: the re-link did not take the mark off");
      banNow = true;
    };
    const hooked = {
      query: async (...args: Parameters<typeof pool.query>) => {
        const out = await (pool.query as (...x: unknown[]) => Promise<unknown>)(...args);
        if (typeof args[0] === "string" && /unlinking_at IS NOT NULL AS m\b/.test(args[0])) await interleave();
        return out;
      },
      connect: async () => { await interleave(); return pool.connect(); },
    } as unknown as typeof pool;
    let streamAsked = false;
    const finisher = withDeps(p, { pool: hooked, unlinkRefusal: async () => (banNow ? banned : null),
      unlinkStream: async () => { streamAsked = true; return { ok: true }; } });
    assert.deepEqual(await finisher.unlink(who), banned, "a banned person's re-linked Patreon was unlinked without the ban being asked");
    assert.equal(fired, true, "vacuity: the interleaving never ran");
    assert.equal(streamAsked, false, "the chat-side step ran for a refused unlink");
    assert.deepEqual(await markOf(who), { marked: false }, "a refused unlink wrote a mark");
    assert.equal(await entitled(who), true);
    // RETRY: the loop finds nothing to finish; nothing changes.
    assert.equal(await withDeps(p, { unlinkRefusal: async () => banned }).finishUnlinks(), 0);
    assert.deepEqual(await markOf(who), { marked: false });
  });

  await t.test("a NEW unlink is still refused by a ban before anything is written", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    let streamAsked = false;
    const b = withDeps(p, { unlinkRefusal: async () => banned, unlinkStream: async () => { streamAsked = true; return { ok: true }; } });
    assert.deepEqual(await b.unlink(who), banned);
    assert.deepEqual(await markOf(who), { marked: false });
    assert.equal(streamAsked, false);
    assert.equal(await entitled(who), true);
  });

  await t.test("a step that refuses after the mark leaves the mark for the loop — never clears it — and the words say it is under way", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const odd = withDeps(p, { unlinkStream: async () => banned });
    const out = await odd.unlink(who);
    assert.equal(out.ok, false);
    assert.match((out as { error: string }).error, /keeps trying and finishes it by itself/);
    assert.deepEqual(await markOf(who), { marked: true }, "a refusal took the mark off");
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = unlinking_at - interval '1 minute' WHERE matrix_id = $1`, [who]);
    assert.equal(await withDeps(p, {}).finishUnlinks(), 1);
    assert.equal(await removedAll(who), true);
  });

  await t.test("the chat service down after the mark: the words say it is under way and the site keeps trying — and it does, once it answers", async () => {
    const who = await viewer();
    const { memberId, userId } = ids();
    const { a, p } = adapter();
    p.members.set(memberId, paidMember(memberId, userId));
    await a.link({ matrixId: who, userId, memberIds: [memberId] });
    const down = withDeps(p, { unlinkStream: async () => ({ ok: false, status: 503, error: "x" }) });
    const out = await down.unlink(who);
    assert.equal(out.ok, false);
    assert.match((out as { error: string }).error, /keeps trying and finishes it by itself/);
    assert.doesNotMatch((out as { error: string }).error, /within a minute/);
    assert.deepEqual(await markOf(who), { marked: true });
    await pool.query(`UPDATE site.subscription_accounts SET unlinking_at = now() - interval '1 minute' WHERE matrix_id = $1`, [who]);
    assert.equal(await withDeps(p, {}).finishUnlinks(), 1);
    assert.equal((await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows.length, 0);
  });

  await t.test("the person's press and the loop racing on ONE unlink: whichever finishes second is told it is done, never 'linked again'", async () => {
    for (const how of ["the other finished during the stream step", "the other finished before the last step"] as const) {
      const who = await viewer();
      const { memberId, userId } = ids();
      const { a, p } = adapter();
      p.members.set(memberId, paidMember(memberId, userId));
      await a.link({ matrixId: who, userId, memberIds: [memberId] });
      const other = withDeps(p, {});
      const loser = withDeps(p, { unlinkStream: async () => {
        assert.deepEqual(await other.unlink(who), { ok: true }); // the winner runs the whole unlink meanwhile
        return how === "the other finished during the stream step"
          ? { ok: false, status: 409, error: "Linked again meanwhile — nothing was unlinked." } // its stillWanted found the row gone
          : { ok: true };
      } });
      assert.deepEqual(await loser.unlink(who), { ok: true }, `${how}: the loser's answer was not true`);
      assert.equal((await pool.query(`SELECT 1 FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows.length, 0);
    }
  });

  await t.test("finding 5: a deletion attempt has its own id — a LIVE one refuses a second request in true words, an older one with no process behind it is superseded, and the superseded attempt's late end and site erase do nothing", async () => {
    const who = await viewer();
    const { startAttempt, endAttempt, isCurrentAttempt, FINISH_ATTEMPT_SQL, DELETION_RUNNING } = await import("../accountDeletion.ts");
    const { DELETION_IN_PROGRESS } = await import("../deletionInProgress.generated.mjs");
    const row = async () => (await pool.query(`SELECT attempt_id, attempt_ended_at IS NULL AS open, attempt_outcome, site_erased_at IS NOT NULL AS erased
      FROM site.account_deletions WHERE matrix_id = $1`, [who])).rows[0];
    // An attempt 5 seconds old: live — a second request is refused, and the words say what is true.
    const first = await startAttempt(who, pool);
    assert.ok(first);
    await pool.query(`UPDATE site.account_deletions SET attempt_started_at = now() - interval '5 seconds' WHERE matrix_id = $1`, [who]);
    assert.equal(await startAttempt(who, pool), null, "two live attempts of one account ran at once");
    assert.match(DELETION_RUNNING, new RegExp(`started less than ${DELETION_IN_PROGRESS.LIVE_ATTEMPT_MINUTES} minutes ago`));
    assert.doesNotMatch(DELETION_RUNNING, /wait a minute, then look again/);
    // The same attempt, 10 minutes old with no end (web restarted mid-deletion; nothing behind it):
    // Delete again starts a NEW attempt.
    await pool.query(`UPDATE site.account_deletions SET attempt_started_at = now() - interval '10 minutes' WHERE matrix_id = $1`, [who]);
    const second = await startAttempt(who, pool);
    assert.ok(second && second !== first, "an attempt with no process behind it blocked a new request");
    assert.deepEqual(await row(), { attempt_id: second, open: true, attempt_outcome: null, erased: false });
    // The superseded process, if somehow alive: its late end changes nothing, and its site erase stops.
    await endAttempt(who, first, "failed:stream", pool);
    assert.deepEqual(await row(), { attempt_id: second, open: true, attempt_outcome: null, erased: false }, "a superseded attempt's end ended the new one");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      assert.equal(await isCurrentAttempt(c, who, first), false, "a superseded attempt was let run the site erase");
      assert.equal(await isCurrentAttempt(c, who, second), true);
      // The new attempt finishes: the site erase's last write in its transaction.
      await c.query(FINISH_ATTEMPT_SQL, [who, second]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    assert.deepEqual(await row(), { attempt_id: second, open: false, attempt_outcome: "done", erased: true });
    await pool.query(`DELETE FROM site.account_deletions WHERE matrix_id = $1`, [who]);
  });
});

// Round 14 (the re-reviewer's blocker on 37da029a..f2c81510): nothing waits for a SECOND pool
// connection while a client holds the lock (the refusal's ban read once did: ten concurrent Unlinks by
// one person held every connection of web's pool of 10, each waiting on the viewer lock, while the
// holder waited for an eleventh — for ever, and every database call of the web process behind it).
// And every advisory-lock wait is bounded on the server (lock_timeout): a waiter that runs out is told
// "busy" with nothing written, and its connection is destroyed, never returned mid-transaction.
test("round 14: a burst of one person's Unlinks and Links on a pool of 2 — every request ends, the pool still answers, a lock wait is bounded; restart and retry", { skip, timeout: 180_000 }, async (t) => {
  const { unlinkRefusal } = await import("../platformUnlink.ts");
  const { startAttempt } = await import("../accountDeletion.ts");
  const admin = new Pool({ connectionString: DB_URL, max: 4 });
  const R = `${RUN}r14`;
  const APP = `t71r14${process.pid}`;
  const userId = `8${process.pid}01`;
  const memberId = `${R}-m1`;
  const who = `@${R}-a:site.test`;
  const pools: Pool[] = [];
  const clean = async () => {
    await admin.query(`DELETE FROM site.subscription_records WHERE external_id LIKE $1`, [`${R}%`]);
    await admin.query(`DELETE FROM site.subscription_accounts WHERE provider_user_id = $1`, [userId]);
    await admin.query(`DELETE FROM site.account_deletions WHERE matrix_id = $1`, [who]);
    await admin.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [who]);
    await admin.query(`DELETE FROM site.users WHERE matrix_id = $1`, [who]);
  };
  await clean();
  t.after(async () => {
    // A wedged pool (the old code) is freed from the server side first, so the test can end.
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1`, [APP]).catch(() => {});
    for (const p of pools) await p.end().catch(() => {});
    await clean().catch(() => {});
    await admin.end();
  });
  await admin.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
  const p = fakePatreon();
  p.members.set(memberId, paidMember(memberId, userId));
  const small = () => { const db = new Pool({ connectionString: DB_URL, max: 2, application_name: APP }); db.on("error", () => {}); pools.push(db); return db; };
  const quiet = { log() {}, warn() {}, error() {} };
  /** One web process on its own pool, the refusal bound the way production binds it: with no query
   *  function from the caller it reads the ban through the pool — a SECOND connection. */
  const process_ = (db: Pool, lockWaitMs?: number) => createPatreonSubscriptions({
    pool: db, api: async () => p.api, tierMap: () => parsePatreonTierMap({ [TIER]: "supporter" }), sources: () => PERKS,
    effects: async () => {}, linkBudget: roomy(), webhookBudget: roomy(), log: quiet,
    unlinkStream: async () => { await new Promise((r) => setTimeout(r, 20)); return { ok: true }; },
    unlinkRefusal: (m: string, q?: Parameters<typeof unlinkRefusal>[1]) => unlinkRefusal(m, q ?? ((sql, params) => db.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>)),
    ...(lockWaitMs ? { lockWaitMs } : {}),
  } as Parameters<typeof createPatreonSubscriptions>[0]);
  const deadline = <T,>(work: Promise<T>, ms: number, what: string) => Promise.race([work,
    new Promise<never>((_, no) => setTimeout(() => no(new Error(`${what}: still waiting after ${ms} ms — the pool is wedged`)), ms))]);
  const stuckInTx = async () => (await admin.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = $1 AND state LIKE 'idle in transaction%'`, [APP])).rows[0].n as number;
  const answers = async (db: Pool) => deadline(db.query("SELECT 1 AS one"), 3000, "an unrelated query after the burst");
  const linkRow = async () => (await admin.query(`SELECT unlinking_at IS NOT NULL AS marked FROM site.subscription_accounts WHERE matrix_id = $1`, [who])).rows[0] ?? null;
  const BUSY = /busy/i;

  // 1. Six concurrent Unlinks by one person, pool of 2.
  assert.equal((await process_(admin).link({ matrixId: who, userId, memberIds: [memberId] })).ok, true);
  const db1 = small();
  const web1 = process_(db1);
  const outs = await deadline(Promise.all(Array.from({ length: 6 }, () => web1.unlink(who))), 15_000, "six concurrent Unlinks");
  for (const o of outs) assert.ok(o.ok || (o.status === 503 && BUSY.test(o.error)), `an Unlink of the burst answered ${JSON.stringify(o)}`);
  assert.ok(outs.some((o) => o.ok), "no Unlink of the burst finished");
  assert.equal(await linkRow(), null, "the burst left the link in place");
  assert.deepEqual((await answers(db1)).rows, [{ one: 1 }]);
  assert.equal(await stuckInTx(), 0, "a connection was left idle inside a transaction");

  // 2. Six concurrent Links (the same Patreon account, the same person), pool of 2.
  const db2 = small();
  const web2 = process_(db2);
  const links = await deadline(Promise.all(Array.from({ length: 6 }, () => web2.link({ matrixId: who, userId, memberIds: [memberId] }))), 15_000, "six concurrent Links");
  for (const o of links) assert.ok(o.ok || o.reason === "busy", `a Link of the burst answered ${JSON.stringify(o)}`);
  assert.deepEqual(await linkRow(), { marked: false });
  assert.deepEqual((await answers(db2)).rows, [{ one: 1 }]);
  assert.equal(await stuckInTx(), 0);

  // 3. The bound: another holder keeps the person's viewer lock past it (released after 4 s, so the
  //    old, unbounded code ends too). Unlink, Link and a deletion attempt each answer "busy" within
  //    the bound, write nothing, and leave no connection inside a transaction.
  const holder = await admin.connect();
  await holder.query("BEGIN");
  await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${who}`]);
  const letGo = setTimeout(() => { void holder.query("COMMIT"); }, 4000);
  try {
    const db3 = small();
    const web3 = process_(db3, 500);
    let t0 = Date.now();
    const u = await web3.unlink(who);
    assert.ok(!u.ok && u.status === 503 && BUSY.test(u.error), `an Unlink behind a held lock answered ${JSON.stringify(u)} after ${Date.now() - t0} ms`);
    assert.ok(Date.now() - t0 < 3000, "the Unlink waited past its bound");
    assert.deepEqual(await linkRow(), { marked: false }, "a busy Unlink wrote its mark");
    t0 = Date.now();
    const l = await web3.link({ matrixId: who, userId, memberIds: [memberId] });
    assert.deepEqual(l, { ok: false, reason: "busy" });
    assert.ok(Date.now() - t0 < 3000, "the Link waited past its bound");
    t0 = Date.now();
    assert.equal(await startAttempt(who, db3, 500), "busy", "a deletion attempt behind a held lock was not told busy");
    assert.ok(Date.now() - t0 < 3000, "the deletion attempt waited past its bound");
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM site.account_deletions WHERE matrix_id = $1`, [who])).rows[0].n, 0, "a busy deletion attempt was written");
    assert.equal(await stuckInTx(), 0, "a busy waiter's connection was left inside its transaction");
    assert.deepEqual((await answers(db3)).rows, [{ one: 1 }]);
  } finally {
    clearTimeout(letGo);
    await holder.query("COMMIT").catch(() => {});
    holder.release();
  }

  // 3b. Round 15: the MIDDLE step. The shared stream-side removal transaction (platformUnlink.ts
  //     transactionOn) takes `link:patreon:<userId>` too; a holder of that lock past the bound, met
  //     right after the stream step, gets the Unlink answered "under way" within the bound — the mark
  //     kept, the link rows untouched — and the retry finishes it.
  {
    const { unlinkPlatformAccount, transactionOn } = await import("../platformUnlink.ts");
    const canonical = `ee${process.pid.toString(16)}`.padEnd(12, "0").slice(0, 12);
    await admin.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'p15') ON CONFLICT DO NOTHING`, [canonical]);
    await admin.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('patreon', $1, $2) ON CONFLICT DO NOTHING`, [userId, canonical]);
    t.after(async () => {
      await admin.query(`DELETE FROM stream.links WHERE platform = 'patreon' AND platform_id = $1`, [userId]).catch(() => {});
      await admin.query(`DELETE FROM stream.users WHERE id = $1`, [canonical]).catch(() => {});
    });
    // Linked, with the identity bound (site.platform_links), so the removal step has a lock to take.
    assert.equal((await process_(admin).link({ matrixId: who, userId, memberIds: [memberId] })).ok, true);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM site.platform_links WHERE matrix_id = $1 AND platform = 'patreon'`, [who])).rows[0].n, 1, "vacuity: the identity was not bound");
    const db5 = small();
    let outside: import("pg").PoolClient | null = null;
    const middle = (hold: boolean) => createPatreonSubscriptions({
      pool: db5, api: async () => p.api, tierMap: () => parsePatreonTierMap({ [TIER]: "supporter" }), sources: () => PERKS,
      effects: async () => {}, linkBudget: roomy(), webhookBudget: roomy(), log: quiet, lockWaitMs: 500,
      unlinkRefusal: async () => null,
      // The production binding's shape (patreon.ts bound()), with the chat service faked: right after
      // it answers, another holder takes the Patreon user's lock and keeps it.
      unlinkStream: (matrixId: string) => unlinkPlatformAccount(matrixId, "patreon", {
        refusalAsked: true,
        query: (sql, params) => db5.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>,
        transaction: transactionOn(db5, 500),
        streamUnlink: async () => {
          if (hold) {
            outside = await admin.connect();
            await outside.query("BEGIN");
            await outside.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`link:patreon:${userId}`]);
          }
          return 200;
        },
        revoke: async () => {}, decrypt: (v) => v,
      }),
    } as Parameters<typeof createPatreonSubscriptions>[0]);
    const letGo = setTimeout(() => { void outside?.query("COMMIT"); }, 4000);
    try {
      const t0 = Date.now();
      const out = await middle(true).unlink(who);
      assert.ok(!out.ok && out.status === 503 && /keeps trying and finishes it by itself/.test(out.error),
        `an Unlink whose middle step met a held lock answered ${JSON.stringify(out)} after ${Date.now() - t0} ms`);
      assert.ok(Date.now() - t0 < 3000, "the middle step waited past its bound");
      assert.deepEqual(await linkRow(), { marked: true }, "the Unlink's mark was lost");
      assert.equal((await admin.query(`SELECT count(*)::int AS n FROM site.platform_links WHERE matrix_id = $1 AND platform = 'patreon'`, [who])).rows[0].n, 1, "the busy removal step half-wrote");
      assert.equal(await stuckInTx(), 0, "the middle step's connection was left inside its transaction");
      assert.deepEqual((await answers(db5)).rows, [{ one: 1 }]);
    } finally {
      clearTimeout(letGo);
      if (outside) { await (outside as import("pg").PoolClient).query("COMMIT").catch(() => {}); (outside as import("pg").PoolClient).release(); }
    }
    // RETRY once the holder let go: the same Unlink finishes.
    assert.deepEqual(await middle(false).unlink(who), { ok: true });
    assert.equal(await linkRow(), null);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM site.platform_links WHERE matrix_id = $1 AND platform = 'patreon'`, [who])).rows[0].n, 0);
    // Linked again for step 4 below.
    assert.equal((await process_(admin).link({ matrixId: who, userId, memberIds: [memberId] })).ok, true);
  }

  // 4. RETRY once the holder let go, and RESTART (a fresh process on a fresh pool): the Unlink finishes,
  //    the loop finds nothing left, a second Unlink is answered done.
  const db4 = small();
  const web4 = process_(db4, 500);
  assert.deepEqual(await web4.unlink(who), { ok: true });
  assert.equal(await linkRow(), null);
  assert.equal(await process_(small()).finishUnlinks(), 0);
  assert.deepEqual(await process_(small()).unlink(who), { ok: true });
  assert.equal(await stuckInTx(), 0);
});
