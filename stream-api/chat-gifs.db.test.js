// Against a REAL Postgres (v199): a Twitch GIF line through POST /chat is stored with its GIF map, the
// address exactly as Twitch gave it, broadcast, and replayed in the socket's `history`; an address
// outside the GIF rule never reaches the row. The site's own line (/chat/native) carries the same
// map, and an encrypted one never does. Fixtures are scoped to `gift`-prefixed ids and removed before
// and after.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test chat-gifs.db.test.js
'use strict';

process.env.BOT_MATRIX_ID = process.env.BOT_MATRIX_ID || '@helperbot:site.test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createChat } = require('./chat');
const { makeHistoryCache } = require('./ws-hub');
const { _resetIngestPause } = require('./ingest-pause');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const CANON = 'giftest00001';
const KATE = '@gift-kate:site.test';
const ID = 'joSNxeswxuc74Juo8X';
const GIF_URL = `https://media4.giphy.com/media/${ID}/giphy.gif?cid=ecf05e47a1b2c3d4&rid=giphy.gif&ct=g`;
const TEXT = '[Y A Y Yes GIF by Made Up Studio ]';

function instance(pool) {
  _resetIngestPause();
  const frames = [];
  const msgBuffer = [];
  const chat = createChat({
    pool, resolveOrCreate: async () => CANON, resolveCanonical: async () => null,
    pollEngine: { active: () => false, vote: async () => {} }, msgBuffer,
    broadcast: (m) => frames.push(m), bufferPush: (m) => msgBuffer.push(m),
  });
  const routes = {};
  const reg = (method) => (p, ...h) => { routes[`${method} ${p}`] = h[h.length - 1]; };
  chat.registerChatRoutes(
    { post: reg('POST'), get: reg('GET'), patch: reg('PATCH'), delete: reg('DELETE'), put: reg('PUT') },
    { requireInternal: (req, res, next) => next(), wrap: (fn) => fn },
  );
  const call = (route) => async (body) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await routes[route]({ body, ip: '127.0.0.1' }, res);
    return res;
  };
  return {
    frames, chat: call('POST /chat'), native: call('POST /chat/native'),
    history: () => JSON.parse(makeHistoryCache(msgBuffer).get()).messages,
  };
}

const twitchLine = (gifs, n) => ({
  platform: 'twitch', userId: '4242', username: 'casey', message: TEXT, gifs, platformMsgId: `gift-${n}`,
});

test('GIFs in chat against the real schema', async (t) => {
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
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [KATE]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [KATE]);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'casey')`, [CANON]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'kate')`, [KATE]);
  const stored = async (id) => (await pool.query(`SELECT gifs FROM stream.chat_log WHERE id = $1`, [id])).rows[0].gifs;

  await t.test('a Twitch GIF: the row, the broadcast and the history carry the exact address', async () => {
    const api = instance(pool);
    const res = await api.chat(twitchLine({ [TEXT]: { id: ID, url: GIF_URL } }, 1));
    assert.equal(res.statusCode, 200);
    assert.ok(Number.isInteger(res.body.id), 'the line was stored');
    assert.deepEqual(await stored(res.body.id), { [TEXT]: { id: ID, url: GIF_URL } });
    const frame = api.frames.find((f) => f.type === 'message');
    assert.equal(frame.message, TEXT, 'the text keeps the placeholder');
    assert.equal(frame.gifs[TEXT].url, GIF_URL);
    const replay = api.history().find((m) => m.id === res.body.id);
    assert.equal(replay.gifs[TEXT].url, GIF_URL, 'a viewer who connects later gets the GIF');
  });

  await t.test('an address outside the rule never reaches the row: another host, http', async () => {
    const api = instance(pool);
    for (const [n, bad] of [[2, `https://evil.example/media/${ID}/giphy.gif`], [3, `http://media4.giphy.com/media/${ID}/giphy.gif`]]) {
      const res = await api.chat(twitchLine({ [TEXT]: { id: ID, url: bad } }, n));
      assert.equal(res.statusCode, 200);
      assert.equal(await stored(res.body.id), null, bad);
    }
    assert.ok(api.frames.every((f) => !f.gifs), 'nor the broadcast');
  });

  await t.test('two GIFs in one line are both kept', async () => {
    const api = instance(pool);
    const second = '[Wave GIF]';
    const url2 = 'https://i.giphy.com/media/abc123/giphy.webp';
    const res = await api.chat({ ...twitchLine({ [TEXT]: { id: ID, url: GIF_URL }, [second]: { id: 'abc123', url: url2 } }, 4), message: `${TEXT} ${second}` });
    assert.deepEqual(await stored(res.body.id), { [TEXT]: { id: ID, url: GIF_URL }, [second]: { id: 'abc123', url: url2 } });
  });

  await t.test('the site\'s own line carries the same map; an encrypted one never does', async () => {
    const api = instance(pool);
    const gifs = { [TEXT]: { id: ID, url: GIF_URL, w: 480, h: 270 } };
    const plain = await api.native({ matrixId: KATE, username: 'kate', message: TEXT, gifs });
    assert.equal(plain.body.ok, true);
    const row = (await pool.query(`SELECT gifs FROM site.chat_messages WHERE id = $1`, [plain.body.id])).rows[0];
    assert.deepEqual(row.gifs, gifs);
    assert.deepEqual(api.history().find((m) => m.id === plain.body.id).gifs, gifs);
    const hidden = await api.native({ matrixId: KATE, username: 'kate', message: 'scrambled', encryptedText: TEXT, gifs });
    const hrow = (await pool.query(`SELECT gifs FROM site.chat_messages WHERE id = $1`, [hidden.body.id])).rows[0];
    assert.equal(hrow.gifs, null);
    assert.equal(api.history().find((m) => m.id === hidden.body.id).gifs, undefined);
  });
});
