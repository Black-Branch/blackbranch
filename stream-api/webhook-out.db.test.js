// The webhook output's queue against real Postgres (webhook-out.js, v177): the subscription filter,
// the signed request, retries on the backoff schedule with a fake clock, a slow endpoint and a burst
// never holding anything up, the queue cap, the log cap, switching off, the routes (refused address,
// the secret shown once), and a restart that resumes the queue. Network and time are injected; the
// database is real, so every statement runs through the driver.

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { Pool } = require('pg');
const { createWebhookOut, RETRY_MS, MAX_TRIES, MAX_PENDING, LOG_KEEP } = require('./webhook-out');
const { encryptSecret, decryptSecret } = require('./instance-config');

const URL_ENV = process.env.SQL_PARSE_DATABASE_URL || '';
const MASTER = crypto.randomBytes(32);
/** id → the signing secret the row was made with (what the Admin page would have shown). */
const SECRETS = {};
const START = Date.UTC(2026, 10, 8, 12, 0, 0);
const quiet = { log() {}, warn() {}, error() {} };

/** A fake clock with the timers webhook-out arms on it. */
function fakeClock() {
  let at = START;
  const timers = new Set();
  return {
    now: () => at,
    setTimer: (fn, ms) => { const t = { fn, due: at + ms }; timers.add(t); return t; },
    clearTimer: (t) => { timers.delete(t); },
    /** Move time and fire what came due. */
    advance(ms) { at += ms; for (const t of [...timers]) if (t.due <= at) { timers.delete(t); t.fn(); } },
    pending: () => timers.size,
  };
}

const lookup = async () => [{ address: '203.0.113.7' }];

async function endpoint(pool, { name = 'Test', url = 'https://hooks.example.test/in', enabled = true, events = ['tip'] } = {}) {
  const { rows: [{ id }] } = await pool.query(`SELECT nextval(pg_get_serial_sequence('stream.webhook_endpoints', 'id'))::text AS id`);
  SECRETS[id] = `bbwh_${crypto.randomBytes(30).toString('base64url')}`;
  await pool.query('INSERT INTO stream.webhook_endpoints (id, name, url, enabled, events, secret_ct) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, name, url, enabled, events, encryptSecret(`webhook-endpoint:${id}`, SECRETS[id], MASTER)]);
  return id;
}
const deliveries = async (pool, id) => (await pool.query(
  'SELECT event, status, tries, last_code, next_at, created_at FROM stream.webhook_deliveries WHERE endpoint_id = $1 ORDER BY created_at, id', [id])).rows;

test('the webhook output against real Postgres', { skip: URL_ENV ? false : 'SQL_PARSE_DATABASE_URL not set' }, async (t) => {
  assert.ok(URL_ENV || !process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI');
  const pool = new Pool({ connectionString: URL_ENV, max: 8 });
  const wipe = () => pool.query('DELETE FROM stream.webhook_endpoints');
  await wipe();
  t.after(async () => { await wipe(); await pool.end(); });

  await t.test('the subscription filter, and a signed request to the address that was judged', async () => {
    await wipe();
    const sent = [];
    const clock = fakeClock();
    const tip = await endpoint(pool, { name: 'Tips', events: ['tip', 'sub'] });
    const subs = await endpoint(pool, { name: 'Subs', events: ['sub'] });
    const off = await endpoint(pool, { name: 'Off', enabled: false, events: ['tip'] });
    const out = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async (req) => { sent.push(req); return { ok: true, code: 204 }; } });
    await out.start();
    out.alert({ platform: 'twitch', eventType: 'superchat', username: 'Casey', takeHome: 7.5, admittedUsd: 7.5, amount: '$10.00',
      input: { amount: 10, currency: 'USD' }, addedSeconds: 90, message: 'hi' });
    await out.__test.idle();
    assert.equal(sent.length, 1, 'only the endpoint taking tips, switched on');
    assert.deepEqual([(await deliveries(pool, subs)).length, (await deliveries(pool, off)).length], [0, 0], 'nothing queued for the others');
    const [req] = sent;
    assert.equal(req.address, '203.0.113.7');
    assert.equal(req.url, 'https://hooks.example.test/in');
    assert.equal(req.headers['X-BlackBranch-Event'], 'tip');
    assert.match(req.headers['X-BlackBranch-Delivery'], /^[0-9a-f-]{36}$/);
    const [, ts, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(req.headers['X-BlackBranch-Signature']);
    assert.equal(Number(ts), Math.floor(START / 1000));
    const expect = crypto.createHmac('sha256', SECRETS[tip]).update(`${ts}.${req.body}`).digest('hex');
    assert.equal(v1, expect, 'the receiver verifies with the secret the Admin page showed');
    const body = JSON.parse(req.body);
    assert.equal(body.type, 'tip');
    assert.equal(body.time, new Date(START).toISOString());
    assert.deepEqual(body.data.money, { takeHomeUsd: 7.5, admittedUsd: 7.5, shown: '$10.00', tier: null, months: null, count: null,
      bits: null, kicks: null, cents: null, amount: 10, currency: 'USD' });
    assert.equal(body.data.from.name, 'Casey');
    assert.equal(body.data.timer.addedSeconds, 90);
    assert.ok(!('amount' in body.data), 'no single "amount" field');
    assert.ok(!JSON.stringify(body).includes('canonical'), 'no canonical id anywhere in the body');
    assert.deepEqual((await deliveries(pool, tip)).map((d) => [d.status, d.tries, d.last_code]), [['delivered', 1, 204]]);
    await out.stop();
  });

  await t.test('retries on the backoff schedule with a fake clock, then failed; failing_since says since when', async () => {
    await wipe();
    const clock = fakeClock();
    let calls = 0;
    const id = await endpoint(pool);
    const out = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async () => { calls++; return { ok: false, code: 503, error: 'answered 503' }; } });
    await out.start();
    out.emit('tip', { message: 'x' });
    await out.__test.idle();
    assert.equal(calls, 1, 'the first try is at once');
    for (let i = 0; i < RETRY_MS.length; i++) {
      const [d] = await deliveries(pool, id);
      assert.equal(new Date(d.next_at).getTime() - clock.now(), RETRY_MS[i], `the wait after try ${i + 1}`);
      clock.advance(RETRY_MS[i] - 1);
      await out.__test.idle();
      assert.equal(calls, i + 1, 'nothing before it is due');
      clock.advance(1);
      await out.__test.idle();
      assert.equal(calls, i + 2, `try ${i + 2} once due`);
    }
    const [d] = await deliveries(pool, id);
    assert.deepEqual([d.status, d.tries, d.last_code, d.next_at], ['failed', MAX_TRIES, 503, null]);
    assert.equal(RETRY_MS.reduce((a, b) => a + b, 0), 61 * 60_000, '5 tries over about an hour');
    const { rows: [e] } = await pool.query('SELECT failing_since FROM stream.webhook_endpoints WHERE id = $1', [id]);
    assert.equal(new Date(e.failing_since).getTime(), START);
    await out.stop();
  });

  await t.test('retry: a failed try, then a good one — delivered on try 2 and the endpoint is ok again', async () => {
    await wipe();
    const clock = fakeClock();
    const answers = [{ ok: false, code: null, error: 'connection refused' }, { ok: true, code: 200 }];
    const id = await endpoint(pool);
    const out = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock, transport: async () => answers.shift() });
    await out.start();
    out.emit('tip', {});
    await out.__test.idle();
    clock.advance(RETRY_MS[0]);
    await out.__test.idle();
    assert.deepEqual((await deliveries(pool, id)).map((d) => [d.status, d.tries]), [['delivered', 2]]);
    const { rows: [e] } = await pool.query('SELECT failing_since FROM stream.webhook_endpoints WHERE id = $1', [id]);
    assert.equal(e.failing_since, null);
    await out.stop();
  });

  // The wake-up race CI hit (task 36): start()'s first pass has already read "nothing due" when the
  // emit's INSERT lands and calls pump(), which found the queue busy and did nothing. The row then went
  // out only on the pass's fallback timer — a 0 ms timer, which a fake clock fires on the next advance,
  // so the first try slid one whole backoff step. Here the order is forced, not hoped for.
  await t.test('a wake-up while the queue is busy is not lost: the first try is at once, the clock unmoved', async () => {
    await wipe();
    const clock = fakeClock();
    let calls = 0;
    const id = await endpoint(pool);
    let selectDone, release;
    const selected = new Promise((r) => { selectDone = r; });
    const gate = new Promise((r) => { release = r; });
    let held = 0, heldRows = -1;
    const racy = {
      query: async (sql, params) => {
        if (!held && /status = 'pending' AND next_at <= \$2/.test(sql)) {
          held++;
          const res = await pool.query(sql, params);
          heldRows = res.rows.length;
          selectDone();
          await gate;
          return res;
        }
        if (/^\s*INSERT INTO stream\.webhook_deliveries/.test(sql)) {
          await selected;
          const res = await pool.query(sql, params);
          setImmediate(release);
          return res;
        }
        return pool.query(sql, params);
      },
    };
    const out = createWebhookOut({ pool: racy, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async () => { calls++; return { ok: true, code: 200 }; } });
    await out.start();
    out.emit('tip', {});
    await out.__test.idle();
    assert.deepEqual([held, heldRows], [1, 0], 'vacuity: the first pass really read "nothing due" before the row landed');
    assert.equal(clock.pending(), 0, 'no fallback timer is left holding the row');
    assert.equal(calls, 1, 'the first try is at once, not on the next clock step');
    assert.deepEqual((await deliveries(pool, id)).map((d) => [d.status, d.tries]), [['delivered', 1]]);
    await out.stop();
  });

  await t.test('restart: what was waiting is sent by the next process', async () => {
    await wipe();
    const clock = fakeClock();
    const id = await endpoint(pool);
    const before = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async () => ({ ok: false, code: 502, error: 'answered 502' }) });
    await before.start();
    before.emit('tip', { message: 'during the outage' });
    await before.__test.idle();
    await before.stop();
    assert.deepEqual((await deliveries(pool, id)).map((d) => [d.status, d.tries]), [['pending', 1]]);
    clock.advance(RETRY_MS[0]);
    const sent = [];
    const after = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async (r) => { sent.push(JSON.parse(r.body).data.message); return { ok: true, code: 200 }; } });
    await after.start();
    await after.__test.idle();
    assert.deepEqual(sent, ['during the outage']);
    assert.deepEqual((await deliveries(pool, id)).map((d) => [d.status, d.tries]), [['delivered', 2]]);
    await after.stop();
  });

  await t.test('a slow endpoint and a burst never hold up the caller or another endpoint', async () => {
    await wipe();
    const clock = fakeClock();
    const slow = await endpoint(pool, { name: 'Slow' });
    const fast = await endpoint(pool, { name: 'Fast' });
    let release;
    const hanging = new Promise((r) => { release = r; });
    const got = { [slow]: 0, [fast]: 0 };
    const out = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async (r) => {
        const id = (await pool.query('SELECT endpoint_id FROM stream.webhook_deliveries WHERE id = $1', [r.headers['X-BlackBranch-Delivery']])).rows[0].endpoint_id;
        got[id]++;
        if (String(id) === slow) await hanging;
        return { ok: true, code: 200 };
      } });
    await out.start();
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < 40; i++) out.emit('tip', { n: i });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 200, `40 emits took ${ms} ms — emit must only queue`);
    const until = Date.now() + 20_000;
    while (got[fast] < 40 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    assert.equal(got[fast], 40, 'the fast endpoint got the whole burst while the slow one sat on its first request');
    assert.equal(got[slow], 1, 'one request in flight per endpoint');
    release();
    await out.__test.idle();
    assert.equal(got[slow], 40);
    await out.stop();
  });

  await t.test('the queue cap drops the newest past MAX_PENDING; the log keeps the newest LOG_KEEP', async () => {
    await wipe();
    const clock = fakeClock();
    const id = await endpoint(pool);
    let ok = false;
    const out = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async () => (ok ? { ok: true, code: 200 } : { ok: false, code: 500, error: 'answered 500' }) });
    await out.start();
    for (let i = 0; i < MAX_PENDING + 25; i++) out.emit('tip', { n: i });
    await out.__test.idle();
    const s = out.__test.endpoints.get(id);
    assert.equal(s.dropped, 25);
    assert.equal((await deliveries(pool, id)).length, MAX_PENDING);
    ok = true;
    clock.advance(RETRY_MS[0]);
    await out.__test.idle();
    const rows = await deliveries(pool, id);
    assert.equal(rows.length, LOG_KEEP, 'the log is capped');
    assert.ok(rows.every((d) => d.status === 'delivered'));
    await out.stop();
  });

  await t.test('switching an endpoint off drops what waits, so switching on never floods old alerts', async () => {
    await wipe();
    const clock = fakeClock();
    const id = await endpoint(pool);
    const out = createWebhookOut({ pool, masterKey: MASTER, lookup, log: quiet, ...clock,
      transport: async () => ({ ok: false, code: 500, error: 'answered 500' }) });
    await out.start();
    const app = express();
    app.use(express.json());
    const router = express.Router();
    out.registerRoutes(router, { requireSecret: (_q, _s, n) => n(), wrap: (fn) => (q, s, n) => Promise.resolve(fn(q, s, n)).catch(n) });
    app.use(router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
    try {
      out.emit('tip', {});
      await out.__test.idle();
      const off = await post(`/webhooks/${id}`, { action: 'update', enabled: false });
      assert.equal(off.status, 200);
      assert.deepEqual((await deliveries(pool, id)).map((d) => d.status), ['dropped']);

      // The routes: a refused address is a 400 with the reason; a good one answers its secret ONCE.
      const bad = await post('/webhooks', { name: 'Loop', url: 'https://127.0.0.1/x', events: ['tip'] });
      assert.equal(bad.status, 400);
      assert.match(bad.body.error, /loopback/);
      const plain = await post('/webhooks', { name: 'Plain', url: 'http://hooks.example.test/', events: ['tip'] });
      assert.match(plain.body.error, /only https/);
      const made = await post('/webhooks', { name: 'Lights', url: 'https://hooks.example.test/a', events: ['tip', 'timer.zero'] });
      assert.equal(made.status, 200);
      assert.match(made.body.secret, /^bbwh_[A-Za-z0-9_-]{40}$/);
      const stored = async (id) => (await pool.query('SELECT secret_ct FROM stream.webhook_endpoints WHERE id = $1', [id])).rows[0].secret_ct;
      const ct = await stored(made.body.endpoint.id);
      assert.ok(!ct.includes(made.body.secret), 'the secret is stored in the clear');
      assert.equal(decryptSecret(`webhook-endpoint:${made.body.endpoint.id}`, ct, MASTER), made.body.secret, 'the stored ciphertext is the secret shown');
      const listed = await (await fetch(`${base}/webhooks`)).json();
      assert.ok(!JSON.stringify(listed).includes(made.body.secret), 'the list never carries a secret');
      assert.deepEqual(listed.events.map((e) => e.id).slice(0, 4), ['sub', 'gift', 'tip', 'cheer']);
      const rotated = await post(`/webhooks/${made.body.endpoint.id}`, { action: 'rotate' });
      assert.notEqual(rotated.body.secret, made.body.secret);
      assert.equal(decryptSecret(`webhook-endpoint:${made.body.endpoint.id}`, await stored(made.body.endpoint.id), MASTER), rotated.body.secret);
      // A rotated-away secret never comes back: the endpoint removed and made again under the SAME id
      // (the sequence set back, as a restore or a reset could) gets a new random one.
      const sameId = made.body.endpoint.id;
      assert.equal((await post(`/webhooks/${sameId}`, { action: 'remove' })).status, 200);
      await pool.query(`SELECT setval(pg_get_serial_sequence('stream.webhook_endpoints', 'id'), $1::bigint - 1, true)`, [sameId]);
      const again = await post('/webhooks', { name: 'Lights', url: 'https://hooks.example.test/a', events: ['tip'] });
      assert.equal(again.body.endpoint.id, sameId, 'vacuity: the id was really reused');
      assert.ok(![made.body.secret, rotated.body.secret].includes(again.body.secret), 'a recreated endpoint reproduced an old secret');
      // A ciphertext copied onto another row does not decrypt there (the id is its authenticated data).
      assert.throws(() => decryptSecret(`webhook-endpoint:${Number(sameId) + 1}`, ct, MASTER));
      const unknown = await post('/webhooks', { name: 'X', url: 'https://hooks.example.test/b', events: ['follow'] });
      assert.equal(unknown.status, 400, 'an event nothing emits cannot be ticked');
      const test1 = await post(`/webhooks/${again.body.endpoint.id}`, { action: 'test' });
      assert.equal(test1.status, 200);
      await out.__test.idle();
      const log = await (await fetch(`${base}/webhooks/${again.body.endpoint.id}/log`)).json();
      assert.deepEqual(log.deliveries.map((d) => [d.event, d.status, d.tries]), [['test', 'pending', 1]]);
    } finally {
      await new Promise((r) => server.close(r));
      await out.stop();
    }
  });
});

// Vacuity anchor: the file was read to its end.
test('vacuity: webhook-out.db.test.js ends here', () => {
  assert.match(fs.readFileSync(path.join(__dirname, 'webhook-out.db.test.js'), 'utf8'), /\/\/ Vacuity anchor: the file was read to its end\./);
});
