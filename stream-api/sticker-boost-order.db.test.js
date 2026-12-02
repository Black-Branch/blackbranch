// A sticker's stored points are what its standing boosts add up to (task 113; task 109 kept the larger of
// the stored and the delivered total, which a refused boost between two others could leave too high).
// Each delivery stores the baseline plus every boost row that stands at the update, under the sticker's
// own lock (config/sticker-total.mjs), so the order deliveries arrive in and a refunded boost in the
// middle change nothing. Against a REAL Postgres: a mock pool cannot say what the sum or the lock does.
// The web half (a refused boost's release stores the total again) is
// web/app/lib/stickerBoostRelease.db.test.ts (and its size on screen, stream-api/sticker-total.db.test.js).
// Run: SQL_PARSE_DATABASE_URL=postgres://… node --test sticker-boost-order.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { storeStickerBoost } = require('./money');
const { STICKER_TOTAL } = require('./stickerTotal.generated');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const WHO = '@t113order-viewer:site.test';
const BASE = STICKER_TOTAL.BASE;

test('the money route stores a boost through the one locked update', () => {
  const src = fs.readFileSync(path.join(__dirname, 'money.js'), 'utf8');
  assert.match(src.trimEnd(), /\};$/, 'END anchor: money.js read to its exports');
  assert.equal(typeof storeStickerBoost, 'function', 'money.js exports storeStickerBoost');
  assert.match(src, /const upd = await storeStickerBoost\(pool, messageId\)/);
  assert.doesNotMatch(src, /GREATEST\(COALESCE\(\(event_json->>'boostCoins'\)/, 'the "keep the larger" rule is gone');
});

/** A real database with one sticker and its boost rows as the web route writes them. */
async function fixture(t) {
  const pool = new Pool({ connectionString: URL, max: 4 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.sticker_boosts WHERE booster_matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [WHO]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [WHO]);
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json, created_at)
     VALUES ($1, '', 'sticker', '{"emoteName":"Look"}'::jsonb, now() - interval '1 hour') RETURNING id`, [WHO]);
  /** The web reserve: one boost row (as route.ts writes it, under the same lock). */
  const reserve = async (coins) => (await pool.query(
    `INSERT INTO site.sticker_boosts (original_message_id, booster_matrix_id, coins) VALUES ($1, $2, $3) RETURNING id`,
    [id, WHO, coins])).rows[0].id;
  /** A refused delivery's reservation dropped (the web route's DELETE; its store-again is the web test's). */
  const drop = async (rowId) => { await pool.query(`DELETE FROM site.sticker_boosts WHERE id = $1`, [rowId]); };
  const deliver = async () => (await storeStickerBoost(pool, id)).rows[0];
  const stored = async () => (await pool.query(`SELECT event_json FROM site.chat_messages WHERE id = $1`, [id])).rows[0].event_json;
  return { pool, id, reserve, drop, deliver, stored };
}

const needDb = (t) => {
  if (URL) return false;
  assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
  t.skip('SQL_PARSE_DATABASE_URL not set');
  return true;
};

test('two boosts delivered out of order: the stored total is the sum of both, whichever lands first', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  await f.reserve(20); // A
  await f.reserve(30); // B
  const b = await f.deliver(); // B lands first
  assert.equal(b.event_json.boostCoins, BASE + 50);
  const a = await f.deliver(); // A lands last
  assert.equal(a.event_json.boostCoins, BASE + 50, 'a later-arriving delivery never shrinks the sticker');
  assert.equal(a.event_json.emoteName, 'Look', 'the rest of the card is kept');
  const { rows: [row] } = await f.pool.query(`SELECT created_at > now() - interval '1 minute' AS moved FROM site.chat_messages WHERE id = $1`, [f.id]);
  assert.equal(row.moved, true, 'each boost still moves the sticker to the bottom');
  assert.equal(await storeStickerBoost(f.pool, f.id + 1000000).then((r) => r.rowCount), 0, 'no row: not a sticker');
});

test('a refused boost between two others (A, B, C; A refunded): the later smaller boost still grows the sticker, and nothing of A stays', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  const a = await f.reserve(50); // A reserves BASE+50
  await f.reserve(20); //         B reserves BASE+70, counting A
  assert.equal((await f.deliver()).event_json.boostCoins, BASE + 70, 'B lands while A still stands');
  await f.drop(a); //              A's delivery refused: its row deleted, A refunded
  await f.reserve(10); //          C reserves from the rows left: BASE+30, below what B stored
  const c = await f.deliver();
  assert.equal(c.event_json.boostCoins, BASE + 30, 'C is what stands: B and C, never the refunded A');
  assert.equal((await f.stored()).boostCoins, BASE + 30);
});

test('a boost in flight is counted by a neighbor\'s update (it stands until its delivery provably fails)', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  await f.reserve(20);
  await f.reserve(5); // reserved, its delivery not yet arrived
  assert.equal((await f.deliver()).event_json.boostCoins, BASE + 25);
});

test('a delivery waits for the sticker\'s lock: a reserve holding it is counted once it commits', async (t) => {
  if (needDb(t)) return;
  const f = await fixture(t);
  await f.reserve(20);
  const c = await f.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(STICKER_TOTAL.lockSql('$1'), [f.id]);
    await c.query(`INSERT INTO site.sticker_boosts (original_message_id, booster_matrix_id, coins) VALUES ($1, $2, 7)`, [f.id, WHO]);
    let landed = false;
    const pending = f.deliver().then((r) => { landed = true; return r; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(landed, false, 'the delivery waits while the reserve holds the lock');
    await c.query('COMMIT');
    assert.equal((await pending).event_json.boostCoins, BASE + 27, 'it reads the rows after the lock, not before');
  } finally { c.release(); }
});
