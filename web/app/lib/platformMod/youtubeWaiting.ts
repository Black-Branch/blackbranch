// A YouTube ban or timeout made while the stream was off waits (detail `waiting_for_stream`,
// youtube.ts) and is sent here once a live chat exists, into its own batch — the moderator's status
// line and Mod history read it back like any other answer. It is sent hours or days after the press,
// so it goes out only as the site's ban stands NOW:
//   • only while its batch is still the target's newest ban / timeout / unban, a timeout only for
//     the time it has left (platformRetry.ts, the Retry's own rule), and only while the target is
//     banned here now; otherwise closed as `waiting_cancelled:<why>`;
//   • never weaker than a live ban: the same ceiling, judged now (a target who has since become a
//     moderator or Staff is not banned by a deferred ban; an undecidable check waits);
//   • never with the linked account of someone who is no longer a moderator: the ban is still the
//     site's decision, so it goes out with the broadcaster's own permission (acted_via broadcaster).
//
// What it costs (YouTube Data API, the 10,000-unit daily allowance shared with cross-posting):
// nothing while no ban waits or no stream is running (both are database reads). During a stream,
// one check of the channel's live page (no quota) and, when it names a video, one videos.list
// (1 unit; the live chat id is then cached for 5 minutes, platformChat.ts) per sweep, every
// SWEEP_MS; then one liveChatBans.insert per waiting ban (YouTube's quota table prices it at 200),
// at most YOUTUBE_WAITING_DAILY_SENDS a day. An unban never sends a ban: it lifts the ids the site
// was given (youtube.ts unbanOnYouTube, 200 units each, at most YOUTUBE_MAX_LIFTS = 5 lifts a press and
// one repeat of a lift refused 403: 1,200 at most; this sweep's own follow-up acts as the broadcaster,
// so it never repeats one: 1,000), outside that share.
import type { PoolClient } from "pg";
import pool from "@/lib/db";
import { instanceString } from "@/app/lib/instanceConfigServer";
import { ytLiveChatState } from "@/app/lib/platformChat";
import { newestActions, standingOf, bannedNow } from "@/app/lib/platformRetry";
import { checkAccountCanonicalsCeiling, checkModerationCeiling, type CeilingQuery } from "@/app/lib/modCeiling";
import { MOD_GATE_SQL, passesModGate, type ModGateRow } from "@/app/lib/modRole";
import { banOnYouTube, unbanOnYouTube, sendState, WAITING, SENDING, INTERRUPTED, SEND_OUT } from "./youtube";
import { record } from "./shared";

const SWEEP_MS = 5 * 60 * 1000;
/** The most waiting bans the sweep sends in any 24 hours: at YouTube's 200 units a ban, 4,000 of
 *  the 10,000-unit day cross-posting shares. Past it the rest keep waiting (and show as waiting).
 *  @test-only the sweep reads it here; its test fills the day to exactly this many sends. */
export const YOUTUBE_WAITING_DAILY_SENDS = 20;
/** A row marked as being sent with no answer after this long was cut off (a restart mid-send). */
const INTERRUPTED_AFTER_MIN = 10;
/** Only one sweep runs at a time, in this process and in any other on the same database. */
const LOCK_SQL = `SELECT pg_try_advisory_lock(hashtext('bb.youtube_waiting_sweep')) AS got`;
const UNLOCK_SQL = `SELECT pg_advisory_unlock(hashtext('bb.youtube_waiting_sweep'))`;

// The waiting rows still unanswered: no later YouTube row in the same batch (the "being sent" mark
// is a later row, so a marked ban is never picked again).
const WAITING_SQL = `
  SELECT a.id, a.action, a.performed_by, a.target_id, a.batch_id::text AS batch_id, a.duration_seconds
    FROM site.platform_mod_actions a
   WHERE a.platform = 'youtube' AND a.action IN ('ban', 'timeout') AND a.detail = $1
     AND a.target_id IS NOT NULL AND a.batch_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions b
                      WHERE b.batch_id = a.batch_id AND b.platform = 'youtube' AND b.id > a.id)
   ORDER BY a.id
   LIMIT 50`;

// Marks left with no answer after them for INTERRUPTED_AFTER_MIN: the send was cut off. Said as such
// (a Retry re-runs it by hand), never sent again by the sweep.
const INTERRUPTED_SQL = `
  SELECT a.action, a.performed_by, a.target_id, a.batch_id::text AS batch_id
    FROM site.platform_mod_actions a
   WHERE a.platform = 'youtube' AND a.action IN ('ban', 'timeout') AND a.detail = '${SENDING}'
     AND a.created_at < now() - make_interval(mins => ${INTERRUPTED_AFTER_MIN})
     AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions b
                      WHERE b.batch_id = a.batch_id AND b.platform = 'youtube' AND b.id > a.id)
   LIMIT 50`;

// What the sweep has spent in the last 24 hours: one mark per send, except a mark whose very next
// row in its batch is the re-check's close (the ban was never sent).
const SPENT_SQL = `
  SELECT count(*)::int AS n FROM site.platform_mod_actions a
   WHERE a.platform = 'youtube' AND a.detail = '${SENDING}' AND a.created_at > now() - interval '1 day'
     AND NOT EXISTS (
       SELECT 1 FROM site.platform_mod_actions c
        WHERE c.batch_id = a.batch_id AND c.platform = 'youtube' AND c.action = a.action AND c.id > a.id
          AND c.detail LIKE 'waiting_cancelled:%'
          AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions m
                           WHERE m.batch_id = a.batch_id AND m.platform = 'youtube' AND m.id > a.id AND m.id < c.id))`;

type Waiting = { id: string; action: string; performed_by: string; target_id: string; batch_id: string; duration_seconds: number | null };
type Q = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** Is `r` still the site's ban now: its batch the target's newest action, and the target banned? */
async function stillStanding(r: Waiting, q: Q) {
  const newest = await newestActions([r.target_id], q);
  const standing = standingOf({ action: r.action, batch_id: r.batch_id }, newest.get(r.target_id));
  if (!standing.ok) return standing;
  if (!(await bannedNow(r.target_id, q))) return { ok: false as const, supersededBy: "unban" as const };
  return standing;
}

// Unbans that came while a waiting ban was being sent (youtube.ts SEND_OUT), not yet finished: the
// targets to finish them for. Run on EVERY sweep, before anything else, whatever else is waiting.
const SEND_OUT_TARGETS_SQL = `
  SELECT DISTINCT a.target_id FROM site.platform_mod_actions a
   WHERE a.platform = 'youtube' AND a.action = 'unban' AND a.detail = '${SEND_OUT}' AND a.target_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions b
                      WHERE b.batch_id = a.batch_id AND b.platform = 'youtube' AND b.id > a.id)
   LIMIT 50`;
const SEND_OUTS_SQL = `
  SELECT a.id, a.performed_by, a.batch_id::text AS batch_id FROM site.platform_mod_actions a
   WHERE a.platform = 'youtube' AND a.action = 'unban' AND a.detail = '${SEND_OUT}' AND a.target_id = $1
     AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions b
                      WHERE b.batch_id = a.batch_id AND b.platform = 'youtube' AND b.id > a.id)
   ORDER BY a.id`;
/** The "being sent" mark, written BEFORE a send. Its write THROWS (unlike record()): a send that
 *  could not be marked is not made, so an overlap or a restart never sends it twice. */
async function markSending(r: { action: "ban" | "timeout"; performedBy: string; targetId: string; batchId: string; durationSeconds: number | null }): Promise<void> {
  await pool.query(
    `INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, duration_seconds, ok, detail, batch_id)
     VALUES ($1, 'youtube', $2, $3, $4, false, $5, $6)`,
    [r.action, r.performedBy, r.targetId, r.durationSeconds, SENDING, r.batchId]);
}

/** The sweep's sends in the last 24 hours (one mark each). */
async function spentToday(): Promise<number> {
  return Number((await pool.query<{ n: number }>(SPENT_SQL)).rows[0]?.n ?? 0);
}

/** Finish every unban of `target` that waited on a ban being sent (youtube.ts SEND_OUT), once that
 *  send has answered (or was said cut off). An unban is a moderator's own decision: it goes out with
 *  the BROADCASTER's permission and is recorded in the name of the moderator who pressed Unban —
 *  never in the name, or with the linked account, of whoever pressed the ban. A later action that
 *  replaced the unban closes it as replaced; otherwise unbanOnYouTube lifts the ids the site was
 *  given, at most YOUTUBE_MAX_LIFTS (5) a sweep for each such unban, newest first (more left: its
 *  line says so, and its Retry lifts the next ones), or says once that it is not certain (a send whose
 *  answer was lost). It never sends a ban. */
async function finishSendOuts(target: string, q: Q): Promise<void> {
  const { rows: unbans } = await pool.query<{ id: string; performed_by: string; batch_id: string }>(SEND_OUTS_SQL, [target]);
  if (unbans.length === 0) return;
  if ((await sendState(target))?.inFlight) return;
  const newest = (await newestActions([target], q)).get(target);
  for (const u of unbans) {
    if (!newest || newest.batchId !== u.batch_id || newest.banned) {
      await record({ action: "unban", platform: "youtube", performedBy: u.performed_by, targetId: target, batchId: u.batch_id,
        ok: true, detail: `waiting_cancelled:${newest?.action === "ban" || newest?.action === "timeout" ? newest.action : "unknown"}` });
      continue;
    }
    await unbanOnYouTube(u.performed_by, target, u.batch_id, { asBroadcaster: true });
  }
}

let sweeping: Promise<void> | null = null;

/** Send every waiting YouTube ban the live chat can take now. A no-op while nothing waits, no
 *  stream runs, or YouTube has no live chat. Never throws. One sweep at a time: a second call while
 *  one runs waits for it and sends nothing of its own.
 *  @test-only startYouTubeWaitingSweep runs it on a timer; the test runs one sweep at a time. */
export function sendWaitingYouTubeBans(): Promise<void> {
  sweeping ??= sweepLocked().finally(() => { sweeping = null; });
  return sweeping;
}

async function sweepLocked(): Promise<void> {
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    const { rows: lock } = await client.query<{ got: boolean }>(LOCK_SQL);
    if (!lock[0]?.got) return;
    try {
      await sweep();
    } finally {
      await client.query(UNLOCK_SQL).catch(() => {});
    }
  } catch (e) {
    console.error(`[mod-platform] waiting YouTube bans: sweep failed: ${(e as Error)?.message ?? e}`);
  } finally {
    client?.release();
  }
}

async function sweep(): Promise<void> {
  const q: Q = (sql, params) => pool.query(sql, params);
  // A send cut off by a restart: said, never repeated.
  for (const r of (await pool.query<Omit<Waiting, "id" | "duration_seconds">>(INTERRUPTED_SQL)).rows) {
    await record({ action: r.action === "timeout" ? "timeout" : "ban", platform: "youtube", performedBy: r.performed_by,
      targetId: r.target_id, batchId: r.batch_id, ok: false, detail: INTERRUPTED });
  }
  // Unbans that waited on a send: finished first, on every sweep, stream or not.
  for (const r of (await pool.query<{ target_id: string }>(SEND_OUT_TARGETS_SQL)).rows) await finishSendOuts(r.target_id, q);
  const { rows } = await pool.query<Waiting>(WAITING_SQL, [WAITING]);
  if (rows.length === 0) return;
  const channelId = instanceString("platform.youtube.channelId");
  if (!channelId) return;
  // No stream running: nothing is asked of YouTube at all.
  const { rows: live } = await pool.query(`SELECT 1 FROM stream.sessions WHERE ended_at IS NULL LIMIT 1`);
  if (live.length === 0) return;
  const state = await ytLiveChatState(channelId);
  if (!("liveChatId" in state)) return;
  let left = YOUTUBE_WAITING_DAILY_SENDS - (await spentToday());
  for (const r of rows) {
    const kind = r.action === "timeout" ? "timeout" as const : "ban" as const;
    const base = { action: kind, platform: "youtube", performedBy: r.performed_by, targetId: r.target_id, batchId: r.batch_id };
    const close = (why: string) => record({ ...base, ok: true, detail: `waiting_cancelled:${why}` });
    const standing = await stillStanding(r, q);
    if (!standing.ok) { await close(standing.supersededBy); continue; }
    // The ceiling a live ban passes, judged now; a check that cannot decide waits for the next sweep.
    const denied = r.target_id.startsWith("@")
      ? (await checkModerationCeiling(r.performed_by, r.target_id, q as CeilingQuery)) ?? (await checkAccountCanonicalsCeiling(r.performed_by, r.target_id, q as CeilingQuery))
      : await checkModerationCeiling(r.performed_by, r.target_id, q as CeilingQuery);
    if (denied?.status === 503) continue;
    if (denied) { await close("ceiling"); continue; }
    // The day's share is spent: the rest keep waiting for tomorrow's.
    if (left <= 0) {
      console.warn(`[mod-platform] waiting YouTube bans: the daily share (${YOUTUBE_WAITING_DAILY_SENDS} sends) is spent; the rest keep waiting`);
      return;
    }
    const gate = (await pool.query<ModGateRow>(MOD_GATE_SQL, [r.performed_by])).rows[0];
    const stillMod = passesModGate(gate);
    // Marked as being sent BEFORE the call: an overlap or a restart never sends it twice.
    await markSending({ ...base, durationSeconds: standing.durationSeconds });
    // Read again immediately before the send: anything that changed during the checks above. Closed
    // here, nothing went to YouTube and nothing of the day's share is spent (SPENT_SQL agrees).
    const now = await stillStanding(r, q);
    if (!now.ok) { await close(now.supersededBy); continue; }
    left--;
    if (!stillMod) console.warn(`[mod-platform] waiting YouTube ban: ${r.performed_by} is no longer a moderator; sent with the broadcaster's permission (target=${r.target_id} batch=${r.batch_id})`);
    try {
      await banOnYouTube(r.performed_by, r.target_id, now.durationSeconds, r.batch_id, { asBroadcaster: !stillMod });
    } finally {
      // An unban that came while the send was out found nothing to lift yet: finished now, so the
      // person is not left banned on YouTube with the unban reading done. A restart before this
      // line leaves it to the next sweep's first step.
      await finishSendOuts(r.target_id, q);
    }
  }
}

let started = false;
/** From instrumentation.ts: one sweep now and every SWEEP_MS. */
export function startYouTubeWaitingSweep(): void {
  if (started) return;
  started = true;
  void sendWaitingYouTubeBans();
  const t = setInterval(() => void sendWaitingYouTubeBans(), SWEEP_MS);
  (t as { unref?: () => void }).unref?.();
}
