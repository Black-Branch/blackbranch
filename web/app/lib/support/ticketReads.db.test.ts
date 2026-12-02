// The Admin Panel's ticket reads against a real Postgres (task 87, item 2): find by number, open or
// resolved; the resolved list, newest first; an account with no name shows by its account id; an
// unknown number is null. One rolled-back transaction; made-up rows only.
// Run: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/support/ticketReads.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { readTicket, readResolvedTickets } from "./ticketReads.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

test("find by number and the resolved list (real Postgres, rolled back)", async (t) => {
  if (!DB_URL) { assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI"); t.skip("SQL_PARSE_DATABASE_URL not set"); return; }
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@tix_t87_a:example.test', 'Casey'), ('@tix_t87_b:example.test', NULL)`);
    const ins = async (who: string, status: string, resolvedAt: string | null) => Number((await db.query<{ id: string }>(
      `INSERT INTO site.support_tickets (matrix_id, kind, body, status, resolved_at) VALUES ($1, 'bug', 'made up', $2, $3) RETURNING id`,
      [who, status, resolvedAt])).rows[0]!.id);
    const open = await ins("@tix_t87_a:example.test", "open", null);
    const old = await ins("@tix_t87_b:example.test", "resolved", "2026-11-01T00:00:00Z");
    const recent = await ins("@tix_t87_a:example.test", "resolved", "2026-11-16T00:00:00Z");
    const a = await readTicket(db, open);
    assert.deepEqual([a?.id, a?.status, a?.who], [String(open), "open", "Casey"]);
    const b = await readTicket(db, old);
    assert.deepEqual([b?.status, b?.who], ["resolved", "@tix_t87_b:example.test"]);
    assert.equal(await readTicket(db, 2_000_000_000), null);
    const ids = (await readResolvedTickets(db)).map((r) => Number(r.id)).filter((x) => [open, old, recent].includes(x));
    assert.deepEqual(ids, [recent, old], "newest resolved first; the open one is not in it");
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    await db.end();
  }
});
