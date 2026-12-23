// A paid read-aloud that could not be played asks web for its coins back (refund-unplayed.js): tried
// again until web takes it; still refused after the last try, one journal line naming the spend and
// one deliveries failure for the alarm. web's own route is a fake here (its test is web's
// app/api/internal/coins/refund-unplayed/refundUnplayed.db.test.ts); no network, no waiting.
// Run: node --test refund-unplayed.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createRefundUnplayed } = require('./refund-unplayed');

const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };

function harness(answers) {
  const posts = [];
  const records = [];
  const lines = [];
  const refund = createRefundUnplayed({
    post: async (id) => { posts.push(id); const a = answers[posts.length - 1]; if (a instanceof Error) throw a; return a; },
    record: (path, outcome, d) => { records.push({ path, outcome, ref: d.ref }); },
    log: { warn: (l) => lines.push(l) },
    wait: async () => {},
  });
  return { refund, posts, records, lines };
}

test('web takes it at once → one call, the first answer true, recorded ok', async () => {
  const h = harness([true]);
  assert.equal(await h.refund('spend-1'), true);
  await settle();
  assert.deepEqual(h.posts, ['spend-1']);
  assert.deepEqual(h.records, [{ path: 'coins/refund-unplayed', outcome: 'ok', ref: 'spend-1' }]);
  assert.deepEqual(h.lines, []);
});

test('web unreachable, then takes it → tried again until it does, no failure line', async () => {
  const h = harness([new Error('ECONNREFUSED'), false, true]);
  assert.equal(await h.refund('spend-2'), false, 'the first try failed');
  await settle();
  assert.deepEqual(h.posts, ['spend-2', 'spend-2', 'spend-2']);
  assert.deepEqual(h.records, [{ path: 'coins/refund-unplayed', outcome: 'ok', ref: 'spend-2' }]);
  assert.deepEqual(h.lines, []);
});

test('every try fails → four tries, one line naming the spend, one failure for the alarm', async () => {
  const h = harness([false, false, new Error('timeout'), false]);
  await h.refund('spend-3');
  await settle();
  assert.equal(h.posts.length, 4);
  assert.deepEqual(h.lines, ['[refund] paid read-aloud or sound clip not played and its refund failed: spend spend-3']);
  assert.deepEqual(h.records, [{ path: 'coins/refund-unplayed', outcome: 'unexplained', ref: 'spend-3' }]);
});

test('the real request: web\'s route, the internal secret as a bearer, only the spend id in the body', async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); res.end('{"ok":true}'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const saved = { url: process.env.WEB_INTERNAL_URL, secret: process.env.STREAM_API_SECRET };
  t.after(() => {
    for (const [k, v] of [['WEB_INTERNAL_URL', saved.url], ['STREAM_API_SECRET', saved.secret]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  process.env.WEB_INTERNAL_URL = `http://127.0.0.1:${server.address().port}/`;
  process.env.STREAM_API_SECRET = 'made-up-secret';
  const records = [];
  const refund = createRefundUnplayed({ record: (p, o) => records.push(o), log: { warn() {} } });
  assert.equal(await refund('spend-4'), true);
  assert.deepEqual(seen, [{ url: '/api/internal/coins/refund-unplayed', auth: 'Bearer made-up-secret', body: { spendId: 'spend-4' } }]);
});
