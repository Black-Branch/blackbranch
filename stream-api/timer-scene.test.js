// The night follows the CLOCK, not the scene (owner, 2026-11-24): no auto pause on the pre-show scene,
// "since we want it to align with the set time for ending stream, that way if I say I want the stream
// to end at 2am then the dot on the bar reaches the end and the timer hits 0 (if completely paid) at
// 2am."
//
// So while a night is active the pause scene (timer.pauseScene, env TIMER_PAUSE_SCENE) neither pauses
// nor plays the clock; a night starts running; a pause pressed by hand stays until play is pressed.
// The marathon timer (no night) keeps the scene pause exactly as before.
//
// The money half: removing the pause loses nobody's paid time and doubles none. The minutes the night
// sat on the pause scene burn the free seed first (the frontier never moves without money), and a
// donation after them buys exactly what night-math says from that frontier.
//
// Time is the node:test mock clock (Date + timers), so "2:00:00 by the wall clock" is a real instant.
//
// Run: node --test timer-scene.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimer } = require('./timer');
const { convertCents } = require('./night-math');

const PAUSE = 'Be right back';
process.env.TIMER_PAUSE_SCENE = PAUSE;

const TZ = 'America/New_York';
// 2026-11-24 22:00:00 in New York (EST, UTC-5): "end at 2am" is four hours away.
const TEN_PM = Date.UTC(2026, 10, 25, 3, 0, 0);
const TWO_AM = Date.UTC(2026, 10, 25, 7, 0, 0);

/** An OBS stand-in: the scene callbacks and the current scene, nothing else. */
function fakeObs(scene = 'Main') {
  const cbs = new Set();
  let current = scene;
  return {
    onSceneChange(cb) { cbs.add(cb); return () => cbs.delete(cb); },
    getCurrentScene: async () => current,
    show(name) { current = name; for (const cb of cbs) cb(name); },
  };
}

/** A `stream.timer_state` double: SELECT hands back the row, UPDATE writes its SET columns back. */
function fakePool(row = {}) {
  const r = {
    running: false, remaining_sec: 10800, cap_enabled: true, cap_sec: 28800,
    usd_per_hour: 40, fill_usd: 200, base_sec: 10800,
    lock_at_zero: false, low_pulse_enabled: true, low_threshold_sec: 300,
    low_ramp_rate: 1.6, low_glow_max: 0.55,
    night_active: false, night_duration_sec: 0, night_elapsed_sec: 0,
    night_seed_sec: 7200, night_price_cents: 0, night_blocks: null,
    night_overflow_cents: 0, night_started_at: null, ...row,
  };
  return {
    row: () => r,
    query: async (sql, params) => {
      const text = String(sql);
      if (/UPDATE stream\.timer_state/.test(text)) {
        for (const [, col, idx] of text.matchAll(/(\w+)\s*=\s*\$(\d+)/g)) r[col] = params[Number(idx) - 1];
        return { rows: [] };
      }
      return { rows: [{ ...r }] };
    },
  };
}

async function quiet(fn) {
  const orig = { log: console.log, warn: console.warn };
  console.log = () => {}; console.warn = () => {};
  try { return await fn(); } finally { Object.assign(console, orig); }
}

function clock(t, now = TEN_PM) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now });
  return { tick: (ms) => t.mock.timers.tick(ms) };
}

/** A timer wired to a fake OBS the way index.js wires the real one, with the boot sync settled. */
async function wired(obs, pool = null) {
  const timer = createTimer({ broadcast: () => {}, obs, pool });
  if (pool) await quiet(() => timer.init());
  timer.wireScenePause();
  return timer;
}
async function settleBootSync(c) {
  c.tick(2000);                 // wireScenePause's first sync runs 2 s after boot
  await new Promise((r) => setImmediate(r));
}

test('🔴 "end at 2am": the dot reaches the end and the clock reads 0 at 2:00:00, whatever scenes were shown', async (t) => {
  const c = clock(t);
  const obs = fakeObs(PAUSE);          // the show opens on the pause scene
  const timer = await wired(obs);
  await settleBootSync(c);

  timer.startNight({ endLocal: '2am', tz: TZ, priceCents: 10000 });
  assert.equal(timer.snapshot().night.durationSec, 4 * 3600 - 2, 'premise: four hours to 2am (less the boot sync)');
  assert.equal(timer.snapshot().running, true, 'a night starts running: the scene no longer starts it');
  assert.equal(timer.addMoney(100), timer.snapshot().night.durationSec - 7200, 'premise: $100 buys the whole sellable night');

  c.tick(20 * 60_000); obs.show('Main');           // twenty minutes of the pause scene
  c.tick(2 * 3600_000); obs.show(PAUSE);           // a break
  c.tick(10 * 60_000); obs.show('Main');
  c.tick(TWO_AM - Date.now());                      // to 2:00:00 on the wall clock

  assert.equal(Date.now(), TWO_AM, 'premise: the mock wall clock reads 2:00:00');
  const s = timer.snapshot();
  assert.equal(s.night.elapsedSec, s.night.durationSec, 'the dot is at the end of the bar at 2am');
  assert.equal(s.night.gapSec, 0, 'a fully paid night reads 0 at 2am');
  assert.equal(s.running, true);
});

test('a night ignores the pause scene in both directions; the marathon still follows it', async (t) => {
  const c = clock(t);
  const obs = fakeObs('Main');
  const timer = await wired(obs);
  await settleBootSync(c);

  // Marathon: unchanged behavior.
  assert.equal(timer.snapshot().running, true, 'marathon: a non-pause scene plays');
  obs.show(PAUSE);
  assert.equal(timer.snapshot().running, false, 'marathon: the pause scene still pauses');
  obs.show('Main');
  assert.equal(timer.snapshot().running, true);

  timer.startNight({ endLocal: '+4h' });
  obs.show(PAUSE);
  assert.equal(timer.snapshot().running, true, 'night: the pause scene does not pause it');

  // A pause pressed by hand stays: a scene change does not resume it.
  timer.control('pause');
  obs.show('Main');
  assert.equal(timer.snapshot().running, false, 'night: a hand pause is not undone by a scene change');
  obs.show(PAUSE);
  timer.control('play');
  assert.equal(timer.snapshot().running, true, 'night: play by hand works on any scene');
});

test('a night starts running even when the marathon was paused (by the scene or by hand)', async (t) => {
  const c = clock(t);
  const obs = fakeObs(PAUSE);
  const timer = await wired(obs);
  await settleBootSync(c);
  assert.equal(timer.snapshot().running, false, 'premise: the marathon sits paused on the pause scene');

  timer.startNight({ endLocal: '+2h' });
  assert.equal(timer.snapshot().running, true);
  c.tick(60_000);
  assert.equal(timer.snapshot().night.elapsedSec, 60, 'the ember walks from the start');
});

test('ending the night hands the clock back to the marathon, which follows the current scene again', async (t) => {
  const c = clock(t);
  const obs = fakeObs('Main');
  const timer = await wired(obs);
  await settleBootSync(c);

  timer.startNight({ endLocal: '+4h' });
  obs.show(PAUSE);
  assert.equal(timer.snapshot().running, true, 'premise: the night ran on through the pause scene');
  timer.endNight();
  await new Promise((r) => setImmediate(r));
  assert.equal(timer.snapshot().running, false, 'the marathon is back on the scene: paused on the pause scene');
  obs.show('Main');
  assert.equal(timer.snapshot().running, true);
});

// ── money: nobody's paid time lost or doubled ──────────────────────────────

/** Two identical nights: one shown the pause scene for `pausedMs`, one never. */
async function twins(t, { endLocal, seedSec, priceCents, pausedMs }) {
  const c = clock(t);
  const obsA = fakeObs(PAUSE);
  const obsB = fakeObs('Main');
  const a = await wired(obsA);
  const b = await wired(obsB);
  await settleBootSync(c);
  a.startNight({ endLocal, seedSec, priceCents });
  b.startNight({ endLocal, seedSec, priceCents });
  c.tick(pausedMs);
  obsA.show('Main');
  return { a, b, c };
}

test('twenty minutes on the pause scene burn the seed first; the frontier and the next receipt are untouched', async (t) => {
  const { a, b } = await twins(t, { endLocal: '+6h', seedSec: 7200, priceCents: 24000, pausedMs: 20 * 60_000 });
  const sa = a.snapshot().night;
  assert.equal(sa.elapsedSec, 1200, 'the twenty minutes were streamed: the ember walked them');
  assert.equal(sa.gapSec, 7200 - 1200, 'and they came out of the free seed');
  assert.equal(sa.frontierSec, 7200, 'no paid or free time lost: the frontier did not move');
  assert.deepEqual(sa, b.snapshot().night, 'identical to a night never shown the pause scene');

  // The next donation buys exactly what the model says from that frontier — once.
  const n = a.__test.st.night;
  const want = Math.round(convertCents(2500, 7200, n.blocks, n.durationSec).seconds);
  assert.equal(a.addMoney(25), want, 'the receipt is the curve from the frontier');
  assert.equal(b.addMoney(25), want);
  assert.equal(a.snapshot().night.frontierSec, 7200 + want, 'paid seconds land once on the frontier');
  assert.equal(a.snapshot().night.gapSec, 6000 + want);
});

test('a short seed under the pause scene: the deficit accrues, is paid first, and overflow is what is left', async (t) => {
  // Ten free minutes, twenty on the pause scene: ten unpaid.
  const { a, b } = await twins(t, { endLocal: '+2h', seedSec: 600, priceCents: 1000, pausedMs: 20 * 60_000 });
  const sa = a.snapshot().night;
  assert.equal(sa.gapSec, -600, 'ten unpaid minutes on the clock');
  assert.equal(sa.deficitSec, 600);
  assert.equal(sa.frontierSec, 600, 'the frontier is still the seed: nothing was refunded or invented');
  assert.deepEqual(sa, b.snapshot().night);

  const n = a.__test.st.night;
  const r = convertCents(500, 600, n.blocks, n.durationSec);
  assert.equal(a.addMoney(5), Math.round(r.seconds), 'gross receipt');
  assert.equal(a.snapshot().night.gapSec, Math.round(r.seconds) - 600, 'the deficit is paid first, on the clock');
  assert.equal(n.overflowCents, 0);

  // Everything past the ceiling banks: what the model says, and to the cent what the night did not cost.
  const rest = convertCents(2000, a.__test.conversionFrontier(), n.blocks, n.durationSec);
  a.addMoney(20);
  assert.equal(a.snapshot().night.funded, true);
  assert.equal(n.overflowCents, rest.overflowCents, 'overflow is the model\'s, unchanged by the scene');
  assert.equal(Math.round(n.overflowCents), 2000 - (1000 - 500), 'overflow = money beyond the night price');
});

test('restart twice mid-night while OBS sits on the pause scene: the night keeps running, the deficit is never clamped', async (t) => {
  const c = clock(t);
  const pool = fakePool();
  const first = await wired(fakeObs(PAUSE), pool);
  await settleBootSync(c);
  first.startNight({ endLocal: '+2h', seedSec: 60, priceCents: 1000 });
  c.tick(5 * 60_000);
  first.__test.heartbeatTick();
  await first.__test.saved(); // saves leave one at a time (task 117): the tick's lands after the start's
  assert.equal(pool.row().remaining_sec, -240, 'premise: four unpaid minutes persisted');

  let gap = -240;
  for (const pass of [1, 2]) {
    const timer = await wired(fakeObs(PAUSE), pool);
    await settleBootSync(c); // the boot sync reads the pause scene
    gap -= 2;
    let s = timer.snapshot();
    assert.equal(s.running, true, `pass ${pass}: the boot scene sync must not pause a night`);
    assert.equal(s.night.gapSec, gap, `pass ${pass}: the negative gap came back intact`);
    c.tick(60_000);
    timer.__test.heartbeatTick();
    await timer.__test.saved();
    gap -= 60;
    s = timer.snapshot();
    assert.equal(s.night.gapSec, gap, `pass ${pass}: the clock runs on`);
    assert.equal(pool.row().remaining_sec, gap, `pass ${pass}: never clamp a negative remaining`);
    assert.equal(s.night.frontierSec, 60, `pass ${pass}: the frontier holds`);
  }
});

test('vacuity anchor: this file ran to its end', () => {
  assert.ok(true);
});
