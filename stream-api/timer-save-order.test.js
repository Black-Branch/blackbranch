// The row a restart reads is always the newest state of the clock (task 117; the clock review's
// finding 5, task 113b).
//
// The clock (money turned into time) saves its whole state with one UPDATE each time it changes.
// Before this, saves were not serialized and the statement has no ordering guard: two saves on two
// pool connections could commit in either order, and the OLDER state could land last. On a paused
// night the heartbeat then sees an unchanged frame and never saves again, so a restart loaded a row
// missing the later payment's seconds.
//
// Now one save is in flight at a time. A save asked for while one is in flight is written when that
// one has ended, from the state AT THAT MOMENT (a burst of changes costs one more write, never one
// each, and never an older state). A failed save is as loud as ever and the next one goes. A hung
// one is bounded by the pool's own timeouts (db-pool.js). stop() waits for the save in flight, then
// writes the final state last.
//
// A stand-in pool holds each UPDATE until the test lets it land (or fails it), in whatever order the
// test chooses: the database finishing two statements in reverse. The same orderings against a real
// Postgres on real connections: timer-save-order.db.test.js.
//
// Run: node --test timer-save-order.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimer } = require('./timer');

const settle = () => new Promise((r) => setImmediate(r));

/** Console lines muted; error lines kept, to assert on. */
async function quiet(fn) {
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const errors = [];
  console.log = () => {}; console.warn = () => {}; console.error = (...a) => errors.push(a.join(' '));
  try { return { value: await fn(), errors }; } finally { Object.assign(console, orig); }
}

/**
 * stream.timer_state as a stand-in. Every UPDATE is HELD (`held`, in the order they arrived) until
 * the test calls `land()` (the row takes that statement's values) or `fail(msg)`; `holding = false`
 * lands them at once; `failNext = n` fails the next n at once. `sent` counts the UPDATEs that left the timer. A SELECT reads the row back, so
 * a second timer over the same pool is a restart.
 */
function heldPool() {
  const row = {};
  const pool = { row, held: [], sent: 0, holding: true, failNext: 0 };
  pool.query = (sql, params) => {
    const text = String(sql);
    if (/^\s*SELECT/i.test(text)) return Promise.resolve({ rows: Object.keys(row).length ? [{ ...row }] : [] });
    if (!/UPDATE stream\.timer_state/.test(text)) return Promise.resolve({ rows: [], rowCount: 1 });
    pool.sent += 1;
    const values = [...params];
    const take = () => {
      for (const [, col, idx] of text.matchAll(/(\w+)\s*=\s*\$(\d+)/g)) row[col] = values[Number(idx) - 1];
    };
    if (pool.failNext > 0) { pool.failNext -= 1; return Promise.reject(new Error('connection reset')); }
    if (!pool.holding) { take(); return Promise.resolve({ rows: [], rowCount: 1 }); }
    return new Promise((resolve, reject) => {
      pool.held.push({
        remaining: values[1],
        land: () => { take(); resolve({ rows: [], rowCount: 1 }); },
        fail: (msg) => reject(new Error(msg)),
      });
    });
  };
  return pool;
}

/** Land every held UPDATE in arrival order, and whatever each one lets go after it, until quiet. */
async function landAll(pool) {
  for (let i = 0; i < 200; i++) {
    await settle();
    if (pool.held.length) { pool.held.shift().land(); continue; }
    await settle();
    if (!pool.held.length) return;
  }
  throw new Error('saves never went quiet');
}

/** A loaded timer (a fresh row), paused: nothing moves with the wall clock. The boot's saves landed. */
async function pausedTimer(pool, notify = () => {}) {
  const t = createTimer({ broadcast: () => {}, obs: null, pool, notify });
  await quiet(() => t.init());
  t.control('pause');
  await landAll(pool);
  return t;
}

/** The same, on a night opened and paused: payments convert through the priced blocks. */
async function pausedNight(pool, notify = () => {}) {
  const t = createTimer({ broadcast: () => {}, obs: null, pool, notify });
  await quiet(() => t.init());
  t.startNight({ endLocal: '+8h', seedSec: 7200, priceCents: 36200 });
  t.control('pause');
  await landAll(pool);
  return t;
}

test('two saves the database would finish in reverse: the newer state is the one stored', async () => {
  const pool = heldPool();
  const t = await pausedTimer(pool);
  assert.equal(pool.row.remaining_sec, 10800, 'premise: the base is stored');
  t.adjust('10m', 1); // save A: 10800 + 600
  t.adjust('5m', 1);  // save B: 10800 + 900
  await settle();
  // The database finishes them in reverse: the newest first, the oldest last.
  for (const h of pool.held.splice(0).reverse()) h.land();
  await landAll(pool);
  assert.equal(t.snapshot().remainingSec, 11700, 'premise: memory holds both changes');
  assert.equal(pool.row.remaining_sec, 11700, 'an older save landed last: the row lost the newer change');
});

test('saves leave one at a time; the one asked for meanwhile is built when it is written, not when asked', async () => {
  const pool = heldPool();
  const t = await pausedTimer(pool);
  const before = pool.sent;
  t.adjust('1m', 1);
  await settle();
  assert.equal(pool.held.length, 1, 'one save in flight');
  t.adjust('1m', 1); // asked for while the first is in flight …
  await settle();
  t.adjust('1m', 1); // … and a change after that ask, before it is written
  await settle();
  assert.equal(pool.held.length, 1, 'nothing else leaves while a save is in flight');
  pool.held.shift().land();
  await settle(); await settle();
  assert.equal(pool.held.length, 1, 'then exactly one more save, for both later changes');
  assert.equal(pool.held[0].remaining, 10800 + 180, 'the queued save carries the state at the moment it was written');
  await landAll(pool);
  assert.equal(pool.sent - before, 2, 'three changes, two writes');
  assert.equal(pool.row.remaining_sec, 10980);
});

test('a failed save, then a good one: the good one is stored, and the failure is as loud as before', async () => {
  const pool = heldPool();
  const alerts = [];
  const t = await pausedTimer(pool, (...a) => alerts.push(a));
  const { errors } = await quiet(async () => {
    t.adjust('10m', 1);
    await settle();
    t.adjust('5m', 1);
    await settle();
    pool.held.shift().fail('connection reset');
    await settle(); await settle();
    assert.equal(pool.held.length, 1, 'the next save still leaves after a failure');
    await landAll(pool);
  });
  assert.equal(pool.row.remaining_sec, 11700, 'the good save is the one stored');
  assert.ok(errors.some((e) => /\[timer\] save FAILED/.test(e) && /connection reset/.test(e)), 'the error line, with the reason');
  assert.equal(alerts.length, 1, 'one alert for one failure');
  assert.equal(alerts[0][0], 'timer.save-failed');
  assert.equal(alerts[0][3] && alerts[0][3].critical, true, 'a lost save is a money-path alarm');
});

test('a hung save, then a payment, then the bound: the payment\'s seconds are stored', async () => {
  // The hang ends the way the pool ends it: pg's own client-side read timeout (db-pool.js:
  // query_timeout = statement_timeout 60 s + 5 s) or the server's statement timeout (57014). Both
  // reach the timer as a rejected query.
  const pool = heldPool();
  const alerts = [];
  const t = await pausedNight(pool, (...a) => alerts.push(a[0]));
  const frontierBefore = t.snapshot().night.frontierSec;
  t.adjust('1m', 1); // a moderator's "+1m": its save hangs
  await settle();
  assert.equal(pool.held.length, 1, 'premise: one save hanging');
  const bought = t.addMoney(20); // a payment while it hangs: its seconds are in memory at once
  assert.ok(bought > 0, 'premise: the payment bought time');
  await settle();
  assert.equal(pool.held.length, 1, 'the payment\'s save waits behind the hung one');
  const { errors } = await quiet(async () => {
    pool.held.shift().fail('Query read timeout');
    await landAll(pool);
  });
  assert.ok(errors.some((e) => /save FAILED/.test(e) && /Query read timeout/.test(e)), 'the hang ended loudly');
  assert.deepEqual(alerts, ['timer.save-failed']);
  const s = t.snapshot();
  assert.equal(s.night.frontierSec, frontierBefore + 60 + bought, 'premise: memory has both');
  assert.equal(pool.row.remaining_sec, s.remainingSec, 'the row has the payment\'s seconds (and the "+1m" the hung save carried)');
});

test('stop() waits for the save in flight, then writes the final state last', async () => {
  const pool = heldPool();
  const t = await pausedTimer(pool);
  t.adjust('10m', 1);
  await settle();
  const inFlight = pool.held.shift();
  t.adjust('5m', 1); // queued behind it
  const stopping = quiet(() => t.stop());
  await settle(); await settle();
  assert.equal(pool.held.length, 0, 'stop() writes nothing while a save is in flight');
  pool.holding = false;
  inFlight.land(); // the older save lands …
  await stopping;   // … then the final state
  await settle();
  assert.equal(pool.row.remaining_sec, 11700, 'the final state is the last one written');
  const after = pool.sent;
  t.adjust('1m', 1); // nothing this process does after stop() reaches the row
  await settle();
  assert.equal(pool.sent, after, 'a save after stop() left the process');
});

test('RESTART: stop in the middle of a burst of twenty payments: the row equals memory, and a new process loads it', async () => {
  const pool = heldPool();
  const t = await pausedNight(pool);
  let bought = 0;
  // The first ten: the database answers the saves a turn later, in reverse of how they were asked.
  for (let i = 0; i < 10; i++) {
    bought += t.addMoney(5);
    if (i % 3 === 2) { await settle(); for (const h of pool.held.splice(0).reverse()) h.land(); }
  }
  await settle();
  assert.equal(pool.held.length, 1, 'premise: a save in flight when the stop comes');
  // SIGTERM: stop() waits on the save in flight. The other ten land in memory during that wait (in
  // production index.js has closed the server and the money hold first, so nothing credits after
  // stop() is called; this is the window that remains: a change asked for behind the save in flight).
  const stopping = quiet(() => t.stop());
  for (let i = 10; i < 20; i++) bought += t.addMoney(5);
  await settle();
  assert.equal(pool.held.length, 1, 'premise: the stop is still waiting on that save');
  pool.holding = false;
  pool.held.shift().land();
  await stopping;
  await settle();
  const s = t.snapshot();
  assert.ok(bought > 0);
  assert.equal(pool.row.remaining_sec, s.remainingSec, 'the row is missing seconds that memory has');
  assert.equal(pool.row.night_overflow_cents, Math.round(t.__test.st.night.overflowCents));
  const t2 = createTimer({ broadcast: () => {}, obs: null, pool });
  await quiet(() => t2.init());
  assert.equal(t2.snapshot().night.frontierSec, s.night.frontierSec, 'the new process loaded a different clock');
  assert.equal(t2.snapshot().remainingSec, s.remainingSec);
  await quiet(() => t2.stop());
});

test('RETRY: a payment redelivered while its save is queued adds nothing twice', async () => {
  // Redelivery is refused upstream, at the ledger (alert.js: a recorded event is `duplicate` and
  // fires nothing, so the timer is never asked twice); this stands in for that rule by event id.
  // What the queue must add to it: a save never replays a change. Each one writes the whole state
  // as it is, so a retried or queued save cannot count a payment twice.
  const pool = heldPool();
  const t = await pausedNight(pool);
  const seen = new Set();
  const deliver = (id, usd) => { if (seen.has(id)) return 0; seen.add(id); return t.addMoney(usd); };
  const base = t.snapshot().night.frontierSec;
  t.adjust('1m', 1);
  await settle();
  const first = pool.held.shift(); // in flight
  const bought = deliver('evt-1', 10); // its save queued behind
  assert.ok(bought > 0);
  deliver('evt-1', 10); // the provider redelivers while that save is queued
  const { errors } = await quiet(async () => {
    first.fail('connection reset'); // and the save in flight fails: the queued one is the retry
    await landAll(pool);
  });
  assert.equal(errors.length, 1, 'one failure, one line');
  deliver('evt-1', 10); // and once more after the save
  await landAll(pool);
  const s = t.snapshot();
  assert.equal(s.night.frontierSec, base + 60 + bought, 'the payment counted once in memory');
  assert.equal(pool.row.remaining_sec, s.remainingSec, 'the row counted it once too');
  const t2 = createTimer({ broadcast: () => {}, obs: null, pool });
  pool.holding = false;
  await quiet(() => t2.init());
  assert.equal(t2.snapshot().night.frontierSec, base + 60 + bought, 'and so does the restart');
});

test('a failed save on a paused clock is tried again by the next heartbeat until one lands, then not again', async () => {
  // A paused clock's frames do not change, so the heartbeat saves only when told the row may differ
  // from memory. A payment while paused whose one save failed must not wait for the next change (or
  // a clean stop) to reach the row: a crash before then would load the row without its seconds.
  for (const failures of [1, 3]) {
    const pool = heldPool();
    const alerts = [];
    const t = await pausedTimer(pool, (...a) => alerts.push(a[0]));
    pool.holding = false;
    pool.failNext = failures;
    const before = pool.sent;
    const { errors } = await quiet(async () => {
      t.addMoney(10); // $10 at $40/h: its save is the first attempt, and fails
      await t.__test.saved();
      assert.notEqual(pool.row.remaining_sec, t.snapshot().remainingSec, `premise (${failures}): the row is missing the payment`);
      for (let i = 0; i < 8; i++) { // eight heartbeats, two minutes
        t.__test.heartbeatTick();
        await t.__test.saved();
        if (i === failures - 1) {
          assert.equal(pool.row.remaining_sec, t.snapshot().remainingSec, `(${failures}): the first good save holds memory`);
        }
      }
    });
    assert.equal(t.snapshot().remainingSec, 10800 + 900, 'premise: memory has the payment');
    assert.equal(pool.row.remaining_sec, 10800 + 900, `(${failures}): the row has the payment's seconds`);
    assert.equal(pool.sent - before, failures + 1, `(${failures}): one attempt per failure plus the one that landed, and none after it`);
    assert.equal(errors.filter((e) => /save FAILED/.test(e)).length, failures, 'one error line per failed attempt');
    // One alert call per failure; notify.js lets one push through per key per 15 minutes
    // (COOLDOWN_MS) and counts the rest into the next one.
    assert.deepEqual(alerts, Array(failures).fill('timer.save-failed'));
  }
});

// ── Nothing is saved before the start-up load has finished ─────────────────────────────────────
// index.js starts the OBS scene sync (2 s) and the heartbeat (15 s) beside init(), not after it. A
// first read that connects but answers slowly used to let either one save the coded defaults (no
// night) over the row, and the load then read those back: a funded night gone.

const PAUSE_SCENE = 'Be right back';
function sceneObs(scene) {
  const cbs = new Set();
  let current = scene;
  return {
    onSceneChange(cb) { cbs.add(cb); },
    getCurrentScene: async () => current,
    show(name) { current = name; for (const cb of cbs) cb(name); },
  };
}

/** heldPool, whose first SELECT answers only when the test says, with the row AS IT IS THEN. */
function slowReadPool(row) {
  const pool = heldPool();
  pool.holding = false;
  Object.assign(pool.row, row);
  const inner = pool.query;
  let answer;
  pool.readAnswered = false;
  pool.answerRead = () => { pool.readAnswered = true; answer(); };
  let first = true;
  pool.query = (sql, params) => {
    if (first && /^\s*SELECT/i.test(String(sql))) {
      first = false;
      return new Promise((r) => { answer = r; }).then(() => inner(sql, params));
    }
    return inner(sql, params);
  };
  return pool;
}

const FUNDED_NIGHT = {
  id: 1, running: false, remaining_sec: 1800, cap_enabled: true, cap_sec: 28800,
  usd_per_hour: 40, fill_usd: 200, base_sec: 10800,
  lock_at_zero: false, low_pulse_enabled: true, low_threshold_sec: 300, low_ramp_rate: 1.6, low_glow_max: 0.55,
  night_active: true, night_duration_sec: 18000, night_elapsed_sec: 7200, night_seed_sec: 7200,
  night_price_cents: 7600, night_blocks: [
    { startSec: 7200, lenSec: 3600, cents: 2000 },
    { startSec: 10800, lenSec: 3600, cents: 2600 },
    { startSec: 14400, lenSec: 3600, cents: 3000 },
  ],
  night_overflow_cents: 0, night_started_at: new Date(Date.now() - 7200_000),
  paused_by: 'hand', running_since: null, updated_at: new Date(),
};

test('a slow first read: the scene sync and a heartbeat before it save nothing, and the funded night loads intact', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const prevScene = process.env.TIMER_PAUSE_SCENE;
  process.env.TIMER_PAUSE_SCENE = PAUSE_SCENE;
  t.after(() => { if (prevScene === undefined) delete process.env.TIMER_PAUSE_SCENE; else process.env.TIMER_PAUSE_SCENE = prevScene; });
  const pool = slowReadPool(FUNDED_NIGHT);
  const t1 = createTimer({ broadcast: () => {}, obs: sceneObs(PAUSE_SCENE), pool });
  // As index.js: the load, the scene wiring and the heartbeat start together.
  const loading = quiet(() => t1.init());
  t1.wireScenePause();
  t.mock.timers.tick(2000); // the scene sync fires …
  await settle(); await settle();
  t1.__test.heartbeatTick(); // … and a heartbeat tick
  await settle();
  assert.equal(pool.readAnswered, false, 'premise: the first read has not answered yet');
  assert.equal(pool.sent, 0, 'a save left before the load: the coded defaults went over the row');
  assert.equal(pool.row.night_active, true);
  pool.answerRead();
  await loading;
  await t1.__test.saved();
  const s = t1.snapshot();
  assert.equal(s.night.active, true, 'the funded night did not come back');
  assert.equal(s.night.frontierSec, 9000, 'the loaded night lost what money bought');
  assert.equal(s.running, false, 'paused by hand stays paused');
  assert.equal(t1.pauseOwner(), 'hand', 'a night ignores the scene: the pause stays the hand\'s');
  assert.equal(pool.row.night_active, true);
  assert.equal(pool.row.remaining_sec, 1800);
  assert.equal(pool.row.night_elapsed_sec, 7200);
  // After the load the clock saves as usual: the load's own save left, and a change reaches the row.
  assert.ok(pool.sent >= 1, 'the load did not save its own state');
  t1.control('play');
  await t1.__test.saved();
  assert.equal(pool.row.running, true, 'a change after the load did not reach the row');
  assert.equal(pool.row.night_active, true);
});

test('a slow first read on the marathon: the pause scene seen before the load still pauses the loaded clock', async (t) => {
  // What should stand from before the load: the scene OBS is on (it is still on it). What never
  // should: the coded default numbers.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const prevScene = process.env.TIMER_PAUSE_SCENE;
  process.env.TIMER_PAUSE_SCENE = PAUSE_SCENE;
  t.after(() => { if (prevScene === undefined) delete process.env.TIMER_PAUSE_SCENE; else process.env.TIMER_PAUSE_SCENE = prevScene; });
  const pool = slowReadPool({
    ...FUNDED_NIGHT, running: true, remaining_sec: 5000, paused_by: null, running_since: new Date(),
    night_active: false, night_duration_sec: 0, night_elapsed_sec: 0, night_price_cents: 0, night_blocks: null, night_started_at: null,
  });
  const t1 = createTimer({ broadcast: () => {}, obs: sceneObs(PAUSE_SCENE), pool });
  const loading = quiet(() => t1.init());
  t1.wireScenePause();
  t.mock.timers.tick(2000);
  await settle(); await settle();
  assert.equal(pool.sent, 0, 'a save left before the load');
  pool.answerRead();
  await loading;
  await t1.__test.saved();
  const s = t1.snapshot();
  assert.equal(s.remainingSec, 5000, 'the loaded clock is the row\'s, not the coded default');
  assert.equal(s.running, false, 'OBS sits on the pause scene: the loaded marathon must be paused');
  assert.equal(t1.pauseOwner(), 'scene');
  assert.equal(pool.row.running, false);
  assert.equal(pool.row.paused_by, 'scene');
  assert.equal(pool.row.remaining_sec, 5000);
});

test('a slow first read: a timer edge ticked before the load does not count the coded defaults as a clock seen above zero', async () => {
  // A marathon that ended at zero last stream and stayed there: a restart sends nothing to the
  // webhook output (timer.js: zero needs a clock seen above it). The coded defaults (3 h) ticked
  // before the load must not count as "seen above zero", or the load's 0 would fire timer.zero.
  const pool = slowReadPool({
    ...FUNDED_NIGHT, running: false, remaining_sec: 0, paused_by: 'hand',
    night_active: false, night_duration_sec: 0, night_elapsed_sec: 0, night_price_cents: 0, night_blocks: null, night_started_at: null,
  });
  const sent = [];
  const t1 = createTimer({ broadcast: () => {}, obs: null, pool, outputs: { emit: (name) => sent.push(name) } });
  const loading = quiet(() => t1.init());
  t1.__test.edgeTick(); // the edge interval's first tick (5 s) before the read has answered
  await settle();
  assert.equal(pool.readAnswered, false, 'premise: the first read has not answered yet');
  pool.answerRead();
  await loading;
  t1.__test.edgeTick();
  assert.equal(t1.snapshot().remainingSec, 0, 'premise: the loaded clock sits at zero');
  assert.deepEqual(sent, [], 'a restart onto a clock already at zero sent an edge');
});

// ── The clock cannot be left not saving, and a slow load leaves a trace ────────────────────────
// (task 117 re-review, lows 1 and 2)

test('a throw after the row is applied leaves the clock saving: a payment reaches the row, and stop() writes', async () => {
  // Nothing known throws between the read and the end of init(); if anything ever did, the clock in
  // memory IS the row by then, and it must keep saving: payments are still taken after a failed
  // init() (index.js opens the port either way), so a clock that stopped saving would keep them
  // only in memory, not even written at stop. The throw is injected in the output hold, which a
  // running night loaded after a minute down takes after the row is applied: a hold length that is
  // not a number makes it throw.
  const pool = heldPool();
  pool.holding = false;
  const downAt = new Date(Date.now() - 60_000);
  Object.assign(pool.row, FUNDED_NIGHT, { running: true, paused_by: null, running_since: downAt, updated_at: downAt });
  const t1 = createTimer({ broadcast: () => {}, obs: null, pool, notify: () => {} });
  const { value: threw } = await quiet(() => t1.init({ outputHoldMs: Symbol('not a number') }).then(() => null, (e) => e));
  assert.ok(threw instanceof TypeError, `premise: init() threw after the row was applied (${threw})`);
  assert.equal(t1.snapshot().night.active, true, 'premise: memory is the row');
  const before = pool.sent;
  await quiet(async () => {
    t1.addMoney(20);
    await t1.__test.saved();
  });
  assert.equal(pool.sent, before + 1, 'the payment was taken into memory and never saved');
  assert.ok(Math.abs(pool.row.remaining_sec - t1.snapshot().remainingSec) <= 1,
    `the row holds the payment (row ${pool.row.remaining_sec}, memory ${t1.snapshot().remainingSec})`);
  assert.ok(pool.row.remaining_sec > 1800, 'premise: the payment added time');
  await quiet(() => t1.stop());
  assert.equal(pool.sent, before + 2, 'stop() did not write the final state');
});

test('a first read slower than 10 s logs one warning; a fast one logs none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const warnings = async (pool, ticks) => {
    const lines = [];
    const orig = { log: console.log, warn: console.warn };
    console.log = () => {};
    console.warn = (...a) => lines.push(a.join(' '));
    try {
      const t1 = createTimer({ broadcast: () => {}, obs: null, pool, notify: () => {} });
      const loading = t1.init();
      await settle();
      await ticks(pool);
      await loading;
      t.mock.timers.tick(60_000); // nothing more after the load, however long it runs
      await settle();
    } finally { Object.assign(console, orig); }
    return lines.filter((l) => /start-up load/.test(l));
  };
  const slow = await warnings(slowReadPool(FUNDED_NIGHT), async (pool) => {
    t.mock.timers.tick(9_999);
    await settle();
    assert.equal(pool.readAnswered, false, 'premise: the read is still out');
    t.mock.timers.tick(1);
    await settle();
    t.mock.timers.tick(30_000); // still one line, however long the read stays out
    await settle();
    pool.answerRead();
  });
  assert.equal(slow.length, 1, `a slow first read left ${slow.length} warning lines`);
  const fast = heldPool();
  fast.holding = false;
  Object.assign(fast.row, FUNDED_NIGHT);
  assert.deepEqual(await warnings(fast, async () => {}), [], 'a fast load warned');
});

test('index.js: a failed timer.init() is loud and alerting, not a quiet warning', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'index.js'), 'utf8');
  const m = /\nconst timerReady = timer\.init\(\)\.catch\(\(e\) => \{\n([\s\S]*?)\n\}\);\n/.exec(src);
  assert.ok(m, 'the timer start-up line was not found');
  assert.match(m[1], /console\.error\(`\[timer\] init FAILED/);
  assert.match(m[1], /notify\('timer\.init-failed',[^;]*\{ critical: true \}\);/);
});

test('vacuity anchor: this file ran to its end', () => {
  assert.ok(true);
});
