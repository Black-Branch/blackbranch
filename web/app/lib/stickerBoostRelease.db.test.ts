// A refused boost's release (task 113): the refund with no later boost puts the sticker back at what
// was paid. Boost A and B reserve; B is delivered while A still stands (its stored total counts A);
// A's delivery is refused, so A is refunded and released: the stored total is B's alone, on the
// site (the row) at once, with no later boost needed, and stream-api is told so its buffered copy and
// every live viewer show it (task 113b; the stream half of that is stream-api/sticker-total.db.test.js).
// The release holds the sticker's lock: a delivery (stream-api's re-sum, here its SQL on a second
// connection) can neither run beside it nor store a refunded boost's points again. The stream half
// (each delivery stores the sum of the boosts that stand) is stream-api/sticker-boost-order.db.test.js.
// Against a REAL database (SQL_PARSE_DATABASE_URL, a local throwaway).
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { PoolClient } from "pg";

const { releaseStickerBoost, notifyStickerTotal } = await import("./stickerBoostRelease.ts");
const { STICKER_TOTAL } = await import("./stickerTotal.generated.mjs");

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
const WHO = `@t113release${process.pid}:site.test`;
const BASE = STICKER_TOTAL.BASE;

test("the boost route releases a failed delivery through the one function, then refunds", () => {
  const src = readFileSync(join(import.meta.dirname, "../api/points/spend/sticker-boost/route.ts"), "utf8");
  const at = src.indexOf("await releaseStickerBoost(pool, boostRowId, messageId)");
  assert.ok(at > 0, "the route releases through releaseStickerBoost");
  const refund = src.indexOf("await refundCoins(", at);
  assert.ok(refund > at, "the refund still follows the release");
  // stream-api is told only after the refund, only when the stored total changed, and its failure is caught.
  const notify = src.indexOf("if (changed) await notifyStickerTotal(messageId)", refund);
  assert.ok(notify > refund, "the size is told to stream-api after the refund, and only on a change");
  assert.match(src.slice(notify, notify + 200), /^if \(changed\) await notifyStickerTotal\(messageId\)\s*\.catch\(/, "a failed call is caught: it never undoes the refund");
  assert.doesNotMatch(src, /DELETE FROM site\.sticker_boosts/, "no second, unlocked delete");
  assert.match(src.trimEnd(), /\}$/, "END anchor: the route read to its end");
});

test("A and B reserved, B delivered, A refused and refunded: the sticker returns to what was paid", { skip }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const clean = async () => {
    await pool.query(`DELETE FROM site.sticker_boosts WHERE booster_matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [WHO]);
  };
  try {
    await clean();
    await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [WHO]);
    const id = (await pool.query<{ id: number }>(
      `INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json, created_at)
       VALUES ($1, '', 'sticker', '{"emoteName":"Look"}'::jsonb, now() - interval '1 hour') RETURNING id`, [WHO])).rows[0]!.id;
    const reserve = async (coins: number) => (await pool.query<{ id: number }>(
      `INSERT INTO site.sticker_boosts (original_message_id, booster_matrix_id, coins) VALUES ($1, $2, $3) RETURNING id`,
      [id, WHO, coins])).rows[0]!.id;
    const a = await reserve(50);
    await reserve(20);
    // B's delivery stored the total with A still standing (as stream-api does).
    await pool.query(`UPDATE site.chat_messages SET event_json = event_json || jsonb_build_object('boostCoins', ${STICKER_TOTAL.totalSql("$1")}) WHERE id = $1`, [id]);
    const row = async () => (await pool.query(`SELECT event_json, created_at < now() - interval '30 minutes' AS still FROM site.chat_messages WHERE id = $1`, [id])).rows[0];
    assert.equal((await row()).event_json.boostCoins, BASE + 70, "precondition: A counted while it stood");
    assert.equal(await releaseStickerBoost(pool, a, id), true, "the stored total changed: the caller tells stream-api");
    const after = await row();
    assert.equal(after.event_json.boostCoins, BASE + 20, "only B stands: what was paid");
    assert.equal(after.event_json.emoteName, "Look", "the rest of the card is kept");
    assert.equal(after.still, true, "a release does not move the sticker");
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.sticker_boosts WHERE id = $1`, [a])).rows[0].n, 0, "A's reservation is gone");
    // The last boost released too: the sticker is drawn at the baseline again.
    const b = (await pool.query<{ id: number }>(`SELECT id FROM site.sticker_boosts WHERE original_message_id = $1`, [id])).rows[0]!.id;
    assert.equal(await releaseStickerBoost(pool, b, id), true);
    assert.equal((await row()).event_json.boostCoins, BASE);
    // A release that leaves the total where it was (a redelivered release; the row already gone) changes nothing.
    assert.equal(await releaseStickerBoost(pool, b, id), false, "nothing changed: nothing to tell");
    // A sticker never boosted keeps no stored total.
    const fresh = (await pool.query<{ id: number }>(
      `INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json) VALUES ($1, '', 'sticker', '{}'::jsonb) RETURNING id`, [WHO])).rows[0]!.id;
    const r = await reserve(5).then(async (x) => { await pool.query(`UPDATE site.sticker_boosts SET original_message_id = $1 WHERE id = $2`, [fresh, x]); return x; });
    assert.equal(await releaseStickerBoost(pool, r, fresh), false, "a card with no stored total: nothing to tell");
    assert.equal((await pool.query(`SELECT event_json FROM site.chat_messages WHERE id = $1`, [fresh])).rows[0].event_json.boostCoins, undefined);
  } finally {
    await clean().catch(() => {});
    await pool.end();
  }
});

/** A real database with one sticker, two boosts reserved (A 50, B 20) and B's delivery stored (A counted). */
async function lockFixture() {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  const who = `@t113lock${process.pid}:site.test`;
  const clean = async () => {
    await pool.query(`DELETE FROM site.sticker_boosts WHERE booster_matrix_id = $1`, [who]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [who]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [who]);
  };
  await clean();
  await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [who]);
  const id = (await pool.query<{ id: number }>(
    `INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json) VALUES ($1, '', 'sticker', '{"emoteName":"Look"}'::jsonb) RETURNING id`, [who])).rows[0]!.id;
  const reserve = async (coins: number) => (await pool.query<{ id: number }>(
    `INSERT INTO site.sticker_boosts (original_message_id, booster_matrix_id, coins) VALUES ($1, $2, $3) RETURNING id`, [id, who, coins])).rows[0]!.id;
  const a = await reserve(50);
  await reserve(20);
  /** stream-api's delivery (money.js storeStickerBoost), on its own connection: lock, re-sum, commit. */
  const RESUM = `UPDATE site.chat_messages SET event_json = event_json || jsonb_build_object('boostCoins', ${STICKER_TOTAL.totalSql("$1")}) WHERE id = $1 AND event_kind = 'sticker'`;
  await pool.query(RESUM, [id]);
  const stored = async () => (await pool.query(`SELECT event_json FROM site.chat_messages WHERE id = $1`, [id])).rows[0].event_json.boostCoins;
  const standing = async () => BASE + Number((await pool.query(`SELECT COALESCE(SUM(coins), 0) AS n FROM site.sticker_boosts WHERE original_message_id = $1`, [id])).rows[0].n);
  return { pool, id, a, RESUM, stored, standing, end: async () => { await clean().catch(() => {}); await pool.end(); } };
}

/** Until `ready()` holds, asking Postgres, never sleeping a fixed time (task 113b): a slow machine
 *  cannot make a test pass without the lock, nor fail with it. `stop()` ends the wait early. */
async function until(ready: () => Promise<boolean>, stop: () => boolean = () => false, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ready()) return true;
    if (stop() || Date.now() > end) return false;
    await new Promise((r) => setImmediate(r));
  }
}
/** A session waits for the sticker's advisory lock (a bigint key: classid 0, objid the id). */
const advisoryWaiter = (pool: Pool, id: number) => async () =>
  (await pool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid = $1 AND objsubid = 1`, [id])).rows[0].n > 0;
/** That backend is blocked by another (any lock). */
const blocked = (pool: Pool, pid: number) => async () =>
  (await pool.query(`SELECT cardinality(pg_blocking_pids($1)) > 0 AS b`, [pid])).rows[0].b === true;

test("a delivery holds the sticker's lock: the release waits behind it, and the stored total is the rows that stand", { skip }, async () => {
  const f = await lockFixture();
  const c = await f.pool.connect();
  try {
    assert.equal(await f.stored(), BASE + 70, "precondition: A counted while it stood");
    await c.query("BEGIN");
    await c.query(STICKER_TOTAL.lockSql("$1"), [f.id]);
    let done = false;
    const release = releaseStickerBoost(f.pool, f.a, f.id).then((v) => { done = true; return v; });
    assert.equal(await until(advisoryWaiter(f.pool, f.id), () => done), true, "the release waits for the sticker's lock while the delivery holds it");
    assert.equal(done, false);
    await c.query(f.RESUM, [f.id]);
    await c.query("COMMIT");
    assert.equal(await release, true);
    assert.equal(await f.stored(), await f.standing(), "the rows that stand");
    assert.equal(await f.stored(), BASE + 20, "B alone: the refunded A is not stored again");
  } finally { c.release(); await f.end(); }
});

test("a delivery that arrives while the release is open waits for it, and never stores the refunded boost again", { skip }, async () => {
  const f = await lockFixture();
  const other = await f.pool.connect();
  const otherPid = (await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  let delivered: Promise<void> | null = null;
  let landed = false;
  // The release's own connection, paused after its last write and before its COMMIT: the delivery
  // arrives in that window, on a second connection, as stream-api's would.
  const paused = {
    connect: async () => {
      const client: PoolClient = await f.pool.connect();
      const own = client.query;
      const query = own.bind(client) as (...args: unknown[]) => Promise<unknown>;
      // Only this one checkout is paused, once: the pool hands the connection on afterwards (and
      // pool.query passes a callback, which the stand-in would drop).
      (client as unknown as { query: unknown }).query = async (...args: unknown[]) => {
        if (args[0] === "COMMIT" && !delivered) {
          client.query = own;
          delivered = (async () => {
            await other.query("BEGIN");
            await other.query(STICKER_TOTAL.lockSql("$1"), [f.id]);
            await other.query(f.RESUM, [f.id]);
            await other.query("COMMIT");
            landed = true;
          })();
          // Until Postgres shows the delivery blocked behind this transaction (by the sticker's lock;
          // without it, by the row this transaction updated, and then it reads the rows from before).
          assert.equal(await until(blocked(f.pool, otherPid), () => landed), true, "the delivery is blocked behind the release");
          assert.equal(landed, false, "the delivery waits for the release to end");
        }
        return query(...args);
      };
      return client;
    },
  };
  try {
    assert.equal(await releaseStickerBoost(paused as never, f.a, f.id), true);
    await delivered;
    assert.equal(await f.stored(), await f.standing(), "the rows that stand");
    assert.equal(await f.stored(), BASE + 20, "B alone: the delivery read the rows after the release, not before");
  } finally { other.release(); await f.end(); }
});

test("the size is told to stream-api by the sticker's id only, with the secret; a failed call rejects for the caller to catch", async () => {
  const got: { path: string; auth: string | undefined; body: unknown }[] = [];
  let status = 200;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (ch) => { raw += ch; });
    req.on("end", () => {
      got.push({ path: req.url ?? "", auth: req.headers.authorization, body: JSON.parse(raw || "null") });
      res.writeHead(status, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const env = { url: process.env.STREAM_API_URL, secret: process.env.STREAM_API_SECRET };
  process.env.STREAM_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.STREAM_API_SECRET = "test-secret";
  try {
    await notifyStickerTotal(41);
    assert.deepEqual(got, [{ path: "/chat/sticker-total", auth: "Bearer test-secret", body: { messageId: 41 } }]);
    status = 500;
    await assert.rejects(notifyStickerTotal(41), "a refused call rejects; the route's catch logs it");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    if (env.url === undefined) delete process.env.STREAM_API_URL; else process.env.STREAM_API_URL = env.url;
    if (env.secret === undefined) delete process.env.STREAM_API_SECRET; else process.env.STREAM_API_SECRET = env.secret;
  }
});
