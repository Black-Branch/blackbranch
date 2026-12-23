// A night's clock across a stream-api restart (task 110, fix round).
//
// The owner's rule: "if I say I want the stream to end at 2am then the dot on the bar reaches the
// end and the timer hits 0 (if completely paid) at 2am". A pause he presses by hand is his; the
// pause while the stream is off the air stays (payers' minutes are not spent while nobody can
// watch). Everything else follows the clock — a restart included.
//
// Each test restarts the way production does: a NEW timer (and a new watchdog) built over the SAME
// stored row. The row double below writes every saved column back into the row (the column list is
// read from the save's own SET clause), so what a second process loads is exactly what the first
// one saved.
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

// ── Item 2: a restart moves nothing (the row is true at all times, timer.js header) ──────────

/** An event: the row is written from the clock now (time passing alone writes nothing). */
async function event(t) { t.setConfig({}); await t.__test.saved(); }

/** The wall-clock instant the clock reads zero: a night's end, or the marathon's zero. */
const endsAt = (s) => Date.now() + (s.night.active ? s.night.durationSec - s.night.elapsedSec : s.remainingSec) * 1000;

for (const [kind, over] of [
  ['night', {}],
  ['marathon', { night_active: false, remaining_sec: 3000 }],
]) {
  test(`RESTART ×2: a running ${kind} restarted after N seconds reads N seconds further on and ends at the same clock time`, async (tt) => {
    tt.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const pool = rowPool(nightRow({ updated_at: new Date(), ...over }));
    const t1 = await boot(pool);
    const s1 = t1.snapshot();
    const end = endsAt(s1);
    let t = t1;
    for (const [pass, downSec] of [[1, 40], [2, 25]]) {
      await quiet(() => t.stop());
      tt.mock.timers.tick(downSec * 1000); // stream-api is down
      t = await boot(pool);
      const s = t.snapshot();
      const moved = s1.remainingSec - s.remainingSec;
      assert.equal(moved, pass === 1 ? 40 : 65, `pass ${pass}: the time down was not counted`);
      if (kind === 'night') {
        assert.equal(s.night.elapsedSec, s1.night.elapsedSec + moved);
        assert.equal(frontier(s), frontier(s1), `pass ${pass}: paid time moved`);
      }
      assert.equal(endsAt(s), end, `pass ${pass}: the end moved`);
    }
  });
}

test('RESTART: a COLD night keeps accruing its deficit across the downtime — never clamped, never forgiven', async () => {
  const pool = rowPool(nightRow({ remaining_sec: -120, night_elapsed_sec: 9120, updated_at: new Date(Date.now() - 60_000) }));
  for (const [pass, want] of [[1, -180], [2, -240]]) {
    const t = await boot(pool);
    const s = t.snapshot();
    assert.equal(s.remainingSec, want, `pass ${pass}: the deficit across the downtime`);
    assert.equal(s.night.deficitSec, -want);
    assert.equal(frontier(s), 9000, `pass ${pass}: the frontier moved`);
    await t.__test.saved();
    pool.row().updated_at = new Date(new Date(pool.row().updated_at).getTime() - 60_000);
  }
});

test('RESTART: a paused clock, night or marathon, restarted reads the same', async () => {
  for (const over of [{}, { night_active: false, remaining_sec: 3000 }]) {
    const pool = rowPool(nightRow({ running: false, paused_by: 'hand', updated_at: new Date(Date.now() - 600_000), ...over }));
    for (const pass of [1, 2]) {
      const t = await boot(pool);
      assert.equal(t.snapshot().remainingSec, over.remaining_sec ?? 1800, `pass ${pass}`);
      assert.equal(t.snapshot().night.elapsedSec, 7200, `pass ${pass}`);
      assert.equal(t.snapshot().running, false);
      await quiet(() => t.stop());
    }
  }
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
  await event(t1);
  const t2 = await boot(pool);
  const st = t2.__test.st;
  const elapsedNow = st.night.elapsedSec + (Date.now() - st.updatedAt) / 1000;
  assert.ok(Math.abs(elapsedNow - 7210.6) < 0.2, `the ember came back at ${elapsedNow}, not 7210.6`);
  assert.equal(frontier(t2.snapshot()), 9000);
});

// ── After a restart the watchdog's ordinary path does the work (night-liveness.js) ─────────────

const HOUR = 3_600_000;
const MIN = 60_000;

/** A process that was down `downMs`, its last save `downMs` ago. */
async function bootAfterDown(downMs, over = {}) {
  const pool = rowPool(nightRow({ updated_at: new Date(Date.now() - downMs), ...over }));
  const t = await boot(pool);
  return { pool, t };
}

function watchdog(t, { live = () => true, lastLiveMs = () => null, nowFn = fakeClock() } = {}) {
  const w = createNightLiveness({
    timer: t, debounceMs: 120_000, nowFn,
    getLive: async () => (live() ? { live: true, lastLiveMs: null } : { live: false, lastLiveMs: lastLiveMs() }),
  });
  return { w, nowFn };
}

test('OFF THE AIR after a restart: the watchdog pauses after its debounce and gives back from the last proof of life, once', async () => {
  // Down an hour; the stream's last snapshot 30 s before the last save; the stream still dark.
  const { t } = await bootAfterDown(HOUR, {
    running_since: new Date(Date.now() - 2 * HOUR), night_started_at: new Date(Date.now() - 3 * HOUR),
  });
  assert.equal(t.snapshot().night.elapsedSec, 7200 + 3600, 'premise: the load counts the time down');
  const proofMs = Date.now() - HOUR - 30_000;
  const pauses = [];
  const orig = t.pauseRetroactive;
  t.pauseRetroactive = (...a) => { pauses.push(a); return orig(...a); };
  const { w, nowFn } = watchdog(t, { live: () => false, lastLiveMs: () => proofMs });
  await quiet(() => w.__test.tick());
  assert.equal(t.snapshot().running, true, 'not before the debounce: the overlay shows the clock as loaded');
  nowFn.advance(120_000);
  await quiet(() => w.__test.tick());
  const s = t.snapshot();
  assert.equal(s.running, false, 'paused by the watchdog');
  assert.equal(t.pauseOwner(), 'liveness');
  assert.equal(s.night.elapsedSec, 7200 - 30, 'everything since the last proof came back');
  assert.equal(frontier(s), 9000, 'paid time never moves');
  for (let i = 0; i < 3; i++) { nowFn.advance(120_000); await quiet(() => w.__test.tick()); }
  assert.equal(pauses.length, 1, 'given back once');
  assert.equal(t.snapshot().night.elapsedSec, 7170);
});

test('ON THE AIR again at the restart: the time stream-api was down counts as streamed, however long', async () => {
  const { t } = await bootAfterDown(11 * MIN, { running_since: new Date(Date.now() - HOUR) });
  const { w, nowFn } = watchdog(t, { live: () => true });
  for (let i = 0; i < 4; i++) { await quiet(() => w.__test.tick()); nowFn.advance(120_000); }
  assert.equal(t.snapshot().running, true);
  assert.equal(t.snapshot().night.elapsedSec, 7200 + 11 * 60, 'the 11 minutes down were given back');
  assert.equal(frontier(t.snapshot()), 9000);
});

test('the stream down ACROSS a restart: the watchdog gives back the whole outage, the time down included, once', async () => {
  // The stream dropped 100 s before the last save; the watchdog had not fired yet (mid-debounce).
  const pool = rowPool(nightRow());
  const t1 = await boot(pool);
  const lastLiveMs = Date.now() - 160_000;
  t1.__test.st.updatedAt = Date.now() - 60_000; // the last event, 60 s ago …
  await event(t1);
  // … and the process was down those 60 s (the stored anchor is 60 s old at the next boot).
  pool.row().updated_at = new Date(new Date(pool.row().updated_at).getTime() - 60_000);

  const t2 = await boot(pool);
  assert.equal(t2.snapshot().night.elapsedSec, 7320, 'premise: 60 s before the save plus 60 s down were counted');
  const { w, nowFn } = watchdog(t2, { live: () => false, lastLiveMs: () => lastLiveMs });
  await quiet(async () => { await w.__test.tick(); nowFn.advance(120_000); await w.__test.tick(); });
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
  await event(t1);
  const t2 = await boot(pool);
  // the source anchor never moved: the stream has been down since long before the first pause
  const { w, nowFn } = watchdog(t2, { live: () => false, lastLiveMs: () => Date.now() - 3_600_000 });
  await quiet(async () => { await w.__test.tick(); nowFn.advance(120_000); await w.__test.tick(); });
  assert.equal(t2.snapshot().night.elapsedSec, 7200, 'only the 50 s run since Play may come back, and it did');
});

test('two payments right after a restart each show their own "+N" pop-up', async () => {
  const frames = [];
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool: rowPool(nightRow({ updated_at: new Date(Date.now() - HOUR) })) });
  await quiet(() => t.init());
  const first = t.addMoney(5);
  const second = t.addMoney(5);
  assert.ok(first > 0 && second > 0, 'premise: each payment bought seconds');
  assert.deepEqual(frames.map((f) => f.deltaSec), [0, first, second]);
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

// ── stop(): the save in flight lands, and one more write only if memory is ahead ────────────

test('stop() waits for the save in flight and writes once more only when memory is ahead of the row', async () => {
  const pool = rowPool(nightRow());
  const t = await boot(pool);
  await t.__test.saved();
  const real = pool.query;
  const held = [];
  let fail = false;
  pool.query = (sql, params) => {
    if (/UPDATE stream\.timer_state/.test(String(sql))) {
      if (fail) return Promise.reject(new Error('connection reset'));
      return new Promise((resolve) => held.push(() => resolve(real(sql, [...params]))));
    }
    return real(sql, params);
  };
  t.addMoney(20); // its save, in flight
  const before = pool.counts.updates;
  let stopped = false;
  const stopping = quiet(() => t.stop()).then(() => { stopped = true; });
  await settle();
  assert.equal(stopped, false, 'stop() did not wait for the save in flight');
  held.shift()();
  await stopping;
  assert.equal(pool.counts.updates, before + 1, 'the row was already true: stop() wrote again');
  assert.equal(Number(pool.row().remaining_sec), Math.round(t.snapshot().remainingSec), 'the payment\'s seconds are in the row');

  // A failed save leaves memory ahead: stop() writes it.
  fail = true;
  const origErr = console.error; console.error = () => {};
  try { t.addMoney(5); await t.__test.saved(); } finally { console.error = origErr; }
  fail = false;
  pool.query = real;
  await quiet(() => t.stop());
  assert.equal(pool.counts.updates, before + 2, 'the stop did not write the state the failed save lost');
  assert.equal(Number(pool.row().remaining_sec), Math.round(t.snapshot().remainingSec));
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
