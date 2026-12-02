// @test-only the push database suites run in parallel files against one database. A suite that
// COMMITS rows (the two-processes cases) must run alone: every sender's prune deletes devices under
// another key and its claim takes any due delivery, so a committed row is fair game for every other
// file's sender, and an unscoped count in another file sees it. Each world holds this advisory lock
// for its connection's life: shared for a rolled-back world, exclusive for a committed one.

import type { Client } from "pg";

const PUSH_TABLES_LOCK = 4_920_049;

/** @test-only hold the push tables for this connection (released when it ends). */
export async function holdPushTables(db: Client, alone: boolean): Promise<void> {
  await db.query(alone ? "SELECT pg_advisory_lock($1)" : "SELECT pg_advisory_lock_shared($1)", [PUSH_TABLES_LOCK]);
}
