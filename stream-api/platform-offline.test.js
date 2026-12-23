// platform-offline.js — one push when a platform that was live in this stream has not read live
// for 10 minutes while the stream goes on elsewhere. Wired as index.js wires it: the poller's reports
// go through platform-states.js's real route, the open stream's id comes from lifecycle.js's
// viewer-snapshot heartbeat, and the clock is fake (one poller tick a minute).
//
// Run: node --test platform-offline.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlatformStates } = require('./platform-states');
const { createPlatformOffline } = require('./platform-offline');
const { createLifecycle } = require('./lifecycle');

const T0 = Date.parse('2026-12-18T20:00:00Z');
const MIN = 60_000;

const routesOf = (register) => {
  const routes = {};
  register(
    { post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: (p, ...h) => { routes[p] = h[h.length - 1]; } },
    { requireInternal: (req, res, next) => next(), wrap: (fn) => fn },
  );
  return async (path, body) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } };
    await routes[path]({ body }, res);
    assert.equal(res.statusCode, 200);
  };
};

function harness() {
  let t = T0;
  const pushes = [];
  const pool = { query: async () => ({ rows: [], rowCount: 1 }) };
  const lifecycle = createLifecycle({ pool, broadcast: () => {}, now: () => t });
  const offline = createPlatformOffline({ notify: (key, title, message) => pushes.push({ key, title, message }), openStreamId: lifecycle.openStreamId });
  const states = createPlatformStates({ broadcast: () => {}, now: () => t, onReport: (...a) => offline.observe(...a) });
  const postLc = routesOf((app, d) => lifecycle.registerLifecycleRoutes(app, d));
  const postPs = routesOf((app, d) => states.registerRoutes(app, d));
  const st = (state) => ({ state, since: t, lastAnswerAt: t, misses: 0, key: 'k1', evidence: 'x', scheduledStart: null });

  /** `n` poller ticks a minute apart: a heartbeat for the open stream (unless null), then the report. */
  async function ticks(n, platforms, streamId = 's1') {
    for (let i = 0; i < n; i++) {
      t += MIN;
      if (streamId) await postLc('/viewer-snapshot', { streamId, twitch: 5 });
      await postPs('/stream/platforms', {
        at: t, nextInMs: MIN,
        platforms: Object.fromEntries(Object.entries(platforms).map(([k, v]) => [k, st(v)])),
      });
    }
  }
  const end = (streamId = 's1') => postLc('/stream/end', { streamId });
  const skip = (ms) => { t += ms; };
  return { pushes, ticks, end, skip, stop: () => states.stop() };
}

const run = (fn) => async () => {
  const h = harness();
  try { await fn(h); } finally { h.stop(); }
};

test('stream.place live, then offline for 10 minutes while Twitch is live: one push, naming it', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(10, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 0, 'not before 10 minutes');
  await h.ticks(1, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 1);
  assert.equal(h.pushes[0].title, 'A platform went offline');
  assert.equal(h.pushes[0].message, 'stream.place has not read live for 10 minutes while the stream goes on elsewhere.');
  await h.ticks(20, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 1, 'once, however long it stays offline');
}));

test('back live and offline again in the same stream: no second push', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(12, { twitch: 'live', streamplace: 'offline' });
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(15, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 1);
}));

test('offline 9 minutes, then back: nothing', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(10, { twitch: 'live', streamplace: 'offline' }); // ten reports: 9 minutes offline
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(10, { twitch: 'live', streamplace: 'offline' });
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  assert.equal(h.pushes.length, 0, 'two short drops do not add up');
}));

test('the stream ending: every platform offline within minutes, the session closed — nothing', run(async (h) => {
  await h.ticks(30, { twitch: 'live', kick: 'live', youtube: 'live', streamplace: 'live' });
  await h.ticks(1, { twitch: 'offline', kick: 'live', youtube: 'live', streamplace: 'live' });
  await h.ticks(2, { twitch: 'offline', kick: 'offline', youtube: 'live', streamplace: 'offline' });
  await h.ticks(7, { twitch: 'offline', kick: 'offline', youtube: 'live', streamplace: 'offline' }); // YouTube trails ~7 min
  await h.ticks(20, { twitch: 'offline', kick: 'offline', youtube: 'offline', streamplace: 'offline' });
  await h.end();
  await h.ticks(20, { twitch: 'offline', kick: 'offline', youtube: 'offline', streamplace: 'offline' }, null);
  assert.equal(h.pushes.length, 0);
}));

test('the stream ending with platforms reading unknown on the way down: nothing', run(async (h) => {
  await h.ticks(30, { twitch: 'live', kick: 'live', youtube: 'live', streamplace: 'live' });
  await h.ticks(1, { twitch: 'offline', kick: 'live', youtube: 'live', streamplace: 'unknown' });
  await h.ticks(2, { twitch: 'unknown', kick: 'offline', youtube: 'live', streamplace: 'unknown' });
  await h.ticks(6, { twitch: 'offline', kick: 'unknown', youtube: 'live', streamplace: 'offline' }); // YouTube trails ~7 min
  await h.ticks(20, { twitch: 'offline', kick: 'offline', youtube: 'unknown', streamplace: 'unknown' });
  await h.end();
  await h.ticks(20, { twitch: 'offline', kick: 'offline', youtube: 'offline', streamplace: 'unknown' }, null);
  assert.equal(h.pushes.length, 0);
}));

test('2026-12-20: offline and unknown alternating every one to five minutes while Twitch is live: one push, ten minutes in', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  // 25 minutes of the night's shape; the stretch's first report is minute 1.
  const runs = [['offline', 2], ['unknown', 1], ['offline', 5], ['unknown', 2], ['offline', 1], ['unknown', 3], ['offline', 4], ['unknown', 2], ['offline', 5]];
  const at = [];
  for (const [state, n] of runs) {
    for (let i = 0; i < n; i++) {
      await h.ticks(1, { twitch: 'live', streamplace: state });
      at.push(h.pushes.length);
    }
  }
  assert.equal(at.length, 25);
  assert.equal(at.indexOf(1), 10, 'the first push comes at the report ten minutes after the stretch began (the 11th)');
  assert.equal(h.pushes.length, 1, 'once for the whole stretch');
  assert.equal(h.pushes[0].key, 'platform-offline.s1.streamplace');
}));

test('unknown only for 10 minutes: one push', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(10, { twitch: 'live', streamplace: 'unknown' });
  assert.equal(h.pushes.length, 0);
  await h.ticks(1, { twitch: 'live', streamplace: 'unknown' });
  assert.equal(h.pushes.length, 1);
  assert.equal(h.pushes[0].message, 'stream.place has not read live for 10 minutes while the stream goes on elsewhere.');
}));

test('upcoming counts toward the ten minutes', run(async (h) => {
  await h.ticks(5, { twitch: 'live', youtube: 'live' });
  await h.ticks(5, { twitch: 'live', youtube: 'upcoming' });
  await h.ticks(6, { twitch: 'live', youtube: 'offline' });
  assert.equal(h.pushes.length, 1);
  assert.match(h.pushes[0].message, /^YouTube /);
}));

test('one live report inside the stretch starts the clock again', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(8, { twitch: 'live', streamplace: 'unknown' });
  await h.ticks(1, { twitch: 'live', streamplace: 'live' });
  await h.ticks(9, { twitch: 'live', streamplace: 'offline' });
  await h.ticks(1, { twitch: 'live', streamplace: 'unknown' });
  assert.equal(h.pushes.length, 0, 'ten minutes since the live report, nine since the stretch began');
  await h.ticks(1, { twitch: 'live', streamplace: 'unknown' });
  assert.equal(h.pushes.length, 1);
}));

test('a silence inside the stretch clears it: nothing is concluded from no reports', run(async (h) => {
  await h.ticks(5, { twitch: 'live', streamplace: 'live' });
  await h.ticks(5, { twitch: 'live', streamplace: 'unknown' });
  h.skip(5 * MIN); // no report for longer than one is believed (180 s)
  await h.ticks(6, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 0, 'the silence is not counted');
  await h.ticks(5, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 1, 'ten minutes of reports after the silence do count');
}));

test('a platform never live in this stream: nothing; a new stream starts over', run(async (h) => {
  await h.ticks(30, { twitch: 'live', streamplace: 'offline' });
  assert.equal(h.pushes.length, 0, 'never live tonight');
  await h.ticks(5, { twitch: 'live', streamplace: 'live' }, 's1');
  await h.end('s1');
  // The next stream: stream.place live in the old one does not count, and the push is its own.
  await h.ticks(15, { twitch: 'live', streamplace: 'offline' }, 's2');
  assert.equal(h.pushes.length, 0);
  await h.ticks(2, { twitch: 'live', streamplace: 'live' }, 's2');
  await h.ticks(11, { twitch: 'live', streamplace: 'offline' }, 's2');
  assert.equal(h.pushes.length, 1);
}));
