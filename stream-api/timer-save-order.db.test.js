// The clock's saves against a REAL Postgres, on real pool connections (task 117). The stand-in pool
// in timer-save-order.test.js holds the arithmetic of every ordering; this holds the one thing only
// a database can: two UPDATEs on two connections really commit in the order the server finishes
// them, and the pool's own statement timeout really ends a hung save.
//
//   1. the first save's connection waits on a lock the test holds (a slow connection), the second
//      change comes meanwhile: with overlapping saves the newer one committed first and the older
//      one landed last, over it. Now the newer state is the row.
//   2. a save blocked on the row by a transaction the test holds open is ended by the server's
//      statement timeout (57014, the pool's bound, shortened here); a payment made while it hangs
//      reaches the row with the save behind it.
//
// No sleeps: every wait is on pg_locks / pg_blocking_pids, or on the save chain itself. Each test
// works in its own scratch schema (a copy of stream.timer_state, LIKE … INCLUDING ALL): the timer's
// own statements run unchanged except for the table's schema, so the shared row id 1 of the suite's
// database is never written.
//
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test timer-save-order.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool, Client } = require('pg');
const { createTimer } = require('./timer');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const settle = () => new Promise((r) => setImmediate(r));

const needDb = (t) => {
  if (URL) return false;
  assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
  t.skip('SQL_PARSE_DATABASE_URL not set');
  return true;
};

async function quiet(fn) {
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const errors = [];
  console.log = () => {}; console.warn = () => {}; console.error = (...a) => errors.push(a.join(' '));
  try { return { value: await fn(), errors }; } finally { Object.assign(console, orig); }
}

/** Poll a condition with real round trips to the server, bounded by count and by time. */
async function until(what, check) {
  const deadline = Date.now() + 15_000;
  for (let i = 0; i < 100_000 && Date.now() < deadline; i++) if (await check()) return;
  throw new Error(`never happened: ${what}`);
}

/**
 * A scratch copy of the timer's table, a pool on it, and an admin client. `gate.slowNext` makes the
 * next UPDATE's connection wait on advisory lock `key` (held by the admin client) before it runs.
 * `drain()` waits until every statement the timer sent has ended and no more follow.
 */
async function fixture(t, poolOpts = {}) {
  const schema = `t117_${process.pid}_${Math.floor(Math.random() * 1e9)}`;
  const key = 117_000_000 + Math.floor(Math.random() * 1e6);
  const admin = new Client({ connectionString: URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`CREATE TABLE ${schema}.timer_state (LIKE stream.timer_state INCLUDING ALL)`);
  await admin.query(`INSERT INTO ${schema}.timer_state (id) VALUES (1)`);
  const real = new Pool({ connectionString: URL, max: 4, ...poolOpts });
  const inflight = new Set();
  const gate = { slowNext: false, updates: 0, direct: new Set() };
  const track = (p) => { inflight.add(p); p.then(() => inflight.delete(p), () => inflight.delete(p)); return p; };
  const pool = {
    query(sql, params) {
      const text = String(sql).replaceAll('stream.timer_state', `${schema}.timer_state`);
      if (!/^\s*UPDATE/i.test(text)) return track(real.query(text, params));
      gate.updates += 1;
      if (!gate.slowNext) {
        const p = track(real.query(text, params));
        gate.direct.add(p);
        p.then(() => gate.direct.delete(p), () => gate.direct.delete(p));
        return p;
      }
      gate.slowNext = false;
      return track((async () => {
        const c = await real.connect();
        try {
          await c.query('SELECT pg_advisory_lock($1::bigint)', [key]);
          try { return await c.query(text, params); }
          finally { await c.query('SELECT pg_advisory_unlock($1::bigint)', [key]); }
        } finally { c.release(); }
      })());
    },
  };
  const drain = async () => {
    for (let i = 0; i < 200; i++) {
      if (inflight.size) { await Promise.allSettled([...inflight]); continue; }
      await settle(); await settle();
      if (!inflight.size) return;
    }
    throw new Error('saves never went quiet');
  };
  const row = async () => (await admin.query(`SELECT * FROM ${schema}.timer_state WHERE id = 1`)).rows[0];
  t.after(async () => {
    await drain().catch(() => {});
    await real.end();
    await admin.query('ROLLBACK').catch(() => {});
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  return { admin, pool, gate, key, drain, row, schema };
}

test('two saves on two real connections, the older one held up by a lock: the newer state is the one stored', { timeout: 30_000 }, async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  const timer = createTimer({ broadcast: () => {}, obs: null, pool: f.pool, notify: () => {} });
  await quiet(() => timer.init());
  timer.control('pause');
  await f.drain();
  assert.equal(Number((await f.row()).remaining_sec), 10800, 'premise: the base is stored');

  await f.admin.query('SELECT pg_advisory_lock($1::bigint)', [f.key]);
  f.gate.slowNext = true;
  timer.adjust('10m', 1); // save A (11400): its connection waits on the test's lock
  await until('save A waiting on the lock', async () => (await f.admin.query(
    `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid = $1`, [f.key])).rowCount === 1);
  timer.adjust('5m', 1); // the newer state (11700), asked for while A hangs
  // With overlapping saves B goes straight to the row: wait for every save that left past the lock
  // to commit (none, when B waits its turn), so A, released next, is the one that ends last.
  await settle();
  await Promise.allSettled([...f.gate.direct]);
  const sentWhileHeld = f.gate.updates;
  await f.admin.query('SELECT pg_advisory_unlock($1::bigint)', [f.key]); // A commits now
  await f.drain();
  assert.equal(timer.snapshot().remainingSec, 11700, 'premise: memory holds both changes');
  assert.equal(Number((await f.row()).remaining_sec), 11700, `an older save landed last (updates sent while A was held: ${sentWhileHeld})`);
  await quiet(() => timer.stop());
});

test('a save hung on the row is ended by the statement timeout; a payment made meanwhile reaches the row', { timeout: 30_000 }, async (t) => {
  if (needDb(t)) return;
  // Production's is 60 s (db-pool.js); the bound is the same mechanism. 2 s, not less: the poll below
  // must see the save blocked before the timeout ends it, also on a loaded machine (each poll is one
  // local round trip, a millisecond or so), and a timeout that fired first fails at once, by name.
  const STATEMENT_MS = 2000;
  const f = await fixture(t, { statement_timeout: STATEMENT_MS });
  let released = null;
  let onFailed;
  const failed = new Promise((r) => { onFailed = r; });
  const alerts = [];
  const notify = (key) => {
    alerts.push(key);
    if (!released) { released = f.admin.query('COMMIT'); onFailed(); } // the hang is over: the row is free again
  };
  const timer = createTimer({ broadcast: () => {}, obs: null, pool: f.pool, notify });
  await quiet(() => timer.init());
  timer.control('pause');
  await f.drain();

  const adminPid = (await f.admin.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await f.admin.query('BEGIN');
  await f.admin.query(`SELECT id FROM ${f.schema}.timer_state WHERE id = 1 FOR UPDATE`);
  const { errors } = await quiet(async () => {
    timer.adjust('1m', 1); // its save blocks on the row
    await until('the save blocked behind the test\'s transaction', async () => {
      if (released) throw new Error(`the ${STATEMENT_MS} ms statement timeout ended the save before the poll saw it blocked`);
      return (await f.admin.query(
        'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [adminPid])).rowCount === 1;
    });
    const bought = timer.addMoney(20); // a payment while it hangs: $20 at $40/h
    assert.equal(bought, 1800, 'premise: the payment bought half an hour');
    await failed; // the statement timeout, not the test, ends the hang (the test's own timeout bounds this wait)
    await released;
    await f.drain();
    timer.__test.heartbeatTick(); // the retry: the state as it is now, the payment's seconds with it
    await f.drain();
  });
  assert.ok(errors.some((e) => /save FAILED/.test(e) && /statement timeout/.test(e)), `the hang ended loudly: ${errors.join(' | ')}`);
  assert.deepEqual(alerts, ['timer.save-failed'], 'one failure, one alert: the retry landed');
  const s = timer.snapshot();
  assert.equal(s.remainingSec, 10800 + 60 + 1800, 'premise: memory has the "+1m" and the payment');
  assert.equal(Number((await f.row()).remaining_sec), s.remainingSec, 'the payment\'s seconds are in the row');
  await quiet(() => timer.stop());
});

test('vacuity anchor: this file ran to its end', () => {
  assert.ok(true);
});
