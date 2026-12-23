// A reader's stretch without its socket (lib/readerGap.js) on a fake clock and a fake live state:
//   • closed while live: one unexplained result at the start, however many reconnect tries follow;
//     subscribed again: one success carrying the stretch (from, to, why), and the stretch answered
//     so Kick can read it back;
//   • closed while offline: nothing recorded as a failure; if the stream goes live during the
//     stretch, the 30-second look records it then; a stretch that never touched live is no gap;
//   • the first subscription (no stretch) records a plain success;
//   • switched off during a stretch recorded as a failure: the path is retired, nothing after.
//
// Run: node --test lib/readerGap.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createReaderGap } from './readerGap.js';

function harness(live) {
  const records = [];
  let clock = Date.parse('2026-12-01T03:00:00Z');
  let tick = null;
  const state = { live };
  const gap = createReaderGap('kick', {
    record: (path, outcome, d) => { records.push({ path, outcome, ...d }); return Promise.resolve(); },
    isLive: () => state.live, now: () => clock,
    every: (fn) => { tick = fn; return 1; }, cancel: () => { tick = null; },
  });
  return { gap, records, state, advance: (ms) => { clock += ms; }, look: () => tick?.(), timer: () => tick };
}

test('closed while live: one failure, then one success with the stretch; the stretch is answered', () => {
  const h = harness(true);
  assert.equal(h.gap.up(), null, 'the first subscription is no stretch');
  assert.deepEqual(h.records, [{ path: 'reader/kick', outcome: 'ok' }]);
  h.gap.down('close 1006');
  h.advance(30_000);
  h.gap.down('descriptor 403'); // a reconnect try that failed: the same stretch
  h.advance(90_000);
  const s = h.gap.up();
  assert.deepEqual(s, { from: Date.parse('2026-12-01T03:00:00Z'), to: Date.parse('2026-12-01T03:02:00Z') });
  assert.deepEqual(h.records.slice(1), [
    { path: 'reader/kick', outcome: 'unexplained', code: 'no-socket', error: 'close 1006' },
    { path: 'reader/kick', outcome: 'ok', gap: { from: '2026-12-01T03:00:00.000Z', to: '2026-12-01T03:02:00.000Z', why: 'close 1006' } },
  ]);
  assert.equal(h.timer(), null, 'no look left running');
});

test('closed while offline, live during the stretch: recorded when the look sees it', () => {
  const h = harness(false);
  h.gap.down('close 1000');
  assert.deepEqual(h.records, [], 'offline: no failure');
  h.look();
  assert.deepEqual(h.records, []);
  h.state.live = true;
  h.advance(30_000);
  h.look();
  assert.deepEqual(h.records, [{ path: 'reader/kick', outcome: 'unexplained', code: 'no-socket', error: 'close 1000' }]);
  assert.equal(h.timer(), null, 'the look stops once it has seen live');
  h.advance(30_000);
  assert.ok(h.gap.up(), 'a stretch that touched live is a gap');
});

test('a stretch that never touched live is no gap', () => {
  const h = harness(false);
  h.gap.down('close 1006');
  h.advance(60_000);
  assert.equal(h.gap.up(), null);
  assert.deepEqual(h.records, [{ path: 'reader/kick', outcome: 'ok' }]);
  h.gap.down('close 1006');
  h.gap.stop();
  assert.equal(h.timer(), null, 'stop leaves no timer');
  assert.deepEqual(h.records, [{ path: 'reader/kick', outcome: 'ok' }], 'a stretch that recorded no failure has nothing to retire');
});

// The batch 13 review: a reader that recorded a drop and was then switched off for good stayed
// failing, and pushed "Chat reader down" at the next stream.
test('switched off during a stretch it recorded as a failure: the path is retired, and nothing after', () => {
  const h = harness(true);
  h.gap.down('close 1006');
  assert.deepEqual(h.records, [{ path: 'reader/kick', outcome: 'unexplained', code: 'no-socket', error: 'close 1006' }]);
  h.gap.stop();
  assert.deepEqual(h.records.slice(1), [{ path: 'reader/kick', outcome: 'retired' }]);
  // The socket's own close lands after stop (Twitch's client.destroy()): nothing more.
  h.gap.down('disconnected');
  assert.equal(h.gap.up(), null);
  assert.equal(h.records.length, 2);
});
