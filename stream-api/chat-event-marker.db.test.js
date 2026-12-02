// The in-flight marker of /chat/event exists only while a delivery is running or has an outcome
// (task 108, fix round 3 — the third review's B1, S1 and item 2).
//
// B1: the marker (`spendOutcomes`, 409 `in_flight` to a repeat) is written before the account lock.
// Anything that ends the request before the delivery itself starts — the deletion read failing, the
// pool giving no connection, busy at the claim, at the gate or at the database lock — must take it away
// again, or every later send of that payment is told "in flight" for the store's whole hour (and, with
// the update's money hold, the held copy was marked applied on that 409 and never credited).
// Item 2: the money hold's applier treats 409 `in_flight` as "not yet": it throws, the hold keeps the
// line, and a later pass credits it once.
// S1: a waiter that times out in the claim queue wakes the queue, so a credit whose accounts are free is
// not left asleep behind it.
//
// Run: SQL_PARSE_DATABASE_URL=postgres://… node --test chat-event-marker.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createIdentity } = require('./identity');
const { createAlert, ledgerEventId } = require('./alert');
const { createMoney, makeRecordSupport, makeRecordUnpriced } = require('./money');
const lockModule = require('./membership-lock');
const economics = require('./economics');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = 't108marker';

test('the in-flight marker never outlives a delivery that did not start', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  // statement_timeout 8 s → the database lock waits 2 s; the in-memory waits are cut to 400 ms below.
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
  lockModule.setWaitMsForTest(400);
  t.after(async () => { lockModule.setWaitMsForTest(null); await clean(); await pool.end(); });

  /** A pool for the handler whose next `failRead` deletion reads, and next `failConnect` connects, fail. */
  const faults = { failRead: 0, failConnect: 0 };
  const faulty = Object.create(pool);
  faulty.connect = async () => {
    if (faults.failConnect > 0) { faults.failConnect -= 1; throw new Error('the pool gave no connection'); }
    const c = await pool.connect();
    return {
      query: (sql, params) => {
        if (faults.failRead > 0 && /deleted_at IS NOT NULL OR/.test(String(sql))) {
          faults.failRead -= 1;
          return Promise.reject(new Error('the deletion read failed (the lock\'s connection dropped)'));
        }
        return c.query(sql, params);
      },
      release: (e) => c.release(e), on: (...a) => c.on(...a), off: (...a) => c.off(...a),
    };
  };

  const liveState = async () => ({ live: false, streamId: null });
  const identity = createIdentity({ pool, requestAggregateRefresh: () => {} });
  const alert = createAlert({
    broadcast: () => {}, bufferPush: () => {}, obs: { playSound: async () => {} }, tts: { speak: () => {} },
    outputs: { alert: () => {} }, supportBar: { add: () => ({ deltaSeconds: 0 }) },
    logSupport: makeRecordSupport({ pool, resolveOrCreate: identity.resolveOrCreate, liveState }),
    logUnpriced: makeRecordUnpriced({ pool, liveState }), persistCard: async () => null,
  });
  const appliers = {};
  const money = createMoney({
    pool: faulty, economics, alert, broadcast: () => {}, bufferPush: () => {},
    persistEventCard: async () => 1, maskBlacklist: (s) => s, getStreamId: async () => null,
    hold: { keep: () => null, register: (name, fn) => { appliers[name] = fn; } },
  });
  const routes = {};
  money.registerMoneyRoutes(
    { post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} },
    { requireInternal: (_q, _s, n) => n(), requireSecret: (_q, _s, n) => n(), wrap: (fn) => fn });
  const quiet = async (fn) => {
    const saved = { log: console.log, warn: console.warn, error: console.error };
    console.log = () => {}; console.warn = () => {}; console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, saved); }
  };
  /** One request: its answer, or `threw` when the handler threw (Express's error handler would answer 5xx). */
  const post = (body) => quiet(async () => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    try { await routes['/chat/event']({ body }, res); } catch (e) { return { threw: e.message }; }
    return res;
  });
  let n = 0;
  const person = async (name) => {
    const id = `@${TAG}-${++n}-${randomUUID().slice(0, 6)}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $2)`, [id, name]);
    return id;
  };
  const tip = (who, key) => ({ kind: 'donation', spendId: `donation:cs_${TAG}_${key}_${randomUUID().slice(0, 6)}`, donor: 'Casey', donorMatrixId: who,
    payerMatrixId: null, anonymous: false, tipIdentity: 'account', usernameColor: null, usernameStyle: null, amount: 500, currency: 'usd', message: 'hi' });
  const credited = async (body) => Number((await pool.query(`SELECT count(*)::int AS n FROM stream.support_events WHERE event_id = $1`,
    [ledgerEventId('native', `donation:${body.spendId}`)])).rows[0].n);
  const hold = async (key) => {
    const c = await pool.connect();
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    return async () => { await c.query('COMMIT'); c.release(); };
  };
  /** The way out did nothing and left no marker: the next send is processed and credited once, the one after deduped. */
  const thenProcessed = async (body, why) => {
    assert.equal(await credited(body), 0, `${why}: nothing was credited`);
    const second = await post(body);
    assert.equal(second.statusCode, 200, `${why}: the next send is processed, not "in flight": ${JSON.stringify(second)}`);
    assert.notEqual(second.body.deduped, true, why);
    const third = await post(body);
    assert.equal(third.statusCode, 200, why);
    assert.equal(third.body.deduped, true, `${why}: the one after is the deduped answer`);
    assert.equal(await credited(body), 1, `${why}: credited once`);
  };

  await t.test('B1: the deletion read under the lock fails once', async () => {
    const body = tip(await person('Casey Read'), 'read');
    faults.failRead = 1;
    const first = await post(body);
    assert.ok(first.threw || first.statusCode >= 500, JSON.stringify(first));
    await thenProcessed(body, 'read failed');
  });

  await t.test('B1: the pool gives the lock no connection', async () => {
    const body = tip(await person('Casey Pool'), 'pool');
    faults.failConnect = 1;
    const first = await post(body);
    assert.ok(first.threw || first.statusCode >= 500, JSON.stringify(first));
    await thenProcessed(body, 'no connection');
  });

  await t.test('B1: busy at the database lock, at the claim and at the gate', async () => {
    const held = await person('Casey Held');
    const others = await Promise.all([1, 2, 3].map((i) => person(`Casey Slot ${i}`)));
    const releases = [await hold(`billing:viewer:${held}`), ...(await Promise.all(others.map((o) => hold(`billing:viewer:${o}`))))];
    let atLock, atClaim, atGate;
    try {
      // The first credit for `held` waits on the database lock; a second one for `held` waits at the claim.
      atLock = tip(held, 'lock'); atClaim = tip(held, 'claim');
      const pLock = post(atLock);
      await new Promise((r) => setTimeout(r, 50));
      const pClaim = post(atClaim);
      // Two more people take the last two money slots (each waits on its own held lock); a fourth waits at the gate.
      const fill = others.slice(0, 2).map((o) => post(tip(o, 'fill')));
      await new Promise((r) => setTimeout(r, 50));
      atGate = tip(others[2], 'gate');
      const pGate = post(atGate);
      const [l, c, g] = await Promise.all([pLock, pClaim, pGate]);
      for (const [name, out] of [['claim', c], ['gate', g]]) assert.equal(out.statusCode, 503, `${name}: ${JSON.stringify(out)}`);
      assert.ok([200, 503].includes(l.statusCode));
      await Promise.all(fill);
      for (const r of releases) await r();
      releases.length = 0;
      if (l.statusCode === 503) await thenProcessed(atLock, 'busy at the database lock');
      await thenProcessed(atClaim, 'busy at the claim');
      await thenProcessed(atGate, 'busy at the gate');
    } finally { for (const r of releases) await r(); }
  });

  await t.test('item 2: a held payment whose replay meets an in-flight marker is not dropped — a later pass credits it once', async () => {
    const body = tip(await person('Casey Hold'), 'hold');
    // A delivery of the same payment is mid-ledger-write (its event's lock held).
    const release = await hold(`support:event:${ledgerEventId('native', `donation:${body.spendId}`)}`);
    let running;
    try {
      running = post(body);
      await new Promise((r) => setTimeout(r, 300));
      await quiet(() => assert.rejects(() => appliers.chatevent({ body }), /not credited yet|in.flight/i,
        'the hold\'s pass meets "in flight": not yet — the line is kept'));
    } finally { await release(); }
    await running;
    await quiet(() => appliers.chatevent({ body })); // the next pass: the outcome, replayed
    assert.equal(await credited(body), 1, 'credited once');
  });

  await t.test('S1: a waiter that times out in the claim queue wakes the one behind it', async () => {
    const [a, b] = [`billing:viewer:@${TAG}-qa:site.test`, `billing:viewer:@${TAG}-qb:site.test`].map((k) => k.slice('billing:viewer:'.length));
    let releaseH;
    const gate = new Promise((r) => { releaseH = r; });
    const H = lockModule.withViewerLocks(pool, [a], () => gate); // holds `a` until released
    await new Promise((r) => setTimeout(r, 20));
    const W1 = lockModule.withViewerLocks(pool, [a, b], async () => 'w1').catch((e) => e); // queued: `a` is held
    await new Promise((r) => setTimeout(r, 180));
    const start = Date.now();
    const W2 = lockModule.withViewerLocks(pool, [b], async () => Date.now()).catch((e) => e); // queued behind W1 (it wants `b` too)
    const w1 = await W1;
    assert.ok(w1 instanceof lockModule.MembershipBusy, 'W1 waited its bound for `a`');
    const w2At = await Promise.race([W2, new Promise((r) => setTimeout(() => r('asleep'), 350 - (Date.now() - start)))]);
    releaseH();
    await H;
    assert.ok(typeof w2At === 'number', `W2 (wanting only the free \`b\`) ran as soon as W1 left the queue — got ${w2At instanceof Error ? w2At.message : w2At}`);
    assert.ok(w2At - start < 350, `W2 ran ${w2At - start} ms after it asked`);
  });
});
