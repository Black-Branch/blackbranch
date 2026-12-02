// A purge's Kick and YouTube removals, kept as a list (site.platform_purge_items, v197) so a purge
// says how far it got and can finish (task 112). Kick and YouTube delete one message per call; a
// press removes at most PER_PRESS of them, the row says "deleted <removed>/<all>" (and more_left, or
// allowance_spent), and Remove the rest (POST /api/mod/purge/continue → continuePurge) takes the next
// ones from the list — never one already removed, nor one YouTube said is gone (404).
//
// YouTube's daily allowance: every Data API call spends units of the one 10,000-unit day the site's
// chat copies to YouTube also spend. YouTube's quota table (developers.google.com/youtube/v3/
// determine_quota_cost, read 2026-11-27) prices liveChatMessages.delete at 20 units, the same as a
// chat copy (liveChatMessages.insert, 20); liveChatBans.insert and .delete at 200. Removals may spend
// YOUTUBE_PURGE_DAILY_DELETES calls in any 24 hours (counted from site.platform_purge_calls: every
// call, the broadcaster's retry after a 403 included, written before it is sent): 2,000 units, a fifth of the day. With the
// waiting-ban share (youtubeWaiting.ts, 20 bans = 4,000) both spent, 4,000 units — 200 chat copies —
// still remain for the night. Past it a purge stops with a true line and the rest stay on the list.
import pool from "@/lib/db";

type Platform = "kick" | "youtube";

/** The most deletes one press sends, per platform (each is one call, made one after another). */
export const PER_PRESS: Readonly<Record<"kick" | "youtube", number>> = { kick: 50, youtube: 25 };
/** liveChatMessages.delete calls removals may make in any 24 hours (20 units each: 2,000 units).
 *  @test-only the purge reads it here; its test spends exactly this many. */
export const YOUTUBE_PURGE_DAILY_DELETES = 100;


/** Tries a message gets before its failure is final ("could not be removed"). */
const MAX_TRIES = 3;
/** The longest one call to Kick's or YouTube's API may take (both modules abort it then). */
export const PLATFORM_CALL_TIMEOUT_MS = 8_000;
/** The pause after each delete in one press (Kick: polite pacing; YouTube none). */
export const PACE_MS: Readonly<Record<Platform, number>> = { kick: 150, youtube: 0 };
/** A claim with no answer after this long was cut off (a restart mid-send) and may be claimed again:
 *  the longest a press can take — every call of a full press timing out, plus YouTube's one second
 *  call as the broadcaster — and a minute for the database. Before then a claimed id is "still with
 *  an earlier press", never offered again as if nothing were happening.
 *  @test-only the claim reads it here; its test checks it outlasts the longest press and is derived from it. */
export const STALE_SENDING_MS = Math.max(...(["kick", "youtube"] as const).map((p) =>
  PER_PRESS[p] * (PLATFORM_CALL_TIMEOUT_MS + PACE_MS[p]) + (p === "youtube" ? PLATFORM_CALL_TIMEOUT_MS : 0))) + 60_000;
const STALE_SENDING = `make_interval(secs => ${STALE_SENDING_MS / 1000})`;

/** A list that ends with something still left on it (the 7-day prune): its purge's newest row says so, in the same statement, so the line no longer offers a
 *  Remove the rest that would find nothing (modPropagation.ts restOf reads the newest row). */
const LIST_EXPIRED = "list_expired";
/** Who an action the product takes by itself is recorded as (stream-api identity.js, platformRetry.ts:
 *  'system'), never a moderator who did nothing then. */
const SYSTEM = "system";

/** Put a purge's ids on its list (each once; a repeat is ignored), and prune what is older than 7 days:
 *  a list pruned with ids still left on it closes its purge there with a LIST_EXPIRED row, recorded
 *  as the system's, in the same statement as the prune. */
export async function queueItems(batchId: string, platform: Platform, targetId: string, ids: string[]): Promise<void> {
  await pool.query(`WITH gone AS (
      DELETE FROM site.platform_purge_items WHERE created_at < now() - interval '7 days'
      RETURNING batch_id, platform, target_id, state)
    INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id)
    SELECT 'purge', l.platform, '${SYSTEM}', l.target_id, false, '${LIST_EXPIRED}', l.batch_id
      FROM (SELECT DISTINCT batch_id, platform, target_id FROM gone WHERE state IN ('pending', 'sending', 'failed')) l
     -- (The statement sees the list as it was before its DELETE: what stays is what is newer.)
     WHERE NOT EXISTS (SELECT 1 FROM site.platform_purge_items k WHERE k.batch_id = l.batch_id AND k.platform = l.platform
                         AND k.created_at >= now() - interval '7 days')`);
  await pool.query(`DELETE FROM site.platform_purge_calls WHERE at < now() - interval '7 days'`);
  if (ids.length === 0) return;
  await pool.query(
    `INSERT INTO site.platform_purge_items (batch_id, platform, message_id, target_id)
     SELECT $1::uuid, $2, m, $3 FROM unnest($4::text[]) AS m
     ON CONFLICT DO NOTHING`,
    [batchId, platform, targetId, [...new Set(ids)]],
  );
}

/** Run `fn` holding the platform's purge lock, in one transaction: claims and the share are decided
 *  one press at a time, in this process and any other on the same database. */
async function locked<T>(platform: Platform, fn: (q: (sql: string, p: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('bb.platform_purge.' || $1))`, [platform]);
    const out = await fn((sql, p) => c.query(sql, p));
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** YouTube delete calls removals may still make today: the share less every call made (the ledger). */
const SHARE_LEFT_SQL = `SELECT ${YOUTUBE_PURGE_DAILY_DELETES} - count(*)::int AS n FROM site.platform_purge_calls
                         WHERE platform = 'youtube' AND at > now() - interval '24 hours'`;

/** Claim the next ids to send — at most `n`, and on YouTube at most the day's share left — in ONE
 *  locked statement that also writes each one's call into the ledger before it is sent: a second
 *  press at the same moment claims others or none, and never spends past the share. Never one that
 *  is removed, gone or final. */
export async function claimItems(batchId: string, platform: Platform, n: number): Promise<string[]> {
  return locked(platform, async (q) => {
    const share = platform === "youtube" ? Number((await q(SHARE_LEFT_SQL, [])).rows[0]?.n ?? 0) : n;
    const take = Math.max(0, Math.min(n, share));
    if (take === 0) return [];
    const { rows } = await q(
      `WITH picked AS (
         SELECT message_id FROM site.platform_purge_items
          WHERE batch_id = $1::uuid AND platform = $2
            AND (state IN ('pending', 'failed') OR (state = 'sending' AND attempted_at < now() - ${STALE_SENDING}))
          ORDER BY created_at, message_id LIMIT $3
       ), claimed AS (
         UPDATE site.platform_purge_items i SET state = 'sending', tries = i.tries + 1, attempted_at = now()
           FROM picked WHERE i.batch_id = $1::uuid AND i.platform = $2 AND i.message_id = picked.message_id
         RETURNING i.message_id
       ), calls AS (
         INSERT INTO site.platform_purge_calls (platform, batch_id, message_id) SELECT $2, $1::uuid, message_id FROM claimed
       )
       SELECT message_id FROM claimed ORDER BY message_id`,
      [batchId, platform, take],
    );
    return rows.map((r) => String(r.message_id));
  });
}

/** A second call for one claimed id (the broadcaster's permission after a 403): written into the
 *  ledger first, and only while the day's share allows it. */
export async function claimExtraCall(batchId: string, platform: Platform, id: string): Promise<boolean> {
  return locked(platform, async (q) => {
    if (platform === "youtube" && Number((await q(SHARE_LEFT_SQL, [])).rows[0]?.n ?? 0) <= 0) return false;
    await q(`INSERT INTO site.platform_purge_calls (platform, batch_id, message_id) VALUES ($1, $2::uuid, $3)`, [platform, batchId, id]);
    return true;
  });
}

/** What became of one claimed id: removed (2xx), gone (the platform no longer has it: 404), or
 *  failed — asked again by the next press, final ("stuck") after MAX_TRIES. */
export async function markItem(batchId: string, platform: Platform, id: string, outcome: "deleted" | "gone" | "failed"): Promise<void> {
  await pool.query(
    `UPDATE site.platform_purge_items
        SET state = CASE WHEN $4 = 'failed' AND tries >= ${MAX_TRIES} THEN 'stuck' ELSE $4 END
      WHERE batch_id = $1::uuid AND platform = $2 AND message_id = $3`,
    [batchId, platform, id, outcome],
  );
}

/** A purge that can no longer go on there (YouTube: the chat ended in the middle of it): every id
 *  still listed — waiting, failed, or a claim cut off — is closed as final ("stuck"), under the
 *  platform's lock so no press is claiming them meanwhile. One another press still holds goes on. */
export async function closeItems(batchId: string, platform: Platform): Promise<void> {
  await locked(platform, (q) => q(
    `UPDATE site.platform_purge_items SET state = 'stuck'
      WHERE batch_id = $1::uuid AND platform = $2
        AND (state IN ('pending', 'failed') OR (state = 'sending' AND attempted_at < now() - ${STALE_SENDING}))`,
    [batchId, platform]));
}

type Progress = { removed: number; total: number; stuck: number; left: number; held: number };

/** How far a purge got on one platform: removed (or gone) of all, final failures, how many are left,
 *  and how many of those another press still holds (claimed, not stale). */
export async function purgeProgress(batchId: string, platform: Platform): Promise<Progress> {
  const { rows } = await pool.query<{ removed: number; total: number; stuck: number; held: number }>(
    `SELECT count(*) FILTER (WHERE state IN ('deleted', 'gone'))::int AS removed,
            count(*) FILTER (WHERE state = 'stuck')::int AS stuck, count(*)::int AS total,
            count(*) FILTER (WHERE state = 'sending' AND attempted_at >= now() - ${STALE_SENDING})::int AS held
       FROM site.platform_purge_items WHERE batch_id = $1::uuid AND platform = $2`,
    [batchId, platform],
  );
  const removed = Number(rows[0]?.removed ?? 0), total = Number(rows[0]?.total ?? 0), stuck = Number(rows[0]?.stuck ?? 0);
  return { removed, total, stuck, left: total - removed - stuck, held: Number(rows[0]?.held ?? 0) };
}

/** The YouTube removals this site may still send today (its share of the daily allowance). */
export async function youtubeDeletesLeftToday(): Promise<number> {
  return Math.max(0, Number((await pool.query<{ n: number }>(SHARE_LEFT_SQL)).rows[0]?.n ?? 0));
}

/** The row's detail: "deleted 25/61 more_left", "deleted 39/61 allowance_spent", "deleted 1/2 stuck_1",
 *  "deleted 0/2 held_2" (another press still holds them: no Remove the rest), "deleted 61/61". */
export function progressDetail(p: Progress, spent: boolean): string {
  const free = p.left - p.held;
  const left = free > 0 ? (spent ? " allowance_spent" : " more_left") : "";
  return `deleted ${p.removed}/${p.total}${left}${p.held > 0 ? ` held_${p.held}` : ""}${p.stuck > 0 ? ` stuck_${p.stuck}` : ""}`;
}

/** The purge's target on that platform's list (who it was for), or null when there is no list. */
export async function purgeTargetOf(batchId: string, platform: Platform): Promise<string | null> {
  const { rows } = await pool.query<{ target_id: string }>(
    `SELECT target_id FROM site.platform_purge_items WHERE batch_id = $1::uuid AND platform = $2 LIMIT 1`, [batchId, platform]);
  return rows[0]?.target_id ?? null;
}

/** Remove the rest: the next share of a purge's list on one platform, by `mod`, recorded in the same
 *  batch (the newest row per platform is the answer). Every ceiling check comes before (the route). */
export async function continuePurge(mod: string, batchId: string, platform: Platform): Promise<void> {
  const target = await purgeTargetOf(batchId, platform);
  if (!target) return;
  // Imported here: kick.ts and youtube.ts import this file for the list.
  if (platform === "youtube") { const { purgeOnYouTube } = await import("./youtube"); await purgeOnYouTube(mod, target, [], batchId, { continuing: true }); }
  else { const { purgeOnKick } = await import("./kick"); await purgeOnKick(mod, target, [], batchId, { continuing: true }); }
}
