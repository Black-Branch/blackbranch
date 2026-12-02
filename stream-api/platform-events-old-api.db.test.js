// The stream-api BEFORE task 112 (chat-mod.js at d8c0f98a: production and every preview.5 install),
// fed exactly what the new stream-ingest sends, against a REAL Postgres: a Kick unban (its own route)
// gets 404 and removes nothing, broadcasts nothing; a ban, timeout or removal with the new fields does
// exactly what the same event without them does there. So stream-ingest may ship before stream-api.
// The old file is a fixture (testlib/fixtures/chat-mod.d8c0f98a.js.txt, compiled in memory: never a
// .js file any scan or route table reads), so this runs in a shallow checkout (CI's depth 1) and in
// the public cut; a separate check pins the fixture to the commit where history exists.
// Run: SQL_PARSE_DATABASE_URL=… node --test platform-events-old-api.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');
const { serially } = require('./testlib/db-serial.js');
const { INGEST_KICK_UNBAN } = require('./testlib/ingest-requests.js');

// A ban, timeout or removal the new ingest sends (the old route with fields the old code ignores),
// pinned on the ingest's side by stream-ingest/platforms/moderation.test.js; and the fields it knew.
const INGEST_BANS = [
  { platform: 'twitch', platformUserId: 'pe-tb1', username: 'pellold', kind: 'ban', at: '2026-11-24T03:00:00.000Z' },
  { platform: 'twitch', platformUserId: 'pe-tb1', username: 'pellold', kind: 'timeout', durationSeconds: 600, at: '2026-11-24T03:00:00.000Z' },
  { platform: 'kick', platformUserId: 'pe-kb1', username: 'pellold', kind: 'ban', byPlatformUserId: '7', byName: 'Gadget', at: '2026-11-24T03:00:00.000Z' },
  { platform: 'kick', platformUserId: 'pe-kb1', username: 'pellold', kind: 'timeout', durationSeconds: 300, byName: 'Gadget' },
  { platform: 'youtube', platformUserId: 'pe-yb1', kind: 'removed' },
];
const OLD_FIELDS = ['platform', 'platformUserId', 'username', 'platformMsgId'];


const URL = process.env.SQL_PARSE_DATABASE_URL || '';

const FIXTURE = path.join(__dirname, 'testlib', 'fixtures', 'chat-mod.d8c0f98a.js.txt');

/** The base commit's chat-mod.js, compiled from the fixture as if it sat beside this file (its one
 *  require, ./native-platform, resolves here). Nothing is written to disk. */
function loadBaseChatMod() {
  const filename = path.join(__dirname, 'chat-mod.d8c0f98a.js');
  const m = new Module(filename, module);
  m.filename = filename;
  m.paths = Module._nodeModulePaths(__dirname);
  m._compile(fs.readFileSync(FIXTURE, 'utf8'), filename);
  return m.exports;
}

test('the fixture is the base commit\'s chat-mod.js, byte for byte (where git history holds it)', (t) => {
  const has = spawnSync('git', ['cat-file', '-e', 'd8c0f98a^{commit}'], { cwd: __dirname });
  if (has.status !== 0) {
    // A shallow checkout (CI's depth 1) or the public cut: the commit is not here to compare with.
    t.skip('d8c0f98a is not in this checkout\'s history');
    return;
  }
  const base = execFileSync('git', ['show', 'd8c0f98a:stream-api/chat-mod.js'], { cwd: __dirname });
  assert.ok(Buffer.compare(fs.readFileSync(FIXTURE), base) === 0, 'testlib/fixtures/chat-mod.d8c0f98a.js.txt is not d8c0f98a:stream-api/chat-mod.js');
});


function fakeRes() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

test('the stream-api at d8c0f98a, fed exactly what the new ingest sends: an unban removes nothing; a ban or timeout does exactly what it did', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const { registerChatMod: registerOld } = loadBaseChatMod();

  const pool = new Pool({ connectionString: URL });
  const ids = [['e112b0000001', 'twitch', 'pe-tb1'], ['e112b0000002', 'kick', 'pe-kb1'], ['e112b0000003', 'youtube', 'pe-yb1']];
  const clean = () => serially(pool, async () => {
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id LIKE 'e112b%'`);
    await pool.query(`DELETE FROM stream.links WHERE platform_id LIKE 'pe-%b1'`);
    await pool.query(`DELETE FROM stream.users WHERE id LIKE 'e112b%'`);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  for (const [id, platform, pid] of ids) {
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Pell')`, [id]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ($1, $2, $3)`, [platform, pid, id]);
    for (let i = 0; i < 2; i++) await pool.query(`INSERT INTO stream.chat_log (platform, user_id, username, message) VALUES ($1, $2, 'pellold', 'a made-up line')`, [platform, id]);
  }
  const routes = {};
  const frames = [];
  const app = { post: (p, ...h) => { routes[p] = h[h.length - 1]; } };
  const quiet = console.log;
  console.log = () => {};
  t.after(() => { console.log = quiet; });
  registerOld(app, { pool, msgBuffer: [], broadcast: (f) => frames.push(f), redactBuffered: () => {}, touchBuffered: () => {}, requireInternal: (q, s, n) => n(), wrap: (fn) => fn });
  // Express answers 404 for a route nobody registered: the old stream-api has no unban route.
  const send = async ({ path: p, body }) => {
    const h = routes[p];
    if (!h) return { statusCode: 404 };
    const res = fakeRes(); await h({ body }, res); return res;
  };
  const flaggedAll = async () => Number((await pool.query(`SELECT count(*)::int AS n FROM stream.chat_log WHERE user_id LIKE 'e112b%' AND is_deleted`)).rows[0].n);

  // The unban: 404, nothing flagged, nothing broadcast.
  const r = await send(INGEST_KICK_UNBAN);
  assert.equal(r.statusCode, 404, 'the old stream-api took the ingest\'s unban');
  assert.equal(await flaggedAll(), 0, 'a Kick unban removed the person\'s lines on the old stream-api');
  assert.deepEqual(frames, [], 'a Kick unban broadcast a purge on the old stream-api');

  // A ban or timeout with the new fields: exactly what the same event without them does there.
  for (const body of INGEST_BANS) {
    const old = Object.fromEntries(Object.entries(body).filter(([k]) => OLD_FIELDS.includes(k)));
    const outcome = async (b) => {
      await pool.query(`UPDATE stream.chat_log SET is_deleted = false WHERE user_id LIKE 'e112b%'`);
      frames.length = 0;
      const res = await send({ path: '/chat/platform-delete', body: b });
      return { status: res.statusCode, body: res.body, flagged: await flaggedAll(), frames: frames.map((f) => ({ ...f, ids: (f.ids || []).length })) };
    };
    const before = await outcome(old);
    assert.ok(before.flagged > 0, `precondition: the old event flags their lines (${JSON.stringify(old)})`);
    assert.deepEqual(await outcome(body), before, `the old stream-api treats the new ${body.platform} ${body.kind} differently`);
  }
});
