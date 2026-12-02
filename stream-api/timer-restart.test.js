// A night's clock across a stream-api restart (task 110, fix round).
//
// The owner's rule: "if I say I want the stream to end at 2am then the dot on the bar reaches the
// end and the timer hits 0 (if completely paid) at 2am". A pause he presses by hand is his; the
// pause while the stream is off the air stays (payers' minutes are not spent while nobody can
// watch). Everything else follows the clock — a restart included.
//
// Each test restarts the way production does: a NEW timer (and a new watchdog) built over the SAME
// stored row. The row double below writes every persisted column back into the row (the column
// list is read from persist()'s own SET clause), so what a second process loads is exactly what
// the first one saved.
//
// Two clocks, as in night-liveness.test.js: the timer reads the real Date.now() (an anchor rewound
// by hand stands in for elapsed time), the watchdog's debounce reads an injected fake clock.
//
// Run: node --test timer-restart.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimer } = require('./timer');
const { createNightLiveness } = require('./night-liveness');

const BLOCKS = [
  { startSec: 7200, lenSec: 3600, cents: 2000 },
  { startSec: 10800, lenSec: 3600, cents: 2600 },
  { startSec: 14400, lenSec: 3600, cents: 3000 },
];

/** A stored row mid-night: 7 200 s streamed of a 18 000 s night, funded to 9 000 s. */
function nightRow(over = {}) {
  return {
    running: true, remaining_sec: 1800, cap_enabled: true, cap_sec: 28800,
    usd_per_hour: 40, fill_usd: 200, base_sec: 10800,
    lock_at_zero: false, low_pulse_enabled: true, low_threshold_sec: 300,
    low_ramp_rate: 1.6, low_glow_max: 0.55,
    night_active: true, night_duration_sec: 18000, night_elapsed_sec: 7200,
    night_seed_sec: 7200, night_price_cents: 7600, night_blocks: BLOCKS,
    night_overflow_cents: 0, night_started_at: new Date(Date.now() - 7200_000),
    paused_by: null, running_since: new Date(Date.now() - 7200_000), updated_at: new Date(),
    ...over,
  };
}

/** The stream.timer_state double (see the file header). */
function rowPool(row) {
  const counts = { updates: 0 };
  return {
    row: () => row,
    counts,
    query: async (sql, params) => {
      const text = String(sql);
      if (/UPDATE stream\.timer_state/.test(text)) {
        counts.updates += 1;
        for (const [, col, idx] of text.matchAll(/(\w+)\s*=\s*\$(\d+)/g)) row[col] = params[Number(idx) - 1];
        return { rows: [] };
      }
      return { rows: [row] };
    },
  };
}

async function quiet(fn) {
  const orig = { log: console.log, warn: console.warn };
  console.log = () => {};
  console.warn = () => {};
  try { return await fn(); } finally { Object.assign(console, orig); }
}

/** One process: a timer loaded from the row. */
async function boot(pool) {
  const t = createTimer({ broadcast: () => {}, obs: null, pool });
  await quiet(() => t.init());
  return t;
}

/** Let the fire-and-forget persist() calls land in the row. */
const settle = () => new Promise((r) => setImmediate(r));

function fakeClock(start = Date.now()) {
  let now = start;
  const fn = () => now;
  fn.advance = (ms) => { now += ms; };
  return fn;
}

const frontier = (s) => s.night.elapsedSec + s.remainingSec;

// ── Item 1: who paused a night is saved with the timer ─────────────────────────

test('RESTART: a night the dropped-stream watchdog paused runs again by itself when the stream returns after a restart', async () => {
  // The review's sequence: running, the stream drops, the watchdog pauses it, stream-api restarts
  // while the stream is still down, the stream comes back.
  const pool = rowPool(nightRow());
  const t1 = await boot(pool);
  const lastLiveMs = Date.now() - 300_000; // the stream was last live 300 s ago …
  t1.__test.st.updatedAt = Date.now() - 400_000; // … and the clock has run 400 s since its anchor
  t1.__test.st.runningSinceMs = Date.now() - 400_000;
  const nowFn = fakeClock();
  let live = false;
  const getLive = async () => (live ? { live: true, lastLiveMs: null } : { live: false, lastLiveMs });
  const w1 = createNightLiveness({ timer: t1, getLive, debounceMs: 120_000, nowFn });
  await quiet(async () => { await w1.__test.tick(); nowFn.advance(120_000); await w1.__test.tick(); });
  await settle();
  const paused = t1.snapshot();
  assert.equal(paused.running, false, 'premise: the watchdog paused the night');
  // 400 s ran, 300 of them off the air: 100 s streamed, the 300 s refunded to the gap.
  assert.equal(paused.night.elapsedSec, 7300);
  assert.equal(paused.remainingSec, 1700);
  assert.equal(pool.row().paused_by, 'liveness', 'who paused it is saved with the timer');

  // The restart, the stream still down. A new process, a new watchdog: nothing in memory survives.
  const t2 = await boot(pool);
  const w2 = createNightLiveness({ timer: t2, getLive, debounceMs: 120_000, nowFn });
  assert.equal(t2.pauseOwner(), 'liveness', 'the new process knows the pause is the watchdog\'s');
  await quiet(async () => { await w2.__test.tick(); nowFn.advance(30_000); await w2.__test.tick(); });
  assert.equal(t2.snapshot().running, false, 'still down: still paused');
  assert.equal(t2.snapshot().night.elapsedSec, 7300, 'a paused night counts no downtime and no outage');

  live = true; // the stream is back
  await quiet(() => w2.__test.tick());
  const back = t2.snapshot();
  assert.equal(back.running, true, 'the night runs again by itself');
  assert.equal(back.night.elapsedSec, 7300, 'from exactly where the watchdog stopped it');
  assert.equal(back.remainingSec, 1700);
  assert.equal(frontier(back), 9000, 'the frontier (what money bought) never moved');
  assert.equal(t2.pauseOwner(), null);

  // Never refunded twice: the stream drops again later; the next refund is only the new outage.
  t2.__test.st.updatedAt = Date.now() - 200_000;
  t2.__test.st.runningSinceMs = Date.now() - 200_000; // it has run 200 s since it came back
  live = false;
  await quiet(async () => { await w2.__test.tick(); nowFn.advance(120_000); await w2.__test.tick(); });
  const again = t2.snapshot();
  assert.equal(again.running, false);
  // The source anchor is still the FIRST outage's (300 s + 200 s ago); only the 200 s the clock ran
  // since it came back can be given back, so the ember stands where it stood when it resumed.
  assert.equal(again.night.elapsedSec, 7300, 'the first outage was refunded a second time');
  assert.equal(frontier(again), 9000);
});

test('RESTART: a night the owner paused by hand stays paused through a restart and the stream coming back', async () => {
  const pool = rowPool(nightRow());
  const t1 = await boot(pool);
  t1.control('pause');
  await settle();
  assert.equal(pool.row().paused_by, 'hand');
  const held = t1.snapshot();

  const t2 = await boot(pool);
  assert.equal(t2.pauseOwner(), 'hand');
  const nowFn = fakeClock();
  const w2 = createNightLiveness({ timer: t2, getLive: async () => ({ live: true, lastLiveMs: null }), nowFn });
  await quiet(async () => { await w2.__test.tick(); nowFn.advance(30_000); await w2.__test.tick(); });
  const s = t2.snapshot();
  assert.equal(s.running, false, 'the watchdog resumed a pause the owner pressed');
  assert.equal(s.night.elapsedSec, held.night.elapsedSec);
  assert.equal(s.remainingSec, held.remainingSec);
});

test('a hand pause pressed while the watchdog holds the night takes the pause over: the stream returning does not resume it', async () => {
  const t = await boot(rowPool(nightRow()));
  const nowFn = fakeClock();
  let live = false;
  const w = createNightLiveness({
    timer: t, nowFn, debounceMs: 120_000,
    getLive: async () => (live ? { live: true, lastLiveMs: null } : { live: false, lastLiveMs: Date.now() - 1000 }),
  });
  await quiet(async () => { await w.__test.tick(); nowFn.advance(120_000); await w.__test.tick(); });
  assert.equal(t.pauseOwner(), 'liveness', 'premise');
  t.control('pause'); // the owner: "keep it paused"
  assert.equal(t.pauseOwner(), 'hand');
  live = true;
  await quiet(() => w.__test.tick());
  assert.equal(t.snapshot().running, false, 'the owner\'s pause was overridden');
});

test('the pause owner never reaches the wire (it is not part of the public frame)', async () => {
  const t = await boot(rowPool(nightRow()));
  t.control('pause');
  assert.equal(JSON.stringify(t.snapshot()).includes('hand'), false);
});

// ── Item 2: a restart does not move a night's end ─────────────────────────────

test('RESTART ×2: a running night\'s clock after a restart is where the wall clock says it is (the time down is counted)', async () => {
  // Saved 40 s before this process started (the last save, then the process was down).
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - 40_000) }));
  const t1 = await boot(pool);
  const s1 = t1.snapshot();
  assert.equal(s1.night.elapsedSec, 7240, 'the 40 s the process was down were streamed: they count');
  assert.equal(s1.remainingSec, 1760);
  assert.equal(frontier(s1), 9000, 'paid time is untouched: the frontier stands');

  // The second restart: saved at a clean stop, then 25 s down.
  await quiet(() => t1.stop());
  pool.row().updated_at = new Date(new Date(pool.row().updated_at).getTime() - 25_000);
  const t2 = await boot(pool);
  const s2 = t2.snapshot();
  assert.equal(s2.night.elapsedSec, 7265);
  assert.equal(s2.remainingSec, 1735);
  assert.equal(frontier(s2), 9000);
});

test('RESTART: a COLD night keeps accruing its deficit across the downtime — never clamped, never forgiven', async () => {
  const pool = rowPool(nightRow({ remaining_sec: -120, night_elapsed_sec: 9120, updated_at: new Date(Date.now() - 60_000) }));
  for (const [pass, want] of [[1, -180], [2, -240]]) {
    const t = await boot(pool);
    const s = t.snapshot();
    assert.equal(s.remainingSec, want, `pass ${pass}: the deficit across the downtime`);
    assert.equal(s.night.deficitSec, -want);
    assert.equal(frontier(s), 9000, `pass ${pass}: the frontier moved`);
    await quiet(() => t.stop());
    pool.row().updated_at = new Date(new Date(pool.row().updated_at).getTime() - 60_000);
  }
});

test('RESTART: a paused night and the plain countdown count no downtime (unchanged)', async () => {
  const paused = rowPool(nightRow({ running: false, paused_by: 'hand', updated_at: new Date(Date.now() - 600_000) }));
  const t1 = await boot(paused);
  assert.equal(t1.snapshot().night.elapsedSec, 7200);
  assert.equal(t1.snapshot().remainingSec, 1800);

  const marathon = rowPool(nightRow({
    night_active: false, running: true, remaining_sec: 3000, updated_at: new Date(Date.now() - 600_000),
  }));
  const t2 = await boot(marathon);
  assert.equal(t2.snapshot().remainingSec, 3000, 'the plain countdown keeps its downtime-not-counted rule');
});

test('RESTART: a stored anchor in the future (a clock stepped back) counts nothing, never negative time', async () => {
  const t = await boot(rowPool(nightRow({ updated_at: new Date(Date.now() + 120_000) })));
  assert.equal(t.snapshot().night.elapsedSec, 7200);
  assert.equal(t.snapshot().remainingSec, 1800);
});

test('a row the old stream-api last saved (v195 applied, both new columns NULL) still counts the time down', async () => {
  const row = nightRow({ updated_at: new Date(Date.now() - 30_000), running_since: null, paused_by: null });
  const t = await boot(rowPool(row));
  assert.equal(t.snapshot().night.elapsedSec, 7230);
  assert.equal(t.pauseOwner(), null);
  t.control('pause');
  assert.equal(t.pauseOwner(), 'hand');
});

test('stop() saves the clock as the process stops, and nothing is written after it', async () => {
  const pool = rowPool(nightRow());
  const t = await boot(pool);
  t.__test.st.updatedAt -= 7_000; // 7 s since the last save
  await quiet(() => t.stop());
  const saved = { ...pool.row() };
  assert.equal(saved.night_elapsed_sec, 7207, 'the seconds since the last save were lost at the stop');
  assert.equal(saved.remaining_sec, 1793);
  assert.ok(Math.abs(new Date(saved.updated_at).getTime() - Date.now()) < 1000, 'the anchor saved is the stop itself');
  const updates = pool.counts.updates;
  t.__test.heartbeatTick();
  t.control('pause');
  await settle();
  assert.equal(pool.counts.updates, updates, 'a write after stop() would race the next process');
});

test('stop() before the row was ever read writes nothing (it would overwrite the night with the coded defaults)', async () => {
  const pool = rowPool(nightRow());
  const t = createTimer({ broadcast: () => {}, obs: null, pool });
  await quiet(() => t.stop());
  assert.equal(pool.counts.updates, 0);
});

test('the saved anchor carries the sub-second remainder, so restarts do not shave the ember by rounding', async () => {
  const pool = rowPool(nightRow());
  const t1 = await boot(pool);
  t1.__test.st.updatedAt -= 10_600; // 10.6 s since the anchor: the integer columns cannot hold the .6
  await quiet(() => t1.stop());
  const t2 = await boot(pool);
  const st = t2.__test.st;
  const elapsedNow = st.night.elapsedSec + (Date.now() - st.updatedAt) / 1000;
  assert.ok(Math.abs(elapsedNow - 7210.6) < 0.2, `the ember came back at ${elapsedNow}, not 7210.6`);
  assert.equal(frontier(t2.snapshot()), 9000);
});

test('the stream down ACROSS a restart: the watchdog gives back the whole outage, the time down included, once', async () => {
  // The stream dropped 100 s before the stop; the watchdog had not fired yet (mid-debounce).
  const pool = rowPool(nightRow());
  const t1 = await boot(pool);
  const lastLiveMs = Date.now() - 160_000;
  t1.__test.st.updatedAt = Date.now() - 60_000; // the stop happens 60 s ago …
  await quiet(() => t1.stop());
  // … and the process was down those 60 s (the stored anchor is 60 s old at the next boot).
  pool.row().updated_at = new Date(new Date(pool.row().updated_at).getTime() - 60_000);

  const t2 = await boot(pool);
  const booted = t2.snapshot();
  assert.equal(booted.night.elapsedSec, 7320, 'premise: 60 s before the stop plus 60 s down were counted');
  const nowFn = fakeClock();
  const w2 = createNightLiveness({
    timer: t2, debounceMs: 120_000, nowFn,
    getLive: async () => ({ live: false, lastLiveMs }),
  });
  await quiet(async () => { await w2.__test.tick(); nowFn.advance(120_000); await w2.__test.tick(); });
  const s = t2.snapshot();
  assert.equal(s.running, false);
  // Everything since the stream was last live (160 s, the 60 s down included) comes back.
  assert.equal(s.night.elapsedSec, 7160, 'the outage across the restart was not given back whole');
  assert.equal(frontier(s), 9000);
  assert.equal(t2.pauseOwner(), 'liveness');
});

test('the refund across a restart is bounded by what the clock ran: a hand play after a watchdog pause is not refunded again', async () => {
  // Paused by the watchdog, the owner pressed Play while the stream was still down, then a restart.
  const pool = rowPool(nightRow({ running: false, paused_by: 'liveness' }));
  const t1 = await boot(pool);
  t1.control('play');
  t1.__test.st.updatedAt -= 50_000;
  t1.__test.st.runningSinceMs -= 50_000; // it has run 50 s since the owner pressed Play
  await quiet(() => t1.stop());
  const t2 = await boot(pool);
  const nowFn = fakeClock();
  const w2 = createNightLiveness({
    timer: t2, debounceMs: 120_000, nowFn,
    // the source anchor never moved: the stream has been down since long before the first pause
    getLive: async () => ({ live: false, lastLiveMs: Date.now() - 3_600_000 }),
  });
  await quiet(async () => { await w2.__test.tick(); nowFn.advance(120_000); await w2.__test.tick(); });
  assert.equal(t2.snapshot().night.elapsedSec, 7200, 'only the 50 s run since Play may come back, and it did');
});

// ── Item 2: a long outage of the whole machine ────────────────────────────────
//
// Viewer snapshots reach the database only through stream-api's own POST /viewer-snapshot
// (stream-ingest has no database access, no queue and no retry), so while stream-api is down no
// proof is written: the newest proof at a load is always the last one stream-api itself took before
// it stopped. The rule: a gap of up to 10 minutes since that proof stands (a restart or a crash
// while live does not move the night's end); a longer gap is given back from the last proof (nobody
// could pay and nothing was shown for that time). 10 minutes is the window that makes a stream
// "live" at all (lifecycle.js HEARTBEAT_MS). Every test below models that: the proof is at or
// before the last save, never inside the time down.

const HOUR = 3_600_000;

/** A process that was down `downMs`, its last save `downMs` ago, its stretch running since `sinceAgoMs`. */
async function bootAfterDown(downMs, over = {}) {
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - downMs), ...over }));
  const t = await boot(pool);
  return { pool, t };
}

function watchdog(t, { live = () => true, lastLiveMs = () => null, proof, nowFn = fakeClock() } = {}) {
  const calls = { proof: 0 };
  const w = createNightLiveness({
    timer: t, debounceMs: 120_000, nowFn,
    getLive: async () => (live() ? { live: true, lastLiveMs: null } : { live: false, lastLiveMs: lastLiveMs() }),
    lastProofBefore: async (ms, sinceMs) => { calls.proof += 1; return typeof proof === 'function' ? proof(ms, sinceMs) : proof; },
  });
  return { w, calls, nowFn };
}

test('LONG OUTAGE: three hours down with no proof the stream was on the air are given back; the stream live again runs on', async () => {
  // The whole machine off for three hours (stream-ingest with it: no viewer snapshot since the stop).
  const { t } = await bootAfterDown(3 * HOUR, {
    running_since: new Date(Date.now() - 4 * HOUR), night_started_at: new Date(Date.now() - 6 * HOUR),
  });
  assert.equal(t.snapshot().night.elapsedSec, 7200 + 3 * 3600, 'premise: the load counts the time down');
  const proofMs = Date.now() - 3 * HOUR - 30_000; // the last snapshot, 30 s before the last save
  const { w } = watchdog(t, { proof: proofMs });
  await quiet(() => w.settleDowntime());
  const s = t.snapshot();
  // Given back: from the last proof of life to the boot (3 h 30 s); the 30 s before the save were
  // proven up to the snapshot only, so they come back too.
  assert.equal(s.night.elapsedSec, 7200 - 30, 'the hours with no proof of the stream were charged');
  assert.equal(frontier(s), 9000, 'paid time never moves');
  assert.equal(s.running, true, 'the night is not paused: the stream may be live now');
  // The stream is live: the watchdog leaves it running and gives back nothing more.
  await quiet(() => w.__test.tick());
  assert.equal(t.snapshot().running, true);
  assert.equal(t.snapshot().night.elapsedSec, 7170);
});

test('LONG OUTAGE: a deploy restart with the stream live is not touched (the proof is inside the window)', async () => {
  const { t } = await bootAfterDown(8_000);
  const { w } = watchdog(t, { proof: Date.now() - 40_000 }); // the poller's last snapshot, 40 s ago
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7208, 'the 8 s down were streamed: they count');
  assert.equal(t.downtime(), null, 'settled once');
});

const MIN = 60_000;

test('BOUNDARY: a live stream, stream-api down 9 minutes (its last snapshot 30 s before the stop): the time down stands', async () => {
  const { t } = await bootAfterDown(9 * MIN);
  const proofMs = Date.now() - 9 * MIN - 30_000; // 9 min 30 s since the last proof: inside the window
  const { w } = watchdog(t, { proof: proofMs });
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7200 + 9 * 60, 'the 9 minutes down were charged as streamed');
  assert.equal(t.downtime(), null, 'settled');
  assert.equal(frontier(t.snapshot()), 9000);
});

test('BOUNDARY: a gap of exactly 10 minutes since the last proof stands', async () => {
  const { t } = await bootAfterDown(10 * MIN);
  const { w } = watchdog(t, { proof: () => t.downtime().toMs - 10 * MIN });
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7200 + 10 * 60);
});

test('BOUNDARY: a gap of 10 minutes and 1 second since the last proof is given back from the proof', async () => {
  const { t } = await bootAfterDown(10 * MIN);
  const { w } = watchdog(t, { proof: () => t.downtime().toMs - 10 * MIN - 1000 });
  await quiet(() => w.settleDowntime());
  assert.equal(Math.round(t.snapshot().night.elapsedSec), 7200 - 1, 'a gap just past the window stood');
});

test('BOUNDARY: a live stream, stream-api down 11 minutes: everything since the last proof is given back, once', async () => {
  const { t } = await bootAfterDown(11 * MIN, { running_since: new Date(Date.now() - HOUR) });
  const proofMs = Date.now() - 11 * MIN - 30_000; // the last snapshot stream-api took, 30 s before its stop
  const { w, calls } = watchdog(t, { proof: proofMs, live: () => true });
  await quiet(() => w.settleDowntime());
  // Given back: from the proof to the load (11 min 30 s): the 11 minutes down and the 30 s before
  // the stop the proof did not reach.
  assert.equal(t.snapshot().night.elapsedSec, 7200 - 30, 'the gap past the window was not given back from the proof');
  assert.equal(t.snapshot().remainingSec, 1800 + 30);
  assert.equal(frontier(t.snapshot()), 9000, 'paid time never moves');
  assert.equal(t.snapshot().running, true, 'the night is not paused: the stream is live');
  // Once: a second settle, and the watchdog's ticks with the stream live, give nothing more.
  await quiet(() => w.settleDowntime());
  await quiet(() => w.__test.tick());
  await quiet(() => w.__test.tick());
  assert.equal(calls.proof, 1, 'the proof was read again after it was settled');
  assert.equal(Math.round(t.snapshot().night.elapsedSec), 7170, 'given back twice');
});

test('the proof is read for THIS night only: the reader is asked for proof at or after the night\'s start', async () => {
  const startedAt = new Date(Date.now() - 2 * HOUR);
  const { t } = await bootAfterDown(HOUR, { night_started_at: startedAt });
  const asked = [];
  const { w } = watchdog(t, { proof: (toMs, sinceMs) => { asked.push([toMs, sinceMs]); return null; } });
  await quiet(() => w.settleDowntime());
  assert.equal(asked.length, 1);
  assert.equal(asked[0][1], startedAt.getTime(), 'the reader was not bounded by the night\'s start');
  assert.ok(Math.abs(asked[0][0] - Date.now()) < 1000, 'the proof is read up to the load');
  // A proof the reader returns from before the start (a reader that ignores the bound) still does
  // not arm the check: a previous stream's snapshot is not this night's.
  const again = await bootAfterDown(HOUR, { night_started_at: startedAt });
  const w2 = watchdog(again.t, { proof: startedAt.getTime() - 30_000 });
  await quiet(() => w2.w.settleDowntime());
  assert.equal(again.t.snapshot().night.elapsedSec, 7200 + 3600, 'a snapshot from before the night armed the check');
});

test('LONG OUTAGE: a night never live (an off-air night) keeps counting the time down, as it does while stream-api runs', async () => {
  const startedAt = new Date(Date.now() - 2 * HOUR);
  const { t } = await bootAfterDown(HOUR, { night_started_at: startedAt });
  const { w } = watchdog(t, { proof: startedAt.getTime() - 3 * HOUR }); // yesterday's stream
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7200 + 3600, 'an unarmed night has nothing to give back');
  const none = await bootAfterDown(HOUR);
  const w2 = watchdog(none.t, { proof: null });
  await quiet(() => w2.w.settleDowntime());
  assert.equal(none.t.snapshot().night.elapsedSec, 7200 + 3600, 'no snapshot at all: nothing to give back');
});

test('LONG OUTAGE: given back once — the stream still down after the boot, the watchdog adds only the time since the boot', async () => {
  const { t } = await bootAfterDown(2 * HOUR, { running_since: new Date(Date.now() - 3 * HOUR) });
  const proofMs = Date.now() - 2 * HOUR; // last proof at the stop itself
  const { w, nowFn } = watchdog(t, { proof: proofMs, live: () => false, lastLiveMs: () => proofMs });
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7200);
  // 90 s after the boot the stream is still down; the debounce runs out; the watchdog pauses back to
  // the same last proof of life: only the 90 s since the boot may come back on top.
  t.__test.st.updatedAt -= 90_000;
  t.__test.st.runningSinceMs -= 90_000; // the 90 s, as the clock sees them
  await quiet(async () => { await w.__test.tick(); nowFn.advance(120_000); await w.__test.tick(); });
  const s = t.snapshot();
  assert.equal(s.running, false, 'premise: paused by the watchdog');
  assert.equal(s.night.elapsedSec, 7200, 'the downtime was given back a second time');
  assert.equal(frontier(s), 9000);
});

test('LONG OUTAGE: a drop the old process was still debouncing at its stop is given back whole', async () => {
  // The stream dropped 5 min before the stop (no snapshot since), the old watchdog had not fired; the
  // machine then stayed off an hour. Everything since the last proof comes back, the 5 min included.
  const { t } = await bootAfterDown(HOUR, { running_since: new Date(Date.now() - 4 * HOUR) });
  const { w } = watchdog(t, { proof: Date.now() - HOUR - 300_000 });
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7200 - 300);
  assert.equal(frontier(t.snapshot()), 9000);
});

test('LONG OUTAGE: the refund never reaches back past the stretch the clock ran (a Play pressed after a pause)', async () => {
  // The owner pressed Play 10 min before the stop with the stream down since long before.
  const { t } = await bootAfterDown(HOUR, {
    running_since: new Date(Date.now() - HOUR - 600_000), night_started_at: new Date(Date.now() - 6 * HOUR),
  });
  const { w } = watchdog(t, { proof: Date.now() - 5 * HOUR });
  await quiet(() => w.settleDowntime());
  assert.equal(t.snapshot().night.elapsedSec, 7200 - 600, 'only what the clock ran since Play comes back');
});

test('LONG OUTAGE: an unreadable proof gives nothing back and holds the watchdog until it can read it', async () => {
  const { t } = await bootAfterDown(HOUR);
  let fail = true;
  const pauses = [];
  const orig = t.pauseRetroactive;
  t.pauseRetroactive = (...a) => { pauses.push(a); return orig(...a); };
  const { w, nowFn } = watchdog(t, {
    live: () => false, lastLiveMs: () => Date.now() - 2 * HOUR,
    proof: () => { if (fail) throw new Error('db down'); return Date.now() - 2 * HOUR; },
  });
  await quiet(async () => { await w.__test.tick(); nowFn.advance(120_000); await w.__test.tick(); });
  assert.equal(pauses.length, 0, 'the watchdog refunded before the downtime was settled (it would be paid twice)');
  assert.ok(t.downtime(), 'still to settle');
  fail = false;
  await quiet(() => w.__test.tick());
  assert.equal(t.downtime(), null);
  assert.equal(t.snapshot().night.elapsedSec, 7200 - 3600, 'settled from the proof once it could be read');
});

test('LONG OUTAGE: nothing to settle for a paused night, the plain countdown, or a night ended before the settle', async () => {
  const paused = await bootAfterDown(HOUR, { running: false, paused_by: 'hand' });
  assert.equal(paused.t.downtime(), null);
  const marathon = await bootAfterDown(HOUR, { night_active: false, remaining_sec: 3000 });
  assert.equal(marathon.t.downtime(), null);
  const ended = await bootAfterDown(HOUR);
  ended.t.endNight();
  assert.equal(ended.t.downtime(), null, 'a night ended before the settle must not be refunded after');
  ended.t.startNight({ endLocal: '+4h' });
  assert.equal(ended.t.downtime(), null, 'the next night must not be refunded for the last one\'s downtime');
  const { w, calls } = watchdog(paused.t, { proof: 0 });
  await quiet(() => w.settleDowntime());
  assert.equal(calls.proof, 0, 'no proof is read when nothing was counted');
});

// ── Item 3: pressing End ───────────────────────────────────────────────────────

test('END on a hand-paused night: the plain countdown follows the scene showing, as it always does with no night', async () => {
  const orig = process.env.TIMER_PAUSE_SCENE;
  process.env.TIMER_PAUSE_SCENE = 'Be right back';
  try {
    for (const [scene, running] of [['Main', true], ['Be right back', false]]) {
      const obs = { getCurrentScene: async () => scene, onSceneChange: () => {} };
      const t = createTimer({ broadcast: () => {}, obs, pool: null });
      t.startNight({ endLocal: '+4h' });
      t.control('pause');
      t.endNight();
      await settle(); await settle();
      assert.equal(t.snapshot().running, running, `on "${scene}" the countdown should be ${running ? 'running' : 'paused'}`);
    }
    // No scene to follow (OBS not connected, no rig page): it is left as the night left it.
    const t = createTimer({ broadcast: () => {}, obs: { getCurrentScene: async () => null, onSceneChange: () => {} }, pool: null });
    t.startNight({ endLocal: '+4h' });
    t.control('pause');
    t.endNight();
    await settle(); await settle();
    assert.equal(t.snapshot().running, false, 'with no scene to follow, the pause stays');
  } finally {
    if (orig === undefined) delete process.env.TIMER_PAUSE_SCENE; else process.env.TIMER_PAUSE_SCENE = orig;
  }
});

// ── Round 2, item 2: a missing column cannot cost a night ─────────────────────────
//
// node-pg hands back the result's columns as `fields`, rows or none; the load's own SELECT * is the
// proof. The doubles above return no `fields` (nothing to prove from), so these build their own.

function fieldsPool(row, names) {
  const pool = rowPool(row);
  const query = pool.query;
  pool.query = async (sql, params) => {
    const r = await query(sql, params);
    return /^\s*SELECT/i.test(String(sql)) ? { ...r, rows: row ? r.rows : [], fields: names.map((name) => ({ name })) } : r;
  };
  return pool;
}

async function bootChecked(pool) {
  const exits = [];
  const errors = [];
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool, exit: (code) => exits.push(code) });
  const origErr = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try { await quiet(() => t.init()); } finally { console.error = origErr; }
  return { t, exits, errors, frames };
}

test('SCHEMA: a database without v195 stops stream-api at start-up, with one line naming the migration', async () => {
  const row = nightRow();
  const names = Object.keys(row).filter((c) => c !== 'paused_by' && c !== 'running_since');
  const pool = fieldsPool(row, names);
  const { t, exits, errors, frames } = await bootChecked(pool);
  assert.deepEqual(exits, [1], 'it did not exit non-zero');
  assert.equal(errors.length, 1, `one line, got: ${errors.join(' | ')}`);
  assert.match(errors[0], /paused_by/);
  assert.match(errors[0], /running_since/);
  assert.match(errors[0], /migrate-v195\.sql/);
  assert.equal(frames.length, 0, 'a frame left a process that is refusing to run');
  t.addMoney(10);
  t.control('pause');
  await quiet(() => t.stop());
  assert.equal(pool.counts.updates, 0, 'it saved against a schema it had just refused');
});

test('SCHEMA: a correct schema, a newer one (an extra column) and an empty table never trip the check', async () => {
  const row = nightRow();
  for (const [label, r, names] of [
    ['v195', row, Object.keys(row)],
    ['newer', row, [...Object.keys(row), 'a_column_from_later']],
    ['no row yet', null, Object.keys(row)],
  ]) {
    const pool = fieldsPool(r ? { ...r } : null, names);
    const { exits } = await bootChecked(pool);
    await settle();
    assert.deepEqual(exits, [], `${label}: a correct schema was refused`);
    assert.ok(pool.counts.updates >= 1, `${label}: the timer did not load and save`);
  }
});

test('SCHEMA: an unreadable table is not a missing column: the load retries, it never exits', async () => {
  let fail = 2;
  const row = nightRow();
  const pool = fieldsPool(row, Object.keys(row));
  const inner = pool.query;
  pool.query = async (sql, params) => {
    if (/^\s*SELECT/i.test(String(sql)) && fail-- > 0) throw new Error('connection refused');
    return inner(sql, params);
  };
  const exits = [];
  const t = createTimer({ broadcast: () => {}, obs: null, pool, exit: (c) => exits.push(c) });
  await quiet(() => t.init({ retryMs: 1 }));
  assert.deepEqual(exits, []);
  assert.equal(t.snapshot().night.active, true, 'the night was loaded once the table could be read');
});

test('a timer save that fails while running is loud: an error line and the money-failure alert', async () => {
  const alerts = [];
  const errors = [];
  // Loaded through a pool that answers, then the saves start failing.
  const good = rowPool(nightRow());
  const swap = { query: (...a) => good.query(...a) };
  const t2 = createTimer({ broadcast: () => {}, obs: null, pool: swap, notify: (...a) => alerts.push(a) });
  await quiet(() => t2.init());
  swap.query = async () => { throw new Error('connection terminated'); };
  const origErr = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    t2.addMoney(5);
    await settle(); await settle();
  } finally { console.error = origErr; }
  assert.ok(errors.some((l) => /\[timer\]/.test(l) && /save/.test(l)), `no error line: ${errors.join(' | ')}`);
  assert.ok(alerts.length >= 1, 'no alert');
  const [key, , , opts] = alerts[0];
  assert.match(key, /^timer\./);
  assert.equal(opts && opts.critical, true, 'a lost timer save is a money-path alarm');
  assert.equal(alerts[0].join(' ').includes('connection terminated'), true, 'the alert says why');
});

// ── Round 2, item 3: the stop save waits for saves in flight ──────────────────────

test('stop(): a heartbeat save started before a payment cannot land after the stop save', async () => {
  // Every UPDATE before the stop is held in flight (values taken when it was sent, landed when
  // released); the stop's own lands at once. Since task 117 one save is in flight at a time: the
  // payment's is asked for behind the heartbeat's (before, both were in flight and this test landed
  // them in reverse). The heartbeat's save, from before the payment, is released only AFTER stop()
  // was called: the stop save must still be the last write, and carry the payment.
  const pool = rowPool(nightRow());
  const t = await boot(pool);
  t.settleDowntime(null); // the few ms the boot counted: settled, so the heartbeat is not held
  await settle();
  const real = pool.query;
  const held = [];
  let holding = true;
  let stopWrites = 0;
  pool.query = (sql, params) => {
    if (/UPDATE stream\.timer_state/.test(String(sql))) {
      if (holding) return new Promise((resolve) => held.push(() => resolve(real(sql, [...params]))));
      stopWrites += 1;
    }
    return real(sql, params);
  };
  t.__test.st.updatedAt -= 5_000;
  t.__test.heartbeatTick();          // the heartbeat's save, in flight
  t.addMoney(20);                    // a payment: its save asked for behind it
  assert.equal(held.length, 1, 'premise: the heartbeat\'s save in flight, the payment\'s waiting behind it');
  holding = false; // the stop's own save is not held
  const stopping = quiet(() => t.stop());
  await settle();
  assert.equal(stopWrites, 0, 'the stop save left while the heartbeat\'s was still in flight');
  // The heartbeat's save (from before the payment) commits only now, after the stop was called.
  held[0]();
  await stopping;
  assert.equal(stopWrites, 1, 'one write after the heartbeat\'s: the stop save (the payment\'s queued one is not written)');
  await settle();
  const s = t.snapshot();
  assert.equal(Number(pool.row().remaining_sec), Math.round(s.remainingSec),
    'the row holds a save from before the payment: the payment\'s seconds were lost at the stop');
  assert.equal(Number(pool.row().night_elapsed_sec), Math.floor(s.night.elapsedSec));
});

// ── Round 2, item 4a: nothing leaves before the start-up check ────────────────────

test('HOLD: no frame and no timer.low leaves the process before the start-up check has settled the time down', async () => {
  // Down an hour, no proof: the clock as loaded reads 300 s (inside the low window); settled, the
  // hour comes back and it is not low at all.
  const pool = rowPool(nightRow({ remaining_sec: 3900, updated_at: new Date(Date.now() - HOUR) }));
  const frames = [];
  const edges = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool, outputs: { emit: (e, d) => edges.push([e, d]) } });
  await quiet(() => t.init());
  assert.ok(t.downtime(), 'premise: there is downtime to settle');
  t.__test.heartbeatTick();
  t.__test.edgeTick();
  assert.equal(frames.length, 0, 'a frame left before the check');
  assert.equal(edges.length, 0, 'a webhook edge left before the check');
  assert.equal(t.connectFrame(), null, 'a connecting overlay was handed the unsettled clock');
  const { w } = watchdog(t, { proof: Date.now() - HOUR - 10_000 });
  await quiet(() => w.settleDowntime());
  assert.equal(frames.length >= 1, true, 'the settled clock was never sent');
  const first = frames[0];
  assert.ok(first.remainingSec > 3900, `the first frame out is the settled clock, not ${first.remainingSec}`);
  t.__test.edgeTick();
  assert.deepEqual(edges, [], 'timer.low fired for a clock that was never low');
  assert.ok(t.connectFrame(), 'released');
});

test('HOLD: a proof that cannot be read releases the clock as loaded after one bounded wait', async () => {
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - HOUR) }));
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool });
  await quiet(() => t.init({ outputHoldMs: 40 }));
  const { w } = watchdog(t, { proof: () => { throw new Error('db down'); } });
  await quiet(() => w.settleDowntime());
  assert.equal(frames.length, 0, 'premise: held');
  await quiet(() => new Promise((r) => setTimeout(r, 80)));
  assert.equal(frames.length, 1, 'the bound did not release the clock');
  assert.equal(frames[0].night.elapsedSec, 7200 + 3600, 'released as loaded');
  assert.ok(t.downtime(), 'still to settle: the watchdog keeps trying on its polls');
  assert.ok(t.connectFrame());
});

test('HOLD: the heartbeat\'s save waits only as long as the hold: with nothing settling it, saves come back after the bound', async () => {
  // The load's own save lands at once (emit), a payment's save is never held; only the heartbeat
  // skips while the clock is held. With no check settling the time (nothing wired, or the proof
  // unreadable) the bound ends the hold, and the next heartbeat saves.
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - HOUR) }));
  const t = createTimer({ broadcast: () => {}, obs: null, pool });
  await quiet(() => t.init({ outputHoldMs: 40 }));
  await settle();
  const atLoad = pool.counts.updates;
  assert.equal(atLoad, 1, 'premise: the load saved once');
  t.__test.st.updatedAt -= 5_000;
  t.__test.heartbeatTick();
  await settle();
  assert.equal(pool.counts.updates, atLoad, 'a heartbeat saved while the clock is held');
  t.addMoney(5);
  await settle();
  assert.equal(pool.counts.updates, atLoad + 1, 'a payment\'s save was held');
  await quiet(() => new Promise((r) => setTimeout(r, 80)));
  t.__test.st.updatedAt -= 5_000;
  t.__test.heartbeatTick();
  await settle();
  assert.equal(pool.counts.updates, atLoad + 2, 'past the bound the heartbeat did not save again');
  assert.ok(t.downtime(), 'premise: nothing settled it');
});

test('HOLD: nothing is held when nothing was counted while down (a paused night, a fresh start)', async () => {
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool: rowPool(nightRow({ running: false, paused_by: 'hand' })) });
  await quiet(() => t.init());
  assert.equal(frames.length, 1);
  assert.ok(t.connectFrame());
});

test('HOLD: a gap inside the window (nothing given back) releases the clock as loaded at once', async () => {
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - 20_000) }));
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool });
  await quiet(() => t.init());
  assert.equal(frames.length, 0, 'premise: held');
  const { w } = watchdog(t, { proof: Date.now() - 50_000 });
  await quiet(() => w.settleDowntime());
  assert.equal(frames.length, 1, 'the settled clock was not sent when the check gave nothing back');
  assert.equal(frames[0].night.elapsedSec, 7220);
});

// ── Task 113: two edges of the restart work (re-review of task 110b) ──────────────────────────

test('HOLD: a payment that lands during the hold keeps its "+N" pop-up: its frame waits for the release (the bound)', async (tt) => {
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - HOUR) }));
  // The test's own clock and timers (task 113b): the hold ends when the test moves time past it, never
  // because the lines below ran slower than the bound on a loaded machine.
  tt.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool });
  await quiet(() => t.init({ outputHoldMs: 40 }));
  assert.equal(frames.length, 0, 'premise: held');
  const paid = t.addMoney(5);
  assert.ok(paid > 0, 'premise: the payment bought seconds');
  await settle();
  tt.mock.timers.tick(39);
  assert.equal(frames.length, 0, 'nothing goes out while the clock is held');
  quiet(() => tt.mock.timers.tick(1));
  assert.equal(frames.length, 1, 'the release sends one frame');
  assert.equal(frames[0].deltaSec, paid, 'the payment\'s seconds ride the released frame');
  t.__test.st.updatedAt -= 5_000;
  t.__test.heartbeatTick();
  assert.ok(frames.slice(1).every((f) => !f.deltaSec), 'the pop-up is shown once, never again');
});

test('HOLD: the "+N" of payments during the hold rides the frame the settled check sends', async () => {
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - 20_000) }));
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool });
  await quiet(() => t.init());
  const first = t.addMoney(5);
  const second = t.addMoney(5);
  assert.ok(first > 0 && second > 0, 'premise: each payment bought seconds');
  await settle();
  assert.equal(frames.length, 0, 'premise: held');
  const { w } = watchdog(t, { proof: Date.now() - 50_000 });
  await quiet(() => w.settleDowntime());
  assert.equal(frames.length, 1);
  assert.equal(frames[0].deltaSec, first + second, 'both payments\' seconds in the one pop-up');
});

test('SAVE: a save that changes no row (an emptied stream.timer_state) is as loud as a failed one', async () => {
  const row = nightRow();
  const alerts = [];
  const pool = {
    query: async (sql) => (/UPDATE stream\.timer_state/.test(String(sql)) ? { rows: [], rowCount: 0 } : { rows: [row], rowCount: 1 }),
  };
  const t = createTimer({ broadcast: () => {}, obs: null, pool, notify: (...a) => alerts.push(a) });
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    await quiet(() => t.init());
    await settle(); await settle();
  } finally { console.error = orig; }
  assert.ok(errors.some((e) => /\[timer\] save FAILED/.test(e) && /no row/.test(e)), `an error line: ${errors.join(' | ')}`);
  assert.equal(alerts.length >= 1, true, 'the critical alert');
  assert.equal(alerts[0][0], 'timer.save-failed');
});

test('LOAD: start-up puts the timer row back when it is missing, and the first save lands in it', async () => {
  let row = null;
  const sqls = [];
  const pool = {
    query: async (sql) => {
      const text = String(sql);
      sqls.push(text.replace(/\s+/g, ' ').trim());
      if (/^INSERT INTO stream\.timer_state/.test(text.trim())) { row = row || { ...nightRow({ night_active: false, running: false }) }; return { rows: [], rowCount: 1 }; }
      if (/UPDATE stream\.timer_state/.test(text)) return { rows: [], rowCount: row ? 1 : 0 };
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    },
  };
  const alerts = [];
  const t = createTimer({ broadcast: () => {}, obs: null, pool, notify: (...a) => alerts.push(a) });
  await quiet(() => t.init());
  await settle(); await settle();
  assert.ok(sqls.some((s) => s === 'INSERT INTO stream.timer_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING'), `the row is put back: ${sqls.join(' | ')}`);
  assert.ok(sqls.findIndex((s) => s.startsWith('INSERT')) < sqls.findIndex((s) => s.startsWith('UPDATE')), 'before the first save');
  assert.equal(alerts.length, 0, 'and the save lands: no alert');
});
