// The night clock reads the time ONCE per calculation (task 113b, round 2).
//
// The defect: one calculation read Date.now() several times (liveElapsed() and liveGap() each read
// it, inside frontierSec(), reanchor(), snapshot() and the save; the ceiling and floor of a clamp
// were read after the anchor the remaining seconds count from). A tick between two reads moved the
// funded frontier by that tick with nothing paid for it: the whole night's price left the frontier
// a few ms short, and the next payment spent a fraction of a cent buying those ms back.
//
// Two kinds of test here:
//   • FROZEN: a long made-up night (payments, a mod's adjust, pauses, an outage given back, a
//     restart from the saved row across a hand pause, a redelivered payment, an encore, a reprice, the night's end and
//     the marathon after it) on a clock that stands still inside each step. Every number the clock
//     holds, every frame and every saved row is compared, to the last digit, with what the code
//     before this change produced (timer-clock.recorded.json, recorded from 8921c63a with
//     RECORD=1). The fix must change nothing when the clock does not tick.
//   • JUMPING: a clock that moves a whole second on EVERY read. One reading per calculation gives
//     results that are exact anyway; a second reading anywhere moves something by a second, which
//     the rounded frame and the saved row can see.
//
// Run: node --test timer-clock.test.js      (RECORD=1 rewrites the recording: only on the old code)
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTimer } = require('./timer');

const RECORDING = path.join(__dirname, 'timer-clock.recorded.json');
const T0 = Date.parse('2026-11-20T03:00:00Z');

/** A clock the test owns: `frozen` stands still until moved; `jumping` moves `step` ms per read. */
function installClock(tt, { start = T0, step = 0 } = {}) {
  const real = Date.now;
  let at = start;
  Date.now = () => { const v = at; at += step; return v; };
  tt.after(() => { Date.now = real; });
  return { move: (ms) => { at += ms; }, peek: () => at };
}

/** The stream.timer_state double: every saved column is written back into the row it serves. */
function rowPool(failNextSave = { n: 0 }) {
  let row = null;
  const saves = [];
  return {
    saves,
    failNextSave,
    row: () => row,
    query: async (sql, params) => {
      const text = String(sql);
      if (/^INSERT INTO stream\.timer_state/.test(text)) { row = row || { id: 1 }; return { rows: [], rowCount: 1 }; }
      if (/UPDATE stream\.timer_state/.test(text)) {
        if (failNextSave.n > 0) { failNextSave.n -= 1; throw new Error('connection reset'); }
        for (const [, col, idx] of text.matchAll(/(\w+)\s*=\s*\$(\d+)/g)) row[col] = params[Number(idx) - 1];
        saves.push(JSON.parse(JSON.stringify(row)));
        return { rows: [], rowCount: 1 };
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    },
  };
}

const settle = () => new Promise((r) => setImmediate(r));
async function quiet(fn) {
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, orig); }
}

/** The long night, step by step, on a clock that stands still inside each step. */
async function longNight(tt) {
  const clock = installClock(tt);
  const pool = rowPool();
  const frames = [];
  const trace = [];
  let t = null;
  let seenSaves = 0;
  const boot = async () => {
    const timer = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool, notify: () => {} });
    await quiet(() => timer.init());
    return timer;
  };
  const rec = async (label, value) => {
    await settle(); await settle();
    trace.push(JSON.parse(JSON.stringify({
      label, value, st: t.__test.st, frames: frames.splice(0), saves: pool.saves.slice(seenSaves),
    })));
    seenSaves = pool.saves.length;
  };
  const step = async (ms, label, fn) => { clock.move(ms); const v = await quiet(() => fn()); await rec(label, v); };

  t = await boot();
  await rec('boot', null);
  await step(1_000, 'startNight', () => t.startNight({ endLocal: '+8h', seedSec: 7200, priceCents: 36200, now: clock.peek() }));
  await step(600_000, 'pay 5.00', () => t.addMoney(5));
  await step(1_234, 'pay 12.34', () => t.addMoney(12.34));
  await step(30_000, 'mod adds 30m', () => t.adjust('30m', 1));
  await step(45_500, 'mod takes 10m', () => t.adjust('10m', -1));
  await step(5_000, 'hand pause', () => t.control('pause'));
  await step(300_000, 'play', () => t.control('play'));
  await step(901_337, 'pay 100', () => t.addMoney(100));
  await step(240_000, 'outage given back', () => t.pauseRetroactive(clock.peek() - 120_000));
  await step(60_000, 'play again', () => t.control('play'));
  await step(77_777, 'pay 0.99', () => t.addMoney(0.99));
  await step(1, 'snapshot', () => t.snapshot());
  // A restart across a hand pause: the process stops, and a new one loads the row 9.5 s later.
  // (A running clock's restart is timer-restart.test.js's.)
  await step(5_000, 'hand pause before the stop', () => t.control('pause'));
  await step(10_000, 'stop', () => t.stop());
  clock.move(9_500);
  t = await boot();
  await rec('restarted', null);
  await step(250, 'play after the restart', () => t.control('play'));
  // A payment whose save fails is kept in memory, and the next save carries it (the retry).
  pool.failNextSave.n = 1;
  await step(3_333, 'pay 20 (save fails)', () => t.addMoney(20));
  await step(1_000, 'pay 1 (save lands)', () => t.addMoney(1));
  await step(120_000, 'pay 400 (past gold)', () => t.addMoney(400));
  await step(2_000, 'quote 10', () => t.convertNotional(10));
  await step(15_000, 'encore 1h', () => t.extendNight(1));
  await step(30_000, 'reprice 300.00', () => t.repriceNight(30000));
  await step(1_500, 'pay 7.77', () => t.addMoney(7.77));
  await step(5_000, 'mod sets 2h', () => t.set('2h'));
  await step(3_600_000, 'an hour streamed: pay 3.21', () => t.addMoney(3.21));
  await step(10_000, 'end night', () => t.endNight());
  await step(2_000, 'marathon rate 30/h', () => t.setConfig({ hr: 30 }));
  await step(1_000, 'marathon pay 20', () => t.addMoney(20));
  await step(61_000, 'marathon adds 15m', () => t.adjust('15m', 1));
  await step(7_000, 'reset', () => t.reset());
  return trace;
}

// The one step the code before wrote and this code does not: stop() with the row already true (the
// pause's save had landed) writes nothing. Every other save, frame and number is compared whole.
const atStop = (s) => (s.label === 'stop' ? { ...s, saves: null } : s);

test('FROZEN: a long night on a still clock is, to the last digit, what the code before this change produced (restart and a failed save included)', async (tt) => {
  const trace = await longNight(tt);
  if (process.env.RECORD === '1') {
    fs.writeFileSync(RECORDING, JSON.stringify(trace, null, 1) + '\n');
    return;
  }
  const recorded = JSON.parse(fs.readFileSync(RECORDING, 'utf8'));
  assert.ok(recorded.length >= 30, `vacuity: ${recorded.length} recorded steps`);
  assert.equal(trace.length, recorded.length);
  for (let i = 0; i < trace.length; i++) assert.deepStrictEqual(atStop(trace[i]), atStop(recorded[i]), `step ${i}: ${recorded[i].label}`);
  // The recording is not trivially empty: money moved, a restart loaded a row, an encore drained.
  const by = Object.fromEntries(recorded.map((s) => [s.label, s]));
  assert.ok(by['pay 100'].value > 0 && by['restarted'].saves.length === 1 && by['encore 1h'].st.night.overflowCents < by['pay 400 (past gold)'].st.night.overflowCents);
});

test('RESTART: payments either side of a restart give the same totals as the code before (the frozen night\'s restart steps)', async (tt) => {
  const trace = await longNight(tt);
  const recorded = JSON.parse(fs.readFileSync(RECORDING, 'utf8'));
  const pick = (tr, label) => tr.find((s) => s.label === label);
  for (const label of ['stop', 'restarted', 'play after the restart', 'pay 1 (save lands)']) {
    const a = pick(trace, label), b = pick(recorded, label);
    assert.deepStrictEqual(a.st, b.st, label);
    assert.deepStrictEqual(atStop(a).saves, atStop(b).saves, label);
  }
  assert.deepStrictEqual(pick(trace, 'stop').saves, [], 'stop() wrote although the row was already true');
});

test('RETRY: a payment whose save failed is carried by the next save, with the same totals as the code before', async (tt) => {
  const trace = await longNight(tt);
  const recorded = JSON.parse(fs.readFileSync(RECORDING, 'utf8'));
  const failed = trace.find((s) => s.label === 'pay 20 (save fails)');
  assert.equal(failed.saves.length, 0, 'premise: that save did not land');
  const landed = trace.find((s) => s.label === 'pay 1 (save lands)');
  assert.deepStrictEqual(landed, recorded.find((s) => s.label === 'pay 1 (save lands)'));
});

// ── A clock that moves a whole second on every read ──────────────────────────────────────────

/** A running night on a jumping clock: price 362.00, eight hours, the first two free. */
function jumpingNight(tt, { step = 1_000 } = {}) {
  const clock = installClock(tt, { step });
  const frames = [];
  const saves = [];
  const pool = {
    query: async (sql, params) => {
      if (/UPDATE stream\.timer_state/.test(String(sql))) saves.push(params);
      return { rows: [], rowCount: 1 };
    },
  };
  const t = createTimer({ broadcast: (f) => frames.push(f), obs: null, pool, notify: () => {} });
  // Nothing is saved before the start-up load (task 117). This clock moves a second on every read,
  // so init()'s own reads would move T0: the harness takes the one named seam instead.
  t.__test.assumeLoaded();
  t.startNight({ endLocal: '+8h', seedSec: 7200, priceCents: 36200, now: T0 });
  const raw = () => t.__test.st.night.elapsedSec + t.__test.st.remainingSec;
  return { t, clock, frames, saves, raw, blocks: t.__test.st.night.blocks };
}

test('JUMPING: the whole price leaves exactly the whole night funded, and the next payment banks every cent', (tt) => {
  const { t, raw, blocks } = jumpingNight(tt);
  t.addMoney(362);
  assert.equal(raw(), 28800, 'the frontier is exactly the end of the night');
  t.addMoney((blocks[5].cents * 2) / 100);
  assert.equal(t.__test.st.night.overflowCents, blocks[5].cents * 2, 'every cent of the next payment is banked');
  assert.equal(raw(), 28800);
});

test('JUMPING: a payment buys exactly what its cents price, from where funded time ends', (tt) => {
  const { t, raw } = jumpingNight(tt);
  const before = raw();
  assert.equal(before, 7200);
  const got = t.addMoney(20); // 2000 cents into the first block
  assert.equal(raw() - before, got, 'the frontier moved by exactly the seconds returned');
  t.addMoney(20);
  assert.equal(raw() - before, 2 * got);
});

test('JUMPING: a frame says the same frontier however long the clock has run, and its parts add up', (tt) => {
  const { t } = jumpingNight(tt);
  for (let i = 0; i < 5; i++) {
    const f = t.snapshot();
    assert.equal(f.night.frontierSec, 7200, 'nothing paid: the frontier stays');
    assert.equal(f.night.elapsedSec + f.night.gapSec, f.night.frontierSec, 'elapsed + gap = frontier on one frame');
  }
});

test('JUMPING: a save stores an ember and a gap that add up to the frontier at its own anchor', async (tt) => {
  const { t, saves } = jumpingNight(tt);
  t.addMoney(20);
  await settle(); await settle();
  assert.ok(saves.length >= 2, 'premise: saved');
  const last = saves.at(-1);
  assert.equal(last[1] + last[14], Math.round(t.__test.st.night.elapsedSec + t.__test.st.remainingSec), 'the saved ember + gap is the frontier');
  // The anchor saved is the moment those two numbers are true: loaded at that anchor, the frontier is the same.
  const anchorMs = last[22].getTime();
  const st = t.__test.st;
  const liveElapsedAtAnchor = st.night.elapsedSec + (anchorMs - st.updatedAt) / 1000;
  assert.ok(Math.abs(liveElapsedAtAnchor - last[14]) < 1e-6, `the saved ember is the ember at the saved anchor (${liveElapsedAtAnchor} vs ${last[14]})`);
});

test('JUMPING: a mod\'s subtraction past the seed stops exactly at the seed (the floor is read with the anchor)', (tt) => {
  const { t, raw } = jumpingNight(tt);
  t.addMoney(20);
  t.adjust('10h', -1);
  assert.equal(raw(), 7200, 'the frontier is exactly the seed');
});

test('JUMPING: a mod\'s addition past the end stops exactly at the end (the ceiling is read with the anchor)', (tt) => {
  const { t, raw } = jumpingNight(tt);
  t.adjust('30h', 1);
  assert.equal(raw(), 28800);
  t.set('40h');
  assert.equal(raw(), 28800);
});

test('JUMPING: an encore drains the bank into exactly the hour it adds', (tt) => {
  const { t, raw, blocks } = jumpingNight(tt);
  t.addMoney(362);
  t.addMoney((blocks[5].cents * 2) / 100);
  t.extendNight(1);
  assert.equal(raw(), 32400, 'the whole encore hour, to the millisecond');
  assert.equal(t.__test.st.night.overflowCents, blocks[5].cents * 2 - t.__test.st.night.blocks[6].cents);
});

test('JUMPING: an outage given back moves no funded time, and gives back exactly what the clock counted since the proof', (tt) => {
  const { t, clock, raw } = jumpingNight(tt);
  t.addMoney(20);
  clock.move(600_000); // ten minutes streamed: the ember holds more than the outage
  const f = raw();
  const st = t.__test.st;
  const elapsedBefore = st.night.elapsedSec;
  const anchorBefore = st.updatedAt;
  const at = clock.peek(); // the reading the call takes (it reads the clock once)
  t.pauseRetroactive(at - 30_000);
  assert.equal(raw(), f, 'the frontier did not move');
  assert.equal(st.night.elapsedSec, elapsedBefore + (at - anchorBefore) / 1000 - 30,
    'exactly 30 s given back from the ember counted at the call');
  assert.equal(t.__test.st.updatedAt, at, 'the call read the clock once, at its start');
});

test('JUMPING: play starts the running stretch at the anchor it sets', (tt) => {
  const { t } = jumpingNight(tt);
  t.control('pause');
  t.control('play');
  assert.equal(t.__test.st.runningSinceMs, t.__test.st.updatedAt);
});

test('JUMPING: a night starts its stretch at its own anchor', (tt) => {
  const { t } = jumpingNight(tt);
  assert.equal(t.__test.st.runningSinceMs, t.__test.st.updatedAt);
});

// Not a proof against the old defect (the old code reached the same rounded frontier by luck of
// rounding): it pins the save, whose ember, gap and anchor must come from one reading for a restart to
// land where the save left it.
test('JUMPING: a restart and the outage given back across it land on the funded time the save stored (the save takes one reading)', async (tt) => {
  const clock = installClock(tt, { step: 1_000 });
  const pool = rowPool();
  const boot = async () => {
    const timer = createTimer({ broadcast: () => {}, obs: null, pool, notify: () => {} });
    await quiet(() => timer.init());
    return timer;
  };
  let t = await boot();
  t.startNight({ endLocal: '+8h', seedSec: 7200, priceCents: 36200, now: T0 });
  t.addMoney(20);
  await quiet(() => t.stop());
  const f = t.__test.st.night.elapsedSec + t.__test.st.remainingSec;
  clock.move(60_000);
  t = await boot();
  const st = t.__test.st;
  const before = t.snapshot().night.elapsedSec;
  await quiet(() => t.pauseRetroactive(Date.now() - 20_000)); // the watchdog's ordinary path
  assert.ok(st.night.elapsedSec < before, 'premise: time was given back');
  assert.equal(st.night.elapsedSec + st.remainingSec, Math.round(f), 'the frontier did not move across the restart');
});

test('JUMPING: a settings change on a fully funded night keeps it exactly funded (the ceiling is read with the anchor)', (tt) => {
  const { t, raw } = jumpingNight(tt);
  t.addMoney(362);
  t.setConfig({ hr: 30 });
  assert.equal(raw(), 28800);
});

test('JUMPING: a fully funded night given back an outage across its restart stays exactly funded', async (tt) => {
  const clock = installClock(tt, { step: 1_000 });
  const pool = rowPool();
  const boot = async () => {
    const timer = createTimer({ broadcast: () => {}, obs: null, pool, notify: () => {} });
    await quiet(() => timer.init());
    return timer;
  };
  let t = await boot();
  t.startNight({ endLocal: '+8h', seedSec: 7200, priceCents: 36200, now: T0 });
  clock.move(900_000);
  t.addMoney(362);
  await quiet(() => t.stop());
  clock.move(60_000);
  t = await boot();
  await quiet(() => t.pauseRetroactive(Date.now() - 20_000)); // the watchdog's ordinary path
  const st = t.__test.st;
  assert.equal(st.night.elapsedSec + st.remainingSec, 28800, 'the whole night, to the millisecond');
});

test('JUMPING: the night\'s end hands the marathon exactly the gap at the end', (tt) => {
  const { t, raw } = jumpingNight(tt);
  t.addMoney(20);
  const f = raw();
  t.endNight();
  const st = t.__test.st;
  assert.equal(st.remainingSec, f - st.night.elapsedSec, 'the gap handed over is the frontier less the ember, counted at one moment');
});

test('JUMPING: the marathon pays exactly its rate from the anchor', (tt) => {
  installClock(tt, { step: 1_000 });
  const t = createTimer({ broadcast: () => {}, obs: null, pool: null, notify: () => {} });
  t.control('play');
  const st = t.__test.st;
  const got = t.addMoney(10); // $40/h: 900 s
  assert.equal(got, 900);
  // The whole of the payment, counted from the anchor it set: the gap at the anchor plus 900.
  t.setConfig({ cap: 'off' });
  const g0 = st.remainingSec;
  const a0 = st.updatedAt;
  t.addMoney(10);
  assert.equal(st.remainingSec, g0 - (st.updatedAt - a0) / 1000 + 900, 'exactly 900 s on the gap at the anchor the payment set');
});

// ── Task 113b, round 3 (the clock review) ─────────────────────────────────────────────────────

test('JUMPING: a mod\'s reset of a fully funded night to a base above its unsold time keeps it exactly funded', (tt) => {
  const { t, raw } = jumpingNight(tt);
  t.addMoney(362);
  t.setConfig({ baseSec: 40 * 3600 });
  t.reset();
  assert.equal(raw(), 28800, 'the whole night, to the millisecond (the clamp reads the anchor\'s moment)');
});

/** A running marathon with lockAtZero on, whose countdown is 0.5 s above zero at the NEXT reading and
 *  would be 0.5 s below it one jump later. */
function atTheEdge(tt) {
  const clock = installClock(tt, { step: 1_000 });
  const t = createTimer({ broadcast: () => {}, obs: null, pool: null, notify: () => {} });
  t.control('play');
  const st = t.__test.st;
  st.lockAtZero = true;
  st.remainingSec = 1.5;
  st.updatedAt = clock.peek() - 1_000;
  return { t, st };
}

test('JUMPING: a payment at the moment the marathon reaches zero is judged at the reading it is counted from', (tt) => {
  const { t, st } = atTheEdge(tt);
  const got = t.addMoney(10); // $40/h: 900 s
  assert.equal(got, 900, 'the countdown was above zero at this payment\'s reading: the time is added');
  assert.equal(st.remainingSec, 900.5);
});

test('JUMPING: a mod\'s "+" at the moment the marathon reaches zero is judged at the reading it is counted from', (tt) => {
  const { t, st } = atTheEdge(tt);
  const got = t.adjust('60', 1);
  assert.equal(got, 60);
  assert.equal(st.remainingSec, 60.5);
});

test('JUMPING: a night started the way the night route starts it (no injected time) takes one reading', (tt) => {
  installClock(tt, { step: 1_000 });
  const t = createTimer({ broadcast: () => {}, obs: null, pool: null, notify: () => {} });
  // money.js's own call shape: endLocal, tz, seedSec, priceCents, and no `now`.
  t.startNight({ endLocal: '+8h', tz: undefined, seedSec: 7200, priceCents: 36200 });
  const st = t.__test.st;
  assert.equal(st.night.startedAt.getTime(), st.updatedAt, 'the night starts at its own anchor');
  assert.equal(st.runningSinceMs, st.updatedAt);
  assert.equal(st.night.durationSec, 28800);
});

// Every call to a clock helper carries its reading. Without one the helper throws (reading()), which is
// the backstop; this scan is what keeps such a call from shipping at all.
const HELPERS_ONE = ['liveGap', 'liveElapsed', 'frontierSec', 'wireRemaining', 'reanchor', 'conversionFrontier', 'atFloor', 'atCeiling', 'isLocked', 'ceiling', 'nightFloor'];
function argsAt(src, open) { // the top-level arguments of the call whose "(" is at `open`
  let depth = 0, cur = '', out = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') { depth++; if (depth === 1) continue; }
    if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) { if (cur.trim()) out.push(cur.trim()); return out; } }
    if (c === ',' && depth === 1) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  throw new Error('unbalanced call');
}
test('SOURCE: every call to a clock helper in timer.js passes its reading (and clampRemaining its two arguments)', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'timer.js'), 'utf8');
  assert.match(raw.trimEnd(), /module\.exports = \{ createTimer, parseDuration \};$/, 'END anchor: timer.js read to its end');
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  let calls = 0;
  const bad = [];
  for (const [name, need] of [...HELPERS_ONE.map((n) => [n, 1]), ['clampRemaining', 2]]) {
    for (const m of src.matchAll(new RegExp(`\\b${name}\\(`, 'g'))) {
      const before = src.slice(Math.max(0, m.index - 12), m.index);
      if (/function\s+$/.test(before)) continue; // its definition
      calls++;
      const args = argsAt(src, m.index + name.length);
      if (args.length < need) bad.push(`${name}(${args.join(', ')}) near "${src.slice(m.index, m.index + 60).replace(/\s+/g, ' ')}"`);
    }
  }
  assert.ok(calls >= 40, `vacuity: only ${calls} calls found`);
  assert.deepEqual(bad, [], 'a clock helper called without its reading');
});

test('a helper called without its reading refuses loudly instead of leaving NaN in the clock', () => {
  const src = fs.readFileSync(path.join(__dirname, 'timer.js'), 'utf8');
  for (const fn of ['liveGap', 'liveElapsed', 'reanchor']) {
    assert.match(src, new RegExp(`function ${fn}\\(now\\) \\{\\n(?:\\s*//.*\\n)*\\s*reading\\(now\\);`), `${fn} checks its reading first`);
  }
  assert.match(src, /if \(!Number\.isFinite\(now\)\) throw new TypeError\(/);
});
