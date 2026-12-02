// The account lock /chat/event holds for a money credit (task 108) costs nobody but that account
// (fix round 2, the second review's S1 and S2).
//
// S1: a money credit naming a person whose `billing:viewer` lock is held (their deletion, or a slow
// ledger write of their own payment) waits — but it waits ALONE: credits naming the same person queue
// in memory behind one holder, and money credits have their own slots, so a Patreon delivery for
// anyone and a credit naming anyone else go straight through.
// S2: a second delivery of a credit whose first is still in the handler is answered `409 in_flight`
// at once, from memory, before any lock or slot — as it was before task 108.
//
// Run: SQL_PARSE_DATABASE_URL=postgres://… node --test chat-event-lock-slots.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createIdentity } = require('./identity');
const { createAlert, ledgerEventId } = require('./alert');
const { createMoney, makeRecordSupport, makeRecordUnpriced } = require('./money');
const { withMembershipLock } = require('./membership-lock');
const economics = require('./economics');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = 't108slots';

test('one person\'s held account lock delays only credits naming that person', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  // statement_timeout 8 s → the lock wait is 2 s (membership-lock.js lockWaitMs: a quarter of it).
  const pool = new Pool({ connectionString: URL, max: 20, statement_timeout: 8000 });
  const clean = () => serially(pool, async () => {
    const users = (await pool.query(
      `SELECT DISTINCT user_id FROM stream.support_events WHERE event_id LIKE '%${TAG}%'`)).rows.map((r) => r.user_id);
    await pool.query(`DELETE FROM stream.support_events WHERE event_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM stream.unpriced_support WHERE event_id LIKE '%${TAG}%'`);
    const linked = (await pool.query(`SELECT canonical FROM stream.links WHERE platform_id LIKE '%${TAG}%'`)).rows.map((r) => r.canonical);
    const all = [...new Set([...users, ...linked])];
    if (all.length) {
      await pool.query(`DELETE FROM stream.user_stats WHERE user_id = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.nameidx WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM site.platform_links WHERE canonical_id = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [all]);
    }
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE '%${TAG}%'`);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const liveState = async () => ({ live: false, streamId: null });
  const identity = createIdentity({ pool, requestAggregateRefresh: () => {} });
  const alert = createAlert({
    broadcast: () => {}, bufferPush: () => {}, obs: { playSound: async () => {} }, tts: { speak: () => {} },
    outputs: { alert: () => {} }, supportBar: { add: () => ({ deltaSeconds: 0 }) },
    logSupport: makeRecordSupport({ pool, resolveOrCreate: identity.resolveOrCreate, liveState }),
    logUnpriced: makeRecordUnpriced({ pool, liveState }), persistCard: async () => null,
  });
  const money = createMoney({
    pool, economics, alert, broadcast: () => {}, bufferPush: () => {},
    persistEventCard: async () => 1, maskBlacklist: (s) => s, getStreamId: async () => null,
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
  let n = 0;
  const person = async (name) => {
    const id = `@${TAG}-${++n}-${randomUUID().slice(0, 6)}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $2)`, [id, name]);
    return id;
  };
  const tip = (who, key) => ({ kind: 'donation', spendId: `donation:cs_${TAG}_${key}`, donor: 'Casey', donorMatrixId: who, payerMatrixId: null,
    anonymous: false, tipIdentity: 'account', usernameColor: null, usernameStyle: null, amount: 500, currency: 'usd', message: 'hi' });
  const timed = async (p) => { const at = Date.now(); const out = await p; return { out, ms: Date.now() - at }; };
  /** Hold `key` (an advisory lock) on a connection of its own until release(). */
  const hold = async (key) => {
    const c = await pool.connect();
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    return async () => { await c.query('COMMIT'); c.release(); };
  };

  await t.test('S1: four credits held behind one person — a Patreon delivery and another person\'s credit run at once', async () => {
    const held = await person('Casey Held');
    const other = await person('Casey Free');
    const release = await hold(`billing:viewer:${held}`);
    const heldAt = Date.now();
    let stuck;
    const bodies = [1, 2, 3, 4].map((i) => tip(held, `held${i}_${randomUUID().slice(0, 6)}`));
    try {
      stuck = bodies.map((b) => post(b));
      await new Promise((r) => setTimeout(r, 200));
      const patreon = await timed(withMembershipLock(pool, 'patreon', `${TAG}-unrelated-${randomUUID().slice(0, 6)}`, async () => 'ran'));
      assert.equal(patreon.out, 'ran');
      assert.ok(patreon.ms < 500, `an unrelated Patreon delivery waited ${patreon.ms} ms behind one person's held lock`);
      const theirs = await timed(post(tip(other, `free_${randomUUID().slice(0, 6)}`)));
      assert.equal(theirs.out.statusCode, 200, JSON.stringify(theirs.out.body));
      assert.ok(theirs.ms < 1500, `another person's credit waited ${theirs.ms} ms`);
      // Past the 2 s bound: the first in line is answered busy; the rest are still queued in memory.
      await new Promise((r) => setTimeout(r, Math.max(0, 2400 - (Date.now() - heldAt))));
    } finally { await release(); }
    const outs = await Promise.all(stuck);
    for (const o of outs) assert.ok([200, 503].includes(o.statusCode), `${o.statusCode} ${JSON.stringify(o.body)}`);
    // A 503 busy did nothing and released its spendId: sent again, it is processed (not "in flight").
    const busyOne = outs.findIndex((o) => o.statusCode === 503);
    assert.ok(busyOne >= 0, 'the first in line waited its whole bound and was answered busy');
    const again = await post(bodies[busyOne]);
    assert.equal(again.statusCode, 200, JSON.stringify(again.body));
    assert.notEqual(again.body.deduped, true);
  });

  await t.test('S1: a Patreon delivery never waits on money credits\' locks — four different people each held', async () => {
    const people = await Promise.all([1, 2, 3, 4].map((i) => person(`Casey Each ${i}`)));
    const releases = await Promise.all(people.map((p) => hold(`billing:viewer:${p}`)));
    let stuck;
    try {
      stuck = people.map((p) => post(tip(p, `each_${randomUUID().slice(0, 6)}`)));
      await new Promise((r) => setTimeout(r, 200));
      const patreon = await timed(withMembershipLock(pool, 'patreon', `${TAG}-unrelated-${randomUUID().slice(0, 6)}`, async () => 'ran'));
      assert.equal(patreon.out, 'ran');
      assert.ok(patreon.ms < 500, `a Patreon delivery waited ${patreon.ms} ms behind card payments' locks`);
    } finally { for (const r of releases) await r(); }
    await Promise.all(stuck);
  });

  await t.test('S2: the same credit twice, the first held mid-ledger-write — the second answers 409 in_flight at once', async () => {
    const who = await person('Casey Twice');
    const body = tip(who, `twice_${randomUUID().slice(0, 6)}`);
    // The first delivery's ledger write waits on its event's own lock (money.js lockSupportEvent).
    const release = await hold(`support:event:${ledgerEventId('native', `donation:${body.spendId}`)}`);
    let first;
    try {
      first = post(body);
      await new Promise((r) => setTimeout(r, 300));
      const second = await timed(post(body));
      assert.equal(second.out.statusCode, 409, JSON.stringify(second.out.body));
      assert.equal(second.out.body.error, 'in_flight');
      assert.ok(second.ms < 300, `the second delivery waited ${second.ms} ms`);
    } finally { await release(); }
    const done = await first;
    assert.equal(done.statusCode, 200, JSON.stringify(done.body));
    const third = await post(body);
    assert.equal(third.statusCode, 200, 'once settled, a repeat replays the outcome');
    assert.equal(third.body.deduped, true);
  });
});

// Fix round 2, item 5: the handler is handed the BODY, never a copy of the request — a spread of an
// Express request keeps its own fields and loses everything on its prototype (headers, ip, methods).
test('chatEventFor takes the body, and nothing calls it with a copy of the request', () => {
  const src = fs.readFileSync(path.join(__dirname, 'money.js'), 'utf8');
  const at = src.indexOf('async function chatEventFor(');
  assert.ok(at > 0, 'chatEventFor is where it was');
  assert.match(src.slice(at, at + 80), /^async function chatEventFor\(body, res, /);
  const end = src.indexOf('\n    }\n', at);
  assert.ok(end > at);
  assert.doesNotMatch(src.slice(at, end), /\breq\b/, 'chatEventFor reads no request');
  assert.doesNotMatch(src, /chatEventFor\(\{\s*\.\.\./, 'never a spread copy');
  assert.match(src, /module\.exports = \{/, 'vacuity: the file was read');
});
