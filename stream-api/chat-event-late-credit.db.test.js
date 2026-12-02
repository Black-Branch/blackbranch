// A LATE money credit is credited, never celebrated (task 96).
//
// web keeps a recorded payment's credit owed (site.ledger_credits) and sends it again until this
// route takes it — after a restart, a crash, or an outage of this process. A credit sent long after
// the payment (web: more than an hour) arrives with `quiet: true` and `paidAt`: it is written to the
// ledger under its spendId like any other, counted in the stream that was live when it was PAID
// (never today's stream, whatever is live now), and fires no alert, sound, TTS, webhook or chat
// card — an alert days after the payment would come out of nowhere. Its re-sends credit once.
//
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test chat-event-late-credit.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createIdentity } = require('./identity');
const { createAlert } = require('./alert');
const { createMoney, makeRecordSupport, makeRecordUnpriced } = require('./money');
const economics = require('./economics');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = 't96late';

test('a late credit: in the ledger once, in the paid-at stream, with no celebration', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL });
  const clean = () => serially(pool, async () => {
    const users = (await pool.query(
      `SELECT DISTINCT user_id FROM stream.support_events WHERE event_id LIKE '%${TAG}%'`)).rows.map((r) => r.user_id);
    await pool.query(`DELETE FROM stream.support_events WHERE event_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM stream.unpriced_support WHERE event_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id LIKE '${TAG}%'`);
    const linked = (await pool.query(`SELECT canonical FROM stream.links WHERE platform_id LIKE '%${TAG}%'`)).rows.map((r) => r.canonical);
    const all = [...new Set([...users, ...linked])];
    if (all.length) {
      await pool.query(`DELETE FROM stream.user_stats WHERE user_id = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.nameidx WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [all]);
    }
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  // Two streams: one that ended days ago, and the one live now.
  const PAST = `${TAG}-past`, LIVE = `${TAG}-live`;
  await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, now() - interval '3 days 2 hours', now() - interval '3 days'), ($2, now() - interval '30 minutes', NULL)`, [PAST, LIVE]);
  const paidInPast = new Date(Date.now() - (3 * 24 + 1) * 3600_000).toISOString();
  const paidNever = new Date(Date.now() - 10 * 24 * 3600_000).toISOString(); // no stream then

  const liveState = async () => ({ live: true, streamId: LIVE });
  const identity = createIdentity({ pool, requestAggregateRefresh: () => {} });
  /** One stream-api process: its own outcome store, the shared ledger. */
  const proc = () => {
    const seen = { cards: [], alerts: [], bar: [], spoken: [], sounds: 0, outputs: 0 };
    const alert = createAlert({
      broadcast: (m) => { if (m.type === 'showAlert') seen.alerts.push(m); },
      bufferPush: () => {}, obs: { playSound: async () => { seen.sounds++; } }, tts: { speak: (s) => seen.spoken.push(s) },
      outputs: { alert: () => { seen.outputs++; } },
      supportBar: { add: (usd) => { seen.bar.push(usd); return { deltaSeconds: 0 }; } },
      logSupport: makeRecordSupport({ pool, resolveOrCreate: identity.resolveOrCreate, liveState }),
      logUnpriced: makeRecordUnpriced({ pool, liveState }), persistCard: async () => null,
    });
    const money = createMoney({
      pool, economics, alert, broadcast: (m) => { if (m.type === 'message') seen.cards.push(m); }, bufferPush: () => {},
      persistEventCard: async () => 1, maskBlacklist: (s) => s,
      getStreamId: async () => LIVE,
    });
    const routes = {};
    money.registerMoneyRoutes(
      { post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} },
      { requireInternal: (_q, _s, n) => n(), requireSecret: (_q, _s, n) => n(), wrap: (fn) => fn });
    const post = async (body) => {
      const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      const saved = { log: console.log, warn: console.warn, error: console.error };
      console.log = () => {}; console.warn = () => {}; console.error = () => {};
      try { await routes['/chat/event']({ body }, res); } finally { Object.assign(console, saved); }
      return res;
    };
    return { post, seen };
  };
  const ledger = async (spendId) => (await pool.query(
    `SELECT amount_usd, stream_id FROM stream.support_events WHERE event_id = $1`, [`alert:native:donation:${spendId}`])).rows;
  const tip = (spendId, extra = {}) => ({ kind: 'donation', spendId, donor: 'A Tipper', anonymous: false, tipIdentity: 'plain', amount: 500, currency: 'usd', message: 'hello', ...extra });

  await t.test('on time (no quiet): celebrated and on the live bar, as before', async () => {
    const p = proc();
    const r = await p.post(tip(`donation:cs_${TAG}_ontime`, { paidAt: new Date().toISOString() }));
    assert.equal(r.statusCode, 200);
    assert.equal(p.seen.alerts.length, 1, 'the alert fires');
    assert.equal(p.seen.cards.length, 1, 'the chat card posts');
    assert.equal(p.seen.bar.length, 1, 'the live bar moves');
    assert.equal((await ledger(`donation:cs_${TAG}_ontime`))[0].stream_id, LIVE);
  });

  await t.test('late, paid during a past stream: ledger row in THAT stream, no alert, no card, no live bar', async () => {
    const p = proc();
    const spendId = `donation:cs_${TAG}_past`;
    const r = await p.post(tip(spendId, { quiet: true, paidAt: paidInPast }));
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.quiet, true, 'answered as a quiet credit');
    const rows = await ledger(spendId);
    assert.equal(rows.length, 1, 'credited');
    assert.ok(Number(rows[0].amount_usd) > 0);
    assert.equal(rows[0].stream_id, PAST, 'counted in the stream that was live when it was paid');
    assert.deepEqual(p.seen, { cards: [], alerts: [], bar: [], spoken: [], sounds: 0, outputs: 0 }, 'nothing celebrated, the live bar untouched');
    // Re-sent (the same process, then a restarted one): credited once.
    await p.post(tip(spendId, { quiet: true, paidAt: paidInPast }));
    const restarted = proc();
    await restarted.post(tip(spendId, { quiet: true, paidAt: paidInPast }));
    await restarted.post(tip(spendId)); // even a loud re-send after it: a duplicate fires nothing
    assert.equal((await ledger(spendId)).length, 1, 'a re-send credits nothing more');
    assert.equal(restarted.seen.alerts.length + restarted.seen.cards.length + restarted.seen.bar.length, 0, 'and celebrates nothing');
  });

  await t.test('late, paid during the stream live now: no celebration, but the live bar takes it', async () => {
    const p = proc();
    const spendId = `donation:cs_${TAG}_live`;
    await p.post(tip(spendId, { quiet: true, paidAt: new Date(Date.now() - 10 * 60_000).toISOString() }));
    assert.equal((await ledger(spendId))[0].stream_id, LIVE);
    assert.equal(p.seen.bar.length, 1, 'the live bar counts a credit of its own stream');
    assert.equal(p.seen.alerts.length + p.seen.cards.length + p.seen.spoken.length + p.seen.sounds + p.seen.outputs, 0);
  });

  await t.test('late, paid when no stream was on (or no usable paidAt): credited to no stream', async () => {
    const p = proc();
    for (const [spendId, paidAt] of [[`donation:cs_${TAG}_none`, paidNever], [`donation:cs_${TAG}_bad`, 'not a time']]) {
      await p.post(tip(spendId, { quiet: true, paidAt }));
      const rows = await ledger(spendId);
      assert.equal(rows.length, 1, `${spendId} credited`);
      assert.equal(rows[0].stream_id, null, `${spendId} is in no stream's bar`);
    }
    assert.equal(p.seen.bar.length + p.seen.alerts.length + p.seen.cards.length, 0);
  });

  // web's erase (accountDeletion.ts) takes a deleted person off a credit still owed: a tip or a sub as
  // "Anonymous" with no account, a gift's gifter likewise, a recipient as "Deleted account". Each still
  // credits once, under nobody's identity, and the card names nobody.
  await t.test('an erased payer: the scrubbed tip, gift and sub each credit once, as nobody', async () => {
    const p = proc();
    const erasedTip = { kind: 'donation', spendId: `donation:cs_${TAG}_erased`, donor: 'Anonymous', donorMatrixId: null, payerMatrixId: null,
      anonymous: true, tipIdentity: 'plain', usernameColor: null, usernameStyle: null, amount: 500, currency: 'usd', message: null };
    const erasedGift = { kind: 'gift', spendId: `gift:cs_${TAG}_erased`, gifter: 'Anonymous', gifterMatrixId: null, gifterColor: null,
      usernameStyle: null, anonymous: true, giftKind: 'direct', months: 1, count: 1, amount: 500, currency: 'usd',
      recipients: [{ name: 'Deleted account', matrixId: null }] };
    const erasedSub = { kind: 'sub', spendId: `sub:sub_${TAG}_erased`, subscriber: 'Anonymous', subscriberMatrixId: null,
      usernameColor: null, usernameStyle: null, tier: 'Supporter', months: 2, amount: 500, currency: 'usd' };
    for (const body of [erasedTip, erasedGift, erasedSub]) {
      const r = await p.post(body);
      assert.equal(r.statusCode, 200, body.kind);
      await p.post(body); // a re-send
    }
    const rows = (await pool.query(
      `SELECT e.event_id, e.username, e.user_id, l.platform_id FROM stream.support_events e
         LEFT JOIN stream.links l ON l.canonical = e.user_id
        WHERE e.event_id LIKE '%${TAG}_erased'`)).rows;
    assert.equal(rows.length, 3, 'each credited, once');
    for (const r of rows) {
      assert.equal(r.username, 'Anonymous', r.event_id);
      assert.ok(!r.platform_id, `${r.event_id}: no platform identity was linked to the row's user`);
    }
    assert.equal(new Set(rows.map((r) => r.user_id)).size, 3, 'never pooled into one "Anonymous" person');
    assert.equal(p.seen.cards.length, 3, 'one card each');
    const [tipCard, giftCard, subCard] = p.seen.cards;
    assert.deepEqual([tipCard.username, tipCard.matrixId], ['Anonymous', null]);
    assert.deepEqual([giftCard.gifter, giftCard.matrixId, giftCard.recipients], ['Anonymous', null, [{ name: 'Deleted account', matrixId: null }]]);
    assert.deepEqual([subCard.username, subCard.matrixId], ['Anonymous', null]);
  });

  await t.test('a quiet flag on a coin kind changes nothing (only money kinds take it)', async () => {
    const p = proc();
    const r = await p.post({ kind: 'highlight', spendId: `coin:${TAG}_hl`, quiet: true, username: 'x', message: 'hi' });
    assert.notEqual(r.body && r.body.quiet, true);
  });
});
