// The after-stream checks (migration v206): the mechanical part of the after-stream read, run by
// itself. Each check is a query returning the rows that violate it for a window ($1 = the stream's
// start, $2 = its end, or now while it is open); none returned is a pass. The site plugin adds its
// own through `streamChecks` (plugins.js); this list holds only what any install has.
//
// When: a one-minute tick reads the newest stream. While it is open, a run every 15 minutes; once it
// has ended and the reopen grace window has passed, one final run; a stream that reopened and ended
// again has a new end, so it gets a new final run. Everything it needs is in the database, so a
// restart neither skips nor repeats a run.
//
// A failing check pushes once per stream through notify.js (quiet): the check's sentence and a count,
// never a row's content. The last run per stream is stored in stream.stream_check_runs, which the
// Doctor's "Last stream" row reads.
'use strict';

const { NATIVE_SQL } = require('./native-platform');
const { PLATFORM_LIVENESS: { RESUME_GRACE_MS } } = require('./platformLiveness.generated');

const TICK_MS = 60_000;
const LIVE_EVERY_MS = 15 * 60_000;
const SETTLE_MS = 60_000;
// How many failures stream.record_delivery keeps per path (migration v204 deletes the rest).
const FAILURES_KEPT = 300;

/** @type {{ name: string, sentence: string, sql: string }[]} */
const PRODUCT_CHECKS = [
  { name: 'unpriced-support', sentence: 'Payments the ledger could not price',
    sql: 'SELECT id FROM stream.unpriced_support WHERE created_at >= $1 AND created_at <= $2' },
  { name: 'reversal-holds', sentence: 'Refunds held for a payment that has not arrived',
    sql: 'SELECT event_id FROM stream.support_reversal_holds WHERE created_at >= $1 AND created_at <= $2' },
  { name: 'payment-reversals', sentence: 'Payments taken back (refunds or disputes)',
    sql: 'SELECT payment_id FROM site.payment_reversals WHERE created_at >= $1 AND created_at <= $2' },
  { name: 'sessions-unsigned', sentence: 'New site sessions that never finished signing in',
    sql: 'SELECT session_id FROM site.user_sessions WHERE created_at >= $1 AND created_at <= $2 AND signed_in_at IS NULL' },
  // A site line wanted on a platform with neither a copy there nor a recorded failure (deliveries,
  // v204: a chat copy's failure carries the site line's id as its ref): lost without a trace. A path
  // holding FAILURES_KEPT failures has been pruned, so a line older than its oldest kept failure may
  // have lost its record to the pruning: it cannot be judged and is not counted.
  { name: 'copies-unrecorded', sentence: 'Site chat lines that never reached a platform, with no failure recorded',
    sql: `SELECT m.id, d.platform
            FROM site.chat_messages m
            CROSS JOIN LATERAL unnest(string_to_array(coalesce(nullif(m.dest_platforms, ''), m.dest_platform), ',')) d(platform)
           WHERE m.created_at >= $1 AND m.created_at <= $2 AND d.platform <> '' AND d.platform NOT IN ${NATIVE_SQL}
             AND NOT EXISTS (SELECT 1 FROM site.chat_message_platform_copies c WHERE c.site_msg_id = m.id AND c.platform = d.platform)
             AND NOT EXISTS (SELECT 1 FROM stream.delivery_failures f
                              WHERE f.path = 'chat-copy/' || d.platform AND f.ref = m.id::text)
             AND NOT EXISTS (SELECT 1 FROM stream.delivery_failures f
                              WHERE f.path = 'chat-copy/' || d.platform
                             HAVING count(*) >= ${FAILURES_KEPT} AND m.created_at < min(f.at))` },
  // A copy that failed carrying the platform's own named reason (YouTube's daily allowance or its
  // named rate limits, web sendDelivery.ts) is the platform's answer, not ours: like a refusal in the
  // platform's words (class 'refused'), it is counted by no check here. The Doctor's delivery rows
  // still show it.
  { name: 'copies-failed', sentence: 'Chat copies that failed for no reason the platform gave',
    sql: `SELECT id FROM stream.delivery_failures
           WHERE path LIKE 'chat-copy/%' AND class = 'unexplained' AND at >= $1 AND at <= $2
             AND (code IS NULL OR code <> ALL (ARRAY['youtube.quota', 'youtube.rateLimitExceeded', 'youtube.userRateLimitExceeded']))` },
  { name: 'reader-gaps', sentence: 'Stretches a chat reader went without its connection while live',
    sql: 'SELECT id FROM stream.reader_gaps WHERE to_at >= $1 AND from_at <= $2' },
];

/**
 * @param {object} deps
 * @param {import('pg').Pool} deps.pool
 * @param {(key: string, title: string, message: string) => unknown} deps.notify
 * @param {{ name: string, sentence: string, sql: string }[]} [deps.extraChecks] the site plugin's
 * @param {() => number} [deps.now]
 */
function createStreamChecks({ pool, notify, extraChecks = [], now = Date.now, log = console,
  schedule = setInterval, cancel = clearInterval }) {
  const checks = [...PRODUCT_CHECKS, ...extraChecks];

  /** Every check over one window: [{ name, sentence, n }]. A check that throws counts as -1 (not run). */
  async function runChecks(from, to) {
    const out = [];
    for (const c of checks) {
      try {
        const { rows } = await pool.query(`SELECT count(*)::int AS n FROM (${c.sql}) v`, [from, to]);
        out.push({ name: c.name, sentence: c.sentence, n: rows[0].n });
      } catch (e) {
        log.warn(`[stream-checks] ${c.name} failed to run: ${e.message}`);
        out.push({ name: c.name, sentence: c.sentence, n: -1 });
      }
    }
    return out;
  }

  /** Run, store as the stream's last run, and push each newly failing check once per stream. */
  async function runFor(s, final) {
    const at = new Date(now());
    // A live run stops a minute short of now: a chat copy still in flight is not yet lost.
    const results = await runChecks(s.started_at, final ? s.ended_at : new Date(at.getTime() - SETTLE_MS));
    await pool.query(
      `INSERT INTO stream.stream_check_runs (stream_id, ran_at, final, window_end, results)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (stream_id) DO UPDATE SET ran_at = EXCLUDED.ran_at, final = EXCLUDED.final,
         window_end = EXCLUDED.window_end, results = EXCLUDED.results`,
      [s.stream_id, at, final, final ? s.ended_at : null, JSON.stringify(results)]);
    for (const r of results) {
      if (!(r.n > 0)) continue;
      // Claimed in one statement, so two processes (a restart's overlap) never push the same check twice.
      const claimed = await pool.query(
        `UPDATE stream.stream_check_runs SET pushed = array_append(pushed, $2)
          WHERE stream_id = $1 AND NOT ($2 = ANY(pushed))`, [s.stream_id, r.name]);
      if (claimed.rowCount) notify(`stream-check.${r.name}`, 'After-stream check failed', `${r.sentence}: ${r.n}. The Admin Panel's Doctor has the detail.`);
    }
    log.log(`[stream-checks] ${final ? 'final' : 'live'} run for ${s.stream_id}: ${results.filter((r) => r.n > 0).map((r) => `${r.name}=${r.n}`).join(' ') || 'all passed'}`);
    return results;
  }

  /** One tick: decide from the newest stream and its stored last run. Resolves to 'live' | 'final' | null. */
  async function tick() {
    const { rows } = await pool.query(
      `SELECT s.stream_id, s.started_at, s.ended_at, r.ran_at, r.final, r.window_end
         FROM stream.sessions s LEFT JOIN stream.stream_check_runs r ON r.stream_id = s.stream_id
        ORDER BY s.started_at DESC LIMIT 1`);
    const s = rows[0];
    if (!s) return null;
    const t = now();
    if (s.ended_at == null) {
      if (s.ran_at && t - new Date(s.ran_at).getTime() < LIVE_EVERY_MS) return null;
      await runFor(s, false);
      return 'live';
    }
    if (t - new Date(s.ended_at).getTime() < RESUME_GRACE_MS) return null;
    if (s.final && s.window_end && new Date(s.window_end).getTime() === new Date(s.ended_at).getTime()) return null;
    await runFor(s, true);
    return 'final';
  }

  let handle = null;
  let running = null;
  let stopped = false;
  function run() {
    if (stopped || running) return running || Promise.resolve();
    running = tick()
      .catch((e) => log.warn(`[stream-checks] tick failed: ${e.message}`))
      .finally(() => { running = null; });
    return running;
  }
  function start() {
    handle = schedule(run, TICK_MS);
    handle?.unref?.();
  }
  /** The drain's step before pool.end(): no new tick; resolves when a running one is done. */
  function stop() {
    stopped = true;
    if (handle != null) { cancel(handle); handle = null; }
    return running || Promise.resolve();
  }

  return { tick, start, stop };
}

module.exports = { createStreamChecks, FAILURES_KEPT };
