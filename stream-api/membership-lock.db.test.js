'use strict';
// The one lock per Patreon user (membership-lock.js) cannot vanish behind its holder, and losing it is
// never swallowed (the reviewer's finding 1 on 9a417ca5): the pool ends a transaction left idle for
// idle_in_transaction_session_timeout (db-pool.js) — and an advisory lock held by it — while a delivery
// can run longer (alert.js retries a failing ledger write for ~108 s). Also: the gate's queue is bounded.
// Run: SQL_PARSE_DATABASE_URL=postgres://… node --test membership-lock.db.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool, Client } = require('pg');
const { withMembershipLock, MembershipBusy, MAX_WAITING, lockWaitMs } = require('./membership-lock');
const { poolOptions } = require('./db-pool');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const SKIP = URL ? false : 'SQL_PARSE_DATABASE_URL not set';
/** The PRODUCTION pool options (db-pool.js), shrunk only through its one knob, DB_STATEMENT_TIMEOUT_MS,
 *  so every bound keeps its place: statement 2 s, idle-in-transaction 2 s, the client's read timeout
 *  7 s, the lock wait (membership-lock.js) 0.5 s. */
const STATEMENT_MS = 2000;
const productionPool = (extra = {}) => {
  const u = new globalThis.URL(URL);
  return new Pool({ ...poolOptions({
    DB_HOST: u.hostname, DB_PORT: u.port || '5432', DB_NAME: u.pathname.slice(1), DB_USER: decodeURIComponent(u.username),
    DB_PASSWORD: decodeURIComponent(u.password), DB_STATEMENT_TIMEOUT_MS: String(STATEMENT_MS),
  }), ...extra });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tryLock = async (key) => {
  const c = new Client({ connectionString: URL });
  await c.connect();
  try {
    await c.query('BEGIN');
    const got = (await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS got', [key])).rows[0].got;
    await c.query('ROLLBACK');
    return got;
  } finally {
    await c.end();
  }
};

test('a delivery that runs past the pool\'s idle-in-transaction timeout still holds its lock to the end', { skip: SKIP, timeout: 60_000 }, async () => {
  // The pool as db-pool.js makes it (idle-in-transaction 2 s here, through the one knob).
  const pool = productionPool({ max: 4 });
  try {
    const key = 'link:patreon:ml-test-1';
    let midway = null;
    const out = await withMembershipLock(pool, 'patreon', 'ml-test-1', async () => {
      await sleep(STATEMENT_MS + 1000); // a ledger write failing and being retried, past the timeout
      midway = await tryLock(key);
      return 'done';
    });
    assert.equal(midway, false, 'the lock was gone while the delivery still ran');
    assert.equal(out, 'done');
    assert.equal(await tryLock(key), true, 'the lock outlived its holder');
  } finally {
    await pool.end();
  }
});

test('losing the lock\'s connection fails the delivery — never a silent success', { skip: SKIP, timeout: 60_000 }, async () => {
  const pool = productionPool({ max: 4 });
  const killer = new Client({ connectionString: URL });
  await killer.connect();
  try {
    await assert.rejects(withMembershipLock(pool, 'patreon', 'ml-test-2', async () => {
      // The session holding the lock dies (a restart of the database, a network cut).
      // THIS lock only (the database is shared with other test files running at the same time).
      const { rows } = await killer.query(
        `SELECT l.pid FROM pg_locks l, (SELECT hashtextextended($1, 0) AS k) h
          WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
            AND l.classid::bigint = ((h.k >> 32) & 4294967295) AND l.objid::bigint = (h.k & 4294967295)`, ['link:patreon:ml-test-2']);
      assert.ok(rows.length >= 1, 'vacuity: the lock was not found');
      for (const r of rows) await killer.query('SELECT pg_terminate_backend($1)', [r.pid]);
      await sleep(300);
      return 'done';
    }));
  } finally {
    await killer.end();
    await pool.end().catch(() => {});
  }
});

test('a waiter behind a long holder is told MembershipBusy within its bound, its connection is DESTROYED, and the pool\'s next write commits (the reviewer\'s blocker on 78de29c0)', { skip: SKIP, timeout: 60_000 }, async (t) => {
  // ONE connection in the pool, so a connection put back in an unknown state would be the very one the
  // next pool.query gets.
  const pool = productionPool({ max: 1 });
  const holder = new Client({ connectionString: URL });
  const reader = new Client({ connectionString: URL });
  await holder.connect(); await reader.connect();
  const table = `ml_waiter_${process.pid}`;
  t.after(async () => {
    await reader.query(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
    await holder.end().catch(() => {}); await reader.end().catch(() => {}); await pool.end().catch(() => {});
  });
  await reader.query(`CREATE TABLE ${table} (x text)`);
  const key = 'link:patreon:ml-waiter-3';
  // Another delivery for the same Patreon user holds the lock — past the pool's CLIENT-side read
  // timeout (7 s), as a ~108 s ledger retry would.
  await holder.query('BEGIN');
  await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
  const holderPid = (await holder.query('SELECT pg_backend_pid() AS p')).rows[0].p;
  const releaseAt = Date.now() + 9000;
  let ran = false;
  const t0 = Date.now();
  await assert.rejects(withMembershipLock(pool, 'patreon', 'ml-waiter-3', async () => { ran = true; }),
    (e) => e instanceof MembershipBusy, 'the waiter was not told MembershipBusy (the webhook answers that 503)');
  const waited = Date.now() - t0;
  assert.equal(ran, false, 'the delivery ran without its lock');
  assert.equal(lockWaitMs(pool), STATEMENT_MS / 4, 'the lock wait is not a quarter of the pool\'s statement bound');
  assert.ok(waited >= lockWaitMs(pool) - 50 && waited < STATEMENT_MS, `the waiter waited ${waited} ms — not its own bound, below the pool's`);
  // Its connection is gone from the pool, not idle in it…
  assert.equal(pool.totalCount, 0, 'the waiter\'s connection went back to the pool');
  // …and no backend still waits for the lock behind the holder.
  await sleep(300);
  // THIS key only: other test files run on the same database at the same time.
  const waiting = await reader.query(`SELECT count(*)::int AS n FROM pg_locks l, (SELECT hashtextextended($2, 0) AS k) h
    WHERE l.locktype = 'advisory' AND NOT l.granted AND l.pid <> $1 AND l.objsubid = 1
      AND l.classid::bigint = ((h.k >> 32) & 4294967295) AND l.objid::bigint = (h.k & 4294967295)`, [holderPid, key]);
  assert.equal(waiting.rows[0].n, 0, 'a lock wait is still running on a connection');
  // A plain write through the pool afterwards is committed and seen from another connection.
  await pool.query(`INSERT INTO ${table} (x) VALUES ('after')`);
  assert.deepEqual((await reader.query(`SELECT x FROM ${table}`)).rows, [{ x: 'after' }], 'a write after the waiter was lost inside an open transaction');
  // Still so once the holder lets go (a poisoned connection would only now get the lock).
  await sleep(Math.max(0, releaseAt - Date.now()));
  await holder.query('COMMIT');
  await sleep(300);
  await pool.query(`INSERT INTO ${table} (x) VALUES ('later')`);
  assert.deepEqual((await reader.query(`SELECT x FROM ${table} ORDER BY x`)).rows, [{ x: 'after' }, { x: 'later' }]);
  // Retry: the same delivery now gets the lock and runs.
  assert.equal(await withMembershipLock(pool, 'patreon', 'ml-waiter-3', async () => 'ran'), 'ran');
});

test('the gate: at most 4 hold, at most MAX_WAITING wait — the next is told at once (the webhook answers it 503)', async () => {
  const fakeClient = { query: async () => ({ rows: [] }), release() {}, on() {}, off() {} };
  const pool = { connect: async () => fakeClient };
  let open;
  const gate = new Promise((r) => { open = r; });
  const holders = Array.from({ length: 4 + MAX_WAITING }, (_, i) => withMembershipLock(pool, 'patreon', `g${i}`, () => gate));
  await sleep(20);
  await assert.rejects(withMembershipLock(pool, 'patreon', 'one-too-many', async () => 'x'), (e) => e instanceof MembershipBusy);
  open();
  await Promise.all(holders);
  assert.equal(await withMembershipLock(pool, 'patreon', 'after', async () => 'ok'), 'ok', 'retry: the gate was not freed');
});
