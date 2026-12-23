// The sound print's values, packing and stretches (sound-print.js).
//
// Run: node --test sound-print.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { valueOf, pack, unpack, stretch, RATE } = require('./sound-print');

test('a value is the level on 16 steps: silence 0, full scale 15, -50 dB in the middle', () => {
  assert.equal(valueOf(0), 0);
  assert.equal(valueOf(1e-9), 0);
  assert.equal(valueOf(1), 15);
  assert.equal(valueOf(2), 15);
  assert.equal(valueOf(10 ** (-50 / 20)), 8); // 0.5 · 15 = 7.5 → 8
  assert.equal(valueOf(10 ** (-80 / 20)), 3);
});

test('packing keeps every value, an odd count included', () => {
  const values = Uint8Array.from({ length: 101 }, (_, i) => (i * 7) % 16);
  const buf = pack(values);
  assert.equal(buf.length, 51);
  assert.deepEqual(unpack(buf, 101), values);
  assert.equal(buf[0] >> 4, values[0], 'the first value is in the high four bits');
});

test('a stretch is cut from the one piece that covers it, its first value timed', () => {
  const a = Uint8Array.from({ length: 1000 }, (_, i) => i % 16);
  const b = Uint8Array.from({ length: 500 }, (_, i) => 15 - (i % 16));
  const print = { rate: RATE, starts: [1000, 1020], counts: [1000, 500], packed: pack(Uint8Array.from([...a, ...b])) };
  const s = stretch(print, 1002.005, 1003);
  assert.equal(s.start, 1002.01);
  assert.deepEqual(s.values, a.slice(201, 300));
  const t = stretch(print, 1021, 1022);
  assert.equal(t.start, 1021);
  assert.deepEqual(t.values, b.slice(100, 200));
  assert.equal(stretch(print, 1009, 1021), null, 'a stretch over the gap is refused');
  assert.equal(stretch(print, 999, 1001), null, 'a stretch before the print is refused');
});

test('pieces that follow on with no gap are one run: a stretch across their seam is cut whole', () => {
  const a = Uint8Array.from({ length: 6000 }, (_, i) => i % 16);
  const b = Uint8Array.from({ length: 6000 }, (_, i) => 15 - (i % 16));
  const c = Uint8Array.from({ length: 100 }, () => 9);
  // The second piece starts exactly where the first ends; the third after a one-second gap.
  const print = { rate: RATE, starts: [1000, 1060, 1121], counts: [6000, 6000, 100], packed: pack(Uint8Array.from([...a, ...b, ...c])) };
  const s = stretch(print, 1040, 1092);
  assert.equal(s.start, 1040);
  assert.deepEqual(s.values, Uint8Array.from([...a.slice(4000), ...b.slice(0, 3200)]));
  assert.equal(stretch(print, 1110, 1121.5), null, 'a real gap inside the stretch is refused');
  assert.deepEqual(stretch(print, 1121, 1121.5).values, c.slice(0, 50), 'the piece after a gap is found at its place');
});
