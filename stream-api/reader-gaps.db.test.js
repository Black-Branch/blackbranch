// A chat reader's stretch without its socket (migration v206) against a REAL Postgres, through the
// pg driver and deliveries.js's own route and sweep. What the owner's phone depends on:
//   • POST /deliveries/record on reader/<platform>: one unexplained result starts the stretch; the
//     success that ends it, carrying the stretch, writes one stream.reader_gaps row (from, to, why);
//   • one failure is not an alarm by the delivery rules; the sweep alarms the path once it has
//     failed for 3 minutes while a stream is open — one push, then one quiet push when it reads again;
//   • not while no stream is open.
// Fixtures: paths reader/<tag>…, a session under the tag; deleted before and after.
// Point it at a THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test reader-gaps.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createDeliveries } = require('./deliveries');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = `t206r${process.pid}x${Date.now().toString(36)}`;

test('reader gaps against real Postgres', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL, max: 3 });
  const clean = async () => {
    await pool.query('DELETE FROM stream.delivery_paths WHERE split_part(path, \'/\', 2) LIKE $1', [`${TAG}%`]);
    await pool.query('DELETE FROM stream.reader_gaps WHERE platform LIKE $1', [`${TAG}%`]);
    await pool.query('DELETE FROM stream.sessions WHERE stream_id = $1', [TAG]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const pushes = [];
  const d = createDeliveries({ pool, notify: (key, title, message) => pushes.push({ key, title, message }), log: { warn(l) { throw new Error(l); } } });
  let handler = null;
  d.registerRoutes({ post: (p, _auth, h) => { if (p === '/deliveries/record') handler = h; } }, { requireInternal: null, wrap: (f) => f });
  const post = async (body) => {
    let status = 0;
    await handler({ body }, { status(s) { status = s; return this; }, json() {} });
    return status;
  };
  const settle = async (fn) => { for (let i = 0; i < 50; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } return null; };
  const row = async (p) => (await pool.query('SELECT * FROM stream.delivery_paths WHERE path = $1', [p])).rows[0];
  const mine = (p) => pushes.filter((x) => x.key.endsWith(p.replace('/', '.')));
  /** As if the stretch began `min` minutes ago. */
  const backdate = (p, min) => pool.query(`UPDATE stream.delivery_paths SET failing_since = now() - make_interval(mins => $2) WHERE path = $1`, [p, min]);

  await t.test('while live: a stretch alarms after 3 minutes, once; its end recovers once and writes the gap row', async () => {
    await pool.query('INSERT INTO stream.sessions (stream_id) VALUES ($1)', [TAG]);
    const plat = `${TAG}k`;
    const p = `reader/${plat}`;
    assert.equal(await post({ path: p, outcome: 'unexplained', code: 'no-socket', error: 'close 1006' }), 202);
    await settle(async () => (await row(p))?.failing_since);
    assert.equal((await row(p)).pending_alarm, null, 'one failure is not an alarm by the delivery rules');
    await backdate(p, 2);
    await d.sweep();
    assert.equal(mine(p).length, 0, 'two minutes is not three');
    await backdate(p, 4);
    await d.sweep();
    await d.sweep();
    assert.equal(mine(p).length, 1, 'one push');
    assert.equal(mine(p)[0].title, 'Chat reader down');
    assert.match(mine(p)[0].message, new RegExp(`^${p}: no chat read for 4 min while live\\.`));

    const from = new Date(Date.now() - 4 * 60_000).toISOString(), to = new Date().toISOString();
    assert.equal(await post({ path: p, outcome: 'ok', gap: { from, to, why: 'close 1006' } }), 202);
    const gap = await settle(async () => (await pool.query('SELECT * FROM stream.reader_gaps WHERE platform = $1', [plat])).rows[0]);
    assert.ok(gap, 'the gap row');
    assert.deepEqual([gap.from_at.toISOString(), gap.to_at.toISOString(), gap.why], [from, to, 'close 1006']);
    await settle(async () => (await row(p)).pending_alarm === 'recover');
    await d.sweep();
    assert.deepEqual(mine(p).map((x) => x.title), ['Chat reader down', 'Chat reader back']);
    assert.equal((await row(p)).alarmed_since, null);
  });

  await t.test('a gap is written only for a reader path with a readable stretch', async () => {
    const plat = `${TAG}s`;
    await post({ path: `token/${plat}`, outcome: 'ok', gap: { from: new Date().toISOString(), to: new Date().toISOString() } });
    await post({ path: `reader/${plat}`, outcome: 'ok', gap: { from: 'yesterday', to: new Date().toISOString() } });
    await post({ path: `reader/${plat}`, outcome: 'ok', gap: { from: new Date().toISOString(), to: new Date(Date.now() - 60_000).toISOString() } });
    await settle(async () => (await row(`reader/${plat}`))?.last_ok_at);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM stream.reader_gaps WHERE platform = $1', [plat])).rows[0].n, 0);
  });

  // The batch 13 review: a reader that recorded a drop and was then switched off for good stayed
  // failing, and pushed "Chat reader down" at the next stream.
  await t.test('a reader switched off mid-stretch is retired: no push at the next stream, and only a reader path retires', async () => {
    const p = `reader/${TAG}x`;
    await post({ path: p, outcome: 'unexplained', code: 'no-socket', error: 'close 1006' });
    await settle(async () => (await row(p))?.failing_since);
    await backdate(p, 4);
    assert.equal(await post({ path: p, outcome: 'retired' }), 202);
    await settle(async () => (await row(p)).failing_since === null);
    await d.sweep(); // a stream is still open (the first case's)
    assert.equal(mine(p).length, 0, 'nothing pushed');
    const r = await row(p);
    assert.deepEqual([r.failing_since, r.fail_streak, r.alarmed_since, r.pending_alarm], [null, 0, null, null]);
    assert.equal(await post({ path: `token/${TAG}x`, outcome: 'retired' }), 400, 'only a chat reader retires');
  });

  await t.test('with no stream open, a long stretch does not alarm', async (tt) => {
    await pool.query('UPDATE stream.sessions SET ended_at = now() WHERE stream_id = $1', [TAG]);
    const open = (await pool.query('SELECT count(*)::int AS n FROM stream.sessions WHERE ended_at IS NULL')).rows[0].n;
    if (open) { tt.skip(`another stream is open in this database (${open})`); return; }
    const p = `reader/${TAG}o`;
    await post({ path: p, outcome: 'unexplained', code: 'no-socket' });
    await settle(async () => (await row(p))?.failing_since);
    await backdate(p, 30);
    await d.sweep();
    assert.equal(mine(p).length, 0);
    assert.equal((await row(p)).alarmed_since, null);
  });
});
