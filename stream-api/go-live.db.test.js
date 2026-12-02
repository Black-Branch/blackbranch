// go-live.js against a REAL Postgres, through the pg driver and lifecycle.js's own routes: ONE
// stream.go_live_events row per stream, whatever the poller, a reconnect or a restart does.
//   • a stream going live writes one row; a repeated /stream/start of the same id writes none;
//   • a new session within the hour of the last one's end is the same stream (no row); after the
//     hour it is a new stream (a row); a parallel open session is the same stream;
//   • a resume (same broadcast back within minutes) never reaches the hook at all;
//   • RESTART: a fresh process (a new createGoLive, a new lifecycle) never writes a second row.
// The rule compares sessions with each other, never with the clock, so each case runs its sessions
// in a day of its own long in the PAST (shifted as each one opens): the other database test files,
// running at the same time, open sessions NOW and can never fall inside a case's hour, and their
// "newest open session" reads (lifecycle.liveState) find theirs, never these. Each case closes what
// it left open as soon as it ends (afterEach).
// Fixtures: only rows whose stream_id starts with 'gl43-' are written, and they are deleted before
// and after. Point it at a THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test go-live.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createLifecycle } = require('./lifecycle');
const { createGoLive, SAME_STREAM_GAP_MS } = require('./go-live');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const quiet = { log() {}, warn() {} };
const MIN = 60_000;
let day = 0;

/** A lifecycle wired the way index.js wires it, whose sessions open at `clock()` (a far day). */
function harness(pool, clock) {
  const goLive = createGoLive({ pool, log: quiet });
  const lc = createLifecycle({
    pool, broadcast: () => {},
    onStreamStart: async (id) => {
      await pool.query('UPDATE stream.sessions SET started_at = $2 WHERE stream_id = $1', [id, new Date(clock())]);
      return goLive.record(id);
    },
  });
  const routes = {};
  lc.registerLifecycleRoutes(
    { post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: (p, ...h) => { routes[p] = h[h.length - 1]; } },
    { requireInternal: (req, res, next) => next(), wrap: (fn) => fn },
  );
  const call = async (path, body) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    const origLog = console.log; console.log = () => {};
    try { await routes[path]({ body: body ?? {} }, res); } finally { console.log = origLog; }
    return res;
  };
  // /stream/end stamps NOW(); move the end to the case's own day.
  const endAt = (id, at) => pool.query('UPDATE stream.sessions SET ended_at = $2 WHERE stream_id = $1', [id, new Date(at)]);
  return { call, goLive, endAt };
}

test('the go-live event against real Postgres', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL });
  const clean = async () => {
    await pool.query("DELETE FROM stream.go_live_events WHERE stream_id LIKE 'gl43-%'");
    await pool.query("DELETE FROM stream.sessions WHERE stream_id LIKE 'gl43-%'");
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  t.afterEach(() => pool.query("UPDATE stream.sessions SET ended_at = started_at + interval '1 minute' WHERE stream_id LIKE 'gl43-%' AND ended_at IS NULL"));
  // Under the shared test lock (testlib/db-serial.js): lifecycle.db.test.js closes every open session
  // in a REPEATABLE READ transaction, which collides with the session times moved here.
  await serially(pool, async () => {
    const events = async (prefix) => (await pool.query('SELECT stream_id FROM stream.go_live_events WHERE stream_id LIKE $1 ORDER BY stream_id', [`${prefix}%`])).rows.map((r) => r.stream_id);
    /** A day of its own for one case: its clock starts at noon and moves only when told. */
    const newDay = () => { day += 3; let t0 = Date.UTC(1991, 0, 1, 12) + day * 24 * 60 * MIN; return { now: () => t0, pass: (ms) => { t0 += ms; return t0; } }; };

    await t.test('a stream going live writes ONE event; a repeated start of the same id (a retry) writes none', async () => {
      const d = newDay();
      const h = harness(pool, d.now);
      assert.deepEqual((await h.call('/stream/start', { streamId: 'gl43-a' })).body, { ok: true });
      assert.deepEqual((await h.call('/stream/start', { streamId: 'gl43-a' })).body, { ok: true });
      assert.deepEqual(await events('gl43-a'), ['gl43-a']);
    });

    await t.test('RESTART: a fresh process starting the same id again writes no second event', async () => {
      const d = newDay();
      await harness(pool, d.now).call('/stream/start', { streamId: 'gl43-r' });
      const fresh = harness(pool, d.now); // a new process: nothing in memory
      assert.deepEqual(await fresh.goLive.record('gl43-r'), { recorded: false, reason: 'already' });
      await fresh.call('/stream/start', { streamId: 'gl43-r' });
      assert.deepEqual(await events('gl43-r'), ['gl43-r']);
    });

    await t.test('a reconnect within the hour (a new session id) is the same stream: no event', async () => {
      const d = newDay();
      const h = harness(pool, d.now);
      await h.call('/stream/start', { streamId: 'gl43-b1' });
      await h.call('/stream/end', { streamId: 'gl43-b1' });
      await h.endAt('gl43-b1', d.pass(3 * 60 * MIN));
      d.pass(SAME_STREAM_GAP_MS - MIN); // back 59 minutes after the end
      assert.deepEqual(await h.goLive.record('gl43-b-none'), { recorded: false, reason: 'no-session' });
      await h.call('/stream/start', { streamId: 'gl43-b2' });
      assert.deepEqual(await events('gl43-b'), ['gl43-b1']);
      // …and a further reconnect after that one is still the same stream.
      await h.call('/stream/end', { streamId: 'gl43-b2' });
      await h.endAt('gl43-b2', d.pass(30 * MIN));
      d.pass(10 * MIN);
      assert.deepEqual(await (async () => { await h.call('/stream/start', { streamId: 'gl43-b3' }); return events('gl43-b'); })(), ['gl43-b1']);
    });

    await t.test('a new stream after the hour writes a new event', async () => {
      const d = newDay();
      const h = harness(pool, d.now);
      await h.call('/stream/start', { streamId: 'gl43-c1' });
      await h.call('/stream/end', { streamId: 'gl43-c1' });
      await h.endAt('gl43-c1', d.pass(3 * 60 * MIN));
      d.pass(SAME_STREAM_GAP_MS + MIN);
      await h.call('/stream/start', { streamId: 'gl43-c2' });
      assert.deepEqual(await events('gl43-c'), ['gl43-c1', 'gl43-c2']);
    });

    await t.test('a second session opened while one is still open (a parallel session) is the same stream', async () => {
      const d = newDay();
      const h = harness(pool, d.now);
      await h.call('/stream/start', { streamId: 'gl43-d1' });
      d.pass(20 * MIN);
      await h.call('/stream/start', { streamId: 'gl43-d2' });
      assert.deepEqual(await events('gl43-d'), ['gl43-d1']);
    });

    await t.test('a resume (the same broadcast back within minutes) never reaches the hook', async () => {
      const d = newDay();
      const h = harness(pool, d.now);
      await h.call('/stream/start', { streamId: 'gl43-e' });
      await h.call('/stream/end', { streamId: 'gl43-e' }); // ended NOW, so the resume window holds
      await pool.query("DELETE FROM stream.go_live_events WHERE stream_id = 'gl43-e'"); // so a hook call would show
      assert.deepEqual((await h.call('/stream/start', { streamId: 'gl43-e', resume: true })).body, { ok: true, resumed: true });
      assert.deepEqual(await events('gl43-e'), []);
    });

    await t.test('RETRY: a database failure is logged and never thrown; the next start of that id records it', async () => {
      const warned = [];
      let fail = true;
      const flaky = { query: (...a) => (fail ? Promise.reject(new Error('connection lost')) : pool.query(...a)) };
      const d = newDay();
      await pool.query('INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)', ['gl43-f', new Date(d.now())]);
      const g = createGoLive({ pool: flaky, log: { log() {}, warn: (m) => warned.push(m) } });
      assert.deepEqual(await g.record('gl43-f'), { recorded: false, reason: 'error' });
      assert.match(warned.join('\n'), /\[go-live\] gl43-f: connection lost/);
      fail = false;
      assert.deepEqual(await g.record('gl43-f'), { recorded: true });
      assert.deepEqual(await events('gl43-f'), ['gl43-f']);
    });
  });
});
