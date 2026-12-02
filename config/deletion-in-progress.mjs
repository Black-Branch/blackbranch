// "This site account is being deleted right now" — ONE fact, one source, read by every path that
// would write something about the person's Patreon (stream-api: a payment's resolve, the webhook's
// hold, the erase; web: Link Patreon, the membership read, "Check again", the sweep).
//
// The fact is the deletion's current ATTEMPT on site.account_deletions (v192): web stamps
// `attempt_started_at` (and clears `attempt_ended_at`) under the account's viewer lock when the
// person asks, before the stream erase; it stamps `attempt_ended_at` with an outcome when the attempt
// fails (the person still exists) and, with `site_erased_at`, when the site erase commits. In
// progress = an attempt started and neither ended nor erased. Not a clock: a retry an hour later is
// a new attempt with its own window. The bound below is a BACKSTOP only, for a process that died
// mid-attempt and never wrote the end (the hourly check raises a notice long before it).
//
// Do not import this file from a package: each carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; `check:instance-schema` fails when one drifts):
//   stream-api/deletionInProgress.generated.js   (CommonJS)
//   web/app/lib/deletionInProgress.generated.mjs (ESM)
// So this file imports NOTHING and exports ONE name.

export const DELETION_IN_PROGRESS = {
  /** The longest a LIVE attempt can take: the stream erase's 30 s timeout, the site erase's one
   *  transaction (its PayPal calls 10 s each, its lock waits), with room to spare. A new Delete request
   *  is refused only while the open attempt is younger than this; an older open attempt has no process
   *  behind it (web restarted mid-deletion) and the new request supersedes it (accountDeletion.ts
   *  startAttempt). */
  LIVE_ATTEMPT_MINUTES: 5,
  /** After this long an attempt with no end is reported as stalled (web matrixEraseRetry.ts). */
  STALLED_AFTER_MINUTES: 60,
  /** The backstop: an attempt older than this holds nothing, whatever it says. */
  BACKSTOP_HOURS: 24,
  /** SQL (developer-written, never input): the deletion of the account `matrixExpr` is in progress. */
  predicate(matrixExpr) {
    return `EXISTS (SELECT 1 FROM site.account_deletions dip WHERE dip.matrix_id = ${matrixExpr}
      AND dip.attempt_started_at IS NOT NULL AND dip.attempt_ended_at IS NULL AND dip.site_erased_at IS NULL
      AND dip.attempt_started_at > NOW() - INTERVAL '${DELETION_IN_PROGRESS.BACKSTOP_HOURS} hours')`;
  },
};
