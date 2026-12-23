// The after-stream checks (stream-checks.js, migration v206) against a REAL Postgres, through the pg
// driver. What the owner's morning depends on:
//   • each check counts the rows that violate it inside the stream's window, and none on a clean
//     stream (rows before the window never count);
//   • a failing check pushes once per stream (its sentence and a count, never a row's content),
//     however many runs see it, a reopen included;
//   • the schedule on a fake clock: every 15 minutes while open, nothing inside the reopen grace,
//     one final run after it, and a new final run when a reopened stream ends again.
// The site plugin's checks run beside the product's when the plugin is installed.
// Fixtures: streams and rows dated in 2091 under this run's tag, so they are the newest stream and
// no other file's rows fall in the window; deleted before and after.
// Point it at a THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test stream-checks.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createStreamChecks, FAILURES_KEPT } = require('./stream-checks');
const { loadOwnerPlugin } = require('./plugins');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = `t206${process.pid}x${Date.now().toString(36)}`;
const MIN = 60_000;
const BASE = Date.UTC(2091, 0, 1) + (process.pid % 1000) * 86_400_000;
const at = (m) => new Date(BASE + m * MIN);

test('after-stream checks against real Postgres', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL, max: 3 });
  // made-up platforms, so the copies checks read only ours
  const p1 = `${TAG}a`, p2 = `${TAG}b`, p3 = `${TAG}c`, p4 = `${TAG}d`;
  const clean = async () => {
    await pool.query('DELETE FROM stream.sessions WHERE stream_id LIKE $1', [`${TAG}%`]);
    await pool.query('DELETE FROM stream.unpriced_support WHERE username = $1', [TAG]);
    await pool.query('DELETE FROM stream.support_reversal_holds WHERE ref = $1', [TAG]);
    await pool.query('DELETE FROM site.payment_reversals WHERE ref = $1', [TAG]);
    await pool.query('DELETE FROM site.users WHERE matrix_id = $1', [`@${TAG}:site.test`]); // its sessions and lines go with it
    await pool.query('DELETE FROM stream.delivery_paths WHERE path = ANY($1)', [[p1, p2, p3, p4].map((p) => `chat-copy/${p}`)]);
    await pool.query('DELETE FROM stream.reader_gaps WHERE platform = $1', [p1]);
    await pool.query('DELETE FROM site.ai_usage WHERE slot_id = $1', [TAG]);
    await pool.query('DELETE FROM stream.bot_responses WHERE model = $1', [TAG]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const owner = loadOwnerPlugin();
  const extraChecks = owner?.streamChecks || [];
  const pushes = [];
  let clock = BASE;
  const checks = createStreamChecks({
    pool, extraChecks, now: () => clock, log: { log() {}, warn(l) { throw new Error(l); } },
    notify: (key, title, message) => pushes.push({ key, title, message }),
  });
  const tickAt = (m) => { clock = BASE + m * MIN; return checks.tick(); };
  const lastRun = async (id) => (await pool.query('SELECT * FROM stream.stream_check_runs WHERE stream_id = $1', [id])).rows[0];
  const counts = (run) => Object.fromEntries(run.results.map((r) => [r.name, r.n]));

  /** One violating row per check at minute `m` (inside or outside a window). */
  async function seed(m) {
    const ts = at(m);
    await pool.query(`INSERT INTO stream.unpriced_support (platform, username, amount_native, currency, created_at) VALUES ('kick', $1, 5, 'EUR', $2)`, [TAG, ts]);
    await pool.query(`INSERT INTO stream.support_reversal_holds (event_id, ref, status, created_at) VALUES ($1, $2, 'cancelled', $3)`, [`${TAG}${m}`, TAG, ts]);
    await pool.query(`INSERT INTO site.payment_reversals (ref, status, created_at) VALUES ($1, 'cancelled', $2)`, [TAG, ts]);
    await pool.query(`INSERT INTO site.user_sessions (matrix_id, mx_device_id, created_at, signed_in_at) VALUES ($1, $2, $3, NULL)`, [`@${TAG}:site.test`, `DEV${m}`, ts]);
    // Line one wanted on two platforms: a copy reached p1, nothing (no copy, no failure) on p2 → one lost.
    const one = (await pool.query(`INSERT INTO site.chat_messages (matrix_id, message, dest_platforms, created_at) VALUES ($1, 'hello there', $2, $3) RETURNING id`,
      [`@${TAG}:site.test`, `${p1},${p2}`, ts])).rows[0].id;
    await pool.query(`INSERT INTO site.chat_message_platform_copies (site_msg_id, platform, platform_msg_id) VALUES ($1, $2, 'x1')`, [one, p1]);
    // Line two wanted on p2 alone, its failure recorded (unexplained): not lost, but one failed copy.
    const two = (await pool.query(`INSERT INTO site.chat_messages (matrix_id, message, dest_platform, created_at) VALUES ($1, 'hi again', $2, $3) RETURNING id`,
      [`@${TAG}:site.test`, p2, ts])).rows[0].id;
    await pool.query(`INSERT INTO stream.delivery_paths (path) VALUES ($1) ON CONFLICT DO NOTHING`, [`chat-copy/${p2}`]);
    await pool.query(`INSERT INTO stream.delivery_failures (path, at, class, code, ref) VALUES ($1, $2, 'unexplained', 'http_503', $3)`, [`chat-copy/${p2}`, ts, String(two)]);
    // A copy refused with the platform's own named reason (YouTube's daily allowance): not counted.
    await pool.query(`INSERT INTO stream.delivery_failures (path, at, class, code, ref) VALUES ($1, $2, 'unexplained', 'youtube.quota', $3)`, [`chat-copy/${p2}`, ts, String(two)]);
    await pool.query(`INSERT INTO stream.reader_gaps (platform, from_at, to_at, why) VALUES ($1, $2, $3, 'close 1006')`, [p1, ts, new Date(ts.getTime() + MIN)]);
    await pool.query(`INSERT INTO site.ai_usage (day, slot_id, connection_id, model, calls, errors) VALUES ($1, $2, 'conn', 'm', 3, 2)`, [ts.toISOString().slice(0, 10), TAG]);
    await pool.query(`INSERT INTO stream.bot_responses (trigger_kind, response_text, model, created_at) VALUES ('mention', 'I appreciate the question, but no.', $1, $2)`, [TAG, ts]);
  }

  const A = `${TAG}a`;
  await pool.query('INSERT INTO site.users (matrix_id) VALUES ($1)', [`@${TAG}:site.test`]);
  await pool.query('INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)', [A, at(0)]);
  await seed(5);

  await t.test('a seeded stream: every check counts its violating rows; each failing check pushes once', async () => {
    assert.equal(await tickAt(20), 'live');
    const run = await lastRun(A);
    assert.equal(run.final, false);
    const want = {
      'unpriced-support': 1, 'reversal-holds': 1, 'payment-reversals': 1, 'sessions-unsigned': 1,
      'copies-unrecorded': 1, 'copies-failed': 1, 'reader-gaps': 1,
      ...(extraChecks.length ? { 'ai-errors': 2, 'bot-refusals': 1 } : {}),
    };
    assert.deepEqual(counts(run), want);
    assert.equal(pushes.length, Object.keys(want).length, 'one push per failing check');
    assert.equal(new Set(pushes.map((p) => p.key)).size, pushes.length);
    for (const p of pushes) {
      assert.match(p.message, /^[A-Z][^:]+: \d+\. The Admin Panel's Doctor has the detail\.$/);
      assert.ok(!/hello|hi again|appreciate|site\.test/.test(p.message), 'no row content in a push');
    }
  });

  await t.test('the schedule: 15 minutes while live, the grace, one final run, a reopen and a second end — no second push', async () => {
    const n = pushes.length;
    assert.equal(await tickAt(25), null, 'inside 15 minutes of the last run');
    assert.equal(await tickAt(36), 'live');
    await pool.query('UPDATE stream.sessions SET ended_at = $2 WHERE stream_id = $1', [A, at(40)]);
    assert.equal(await tickAt(42), null, 'inside the reopen grace');
    assert.equal(await tickAt(46), 'final');
    const fin = await lastRun(A);
    assert.equal(fin.final, true);
    assert.equal(fin.window_end.getTime(), at(40).getTime());
    assert.equal(await tickAt(50), null, 'one final run');
    await pool.query('UPDATE stream.sessions SET ended_at = NULL WHERE stream_id = $1', [A]); // reopened
    assert.equal(await tickAt(52), null);
    assert.equal(await tickAt(62), 'live');
    await pool.query('UPDATE stream.sessions SET ended_at = $2 WHERE stream_id = $1', [A, at(65)]);
    assert.equal(await tickAt(71), 'final', 'a new end is a new final run');
    assert.equal((await lastRun(A)).window_end.getTime(), at(65).getTime());
    assert.equal(await tickAt(72), null);
    assert.equal(pushes.length, n, 'still once per stream');
  });

  await t.test('a clean stream: every check passes, rows before its start do not count, nothing is pushed', async () => {
    const n = pushes.length;
    const B = `${TAG}b`;
    await pool.query('INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)', [B, at(24 * 60)]);
    assert.equal(await tickAt(24 * 60 + 20), 'live');
    const run = await lastRun(B);
    assert.ok(run.results.length >= 7);
    assert.ok(run.results.every((r) => r.n === 0), JSON.stringify(run.results));
    assert.equal(pushes.length, n);
  });

  // stream.record_delivery keeps the newest FAILURES_KEPT failures per path: on a path that holds that
  // many, a line older than its oldest kept failure may have had its failure pruned, so it is not judged.
  await t.test('copies-unrecorded: a pruned path judges only the lines its kept failures can answer for', async () => {
    const C = `${TAG}c`, d = 2 * 24 * 60;
    await pool.query('INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)', [C, at(d)]);
    const line = async (platform, m) => (await pool.query(
      `INSERT INTO site.chat_messages (matrix_id, message, dest_platform, created_at) VALUES ($1, 'a line', $2, $3) RETURNING id`,
      [`@${TAG}:site.test`, platform, at(m)])).rows[0].id;
    await pool.query(`INSERT INTO stream.delivery_paths (path) VALUES ($1), ($2) ON CONFLICT DO NOTHING`, [`chat-copy/${p3}`, `chat-copy/${p4}`]);
    // p3: the full FAILURES_KEPT refusals, the oldest at minute d+30 (the ones before it were pruned).
    await pool.query(
      `INSERT INTO stream.delivery_failures (path, at, class, code, ref)
       SELECT $1, $2::timestamptz + (g * interval '1 second'), 'refused', 'youtube.quota', 'gone' || g FROM generate_series(0, $3 - 1) g`,
      [`chat-copy/${p3}`, at(d + 30), FAILURES_KEPT]);
    await line(p3, d + 10); // before the oldest kept failure: its own may have been pruned
    await line(p3, d + 12);
    await line(p3, d + 40); // inside the kept span with no failure: lost without a trace
    // p4: never pruned (two failures kept, both newer): an older missed line is still judged.
    await pool.query(`INSERT INTO stream.delivery_failures (path, at, class, code, ref) VALUES ($1, $2, 'refused', 'x', 'a'), ($1, $2, 'refused', 'x', 'b')`,
      [`chat-copy/${p4}`, at(d + 30)]);
    await line(p4, d + 10);
    assert.equal(await tickAt(d + 60), 'live');
    assert.equal(counts(await lastRun(C))['copies-unrecorded'], 2);
  });
});
