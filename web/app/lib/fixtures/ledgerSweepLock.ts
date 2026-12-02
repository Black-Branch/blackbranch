// The database suites that put rows in site.ledger_credits share one lock for their whole run (task 113).
//
// A ledger sweep (ledgerCredits.ts sweep) claims EVERY due credit, as it must on a real install: one
// sweep per database sends whatever is owed. The suites run as parallel processes against one test
// database, so a sweep in one file took the due rows another file had just made due and was about to
// sweep itself: that file then saw "none sent", and the sweeping file counted one send more than its
// own (seen once in nine full web-suite runs). Each row was still sent exactly once; the suites shared
// state. Holding this lock, a file's rows are its own until it has finished with them.
import type { Pool, PoolClient } from "pg";

const KEY = "bb-test:site.ledger_credits";

/** Wait for the lock (a session lock on its own connection), held until the returned release runs.
 *  @test-only the three ledger_credits database suites are its consumers (it serializes them). */
export async function holdLedgerSweepLock(pool: Pool): Promise<() => Promise<void>> {
  const c: PoolClient = await pool.connect();
  await c.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [KEY]);
  return async () => {
    try { await c.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [KEY]); } finally { c.release(); }
  };
}
