// The bound on web's advisory-lock waits in the membership paths (task 71, round 14): Link Patreon,
// the membership write, Unlink's steps, an account deletion's attempt and its site transaction.
//
// Without it a waiter behind a holder that never lets go (a stuck request, a lock taken in the wrong
// place) holds its pool connection for ever, and web's pool is small (lib/db.ts: 10, no wait limit).
// The wait is bounded on the SERVER (`lock_timeout`, a clean 55P03 the caller turns into "busy, try
// again" with nothing written), and the waiter's connection is destroyed, never returned mid-transaction.
//
// 15 s, the same number as stream-api's (membership-lock.js lockWaitMs, at most 15 s): far above
// every legitimate hold on these locks (a few short statements; the deletion's site transaction with
// its PayPal calls, 10 s each, is the longest), far below a proxy's request timeout.

export const LOCK_WAIT_MS = 15_000;

/** The statement that bounds every lock wait of the transaction it runs in (run it right after BEGIN). */
export const lockTimeoutSql = (ms: number = LOCK_WAIT_MS) => `SET LOCAL lock_timeout = ${Math.max(1, Math.floor(ms))}`;

/** Postgres ended a lock wait at the bound (55P03): the transaction is aborted; nothing was written. */
export const isLockTimeout = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "55P03";
