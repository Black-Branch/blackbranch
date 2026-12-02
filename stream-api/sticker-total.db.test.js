// After a refused boost is refunded, the sticker returns to what was paid ON SCREEN (task 113b).
// The web's release stores the sticker's total again (web/app/lib/stickerBoostRelease.ts); then it
// asks POST /chat/sticker-total, ids only, to re-read the row: the buffered copy is corrected in place
// (its seq moves, so a resuming socket gets it; the cached full frame is dropped, so a new one does)
// and a `stickerTotal` frame tells live viewers the size, with no move and no entrance. A call that
// finds nothing new to say sends nothing; an unknown sticker is a quiet no.
// Against a REAL Postgres and real sockets: one hub, one server, one viewer per case.
// Run: SQL_PARSE_DATABASE_URL=postgres://… node --test sticker-total.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');
const { Pool } = require('pg');
const { createWsHub } = require('./ws-hub');
const { registerChatMod } = require('./chat-mod');
const { STICKER_TOTAL } = require('./stickerTotal.generated');
const { NATIVE_PLATFORM } = require('./native-platform');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const WHO = '@t113b-total-viewer:site.test';
const BASE = STICKER_TOTAL.BASE;

const needDb = (t) => {
  if (URL) return false;
  assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
  t.skip('SQL_PARSE_DATABASE_URL not set');
  return true;
};

/** A real database with one boosted sticker, a real hub holding its buffered copy, and the route. */
async function fixture(t) {
  const pool = new Pool({ connectionString: URL, max: 4 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.sticker_boosts WHERE booster_matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [WHO]);
  };
  await clean();
  await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [WHO]);
  const card = { emoteName: 'Look', emoteUrl: 'https://example.test/look.png', username: 'casey', boostCoins: BASE + 50 };
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json) VALUES ($1, '', 'sticker', $2::jsonb) RETURNING id`,
    [WHO, JSON.stringify(card)]);
  const server = http.createServer();
  const hub = createWsHub({ server });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `ws://127.0.0.1:${server.address().port}`;
  const routes = {};
  registerChatMod({ post: (p, ...h) => { routes[p] = h[h.length - 1]; } }, {
    pool, msgBuffer: hub.msgBuffer, broadcast: hub.broadcast, redactBuffered: hub.redactBuffered,
    touchBuffered: hub.touchBuffered, requireInternal: (q, r, n) => n(), wrap: (fn) => fn,
  });
  const line = (n) => ({ type: 'message', platform: 'twitch', id: `t${n}`, username: 'robin', message: `line ${n}` });
  hub.bufferPush(line(1));
  hub.bufferPush({ ...card, type: 'message', platform: 'native', id: Number(id), system: 'sticker' });
  hub.bufferPush(line(2));
  t.after(async () => {
    hub.wss.clients.forEach((c) => c.terminate());
    hub.wss.close();
    await new Promise((r) => server.close(r));
    await clean();
    await pool.end();
  });
  /** What a refused boost's release leaves: the stored total as the rows that stand (here none). */
  const refundTo = (total) => pool.query(
    `UPDATE site.chat_messages SET event_json = event_json || jsonb_build_object('boostCoins', $2::int) WHERE id = $1`, [id, total]);
  const call = async (messageId) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await routes['/chat/sticker-total']({ body: { messageId } }, res);
    return res;
  };
  return { pool, hub, base, id: Number(id), refundTo, call };
}

/** A live viewer: every frame after `hello`, parsed. */
async function viewer(t, url) {
  const ws = new WebSocket(url);
  const frames = [];
  ws.on('message', (d) => frames.push(JSON.parse(String(d))));
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  t.after(() => ws.terminate());
  return { ws, frames, settle: (ms = 150) => new Promise((r) => setTimeout(r, ms)) };
}

const stickerIn = (frames, id) => frames.filter((f) => f.type === 'history').at(-1)?.messages.find((m) => m.platform === 'native' && m.id === id);

test('a refund with no later boost: a connected viewer is told the true size, and nothing moves or replays', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  const v = await viewer(t, f.base);
  await v.settle();
  assert.equal(stickerIn(v.frames, f.id).boostCoins, BASE + 50, 'before: the viewer holds the larger size');
  const before = v.frames.length;
  await f.refundTo(BASE);
  const res = await f.call(f.id);
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { ok: true, changed: true });
  await v.settle();
  const live = v.frames.slice(before);
  assert.deepEqual(live, [{ type: 'stickerTotal', platform: 'native', messageId: f.id, boostCoins: BASE }],
    'one frame, the true size: no stickerMove, no message, no showSticker');
});

test('a viewer who connects after the refund is served the true size, in the same place', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  const early = await viewer(t, f.base);
  await early.settle(); // the full frame is cached now: the call must drop it
  await f.refundTo(BASE);
  await f.call(f.id);
  const late = await viewer(t, f.base);
  await late.settle();
  const h = late.frames.find((x) => x.type === 'history');
  assert.deepEqual(h.messages.map((m) => m.id), ['t1', f.id, 't2'], 'the sticker keeps its place in the buffer');
  assert.equal(stickerIn(late.frames, f.id).boostCoins, BASE);
  assert.equal(stickerIn(late.frames, f.id).emoteName, 'Look', 'the rest of the buffered card is kept');
  // A socket resuming from the early one's position gets the corrected entry as a delta.
  const { epoch, seq } = early.frames.find((x) => x.type === 'history');
  const resumed = await viewer(t, `${f.base}/?since=${seq}&epoch=${epoch}`);
  await resumed.settle();
  const d = resumed.frames.find((x) => x.type === 'history');
  assert.equal(d.delta, true);
  assert.deepEqual(d.messages.map((m) => [m.id, m.boostCoins]), [[f.id, BASE]]);
});

test('a redelivered call changes nothing: no second frame, no new position', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  await f.refundTo(BASE + 20);
  await f.call(f.id);
  const v = await viewer(t, f.base);
  await v.settle();
  const seqBefore = v.frames.find((x) => x.type === 'history').seq;
  const before = v.frames.length;
  const again = await f.call(f.id);
  assert.deepEqual(again.body, { ok: true, changed: false });
  await v.settle();
  assert.deepEqual(v.frames.slice(before), [], 'nothing sent');
  const v2 = await viewer(t, f.base);
  await v2.settle();
  assert.equal(v2.frames.find((x) => x.type === 'history').seq, seqBefore, 'the buffer did not move');
});

test('an unknown sticker, a line that is not a sticker, or a bad id is a quiet no', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  const v = await viewer(t, f.base);
  await v.settle();
  const before = v.frames.length;
  const { rows: [{ id: plain }] } = await f.pool.query(
    `INSERT INTO site.chat_messages (matrix_id, message) VALUES ($1, 'hello') RETURNING id`, [WHO]);
  for (const id of [f.id + 1000000, Number(plain)]) {
    const r = await f.call(id);
    assert.equal(r.code, 200);
    assert.deepEqual(r.body, { ok: true, changed: false });
  }
  for (const bad of [undefined, 'x', -1, 0, 1.5, true, 1e300, '1e3', ' 5', '', [5], { id: 5 }]) {
    assert.equal((await f.call(bad)).code, 400, `refused: ${JSON.stringify(bad)}`);
  }
  await v.settle();
  assert.deepEqual(v.frames.slice(before), []);
});

test('a sticker no longer in the buffer: live viewers are still told (their screen may hold it)', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  f.hub.msgBuffer.splice(0, f.hub.msgBuffer.length);
  const v = await viewer(t, f.base);
  await v.settle();
  const before = v.frames.length;
  await f.refundTo(BASE + 5);
  assert.deepEqual((await f.call(f.id)).body, { ok: true, changed: true });
  await v.settle();
  assert.deepEqual(v.frames.slice(before), [{ type: 'stickerTotal', platform: 'native', messageId: f.id, boostCoins: BASE + 5 }]);
});

test('the sticker\'s id as a numeric string is the same sticker', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  await f.refundTo(BASE + 7);
  assert.deepEqual((await f.call(String(f.id))).body, { ok: true, changed: true });
});

/** Wait until Postgres shows a session waiting for the sticker's advisory lock (never a sleep). */
async function waiterOn(pool, id, ms = 10_000) {
  const until = Date.now() + ms;
  for (;;) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid = $1 AND objsubid = 1`, [id]);
    if (rows[0].n > 0) return true;
    if (Date.now() > until) return false;
    await new Promise((r) => setImmediate(r));
  }
}

test('a delivery holding the sticker\'s lock: the route waits for it, and its frame never carries the older total', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  const v = await viewer(t, f.base);
  await v.settle();
  const before = v.frames.length;
  // A delivery in progress on another connection: the sticker's lock held, a newer total written, not committed.
  const c = await f.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(STICKER_TOTAL.lockSql('$1'), [f.id]);
    await c.query(`UPDATE site.chat_messages SET event_json = event_json || jsonb_build_object('boostCoins', $2::int) WHERE id = $1`, [f.id, BASE + 90]);
    let answered = false;
    const pending = f.call(f.id).then((r) => { answered = true; return r; });
    assert.equal(await waiterOn(f.pool, f.id), true, 'the route waits for the sticker\'s lock');
    assert.equal(answered, false);
    await c.query('COMMIT');
    // The delivery's own frame goes out after its commit (money.js), as here.
    f.hub.bufferReplace({ ...f.hub.msgBuffer.find((b) => b.id === f.id), boostCoins: BASE + 90 });
    f.hub.broadcast({ type: 'stickerMove', platform: NATIVE_PLATFORM, id: f.id, boostCoins: BASE + 90 });
    await pending;
  } finally { c.release(); }
  await v.settle();
  const sizes = v.frames.slice(before).map((x) => x.boostCoins);
  assert.ok(sizes.length >= 1 && sizes.every((n) => n === BASE + 90), `every frame carries the newer total: ${sizes}`);
  assert.equal(f.hub.msgBuffer.find((b) => b.id === f.id).boostCoins, BASE + 90, 'the buffered copy is the newer one');
});
