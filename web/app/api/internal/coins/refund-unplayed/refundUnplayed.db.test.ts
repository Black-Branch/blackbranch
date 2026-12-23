// POST /api/internal/coins/refund-unplayed: stream-api asks back the coins of a paid read-aloud or
// sound clip that did not play. The real handler (coinRefundUnplayed.ts) and the real coin
// ledger (coinsServer.ts) on a REAL database (SQL_PARSE_DATABASE_URL, a local throwaway): the spend is
// made with the real debitCoins, as /api/chat/send and /api/points/spend/sound make it. Only that row
// is refunded, for its own amount and owner, once; another kind of spend, an unknown one and a caller without the
// secret move nothing. Rows are scoped to `@rfu…` Matrix ids, removed before and after.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
// The ledger's pool (lib/db.ts) reads DATABASE_URL when it loads: point it at the throwaway, only it.
if (!unsafe) process.env.DATABASE_URL = DB_URL;
const { refundUnplayedResponse } = await import("../../../../lib/coinRefundUnplayed.ts");
const { debitCoins, getBalance } = await import("../../../../lib/coinsServer.ts");
const { default: appPool } = await import("../../../../../lib/db.ts");

const SECRET = "made-up-internal-secret";
const RUN = `${process.pid}x${Date.now().toString(36)}`;
const ME = `@rfu${RUN}:site.test`;
const OTHER = `@rfu${RUN}b:site.test`;
const pool = skip ? null : new Pool({ connectionString: DB_URL, max: 1 });

async function clean() {
  if (!pool) return;
  await pool.query(`DELETE FROM site.coin_ledger WHERE matrix_id = ANY($1)`, [[ME, OTHER]]);
  await pool.query(`DELETE FROM site.coin_wallets WHERE matrix_id = ANY($1)`, [[ME, OTHER]]);
}
after(async () => { await clean(); await pool?.end(); await appPool.end(); });

const ask = (body: unknown, auth: string | null = `Bearer ${SECRET}`) => refundUnplayedResponse(
  new Request("http://site.test/api/internal/coins/refund-unplayed", {
    method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body),
  }), SECRET);

async function walletOf(who: string, balance: number) {
  await pool!.query(`INSERT INTO site.coin_wallets (matrix_id, balance, updated_at) VALUES ($1, $2, now())`, [who, balance]);
}
const spendId = (n: string) => `sp-${RUN}-${n}`;
const refundRows = async (who: string) => (await pool!.query<{ delta: string }>(
  `SELECT delta FROM site.coin_ledger WHERE matrix_id = $1 AND kind = 'refund'`, [who])).rows.map((r) => Number(r.delta));

test("a read-aloud spend is refunded for its own amount to its owner, once; again, or both at once, moves nothing", { skip }, async () => {
  await clean();
  await walletOf(ME, 1000);
  assert.equal((await debitCoins({ matrixId: ME, amount: 120, sink: "tts", ref: spendId("a") })).ok, true);
  assert.equal(await getBalance(ME), 880, "premise: charged");

  // A caller's own amount or person is not read.
  const res = await ask({ spendId: spendId("a"), amount: 5000, matrixId: OTHER });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, refunded: true });
  assert.equal(await getBalance(ME), 1000);
  assert.equal(await getBalance(OTHER), 0);
  assert.deepEqual(await refundRows(ME), [120]);

  const again = await ask({ spendId: spendId("a") });
  assert.deepEqual(await again.json(), { ok: true, refunded: false });
  assert.equal(await getBalance(ME), 1000);
  assert.deepEqual(await refundRows(ME), [120]);

  // Two asks for one new spend at the same moment: one refund.
  assert.equal((await debitCoins({ matrixId: ME, amount: 80, sink: "tts", ref: spendId("b") })).ok, true);
  const both = await Promise.all([ask({ spendId: spendId("b") }), ask({ spendId: spendId("b") })]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  assert.equal(await getBalance(ME), 1000);
  assert.deepEqual((await refundRows(ME)).sort(), [120, 80].sort());
});

test("a sound clip's spend is refunded for its own amount, once; asked again, nothing moves", { skip }, async () => {
  await clean();
  await walletOf(ME, 1000);
  assert.equal((await debitCoins({ matrixId: ME, amount: 150, sink: "sound", ref: spendId("horn") })).ok, true);
  assert.equal(await getBalance(ME), 850, "premise: charged");
  assert.deepEqual(await (await ask({ spendId: spendId("horn") })).json(), { ok: true, refunded: true });
  assert.equal(await getBalance(ME), 1000);
  assert.deepEqual(await (await ask({ spendId: spendId("horn") })).json(), { ok: true, refunded: false });
  assert.equal(await getBalance(ME), 1000);
  assert.deepEqual(await refundRows(ME), [150]);
});

test("another kind of spend under that id, or an unknown id: ok, nothing moves", { skip }, async () => {
  await clean();
  await walletOf(ME, 500);
  assert.equal((await debitCoins({ matrixId: ME, amount: 200, sink: "highlight", ref: spendId("h") })).ok, true);
  for (const id of [spendId("h"), spendId("never")]) {
    const res = await ask({ spendId: id });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, refunded: false });
  }
  assert.equal(await getBalance(ME), 300, "the highlight stays charged");
  assert.deepEqual(await refundRows(ME), []);
});

test("no secret, or the wrong one: 401 and nothing moves; a body without a spend id: 400", { skip }, async () => {
  await clean();
  await walletOf(ME, 500);
  assert.equal((await debitCoins({ matrixId: ME, amount: 100, sink: "tts", ref: spendId("s") })).ok, true);
  assert.equal((await ask({ spendId: spendId("s") }, null)).status, 401);
  assert.equal((await ask({ spendId: spendId("s") }, "Bearer not-the-secret")).status, 401);
  assert.equal((await ask({})).status, 400);
  assert.equal(await getBalance(ME), 400);
  assert.deepEqual(await refundRows(ME), []);
});
