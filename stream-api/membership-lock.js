'use strict';
// The one lock per membership account (Patreon user), `link:<platform>:<id>`, and the order every
// writer takes it in.
//
// LOCK ORDER (web and stream-api alike, every path; never the other way round):
//   1. `billing:viewer:<matrix id>` — the site account (web link/unlink/observe, its payment credit
//      writers and its account deletion's attempt and site transaction; stream-api's account erase and
//      /chat/event for every account a money credit names — withViewerLocks, task 108);
//   2. `link:<platform>:<id>` — the membership account (web link/unlink; stream-api: a payment's
//      resolve and its webhook, the stream-side unlink, the erase);
//   3. `support:event:<event id>` — one ledger event (money.js lockSupportEvent: a credit, its
//      reversals, POST /support/reconcile — which resolves the payer's identity BEFORE it takes this);
//   4. row locks.
// stream-api's Patreon payment paths take only 2 (they never know the site account first), and
// /chat/event takes only 1 (a native credit names site accounts, never a membership), so no path
// holds 2 or 3 and then asks for 1.
//
// A payment holds the lock for its whole delivery (the webhook: the hold check, the inbox row, the
// pledge record and the credit), and the resolve inside it must not take it again on another
// connection (it would wait for itself): the held lock is carried in an AsyncLocalStorage, and a
// nested withMembershipLock for the same account runs straight through.
//
// At most GATE holders at once per process; the rest wait IN MEMORY, never on the pool: each holder
// keeps one connection for the lock and asks the pool for more for its reads, so twenty first
// payments at once (Patreon's charge day after a restart) would otherwise hold the whole pool and
// starve chat of connections.
//
// INVARIANT: a connection leaves this module either COMMITTED (and returned to the pool) or DESTROYED
// (released with an error, so pg closes it and the server ends its transaction and the lock). A
// connection whose transaction state is not known — a lock wait cut short on the client side, a failed
// COMMIT, an error anywhere — is never returned: whatever the pool sent on it next would run inside
// that open transaction and be lost with it (the reviewer's blocker on 78de29c0).
//
// The wait for the DATABASE lock is bounded on the SERVER, below every client-side bound:
// `lock_timeout` = lockWaitMs(pool) (a quarter of the pool's statement_timeout, at most 15 s; the
// pool's query_timeout is statement_timeout + 5 s, db-pool.js), so a waiter behind a long holder gets
// a clean 55P03 and is told MembershipBusy (the webhook answers 503 with nothing written; Patreon
// redelivers). Only AFTER the lock is held is the transaction exempted from
// idle_in_transaction_session_timeout (the holder's delivery may run longer than it). No statement runs
// on the lock's connection after the lock but COMMIT, so statement_timeout stays as the pool set it.

const { AsyncLocalStorage } = require('node:async_hooks');

const GATE = 4;
/** The account locks' own slots (`billing:viewer`, withViewerLocks — /chat/event's money credits):
 *  apart from the Patreon slots, so neither ever waits on the other (fix round 2, S1). Each holder keeps
 *  two connections at most (the lock's, and the credit's own ledger transaction), so with both gates
 *  full 4×2 + 3×2 = 14 of the pool's default 20 (db-pool.js DB_POOL_MAX) are taken and 6 stay for
 *  everything else. Credits naming the SAME account queue in memory before they take a slot (below),
 *  so one held account takes one slot, whatever piles up behind it. */
const VIEWER_GATE = 3;
/** At most this many wait for a slot, and none longer than WAIT_MS: past either the caller gets
 *  MembershipBusy at once (the webhook answers 503 with nothing written and Patreon redelivers —
 *  webhooks.js cites Patreon's rule — so Patreon never waits on us longer than it waits for an answer,
 *  and a burst never takes the pool). */
const MAX_WAITING = 32;
const WAIT_MS = 15_000;
/** The in-memory wait bound in force (WAIT_MS; a test shortens it). */
const bounds = { waitMs: WAIT_MS };
/** @test-only a database test cuts the in-memory waits from 15 s to a fraction of a second; null restores. */
function setWaitMsForTest(ms) { bounds.waitMs = ms == null ? WAIT_MS : ms; }
const held = new AsyncLocalStorage();

class MembershipBusy extends Error {
  /** `why`: the journal's words — the in-memory queue was full or timed out, or (55P03) another
   *  delivery of the same Patreon user held its lock past lockWaitMs. */
  constructor(why = 'too many Patreon deliveries are waiting for their lock') { super(why); this.name = 'MembershipBusy'; }
}

/** `size` holders at once; the rest wait in memory (at most MAX_WAITING, none past WAIT_MS). */
function createGate(size, busyWhy) {
  let running = 0;
  const waiting = [];
  return {
    async enter() {
      if (running < size) { running += 1; return; }
      if (waiting.length >= MAX_WAITING) throw new MembershipBusy(busyWhy);
      await new Promise((resolve, reject) => {
        const entry = { go: () => { clearTimeout(timer); resolve(); } };
        const timer = setTimeout(() => {
          const i = waiting.indexOf(entry);
          if (i >= 0) waiting.splice(i, 1);
          reject(new MembershipBusy(busyWhy));
        }, bounds.waitMs);
        waiting.push(entry);
      });
    },
    leave() {
      const next = waiting.shift();
      if (next) next.go(); else running -= 1;
    },
  };
}
const membershipGate = createGate(GATE, 'too many Patreon deliveries are waiting for their lock');
const viewerGate = createGate(VIEWER_GATE, 'too many money credits are waiting for an account lock');

// The account keys this process holds, or is about to take, for a viewer holder — claimed ALL AT ONCE
// (a gift names its gifter and up to 50 recipients: it never holds some while waiting for others) and
// in arrival order per account (a newcomer whose keys an earlier waiter also wants queues behind it).
// A credit naming an account another credit of this process holds waits HERE, in memory, holding no
// slot and no connection; only the holder waits on the database.
// THE GUARANTEE (said exactly, fix round 3): a credit waits only for (a) a holder of one of ITS OWN
// accounts — another credit of theirs, or their deletion on the database — and (b) waiters queued
// before it that share one of its accounts. (b) means people named together by one waiting credit —
// a gift naming both — can delay each other: a credit for `b` queued behind a gift for `a`+`b` waits
// while that gift waits for `a`. Nobody else waits, and Patreon never does (its own gate).
const claimed = new Set();
const claimWaiters = [];
const overlaps = (a, b) => a.some((k) => b.includes(k));
async function claim(keys) {
  if (keys.every((k) => !claimed.has(k)) && !claimWaiters.some((w) => overlaps(w.keys, keys))) {
    for (const k of keys) claimed.add(k);
    return;
  }
  if (claimWaiters.length >= MAX_WAITING) throw new MembershipBusy('too many money credits are waiting for the same accounts');
  await new Promise((resolve, reject) => {
    const entry = { keys, go: () => { clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => {
      const i = claimWaiters.indexOf(entry);
      if (i >= 0) claimWaiters.splice(i, 1);
      reject(new MembershipBusy('another credit naming the same account still holds its lock'));
      // Leaving the queue is a change too: a waiter queued behind this one only for arrival order may
      // be free now (the third review's S1).
      wake();
    }, bounds.waitMs);
    claimWaiters.push(entry);
  });
}
function unclaim(keys) {
  for (const k of keys) claimed.delete(k);
  wake();
}
/** Wake, in order, every waiter whose keys are all free — and none that an earlier waiter still
 *  wants (arrival order per key). Run whenever a key is freed or a waiter leaves the queue. */
function wake() {
  const wanted = new Set();
  for (let i = 0; i < claimWaiters.length;) {
    const w = claimWaiters[i];
    if (w.keys.every((k) => !claimed.has(k) && !wanted.has(k))) {
      claimWaiters.splice(i, 1);
      for (const k of w.keys) claimed.add(k);
      w.go();
    } else {
      for (const k of w.keys) wanted.add(k);
      i += 1;
    }
  }
}

/** How long a waiter waits for the database lock: a quarter of the pool's statement_timeout, at most
 *  15 s — always below the pool's own server- and client-side bounds (db-pool.js). */
function lockWaitMs(pool) {
  const statement = Number(pool?.options?.statement_timeout) || 60_000;
  return Math.max(1, Math.min(15_000, Math.floor(statement / 4)));
}

/** Run `fn` holding `link:<platform>:<id>` (one transaction on its own connection of `pool`). */
async function withMembershipLock(pool, platform, id, fn) {
  return withLocks(pool, [`link:${platform}:${id}`], 'another delivery for this Patreon user still holds its lock', () => fn(), membershipGate, false);
}

/** Run `fn(read)` holding `billing:viewer:<id>` for each account (step 1 of the order above; sorted,
 *  so two holders naming the same accounts cannot deadlock), on its own connection of `pool`.
 *  `read(sql, params)` queries ON that connection, inside the lock's transaction — a fact read with
 *  it cannot change until `fn` ends: the deletion stamps its attempt and erases under this same lock
 *  (task 108 fix round: /chat/event, money.js). Busy as for a membership: MembershipBusy. */
async function withViewerLocks(pool, matrixIds, fn) {
  const keys = [...new Set(matrixIds)].sort().map((id) => `billing:viewer:${id}`);
  return withLocks(pool, keys, 'an account deletion (or another payment of the same person) still holds its lock', fn, viewerGate, true);
}

async function withLocks(pool, wanted, busyWhy, fn, gate, perKeyQueue) {
  const mine = held.getStore();
  const keys = wanted.filter((k) => !(mine && mine.has(k)));
  if (!keys.length) return fn((sql, params) => pool.query(sql, params));
  const key = keys.join(' + ');
  if (perKeyQueue) await claim(keys);
  try {
    await gate.enter();
  } catch (e) {
    if (perKeyQueue) unclaim(keys);
    throw e;
  }
  let lock = null;
  let lost = null;
  let committed = false;
  let failure = null;
  const onError = (e) => { lost = e; };
  try {
    lock = await pool.connect();
    lock.on('error', onError);
    await lock.query('BEGIN');
    await lock.query(`SET LOCAL lock_timeout = ${lockWaitMs(pool)}`);
    try {
      for (const k of keys) await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [k]);
    } catch (e) {
      // 55P03: another holder kept it past the bound — nothing of this delivery has run.
      if (e?.code === '55P03') throw new MembershipBusy(busyWhy);
      throw e;
    }
    // Held. The lock lives as long as this transaction, and the delivery may outlive the pool's
    // idle_in_transaction_session_timeout (alert.js retries a failing ledger write for ~108 s), which
    // would end the transaction — and the lock — behind the holder's back.
    await lock.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    const out = await held.run(new Set([...(mine || []), ...keys]), () => fn((sql, params) => lock.query(sql, params)));
    // Losing the lock is DETECTED, never swallowed: a COMMIT that fails (the session ended) fails the
    // delivery (the webhook answers 500 and Patreon redelivers).
    if (lost) throw new Error(`the ${key} lock's connection failed while held: ${lost.message}`);
    await lock.query('COMMIT');
    committed = !lost;
    return out;
  } catch (e) {
    failure = e;
    throw e;
  } finally {
    if (lock) {
      lock.off?.('error', onError);
      // The invariant above: committed → back to the pool; anything else → destroyed.
      lock.release(committed ? undefined : (lost || failure || new Error(`${key}: transaction state unknown`)));
    }
    gate.leave();
    if (perKeyQueue) unclaim(keys);
  }
}

module.exports = { withMembershipLock, withViewerLocks, MembershipBusy, MAX_WAITING, lockWaitMs, setWaitMsForTest };
