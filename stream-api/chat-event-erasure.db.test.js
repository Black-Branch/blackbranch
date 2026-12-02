// A money credit for a person whose account is being deleted, or is deleted, is credited as nobody's
// (task 108 fix round, the lead's item 8).
//
// "Delete my account" (web accountDeletion.ts) stamps the deletion's ATTEMPT under the account's
// `billing:viewer:<id>` lock, then asks this process to erase the stream side (account-erase.js, which
// takes the same lock first), then erases the site. web's credit for a payment of theirs — sent before
// the deletion began, retried, or swept — could reach /chat/event at any point of that: before the
// stream erase it lands named and the erase takes the name off; AFTER it, it used to put the name back
// (a support_events row under their name, a link to their account, a card). Now /chat/event holds the
// same lock for every account a money body names, and under it reads whether that account is deleted
// or being deleted (config/deletion-in-progress.mjs): if so the body goes on without them
// (config/erased-payer.mjs). Either the credit commits first and the erase finds it, or the deletion's
// attempt is stamped first and the credit sees it. A failed deletion ends its attempt: the person is
// themselves again; a second Delete is a new attempt, the same rule.
//
// Run: SQL_PARSE_DATABASE_URL=postgres://… node --test chat-event-erasure.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { createIdentity } = require('./identity');
const { createAlert } = require('./alert');
const { createMoney, makeRecordSupport, makeRecordUnpriced } = require('./money');
const economics = require('./economics');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = 't108erase';

test('a credit naming an account being deleted: credited as nobody, in every interleaving', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL, max: 8 });
  const clean = () => serially(pool, async () => {
    const users = (await pool.query(
      `SELECT DISTINCT user_id FROM stream.support_events WHERE event_id LIKE '%${TAG}%'`)).rows.map((r) => r.user_id);
    await pool.query(`DELETE FROM stream.support_events WHERE event_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM stream.unpriced_support WHERE event_id LIKE '%${TAG}%'`);
    const linked = (await pool.query(`SELECT canonical FROM stream.links WHERE platform_id LIKE '%${TAG}%'`)).rows.map((r) => r.canonical);
    const all = [...new Set([...users, ...linked])];
    if (all.length) {
      await pool.query(`DELETE FROM stream.user_stats WHERE user_id = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.nameidx WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [all]);
      await pool.query(`DELETE FROM site.platform_links WHERE canonical_id = ANY($1)`, [all]);
      await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [all]);
    }
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM site.account_deletions WHERE matrix_id LIKE '%${TAG}%'`);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE '%${TAG}%'`);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  const liveState = async () => ({ live: false, streamId: null });
  const identity = createIdentity({ pool, requestAggregateRefresh: () => {} });
  /** One stream-api process. `atResolve`: awaited where the payer's identity is resolved — inside the
   *  request, before its ledger row is written. */
  const proc = (atResolve = async () => {}) => {
    const seen = { cards: [] };
    const alert = createAlert({
      broadcast: () => {}, bufferPush: () => {}, obs: { playSound: async () => {} }, tts: { speak: () => {} },
      outputs: { alert: () => {} },
      supportBar: { add: () => ({ deltaSeconds: 0 }) },
      logSupport: makeRecordSupport({ pool, resolveOrCreate: async (...a) => { await atResolve(); return identity.resolveOrCreate(...a); }, liveState }),
      logUnpriced: makeRecordUnpriced({ pool, liveState }), persistCard: async () => null,
    });
    const money = createMoney({
      pool, economics, alert, broadcast: (m) => { if (m.type === 'message') seen.cards.push(m); }, bufferPush: () => {},
      persistEventCard: async () => 1, maskBlacklist: (s) => s, getStreamId: async () => null,
    });
    const routes = {};
    money.registerMoneyRoutes(
      { post: (p, ...h) => { routes[p] = h[h.length - 1]; }, get: () => {} },
      { requireInternal: (_q, _s, n) => n(), requireSecret: (_q, _s, n) => n(), wrap: (fn) => fn });
    const post = async (body) => {
      const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      const saved = { log: console.log, warn: console.warn, error: console.error };
      console.log = () => {}; console.warn = () => {}; console.error = () => {};
      try { await routes['/chat/event']({ body }, res); } finally { Object.assign(console, saved); }
      return res;
    };
    return { post, seen };
  };
  let n = 0;
  const person = async (name) => {
    const id = `@${TAG}-${++n}-${randomUUID().slice(0, 6)}:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $2)`, [id, name]);
    return id;
  };
  const START = `INSERT INTO site.account_deletions (matrix_id, attempt_started_at, attempt_id) VALUES ($1, now(), $2)
    ON CONFLICT (matrix_id) DO UPDATE SET attempt_started_at = now(), attempt_id = $2, attempt_ended_at = NULL, attempt_outcome = NULL`;
  const tip = (who, name, key) => ({ kind: 'donation', spendId: `donation:cs_${TAG}_${key}`, donor: name, donorMatrixId: who, payerMatrixId: null,
    anonymous: false, tipIdentity: 'account', usernameColor: '#ff0000', usernameStyle: null, amount: 500, currency: 'usd', message: `words of ${name}` });
  const ledger = async (key) => (await pool.query(
    `SELECT e.username, l.platform_id FROM stream.support_events e LEFT JOIN stream.links l ON l.canonical = e.user_id
      WHERE e.event_id = $1`, [`alert:native:donation:donation:cs_${TAG}_${key}`])).rows;
  const linksOf = async (who) => Number((await pool.query(`SELECT count(*)::int AS n FROM stream.links WHERE platform_id = $1`, [who])).rows[0].n);
  const within = (p, ms) => Promise.race([p.then(() => 'done', () => 'done'), new Promise((r) => setTimeout(() => r('waiting'), ms))]);
  const nobody = async (key, who, name, p) => {
    const rows = await ledger(key);
    assert.equal(rows.length, 1, `${key}: credited once`);
    assert.equal(rows[0].username, 'Anonymous', `${key}: the ledger row names nobody`);
    assert.ok(!rows[0].platform_id, `${key}: no identity linked to the row`);
    assert.equal(await linksOf(who), 0, `${key}: no link to their account was made`);
    const card = JSON.stringify(p.seen.cards.at(-1) ?? {});
    assert.ok(!card.includes(who) && !card.includes(name), `${key}: the card names nobody: ${card}`);
  };

  await t.test('a deletion in progress (its attempt stamped): the credit lands as nobody', async () => {
    const who = await person('Casey Going');
    await pool.query(START, [who, randomUUID()]);
    const p = proc();
    const r = await p.post(tip(who, 'Casey Going', 'going'));
    assert.equal(r.statusCode, 200);
    await nobody('going', who, 'Casey Going', p);
  });

  await t.test('a deleted account: the credit lands as nobody', async () => {
    const who = await person('Casey Gone');
    await pool.query(`UPDATE site.users SET deleted_at = now(), display_name = 'Deleted account' WHERE matrix_id = $1`, [who]);
    const p = proc();
    await p.post(tip(who, 'Casey Gone', 'gone'));
    await nobody('gone', who, 'Casey Gone', p);
  });

  await t.test('the deletion first: the credit waits for its lock, then sees the attempt', async () => {
    const who = await person('Casey First');
    const c = await pool.connect();
    let order;
    let sent;
    const p = proc();
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`billing:viewer:${who}`]);
      sent = p.post(tip(who, 'Casey First', 'first'));
      order = await within(sent, 800);
      await c.query(START, [who, randomUUID()]);
      await c.query('COMMIT');
    } finally { c.release(); }
    await sent;
    assert.equal(order, 'waiting', 'the credit waited for the deletion\'s lock');
    await nobody('first', who, 'Casey First', p);
  });

  await t.test('the credit first: the deletion waits until the credit is written, and its erase then finds it', async () => {
    const who = await person('Casey Early');
    let reached, release;
    const atResolve = new Promise((r) => { reached = r; });
    const gate = new Promise((r) => { release = r; });
    const p = proc(async () => { reached(); await gate; });
    const sent = p.post(tip(who, 'Casey Early', 'early'));
    await atResolve; // the request is running, its ledger row not written yet
    const c = await pool.connect();
    let order;
    try {
      await c.query('BEGIN');
      const lock = c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`billing:viewer:${who}`]);
      order = await within(lock, 800);
      release();
      await sent;
      await lock;
      // Under the lock, as the stream erase (account-erase.js) runs: the credit is there to be erased.
      assert.equal((await c.query(`SELECT count(*)::int AS n FROM stream.support_events WHERE event_id = $1`,
        [`alert:native:donation:donation:cs_${TAG}_early`])).rows[0].n, 1);
      await c.query('COMMIT');
    } finally { release(); c.release(); }
    assert.equal(order, 'waiting', 'the deletion waited for the credit');
  });

  await t.test('a failed deletion (attempt ended) leaves the person themselves; a second Delete is a new attempt', async () => {
    const who = await person('Casey Retry');
    const first = randomUUID();
    await pool.query(START, [who, first]);
    await pool.query(`UPDATE site.account_deletions SET attempt_ended_at = now(), attempt_outcome = 'failed:stream' WHERE matrix_id = $1`, [who]);
    const p = proc();
    await p.post(tip(who, 'Casey Retry', 'retry1'));
    const named = await ledger('retry1');
    assert.equal(named[0].username, 'Casey Retry', 'the person still exists: their credit is theirs');
    await pool.query(START, [who, randomUUID()]);
    await p.post(tip(who, 'Casey Retry', 'retry2'));
    const rows = await ledger('retry2');
    assert.equal(rows[0].username, 'Anonymous', 'the second attempt: nobody again');
  });

  await t.test('a gift naming them as a recipient and as its gifter: both taken off, the money kept', async () => {
    const who = await person('Casey Gift');
    await pool.query(START, [who, randomUUID()]);
    const p = proc();
    const r = await p.post({ kind: 'gift', spendId: `gift:cs_${TAG}_gift`, gifter: 'Casey Gift', gifterMatrixId: who, gifterColor: null,
      usernameStyle: null, anonymous: false, giftKind: 'direct', months: 1, count: 1, amount: 500, currency: 'usd',
      recipients: [{ name: 'Casey Gift', matrixId: who }] });
    assert.equal(r.statusCode, 200);
    const card = JSON.stringify(p.seen.cards.at(-1) ?? {});
    assert.ok(!card.includes(who) && !card.includes('Casey Gift'), card);
    assert.equal(await linksOf(who), 0);
  });
});
