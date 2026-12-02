// The admin's points and store view against a real Postgres (task 87): every query runs on the real
// tables through the runtime driver (a mock pool accepts any SQL). Made-up members only.
//
// The database is SHARED with the other suites, so nothing here is committed: each test is ONE
// transaction that is rolled back. Every row this file makes carries the econ_t87_ prefix; the reads
// are scoped to those ids by the house list and the search, so another suite's rows never count.
//
// Run locally against a throwaway database built by the chain (never the prod DATABASE_URL):
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/economyAdminServer.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { readBalances, readTotals, readStore, readHouseIds } from "./economyAdminServer.ts";
import { parseBalanceQuery } from "./economyAdmin.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const P = "econ_t87_";
const id = (n: string) => `@${P}${n}:example.test`;

function skipUnlessDb(t: { skip: (m: string) => void }): boolean {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
}

async function inOne(fn: (db: Client) => Promise<void>) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    // Only this file's rows: the shared database may hold another suite's open work.
    await db.query("DELETE FROM site.coin_ledger WHERE matrix_id NOT LIKE $1", [`@${P}%`]).catch(() => {});
    await fn(db);
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    await db.end();
  }
}

async function user(db: Client, n: string, name: string | null, over: { bot?: boolean; deleted?: boolean } = {}) {
  await db.query(`INSERT INTO site.users (matrix_id, display_name, is_bot, deleted_at) VALUES ($1, $2, $3, $4)`,
    [id(n), name, over.bot ?? false, over.deleted ? new Date() : null]);
}
let refN = 0;
async function row(db: Client, n: string, kind: string, delta: number, o: { sink?: string; meta?: unknown; at?: string; ref?: string | null } = {}) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO site.coin_ledger (matrix_id, delta, kind, sink, ref, meta, created_at) VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now())) RETURNING id`,
    [id(n), delta, kind, o.sink ?? null, o.ref === undefined ? `${P}${++refN}` : o.ref, o.meta ? JSON.stringify(o.meta) : null, o.at ?? null]);
  return rows[0]!.id;
}

/** The made-up community: an owner (granted), a bot, a house account, three members, one of them with
 *  no ledger rows at all, one deleted account (forfeited to zero), and a name with LIKE's own marks. */
async function seed(db: Client) {
  await user(db, "owner", "Owner Person");
  await user(db, "bot", "Helper Bot", { bot: true });
  await user(db, "house", "House Account");
  await user(db, "alice", "Alice");
  await user(db, "bea", "bea 100%_off");
  await user(db, "cara", null); // no name: shown by her account id
  await user(db, "nobody", "Nobody Yet"); // no ledger rows
  await user(db, "gone", "Deleted account", { deleted: true });
  await row(db, "owner", "admin_adjust", 1_000_000);
  await row(db, "owner", "spend", -2500, { sink: "badge_slot" });
  await row(db, "bot", "earn_watch", 30);
  await row(db, "house", "earn_chat", 12);
  await row(db, "house", "spend", -25, { sink: "sticker" });
  await row(db, "alice", "purchase", 500);
  await row(db, "alice", "earn_chat", 120);
  await row(db, "alice", "spend", -150, { sink: "tts", at: "2026-11-15T10:00:00Z" });
  await row(db, "alice", "spend", -300, { sink: "style", meta: { style_id: "gothic" }, at: "2026-09-01T10:00:00Z" });
  await row(db, "bea", "earn_vote", 40);
  await row(db, "bea", "spend", -25, { sink: "sticker", at: "2026-11-16T10:00:00Z" });
  // A spend that failed and was paid back: neither a purchase nor coins spent.
  const failed = await row(db, "bea", "spend", -150, { sink: "tts", at: "2026-11-16T11:00:00Z" });
  await row(db, "bea", "refund", 150, { ref: `refund:spend:${failed}` });
  await row(db, "cara", "tip", 300);
  await row(db, "cara", "spend", -25, { sink: "sticker", at: "2026-11-17T09:00:00Z" });
  await row(db, "cara", "clawback", -300);
  await row(db, "gone", "earn_watch", 10);
  await row(db, "gone", "forfeit", -10);
}

const mine = <R extends { matrixId: string }>(rows: R[]) => rows.filter((r) => r.matrixId.startsWith(`@${P}`));
// The house list as the route builds it: the instance's staff ids (here one, plus a NULL that must
// not empty the NOT EXISTS, and an empty string) and every bot.
const STAFF = [id("house"), null as unknown as string, ""];

test("balances: folded from the ledger, a member with no rows reads 0, owner and house marked, a deleted account at zero is gone", async (t) => {
  if (skipUnlessDb(t)) return;
  await inOne(async (db) => {
    await seed(db);
    const house = await readHouseIds(db, STAFF);
    assert.ok(house.includes(id("house")) && house.includes(id("bot")), "staff and bots are house");
    assert.ok(!house.includes("") && !house.includes(null as never), "no empty id rides into the SQL");
    const r = await readBalances(db, parseBalanceQuery(new URLSearchParams(`q=${P}`)), house);
    const got = Object.fromEntries(mine(r.rows).map((x) => [x.matrixId.split(":")[0]!.slice(P.length + 1), [x.name, x.balance, x.mark]]));
    assert.deepEqual(got, {
      owner: ["Owner Person", 997_500, "owner"],
      bot: ["Helper Bot", 30, "house"],
      house: ["House Account", 12 - 25, "house"],
      alice: ["Alice", 170, null],
      bea: ["bea 100%_off", 15, null],
      cara: [id("cara"), 0 - 25, null],
      nobody: ["Nobody Yet", 0, null],
    });
    assert.equal(r.total, 7, "the search matched the account ids of all seven (the deleted one is gone)");
    assert.deepEqual(mine(r.rows).map((x) => x.balance), [997_500, 170, 30, 15, 0, -13, -25], "largest first");
  });
});

test("balances: sort by name A→Z and Z→A, searched by name with LIKE's marks taken literally, paged", async (t) => {
  if (skipUnlessDb(t)) return;
  await inOne(async (db) => {
    await seed(db);
    const house = await readHouseIds(db, STAFF);
    const byName = await readBalances(db, parseBalanceQuery(new URLSearchParams(`q=${P}&sort=name`)), house);
    assert.deepEqual(mine(byName.rows).map((x) => x.name), [id("cara"), "Alice", "bea 100%_off", "Helper Bot", "House Account", "Nobody Yet", "Owner Person"]);
    const desc = await readBalances(db, parseBalanceQuery(new URLSearchParams(`q=${P}&sort=name&dir=desc`)), house);
    assert.equal(mine(desc.rows)[0]!.name, "Owner Person");
    // "%_" is two characters of a name, not "anything".
    const lit = await readBalances(db, parseBalanceQuery(new URLSearchParams("q=0%_o")), house);
    assert.deepEqual(lit.rows.map((x) => x.name), ["bea 100%_off"]);
    const none = await readBalances(db, parseBalanceQuery(new URLSearchParams("q=%_%_%_zz")), house);
    assert.deepEqual([none.total, none.rows.length], [0, 0]);
    const p1 = await readBalances(db, parseBalanceQuery(new URLSearchParams(`q=${P}&sort=name&page=1`)), house, 3);
    assert.deepEqual(p1.rows.map((x) => x.name), ["Helper Bot", "House Account", "Nobody Yet"]);
    assert.equal(p1.total, 7, "the page knows the whole count");
    const past = await readBalances(db, parseBalanceQuery(new URLSearchParams(`q=${P}&page=40`)), house, 3);
    assert.deepEqual([past.total, past.rows.length], [7, 0], "a page past the end still says how many there are");
  });
});

test("totals: what participants hold, earned vs bought, owner and house wallets named and left out", async (t) => {
  if (skipUnlessDb(t)) return;
  await inOne(async (db) => {
    await seed(db);
    const t2 = await readTotals(db, await readHouseIds(db, STAFF));
    // alice: bought 500 − 150 − 300 (store drains bought first) = 50, earned 120.
    // bea: earned 40 − 25 = 15 (the refunded 150 came back as earned).
    // cara: tip 300, sticker 25 from bought → 275 bought, then the clawback takes 300: 0, owes 25.
    // nobody: no rows, no wallet. gone: 0.
    assert.deepEqual({ ...t2, left: t2.left.map((w) => [w.matrixId, w.name, w.mark]) }, {
      circulation: 50 + 120 + 15, earned: 120 + 15, bought: 50, owed: 25, participants: 4,
      left: [[id("bot"), "Helper Bot", "house"], [id("house"), "House Account", "house"], [id("owner"), "Owner Person", "owner"]],
    });
  });
});

test("store: per item, times bought, different people, coins spent, last time; refunded spends, owner and house buys are not counted", async (t) => {
  if (skipUnlessDb(t)) return;
  await inOne(async (db) => {
    await seed(db);
    await db.query(`INSERT INTO site.badges (name, image_url) VALUES ($1, '/x.png') RETURNING id`, [`${P}Night Owl`]).then(async ({ rows }) => {
      await row(db, "alice", "purchase", 1000);
      await row(db, "alice", "spend", -800, { sink: "badge", meta: { badge_id: rows[0].id }, at: "2026-11-01T10:00:00Z" });
    });
    const house = await readHouseIds(db, STAFF);
    const now = new Date("2026-11-17T12:00:00Z");
    const all = await readStore(db, "all", house, now);
    assert.deepEqual(all.map((s) => [s.label, s.times, s.people, s.spent, s.lastAt]), [
      [`Badge: ${P}Night Owl`, 1, 1, 800, "2026-11-01T10:00:00.000Z"],
      ["Name style: Blackletter", 1, 1, 300, "2026-09-01T10:00:00.000Z"],
      ["Read a message aloud", 1, 1, 150, "2026-11-15T10:00:00.000Z"],
      ["Sticker", 2, 2, 50, "2026-11-17T09:00:00.000Z"],
    ]);
    // A NULL in the list (were readHouseIds ever bypassed) must not empty the answer — the NOT IN trap.
    assert.deepEqual(await readStore(db, "all", [...house, null as unknown as string], now), all);
    const week = await readStore(db, "7d", house, now);
    assert.deepEqual(week.map((s) => [s.label, s.times]), [["Read a message aloud", 1], ["Sticker", 2]]);
    const month = await readStore(db, "30d", house, now);
    assert.equal(month.length, 3, "the style bought in September is outside 30 days");
  });
});

test("store: an empty store and an empty ledger read as nothing, never an error", async (t) => {
  if (skipUnlessDb(t)) return;
  await inOne(async (db) => {
    await db.query("DELETE FROM site.coin_ledger");
    assert.deepEqual(await readStore(db, "all", [], new Date()), []);
    const tt = await readTotals(db, []);
    assert.deepEqual([tt.circulation, tt.participants], [0, 0]);
  });
});
