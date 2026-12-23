// Against a REAL Postgres (v206): a line read back after a reader's gap (stream-ingest
// platforms/kick.js, `caughtUp` with the time it was said) through POST /chat:
//   • stored once, with its own time, and NOTHING reacts: no broadcast frame (so no bot answer, no
//     sound, no copy onward), nothing in the socket's history buffer;
//   • never stored twice: a platform id already in the store (the socket delivered it) or one the
//     site itself sent there (its own copy) is dropped;
//   • a caught-up line without its id or its time is refused, never stored live by mistake.
// Fixtures are scoped to `cu206`-prefixed ids and removed before and after.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test chat-caught-up.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createChat } = require('./chat');
const { _resetIngestPause } = require('./ingest-pause');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const CANON = 'cu206test001';
const ROBIN = '@cu206-robin:site.test';

function instance(pool) {
  _resetIngestPause();
  const frames = [];
  const msgBuffer = [];
  const chat = createChat({
    pool, resolveOrCreate: async () => CANON, resolveCanonical: async () => null,
    pollEngine: { active: () => true, vote: async () => { throw new Error('a caught-up line voted'); } }, msgBuffer,
    broadcast: (m) => frames.push(m), bufferPush: (m) => msgBuffer.push(m),
  });
  const routes = {};
  const reg = (method) => (p, ...h) => { routes[`${method} ${p}`] = h[h.length - 1]; };
  chat.registerChatRoutes(
    { post: reg('POST'), get: reg('GET'), patch: reg('PATCH'), delete: reg('DELETE'), put: reg('PUT') },
    { requireInternal: (req, res, next) => next(), wrap: (fn) => fn },
  );
  const post = async (body) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await routes['POST /chat']({ body, ip: '127.0.0.1' }, res);
    return res;
  };
  return { frames, msgBuffer, post };
}

const line = (n, extra = {}) => ({ platform: 'kick', userId: '777', username: 'casey', message: `said in the gap ${n}`, platformMsgId: `cu206-${n}`, ...extra });

test('caught-up lines against the real schema', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL, max: 4 });
  const clean = () => serially(pool, async () => {
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = $1`, [CANON]);
    await pool.query(`DELETE FROM stream.user_stats WHERE user_id = $1`, [CANON]);
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [CANON]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [ROBIN]);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'casey')`, [CANON]);
  const rows = async (id) => (await pool.query(`SELECT id, created_at FROM stream.chat_log WHERE platform = 'kick' AND platform_msg_id = $1`, [id])).rows;

  await t.test('stored once with its own time; no frame, no history, no vote', async () => {
    const api = instance(pool);
    const when = '2026-12-01T03:04:05.000Z';
    const res = await api.post(line(1, { caughtUp: true, at: when, message: '2' })); // a poll-option number: never a vote
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.caughtUp, true);
    assert.ok(Number.isInteger(res.body.id), JSON.stringify(res.body));
    const r = await rows('cu206-1');
    assert.equal(r.length, 1);
    assert.equal(r[0].created_at.toISOString(), when);
    assert.deepEqual(api.frames, [], 'nothing broadcast');
    assert.deepEqual(api.msgBuffer, [], 'nothing replayed to a socket');
    const again = await api.post(line(1, { caughtUp: true, at: when, message: '2' }));
    assert.equal(again.body.suppressed, true);
    assert.equal((await rows('cu206-1')).length, 1, 'a second read-back stores nothing');
  });

  await t.test('a line the socket already delivered is not stored again', async () => {
    const api = instance(pool);
    const live = await api.post(line(2));
    assert.ok(Number.isInteger(live.body.id));
    assert.equal(api.frames.length, 1, 'the live line is broadcast');
    const back = await api.post(line(2, { caughtUp: true, at: '2026-12-01T03:04:06Z' }));
    assert.equal(back.body.suppressed, true);
    assert.equal((await rows('cu206-2')).length, 1);
    assert.equal(api.frames.length, 1);
  });

  await t.test("the site's own copy on Kick, read back, is not stored as a viewer's line", async () => {
    const api = instance(pool);
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [ROBIN]);
    const site = (await pool.query(`INSERT INTO site.chat_messages (matrix_id, message, dest_platform) VALUES ($1, 'from the site', 'kick') RETURNING id`, [ROBIN])).rows[0].id;
    await pool.query(`INSERT INTO site.chat_message_platform_copies (site_msg_id, platform, platform_msg_id) VALUES ($1, 'kick', 'cu206-3')`, [site]);
    const back = await api.post(line(3, { caughtUp: true, at: '2026-12-01T03:04:07Z', message: 'from the site' }));
    assert.equal(back.body.suppressed, true);
    assert.equal((await rows('cu206-3')).length, 0);
  });

  await t.test('a caught-up line without its id or its time is refused', async () => {
    const api = instance(pool);
    assert.equal((await api.post(line(4, { caughtUp: true }))).statusCode, 400);
    assert.equal((await api.post(line(5, { caughtUp: true, at: '2026-12-01T03:04:08Z', platformMsgId: undefined }))).statusCode, 400);
    assert.equal((await rows('cu206-4')).length, 0);
    assert.deepEqual(api.frames, []);
  });
});
