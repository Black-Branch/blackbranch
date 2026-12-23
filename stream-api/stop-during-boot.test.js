// A stop that comes while a sweep's first run is still only scheduled (a deploy restart in the first
// second, CI's "stop during boot") must leave nothing to run after it resolves: the caller ends the
// pool next, and a query after that fails ("Cannot use a pool after calling end on the pool").
// The stream clock's sweep and PeerTube's share the shape: a first tick on a zero-delay timer and a
// live check before the sweep.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStreamClock } = require('./stream-clock');
const { createPeerTube } = require('./peertube');

/** A pool that answers slowly and records each query made after `ended` is set. */
function recordingPool() {
  const pool = { ended: false, late: [], query: async (sql) => {
    if (pool.ended) pool.late.push(String(sql).trim().split(/\s+/).slice(0, 3).join(' '));
    await new Promise((r) => setTimeout(r, 20));
    return { rows: [], rowCount: 0 };
  } };
  return pool;
}
const quiet = { log() {}, warn() {}, error() {} };
const settle = () => new Promise((r) => setTimeout(r, 150));

test('the stream clock stopped at once after start: no query after stop() resolves', async () => {
  const pool = recordingPool();
  const clock = createStreamClock({ pool, log: quiet, config: { get: () => '' }, twitchToken: async () => '' });
  clock.start();
  await clock.stop();
  pool.ended = true;
  await settle();
  assert.deepEqual(pool.late, []);
});

test('the stream clock stopped while its first tick waits on the live check: no query after stop() resolves', async () => {
  const pool = recordingPool();
  const clock = createStreamClock({ pool, log: quiet, config: { get: () => '' }, twitchToken: async () => '' });
  clock.start();
  await new Promise((r) => setTimeout(r, 5)); // the first tick has asked whether anyone is live
  await clock.stop();
  pool.ended = true;
  await settle();
  assert.deepEqual(pool.late, []);
});

const peerTube = (pool) => createPeerTube({ pool, log: quiet, masterKey: null, notify: () => {},
  config: { get: (k) => (k === 'platform.peertube.url' ? 'https://video.example' : k === 'platform.peertube.channel' ? 'casey' : '') },
  fetch: async () => new Response('{}', { status: 401 }) });

for (const [when, wait] of [['at once', 0], ['while its first tick waits on the live check', 5]]) {
  test(`PeerTube stopped ${when} after start: no query after stop() resolves`, async () => {
    const pool = recordingPool();
    const pt = peerTube(pool);
    pt.start();
    if (wait) await new Promise((r) => setTimeout(r, wait));
    await pt.stop();
    pool.ended = true;
    await settle();
    assert.deepEqual(pool.late, []);
  });
}
