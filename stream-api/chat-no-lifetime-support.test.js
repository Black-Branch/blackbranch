'use strict';

// Task 81 (k, 2026-11-11): a chat line's answer and its frame carry no lifetime support total.
// POST /chat used to read user_stats.support (a person's whole ledger, summed) and hand it back to
// the platform reader, which never used it. Executed through the route with a recording pool whose
// row still has the old column, the shape a database answers before the drop migration.
process.env.STREAM_API_SECRET = process.env.STREAM_API_SECRET || 'test-secret-for-no-lifetime';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChat } = require('./chat');

function harness() {
  const frames = [];
  const sqls = [];
  const pool = {
    query: async (sql) => {
      sqls.push(String(sql));
      if (/WITH ins AS/.test(sql)) {
        return { rows: [{ id: 7, karma: 0.6, activity: '12', streams: '3', support: '42.50', first_msg: false }], rowCount: 1 };
      }
      if (/AS first_msg/.test(sql)) return { rows: [{ first_msg: false }], rowCount: 1 };
      return { rows: [{ id: 1 }], rowCount: 1 };
    },
  };
  const chat = createChat({
    pool, resolveOrCreate: async () => '0a1b2c3d4e5f', resolveCanonical: async () => '0a1b2c3d4e5f',
    pronouns: { get: async () => null, set: async () => true, maybeAlejo: () => {} },
    pollEngine: { active: () => false, vote: async () => {} }, msgBuffer: [],
    broadcast: (m) => frames.push(m), bufferPush: () => {},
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
    await new Promise((r) => setImmediate(r));
    return res;
  };
  return { frames, sqls, post };
}

test('POST /chat answers with no lifetime support total, and the line frame carries none', async () => {
  const h = harness();
  const res = await h.post({ platform: 'twitch', userId: 'u1', username: 'casey', message: 'hello there' });
  assert.equal(res.body.id, 7, 'the line was logged');
  assert.equal(res.body.activity, 12, 'the counts the answer has always carried are kept');
  assert.equal(Object.hasOwn(res.body, 'support'), false, 'the answer still has a support field');
  assert.ok(!JSON.stringify(res.body).includes('42.5'), 'the answer carries the lifetime total');
  const frame = h.frames.find((f) => f.type === 'message');
  assert.ok(frame, 'the line was broadcast');
  assert.ok(!JSON.stringify(frame).includes('42.5'), 'the frame carries the lifetime total');
  const insert = h.sqls.find((s) => /WITH ins AS/.test(s));
  assert.ok(insert, 'the insert ran');
  assert.doesNotMatch(insert, /\bs\.support\b/, 'the insert still reads the lifetime total');
});
