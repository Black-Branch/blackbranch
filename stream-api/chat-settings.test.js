// POST /chat/settings — the native chat-settings fan-out (slow mode and the room's GIF settings),
// driven through the REAL register function against a fake app (chat-announce.test.js's harness).
// web's Admin Panel saves the setting, then asks for this frame so chats already open follow it.
//
// Run: node --test chat-settings.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerChatMod } = require('./chat-mod');

function harness() {
  const routes = {};
  const app = { post: (path, ...h) => { routes[path] = { middleware: h.slice(0, -1), handler: h[h.length - 1] }; } };
  const sent = [];
  const requireInternal = (req, res, next) => next();
  registerChatMod(app, {
    pool: { query: async () => { throw new Error('no db in this test'); } },
    msgBuffer: [], broadcast: (f) => sent.push(f), redactBuffered: () => {},
    requireInternal, wrap: (fn) => fn,
  });
  const call = async (body) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await routes['/chat/settings'].handler({ body }, res);
    return res;
  };
  return { routes, sent, call, requireInternal };
}

test('the route is behind requireInternal', () => {
  const h = harness();
  assert.ok(h.routes['/chat/settings'].middleware.includes(h.requireInternal));
});

test('a changed GIF gap or rating goes out in the frame, carrying only what changed', async () => {
  const h = harness();
  assert.equal((await h.call({ gifGapSeconds: 45 })).statusCode, 200);
  assert.equal((await h.call({ gifRating: 'g' })).statusCode, 200);
  assert.equal((await h.call({ gifMode: 'everyone', gifGapSeconds: 0, gifRating: 'pg-13' })).statusCode, 200);
  assert.deepEqual(h.sent, [
    { type: 'chat_settings', gifGapSeconds: 45 },
    { type: 'chat_settings', gifRating: 'g' },
    { type: 'chat_settings', gifMode: 'everyone', gifGapSeconds: 0, gifRating: 'pg-13' },
  ]);
});

test('a gap or rating outside the room setting is refused and nothing is sent', async () => {
  const h = harness();
  for (const body of [{ gifGapSeconds: -1 }, { gifGapSeconds: 3601 }, { gifGapSeconds: 1.5 }, { gifGapSeconds: '30' },
    { gifRating: 'nc-17' }, { gifMode: 'all' }, {}, null]) {
    assert.equal((await h.call(body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal(h.sent.length, 0);
});
