// Against a REAL Postgres: a fresh install that types prices into the "Counts as" table
// (money.countsAs, saved through the settings layer's own write) is credited at those prices when a
// YouTube membership and a Kick sub arrive through POST /alert — the ledger row, the support bar
// and the time the timer is asked to add. Cleared, the platform's own price is back for the next
// event, with no restart.
// Fixtures are scoped to ids containing `castest` and removed before and after.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test counts-as.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createIdentity } = require('./identity');
const { createAlert } = require('./alert');
const { createSupportBar } = require('./supportbar');
const { createMoney, makeRecordSupport, makeRecordUnpriced } = require('./money');
const { instanceConfig } = require('./instance-config');
const economics = require('./economics');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const SESSION = 'castest-session';
const BY = 'castest-admin';

const quietly = async (fn) => {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, saved); }
};

test('the Counts as table prices a YouTube membership and a Kick sub on the ledger, the bar and the timer', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL, max: 8 });
  const clean = () => serially(pool, async () => {
    const users = (await pool.query(
      `SELECT DISTINCT user_id FROM stream.support_events WHERE event_id LIKE '%castest%'`)).rows.map((r) => r.user_id);
    await pool.query(`DELETE FROM stream.support_events WHERE event_id LIKE '%castest%'`);
    const linked = (await pool.query(`SELECT canonical FROM stream.links WHERE platform_id LIKE '%castest%'`)).rows.map((r) => r.canonical);
    const all = [...new Set([...users, ...linked])];
    if (all.length) {
      await pool.query(`DELETE FROM stream.user_stats WHERE user_id = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.nameidx WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [all]);
    }
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id = $1`, [SESSION]);
    await pool.query(`DELETE FROM site.instance_config WHERE key = 'money.countsAs' AND updated_by = $1`, [BY]);
    await pool.query(`DELETE FROM site.instance_history WHERE key = 'money.countsAs' AND updated_by = $1`, [BY]);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  // The settings layer stream-api reads, on this database; a fresh install has no table saved.
  await quietly(async () => { instanceConfig.init({ pool }); await instanceConfig.ready; });
  assert.equal(instanceConfig.get('money.countsAs'), null);

  await pool.query(`INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, NOW() - interval '1 hour')`, [SESSION]);
  const liveState = async () => ({ live: true, streamId: SESSION });
  const identity = createIdentity({ pool, requestAggregateRefresh: () => {} });
  const recordSupport = makeRecordSupport({ pool, resolveOrCreate: identity.resolveOrCreate, liveState });
  const recordUnpriced = makeRecordUnpriced({ pool, liveState });
  const earned = []; // every dollar amount the timer was asked to turn into time
  const bar = createSupportBar({
    pool, broadcast: () => {}, getStreamId: async () => SESSION,
    earnTime: (usd) => { earned.push(usd); return Math.round(usd * 60); },
  });
  await quietly(() => bar.init());
  const alert = createAlert({
    broadcast: () => {}, bufferPush: () => {}, obs: null, tts: null, outputs: null,
    supportBar: bar, logSupport: recordSupport, logUnpriced: recordUnpriced, persistCard: async () => null,
  });
  const money = createMoney({ pool, economics, alert, recordSupport, broadcast: () => {}, bufferPush: () => {},
    persistEventCard: async () => null, sponsors: { reset: async () => {} } });
  const routes = {};
  money.registerMoneyRoutes(
    { post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} },
    { requireInternal: (_q, _s, n) => n(), requireSecret: (_q, _s, n) => n(), wrap: (fn) => fn });
  const post = async (body) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, set() { return this; }, json(b) { this.body = b; return this; } };
    await quietly(() => routes['/alert']({ body }, res));
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    return res;
  };
  const ledger = async (eventId) => {
    const { rows } = await pool.query(`SELECT amount_usd::float8 AS usd FROM stream.support_events WHERE event_id LIKE $1`, [`%${eventId}%`]);
    assert.equal(rows.length, 1, `one ledger row for ${eventId}`);
    return rows[0].usd;
  };
  const barNow = () => bar.getTotal();

  // The owner types the prices into the table (the Admin Panel's write: the settings layer's own).
  const saved = await instanceConfig.write('money.countsAs', JSON.stringify({
    kick: { share: 0.95, levels: { sub: { usd: 6.5, tier: null } } },
    youtube: { share: 0.7, levels: { 'Silver Club': { usd: 2.99, tier: null }, 'Gold Club': { usd: 19.99, tier: null } } },
  }), BY);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const cases = [
    // [event, expected take-home]
    [{ platform: 'youtube', eventType: 'membership-new', username: 'Casey', level: 'Gold Club', eventId: 'castest-yt-gold' }, 13.99],
    [{ platform: 'youtube', eventType: 'membership-new', username: 'Robin', level: 'A Level Not In The Table', eventId: 'castest-yt-other' }, 2.09],
    [{ platform: 'youtube', eventType: 'membership-gift', username: 'Sam', level: 'Silver Club', count: 3, eventId: 'castest-yt-gift' }, 6.28],
    [{ platform: 'kick', eventType: 'sub', username: 'Alex', userId: 'castest-kick-1', eventId: 'castest-kick-sub' }, 6.18],
  ];
  for (const [body, usd] of cases) {
    const before = barNow();
    const earnedBefore = earned.length;
    await post(body);
    assert.equal(await ledger(body.eventId), usd, `${body.eventId}: the ledger row`);
    assert.equal(economics.round2(barNow() - before), usd, `${body.eventId}: the support bar`);
    assert.deepEqual(earned.slice(earnedBefore), [usd], `${body.eventId}: the timer`);
  }

  // Cleared: Kick's own $4.99 × 95% for the next sub, no restart.
  const cleared = await instanceConfig.clear('money.countsAs', BY);
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  const before = barNow();
  await post({ platform: 'kick', eventType: 'sub', username: 'Jo', userId: 'castest-kick-2', eventId: 'castest-kick-sub-2' });
  assert.equal(await ledger('castest-kick-sub-2'), 4.74);
  assert.equal(economics.round2(barNow() - before), 4.74);
});
