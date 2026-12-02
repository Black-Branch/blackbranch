// The Matrix half of "Delete my account", finished later when it failed at the time. SERVER ONLY.
//
// deleteAccount (accountDeletion.ts) erases the site first and the Matrix account last; when the
// account server is down or refuses, the row in site.account_deletions keeps `matrix_error` and the
// person is told the operator removes it. This makes that promise true without waiting on anyone:
// the site retries every pending erase at boot and hourly (eraseMatrixAccount is idempotent — an
// account already deactivated answers ok), and the Doctor's `accounts.matrixErase` row counts the
// ones still waiting, with the fix when it never lands (the site's client lacks the admin grant).
import { eraseMatrixAccount, removeLinksOfDeletedAccount } from "./matrixAccountErase.ts";
import { DELETION_IN_PROGRESS } from "./deletionInProgress.generated.mjs";

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;

export type RetryDeps = {
  query: Query;
  erase: (matrixId: string) => Promise<{ ok: true } | { ok: false; code: string }>;
  log: (line: string) => void;
};

/** Deletions whose site half finished and whose Matrix half did not — the retry's list and the
 *  Doctor's count (doctorFacts.ts) are this one predicate. */
const PENDING = "FROM site.account_deletions WHERE matrix_error IS NOT NULL AND matrix_erased_at IS NULL AND site_erased_at IS NOT NULL";
/** @test-only exported so the test's table answers this exact statement; the product runs it in
 *  retryPendingMatrixErasures below. */
export const PENDING_MATRIX_ERASE_SQL = `SELECT matrix_id ${PENDING} ORDER BY requested_at LIMIT 100`;
/** The Doctor's fact: how many wait, and their distinct fixed codes (never an account id). */
export const PENDING_MATRIX_ERASE_COUNT_SQL = `SELECT count(*)::int AS n, array_remove(array_agg(DISTINCT matrix_error), NULL) AS codes ${PENDING}`;

/** One retry pass over every pending erase.
 *  @test-only exported so the tests run a pass with an injected query and erase; the product
 *  runs it through startMatrixEraseRetry in this module. */
export async function retryPendingMatrixErasures(deps: RetryDeps): Promise<{ finished: number; stillPending: number }> {
  const { rows } = await deps.query(PENDING_MATRIX_ERASE_SQL);
  let finished = 0;
  let stillPending = 0;
  for (const r of rows as { matrix_id: string }[]) {
    const m = await deps.erase(r.matrix_id).catch(() => ({ ok: false as const, code: "unreachable" }));
    if (m.ok) {
      await deps.query("UPDATE site.account_deletions SET matrix_erased_at = now(), matrix_error = NULL WHERE matrix_id = $1", [r.matrix_id]);
      finished++;
    } else {
      await deps.query("UPDATE site.account_deletions SET matrix_error = $2 WHERE matrix_id = $1", [r.matrix_id, m.code]);
      stillPending++;
    }
  }
  if (finished || stillPending) deps.log(`[account] Matrix erase retry: ${finished} finished, ${stillPending} still waiting`);
  return { finished, stillPending };
}

/** Account deletions whose ATTEMPT started an hour ago and never ended (the process died between the
 *  stream erase and the site erase), marked told. */
const STALLED_DELETIONS_SQL = `UPDATE site.account_deletions SET stall_notified_at = now(), attempt_ended_at = now(), attempt_outcome = 'stalled'
  WHERE attempt_started_at IS NOT NULL AND attempt_ended_at IS NULL AND site_erased_at IS NULL
    AND stall_notified_at IS NULL AND attempt_started_at < now() - make_interval(mins => ${DELETION_IN_PROGRESS.STALLED_AFTER_MINUTES})
  RETURNING 1`;
/** A stalled deletion is ENDED (outcome `stalled`: an attempt cannot legitimately last an hour, and
 *  the person still exists) and told to the operator ONCE per attempt (`stall_notified_at`), counts
 *  only. Until then the person's Patreon deliveries are answered 503 with nothing written, and Patreon
 *  redelivers them (stream-api webhooks.js; config/deletion-in-progress.mjs) — and a new Delete request
 *  supersedes the attempt once it is past the live bound (accountDeletion.ts startAttempt); the
 *  24-hour backstop is only for when this check is not running.
 *  @test-only exported so matrixEraseRetry.test.ts runs it on a real database with an injected notify;
 *  the product runs it hourly in startMatrixEraseRetry below. */
export async function noticeStalledDeletions(deps: { query: Query; notify: (n: { key: string; title: string; message: string }) => Promise<void> }): Promise<number> {
  const n = (await deps.query(STALLED_DELETIONS_SQL)).rows.length;
  if (n) {
    await deps.notify({
      key: "account.deletion-stalled",
      title: "An account deletion did not finish",
      // ≤ 200 characters (the notify route's limit).
      message: `${n} account deletion${n === 1 ? "" : "s"} stopped partway and ended; the person still exists. They press Delete my account again: it picks up where it stopped.`,
    });
  }
  return n;
}

/** Deletions finished before a deletion removed the account's sign-in links (task 90): the site and
 *  Matrix halves are both done, so the retry above never sees them, and their people met "Account
 *  deleted" when they came back through the same provider. Only this site's own rows, by their
 *  stored matrix id.
 *  @test-only exported so matrixEraseRetry.test.ts runs the sweep's statement; the product runs it in
 *  sweepEarlierDeletionLinks below. */
export const EARLIER_DELETIONS_SQL = `SELECT matrix_id FROM site.account_deletions
  WHERE site_erased_at IS NOT NULL AND matrix_erased_at IS NOT NULL ORDER BY requested_at LIMIT 500`;

/** Once per web start (again at the next hourly run while the sign-in service cannot be reached): those accounts' sign-in links removed (removeLinksOfDeletedAccount —
 *  only while MAS shows the account deactivated). Counts only in the log line. Idempotent: a later
 *  start finds no links left. Not once per row for ever, because that would need a column (a
 *  migration); per start it costs two admin reads per old deletion.
 *  @test-only exported so matrixEraseRetry.test.ts runs a sweep with an injected query; the product
 *  runs it once in startMatrixEraseRetry below. */
export async function sweepEarlierDeletionLinks(deps: { query: Query; removeLinks: (matrixId: string) => Promise<{ ok: true } | { ok: false; code: string }>; log: (line: string) => void }): Promise<{ cleared: number; failed: number; again: boolean }> {
  const { rows } = await deps.query(EARLIER_DELETIONS_SQL);
  let cleared = 0;
  let failed = 0;
  let again = false;
  for (const r of rows as { matrix_id: string }[]) {
    const m = await deps.removeLinks(r.matrix_id).catch(() => ({ ok: false as const, code: "unreachable" }));
    if (m.ok) { cleared++; continue; }
    failed++;
    // The sign-in service could not be asked: every later row would wait out the same timeout, in
    // front of the hourly retry. Stop here; the next run makes another pass. Any other answer (no
    // such account, still active, another server) will not change by asking again.
    if (m.code === "unreachable") { again = true; break; }
  }
  if (rows.length) deps.log(`[account] earlier deletions' sign-in links: ${cleared} cleared, ${failed} not (of ${rows.length})`);
  return { cleared, failed, again };
}

let started = false;
/** At boot and hourly (instrumentation.ts). Never throws. */
export function startMatrixEraseRetry(): void {
  if (started) return;
  started = true;
  let swept = false;
  const run = async () => {
    const { default: pool } = await import("../../lib/db.ts");
    if (!swept) {
      const out = await sweepEarlierDeletionLinks({
        query: (sql, params) => pool.query(sql, params),
        removeLinks: (id) => removeLinksOfDeletedAccount(id),
        log: (line) => console.log(line),
      }).catch((e) => { console.error("[account] earlier deletions' sign-in links: sweep failed:", e instanceof Error ? e.message : String(e)); return null; });
      // Done for this start only once a pass ran and reached the sign-in service; otherwise the
      // next hourly run makes another (the sign-in service down at web start used to mean never).
      swept = !!out && !out.again;
    }
    await retryPendingMatrixErasures({
      query: (sql, params) => pool.query(sql, params),
      erase: eraseMatrixAccount,
      log: (line) => console.log(line),
    }).catch((e) => console.error("[account] Matrix erase retry failed:", e instanceof Error ? e.message : String(e)));
    const { streamApiFetch } = await import("./streamApi.ts");
    await noticeStalledDeletions({
      query: (sql, params) => pool.query(sql, params),
      notify: async (n) => { console.error(`[account] ${n.title}: ${n.message}`); await streamApiFetch("/ops/notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(n) }).catch(() => {}); },
    }).catch((e) => console.error("[account] stalled-deletion check failed:", e instanceof Error ? e.message : String(e)));
  };
  void run();
  setInterval(() => void run(), 60 * 60 * 1000).unref?.();
}
