// The timer's edges for the webhook output (timer.js edgeTick): timer.low, timer.recovered and
// timer.zero, each ONCE per crossing — never one per tick, never a zero for a clock found at zero
// after a restart. They replace the room-lights tick (the lights listen to the webhook now, ADR 0147).
// Run: node --test timer-edges.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTimer } = require('./timer');

function makeTimer(state = {}) {
  const sent = [];
  const t = createTimer({ broadcast: () => {}, obs: null, pool: null, outputs: { emit: (type, data) => sent.push([type, data]) } });
  Object.assign(t.__test.st, { running: true, lowPulseEnabled: true, lowThresholdSec: 300, remainingSec: 3600, updatedAt: Date.now(), ...state });
  const at = (sec, more = {}) => Object.assign(t.__test.st, { remainingSec: sec, updatedAt: Date.now(), ...more });
  return { t, sent, at, types: () => sent.map(([type]) => type) };
}

test('entering the low window sends timer.low once, however many ticks follow', () => {
  const h = makeTimer();
  h.t.__test.edgeTick();
  h.at(299);
  for (let i = 0; i < 5; i++) h.t.__test.edgeTick();
  h.at(60);
  h.t.__test.edgeTick();
  assert.deepEqual(h.types(), ['timer.low']);
  assert.deepEqual(h.sent[0][1], { remainingSec: 299, lowThresholdSec: 300, night: false });
});

test('leaving the window before zero sends timer.recovered: time added, a pause, or the low effects off', () => {
  for (const leave of [{ remainingSec: 900 }, { running: false }, { lowPulseEnabled: false }]) {
    const h = makeTimer();
    h.at(120);
    h.t.__test.edgeTick();
    Object.assign(h.t.__test.st, leave);
    h.t.__test.edgeTick();
    h.t.__test.edgeTick();
    assert.deepEqual(h.types(), ['timer.low', 'timer.recovered'], JSON.stringify(leave));
    // And low again later is a new crossing.
    h.at(100, { running: true, lowPulseEnabled: true });
    h.t.__test.edgeTick();
    assert.deepEqual(h.types(), ['timer.low', 'timer.recovered', 'timer.low']);
  }
});

test('a clock watched running out sends timer.zero once — even paused or with the low effects off', () => {
  const h = makeTimer({ lowPulseEnabled: false });
  h.at(30);
  h.t.__test.edgeTick();
  h.at(0, { running: false });
  for (let i = 0; i < 4; i++) h.t.__test.edgeTick();
  assert.deepEqual(h.types(), ['timer.zero']);
  // Revived and run out again: a second ending.
  h.at(50, { running: true });
  h.t.__test.edgeTick();
  h.at(0);
  h.t.__test.edgeTick();
  assert.deepEqual(h.types(), ['timer.zero', 'timer.zero']);
});

test('restart: a clock FOUND at zero (the state after every finished marathon) sends nothing', () => {
  const h = makeTimer({ remainingSec: 0, running: false });
  for (let i = 0; i < 3; i++) h.t.__test.edgeTick();
  assert.deepEqual(h.sent, []);
});

test('restart: a clock already in the low window at boot sends timer.low once on the first tick', () => {
  const h = makeTimer({ remainingSec: 200 });
  h.t.__test.edgeTick();
  h.t.__test.edgeTick();
  assert.deepEqual(h.types(), ['timer.low']);
});

test('retry: a throwing output never stops the ticker (startEdges guards each tick)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'timer.js'), 'utf8');
  assert.match(src, /setInterval\(\(\) => \{ try \{ edgeTick\(\); \} catch \(e\) \{ console\.warn\('\[timer\] edges:'/);
  // No output wired (a test, a tool): nothing to send, nothing thrown.
  const t = createTimer({ broadcast: () => {}, obs: null, pool: null });
  assert.doesNotThrow(() => t.__test.edgeTick());
  assert.match(src, /module\.exports = \{ createTimer, parseDuration \};\s*$/, 'vacuity: timer.js read to its end');
});
