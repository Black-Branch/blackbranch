// YouTube live-chat moderation via the Data API (liveChat/bans +
// liveChat/messages — both accept the already-granted
// `https://www.googleapis.com/auth/youtube` scope, so no relink is needed).
// Hard constraint: everything here works only WHILE LIVE — the API operates on
// the active liveChatId. A ban or timeout made while the stream is off is recorded as
// `waiting_for_stream` and sent when a live chat exists (youtubeWaiting.ts); "YouTube could not be
// asked" is `youtube_unreachable`, a failure with a Retry.
//
// The API acts as the token's owner, who must be an owner/mod of the live chat.
// A site mod who isn't a YouTube-side mod gets a per-target 403 — retried once
// with the broadcaster's token, which always has chat-owner power.
//
// Quota: each call costs Data API units from the same 10k/day budget as
// cross-post inserts. Cost is logged, never blocking.

import pool from "@/lib/db";
import { ytLiveChatState } from "@/app/lib/platformChat";
import {
  record, targetPlatformId, getCapableToken, getBroadcasterToken,
  type PlatformModAction, type CapableToken,
} from "./shared";
import { instanceString } from "@/app/lib/instanceConfigServer";
import { YOUTUBE_MAX_LIFTS } from "@/app/lib/modPropagation";
import { queueItems, claimItems, claimExtraCall, markItem, closeItems, purgeProgress, progressDetail, youtubeDeletesLeftToday, PER_PRESS, PLATFORM_CALL_TIMEOUT_MS } from "./purgeWork";

const SCOPE_YT = "https://www.googleapis.com/auth/youtube";
// Instance key platform.youtube.channelId, read per call.
const youtubeChannelId = () => instanceString("platform.youtube.channelId");

// Two YouTube message-id spaces exist side by side: the Data API's own ids
// ("LCC." prefix — what liveChat/messages DELETE accepts; captured from
// cross-post insert responses into site.chat_message_platform_copies) and the
// innertube renderer ids the chat ingest stores in chat_log.platform_msg_id
// (matchable against markChatItemAsDeletedAction, but NOT Data-API-deletable).
// Deletes are gated on this so a doomed attempt doesn't burn quota units (20 a delete).
const isYtApiMessageId = (id: string) => id.startsWith("LCC.");

type YtResult = { ok: boolean; status: number | null; detail: string | null; banId?: string | null };

async function ytApi(
  cap: CapableToken,
  method: "POST" | "DELETE",
  pathAndQuery: string,
  body?: unknown
): Promise<YtResult> {
  try {
    const res = await fetch(`https://www.googleapis.com/youtube/v3${pathAndQuery}`, {
      method,
      headers: {
        Authorization: `Bearer ${cap.token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(PLATFORM_CALL_TIMEOUT_MS),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 500);
      return { ok: false, status: res.status, detail };
    }
    // liveChatBans.insert returns the ban resource — its id is required to lift
    // the ban later. Deletes return 204 No Content.
    const banId = method === "POST"
      ? ((await res.json().catch(() => null)) as { id?: string } | null)?.id ?? null
      : null;
    return { ok: true, status: res.status, detail: null, banId };
  } catch (e) {
    return { ok: false, status: null, detail: (e as Error).message };
  }
}

/** The detail of a ban or timeout kept for the next stream (youtubeWaiting.ts sends it). */
export const WAITING = "waiting_for_stream";
/** A waiting ban the sweep has started to send (youtubeWaiting.ts): marked BEFORE the call. */
export const SENDING = "waiting_sending";
/** A mark with no answer long after: the send was cut off (a restart). Re-sent only by a Retry. */
export const INTERRUPTED = "waiting_interrupted";
/** An unban that came while its waiting ban was being sent: the sweep finishes it once the send has
 *  answered (youtubeWaiting.ts finishSendOuts). */
export const SEND_OUT = "waiting_send_out";
/** An unban whose ban MAY stand on YouTube under an id the site never learned (a send whose answer
 *  was lost). Final, with no Retry: YouTube lifts a ban only by its id and has no way to look one up
 *  (liveChatBans: insert and delete only), so nothing is sent to find out. Recorded as ok. */
const UNBAN_UNCERTAIN = "waiting_unban_uncertain";
/** An unban whose only unknown ban was a timeout that has run out on YouTube by itself since. */
const RAN_OUT = "waiting_ran_out";
/** A ban YouTube no longer has (404 liveChatBanNotFound): lifted already, or ended. */
const BAN_GONE = "ban_gone";
/** A cut-off send may have reached YouTube a little after its mark. */
const SEND_SLACK_S = 60;
const MAX_LIFTS = YOUTUBE_MAX_LIFTS;
/** An unban that lifted MAX_LIFTS ids with more still on record: not done; its Retry (or the next
 *  Unban) lifts the next ones, newest first. */
const MORE_LEFT = "unban_more_left";

/** Where the target's newest sweep-sent YouTube ban stands (its batch's rows, read in order):
 *   • `inFlight`: a "being sent" mark with no answer yet;
 *   • `landed`: the ban resource id of the send that landed (what a lift needs);
 *   • `uncertain`: a send cut off with no answer (a restart): it may stand on YouTube, under an id
 *     never learned; `refusedAfter` is the row id of a later send YouTube refused;
 *   • none of these: every send was answered and none landed — nothing to lift.
 *  A ban that landed LATER in another batch settles it: the normal lift takes the newest id. */
export type SendState = {
  batchId: string; action: "ban" | "timeout"; durationSeconds: number | null;
  inFlight: boolean; landed: string | null;
  uncertain: { markId: number; at: Date } | null; refusedAfter: number | null;
};

export async function sendState(targetMatrixId: string): Promise<SendState | null> {
  const { rows } = await pool.query<{ id: string; action: string; ok: boolean; detail: string | null; platform_ref: string | null; created_at: Date; duration_seconds: number | null; batch_id: string; later: string | null }>(
    `WITH m AS (SELECT batch_id FROM site.platform_mod_actions
                 WHERE platform = 'youtube' AND action IN ('ban','timeout') AND target_id = $1 AND detail = $2
                 ORDER BY id DESC LIMIT 1)
     SELECT a.id, a.action, a.ok, a.detail, a.platform_ref, a.created_at, a.duration_seconds, a.batch_id::text AS batch_id,
            (SELECT max(l.id) FROM site.platform_mod_actions l
              WHERE l.platform = 'youtube' AND l.action IN ('ban','timeout') AND l.target_id = $1 AND l.ok
                AND l.platform_ref IS NOT NULL AND l.batch_id IS DISTINCT FROM a.batch_id) AS later
       FROM site.platform_mod_actions a
      WHERE a.platform = 'youtube' AND a.action IN ('ban','timeout') AND a.batch_id = (SELECT batch_id FROM m)
      ORDER BY a.id`,
    [targetMatrixId, SENDING]
  );
  if (rows.length === 0) return null;
  let pending: (typeof rows)[number] | null = null;
  let landed: string | null = null, uncertain: SendState["uncertain"] = null, refusedAfter: number | null = null;
  let durationSeconds: number | null = null;
  for (const r of rows) {
    if (r.duration_seconds != null) durationSeconds = r.duration_seconds;
    if (r.detail === SENDING) { pending = r; continue; }
    // A send with no mark of its own (a Retry by hand) that landed settles what came before it.
    if (!pending) { if (r.ok && r.platform_ref) { landed = r.platform_ref; uncertain = null; refusedAfter = null; } continue; }
    if (r.detail === INTERRUPTED) uncertain = { markId: Number(pending.id), at: pending.created_at };
    else if (r.ok && r.platform_ref) { landed = r.platform_ref; uncertain = null; refusedAfter = null; }
    // A send answered without landing: after a cut-off one, YouTube refused the check (a later
    // "waiting" means the stream ended first: asked again at the next one).
    else if (uncertain && r.detail !== WAITING) refusedAfter = Number(r.id);
    pending = null;
  }
  const later = rows[0]!.later == null ? 0 : Number(rows[0]!.later);
  if (uncertain && later > uncertain.markId) uncertain = null;
  return {
    batchId: rows[0]!.batch_id, action: rows[0]!.action === "timeout" ? "timeout" : "ban", durationSeconds,
    inFlight: pending !== null, landed, uncertain, refusedAfter,
  };
}

// Ban (durationSeconds null) or timeout a user in the home channel's live chat.
// (No reason parameter — liveChatBans has no reason field.)
export async function banOnYouTube(
  modMatrixId: string,
  targetMatrixId: string,
  durationSeconds: number | null,
  batchId: string | null = null,
  /** A deferred ban whose moderator no longer is one (youtubeWaiting.ts): the site's decision goes
   *  out with the broadcaster's own permission, never that person's linked account. */
  opts: { asBroadcaster?: boolean } = {}
): Promise<void> {
  const action: PlatformModAction = durationSeconds ? "timeout" : "ban";
  const base = { action, platform: "youtube", performedBy: modMatrixId, targetId: targetMatrixId, durationSeconds, batchId };

  const channelId = youtubeChannelId();
  if (!channelId) {
    console.error("[platformMod] YOUTUBE_CHANNEL_ID unset — refusing YouTube ban/timeout");
    await record({ ...base, ok: false, detail: "youtube_channel_unset" });
    return;
  }

  let cap: CapableToken | { refused: string } = opts.asBroadcaster
    ? (await getBroadcasterToken("youtube", SCOPE_YT)) ?? { refused: "no_capable_token" }
    : await getCapableToken(modMatrixId, "youtube", SCOPE_YT);
  if ("refused" in cap) {
    await record({ ...base, broadcasterId: channelId, ok: false, detail: cap.refused });
    return;
  }

  const targetChannelId = await targetPlatformId(targetMatrixId, "youtube");
  if (!targetChannelId) {
    await record({ ...base, broadcasterId: channelId, actedVia: cap.actedVia,
      ok: false, detail: "target_no_youtube_id" });
    return;
  }

  const live = await ytLiveChatState(channelId);
  if (!("liveChatId" in live)) {
    // Off: kept as waiting, sent at the next stream (youtubeWaiting.ts). Unreachable: a failure.
    await record({ ...base, targetPlatformId: targetChannelId, broadcasterId: channelId,
      actedVia: cap.actedVia, ok: false, detail: "notLive" in live ? WAITING : "youtube_unreachable" });
    return;
  }
  const liveChatId = live.liveChatId;

  const snippet: Record<string, unknown> = {
    liveChatId,
    type: durationSeconds ? "temporary" : "permanent",
    bannedUserDetails: { channelId: targetChannelId },
  };
  if (durationSeconds) snippet.banDurationSeconds = durationSeconds;

  let r = await ytApi(cap, "POST", "/liveChat/bans?part=snippet", { snippet });

  // Per-target 403 = the acting mod's YT account isn't a mod of this live chat
  // (site mod list ≠ YouTube mod list). Retry once as the broadcaster.
  if (!r.ok && r.status === 403 && cap.actedVia === "self") {
    const bc = await getBroadcasterToken("youtube", SCOPE_YT, modMatrixId);
    if (bc) {
      cap = bc;
      r = await ytApi(cap, "POST", "/liveChat/bans?part=snippet", { snippet });
    }
  }

  await record({ ...base, targetPlatformId: targetChannelId, broadcasterId: channelId,
    actedVia: cap.actedVia, ok: r.ok, status: r.status, detail: r.detail,
    platformRef: r.banId ?? null });
}

/** A cut-off send of a timeout that has run out on YouTube by itself since (then nothing stands). */
function ranOut(s: SendState): boolean {
  if (s.action !== "timeout" || !s.durationSeconds || !s.uncertain) return false;
  return s.uncertain.at.getTime() + (s.durationSeconds + SEND_SLACK_S) * 1000 <= Date.now();
}

// Every ban id YouTube gave the site for this person, by ANY path (a live ban, the waiting sweep, a
// Retry), that no unban has lifted since (an id YouTube answered "not found" for counts as lifted)
// and that is not a timeout that has run out by itself. The NEWEST first: the one standing now is
// lifted before any older; one more than an unban lifts is read, to know whether any are left.
const LIFTABLE_SQL = `
  SELECT b.platform_ref FROM site.platform_mod_actions b
   WHERE b.platform = 'youtube' AND b.action IN ('ban', 'timeout') AND b.target_id = $1
     AND b.ok AND b.platform_ref IS NOT NULL
     AND NOT (b.action = 'timeout' AND b.duration_seconds IS NOT NULL
              AND b.created_at + make_interval(secs => b.duration_seconds + ${SEND_SLACK_S}) < now())
     AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions u
                      WHERE u.platform = 'youtube' AND u.action = 'unban' AND u.target_id = b.target_id
                        AND u.ok AND u.platform_ref = b.platform_ref AND u.id > b.id)
   GROUP BY b.platform_ref
   ORDER BY max(b.id) DESC
   LIMIT ${MAX_LIFTS + 1}`;

// Lift a person's YouTube live-chat bans. liveChatBans.delete takes the BAN RESOURCE id (not the
// person), and YouTube offers no way to list or look up a ban, so the ids are the ones the site was
// given: the ones not lifted yet, newest first, at most YOUTUBE_MAX_LIFTS a press (200 units each in
// YouTube's quota table), plus at most one repeat of a lift refused 403 with the broadcaster's
// permission (then held for the rest): six calls, 1,200 units a press. A send whose answer was lost may
// have left a ban under an id never learned: that is said once, as not certain, never looked for by
// sending a ban again. Nothing here counts against the waiting sweep's daily share.
export async function unbanOnYouTube(
  modMatrixId: string, targetMatrixId: string, batchId: string | null = null,
  /** The sweep's follow-up of an unban that waited on a send (youtubeWaiting.ts). */
  opts: { asBroadcaster?: boolean } = {},
): Promise<void> {
  const base = { action: "unban" as const, platform: "youtube", performedBy: modMatrixId, targetId: targetMatrixId, batchId };

  const channelId = youtubeChannelId();
  if (!channelId) {
    await record({ ...base, ok: false, detail: "youtube_channel_unset" });
    return;
  }

  // A waiting ban being sent right now: its answer may carry an id to lift. The sweep finishes this
  // unban, in this batch, once the send has answered (youtubeWaiting.ts finishSendOuts).
  const sending = await sendState(targetMatrixId);
  if (sending?.inFlight) {
    await record({ ...base, broadcasterId: channelId, ok: false, detail: SEND_OUT });
    return;
  }
  const uncertain = !!sending?.uncertain && !ranOut(sending);

  const found = (await pool.query<{ platform_ref: string }>(LIFTABLE_SQL, [targetMatrixId])).rows.map((r) => r.platform_ref);
  const refs = found.slice(0, MAX_LIFTS);
  const moreLeft = found.length > MAX_LIFTS;
  if (refs.length === 0) {
    if (uncertain) { await record({ ...base, broadcasterId: channelId, ok: true, detail: UNBAN_UNCERTAIN }); return; }
    if (sending?.uncertain) { await record({ ...base, broadcasterId: channelId, ok: true, detail: RAN_OUT }); return; }
    // The sweep's send was answered and did not land: nothing to lift there.
    if (sending && !sending.landed) { await record({ ...base, broadcasterId: channelId, ok: true, detail: "waiting_ban_cancelled" }); return; }
    // A ban still waiting for the next stream is never sent now (youtubeWaiting.ts reads this unban
    // as the newer action): there is nothing to lift there, and the unban is done.
    const { rows: waiting } = await pool.query(
      `SELECT 1 FROM site.platform_mod_actions a
        WHERE a.platform = 'youtube' AND a.action IN ('ban','timeout') AND a.target_id = $1 AND a.detail = $2
          AND NOT EXISTS (SELECT 1 FROM site.platform_mod_actions b
                           WHERE b.batch_id = a.batch_id AND b.platform = 'youtube' AND b.id > a.id)
        LIMIT 1`,
      [targetMatrixId, WAITING]
    );
    if (waiting.length > 0) {
      await record({ ...base, broadcasterId: channelId, ok: true, detail: "waiting_ban_cancelled" });
      return;
    }
    // Nothing we banned on YouTube (or a pre-v66 ban with no stored ref) —
    // nothing to lift. Recorded so the propagation panel shows why.
    await record({ ...base, broadcasterId: channelId, ok: false, detail: "no_ban_ref" });
    return;
  }

  let cap: CapableToken | { refused: string } = opts.asBroadcaster
    ? (await getBroadcasterToken("youtube", SCOPE_YT)) ?? { refused: "no_capable_token" }
    : await getCapableToken(modMatrixId, "youtube", SCOPE_YT);
  if ("refused" in cap) {
    await record({ ...base, broadcasterId: channelId, ok: false, detail: cap.refused });
    return;
  }

  // Each lift is one row; a failure is written last, so the batch's newest row (the answer the
  // status line shows, with its Retry) is the failure, and a Retry lifts only what is left.
  const failed: Parameters<typeof record>[0][] = [];
  for (const banRef of refs) {
    let r = await ytApi(cap, "DELETE", `/liveChat/bans?id=${encodeURIComponent(banRef)}`);
    if (!r.ok && r.status === 403 && cap.actedVia === "self") {
      const bc = await getBroadcasterToken("youtube", SCOPE_YT, modMatrixId);
      if (bc) {
        cap = bc;
        r = await ytApi(cap, "DELETE", `/liveChat/bans?id=${encodeURIComponent(banRef)}`);
      }
    }
    const row = { ...base, broadcasterId: channelId, actedVia: cap.actedVia, status: r.status, platformRef: banRef };
    if (r.ok) await record({ ...row, ok: true, detail: null });
    else if (r.status === 404) await record({ ...row, ok: true, detail: BAN_GONE });
    else failed.push({ ...row, ok: false, detail: r.detail });
  }
  if (uncertain) await record({ ...base, broadcasterId: channelId, ok: true, detail: UNBAN_UNCERTAIN });
  // More ids than one unban lifts: never "done". Written last but for a failure, so the batch's
  // answer says so, with a Retry that continues (the lifted ones are not read again).
  if (moreLeft) await record({ ...base, broadcasterId: channelId, actedVia: cap.actedVia, ok: false, detail: MORE_LEFT });
  for (const f of failed) await record(f);
}

// Purge a user's recent YouTube messages — per-message deletes, only while live. The deletable ids go
// on the purge's list (purgeWork.ts) and a press sends at most PER_PRESS.youtube of them, within the
// day's share for removals; ONE row per press says how far the purge got ("deleted 25/61 more_left").
// Remove the rest calls this again with `continuing` (no new ids: the next ones from the list).
export async function purgeOnYouTube(
  modMatrixId: string,
  targetMatrixId: string,
  messageIds: string[],
  batchId: string,
  opts: { continuing?: boolean } = {},
): Promise<void> {
  const base = { action: "purge" as const, platform: "youtube", performedBy: modMatrixId,
    targetId: targetMatrixId, batchId };

  const channelId = youtubeChannelId();
  if (!channelId) {
    await record({ ...base, ok: false, detail: "youtube_channel_unset" });
    return;
  }
  // Asked once a press: live, not live (YouTube said so), or YouTube could not be asked (the quota
  // spent, a 5xx, a timeout, no key), which is never read as "not live" (platformChat.ts).
  let live: Awaited<ReturnType<typeof ytLiveChatState>> | null = null;
  if (!opts.continuing) {
    if (messageIds.length === 0) {
      await record({ ...base, broadcasterId: channelId, ok: true, detail: "no_messages" });
      return;
    }
    // Only Data-API ids are deletable (see isYtApiMessageId) — ingest-captured
    // innertube ids are dropped up front instead of burning quota on 4xx's.
    const apiIds = messageIds.filter(isYtApiMessageId);
    if (apiIds.length === 0) {
      await record({ ...base, broadcasterId: channelId, ok: true,
        detail: `no_api_message_ids (${messageIds.length} innertube-only)` });
      return;
    }
    // Not live (YouTube's own answer): nothing can be removed (YouTube removes a message only from a
    // chat that is on), and these are messages of a chat that has ended, which the next stream's
    // chat does not hold. No list is kept, so nothing offers a Remove the rest that could never
    // work: "not live" (task 113). YouTube could not be asked: the list is kept (below).
    live = await ytLiveChatState(channelId);
    if ("notLive" in live) {
      await record({ ...base, broadcasterId: channelId, ok: false, detail: "not_live" });
      return;
    }
  }

  // The moderator's permission refused: on a first press no list is kept (nothing would offer it:
  // the purge is pressed again once the link is fixed); on a later press the list stays, and so does
  // Remove the rest (modPropagation.ts restOf reads past a refusal to the press before it).
  let cap = await getCapableToken(modMatrixId, "youtube", SCOPE_YT);
  if ("refused" in cap) {
    await record({ ...base, broadcasterId: channelId, ok: false, detail: cap.refused });
    return;
  }
  if (!opts.continuing) await queueItems(batchId, "youtube", targetMatrixId, messageIds.filter(isYtApiMessageId));

  // Deleting live-chat messages only works while the chat is active — gate once
  // up front instead of burning quota on a batch of guaranteed failures.
  live ??= await ytLiveChatState(channelId);
  // YouTube could not be asked: a failure in the ban's words, the list kept, Remove the rest offered
  // (modPropagation.ts restOf), as for any send that failed.
  if ("unavailable" in live) {
    await record({ ...base, broadcasterId: channelId, actedVia: cap.actedVia, ok: false, detail: "youtube_unreachable" });
    return;
  }
  // The chat ended in the middle of the purge (a later press): what is still listed can never be
  // removed, so it is closed as final, and the line says "not live" with no Remove the rest — nothing
  // stays waiting with no button to reach it (task 113a).
  if ("notLive" in live) {
    await closeItems(batchId, "youtube");
    await record({ ...base, broadcasterId: channelId, actedVia: cap.actedVia,
      ok: false, detail: "not_live" });
    return;
  }

  const batch = await claimItems(batchId, "youtube", PER_PRESS.youtube);
  let lastStatus: number | null = null;
  let retriedAsBroadcaster = false;
  for (const id of batch) {
    let r = await ytApi(cap, "DELETE", `/liveChat/messages?id=${encodeURIComponent(id)}`);
    // Same per-target 403 story as single deletes — switch to the broadcaster token once and stay on
    // it for the rest of the batch. That second call is one more of the day's share: claimed first.
    if (!r.ok && r.status === 403 && cap.actedVia === "self" && !retriedAsBroadcaster) {
      retriedAsBroadcaster = true;
      const bc = await getBroadcasterToken("youtube", SCOPE_YT, modMatrixId);
      if (bc && await claimExtraCall(batchId, "youtube", id)) {
        cap = bc;
        r = await ytApi(cap, "DELETE", `/liveChat/messages?id=${encodeURIComponent(id)}`);
      }
    }
    lastStatus = r.status;
    await markItem(batchId, "youtube", id, r.ok ? "deleted" : r.status === 404 ? "gone" : "failed");
  }
  // liveChatMessages.delete is 20 units in YouTube's quota table (purgeWork.ts).
  console.log(`[platformMod:youtube] purge sent ${batch.length} of the day's removals (~20 units each)`);
  const p = await purgeProgress(batchId, "youtube");
  const spent = p.left > 0 && (await youtubeDeletesLeftToday()) === 0;
  await record({ ...base, broadcasterId: channelId, actedVia: cap.actedVia,
    ok: p.left === 0, status: lastStatus, detail: progressDetail(p, spent) });
}

// Delete a single YouTube live-chat message. Needs the YT-native message id from
// stream.chat_log.platform_msg_id; works only while the chat is live.
export async function deleteOnYouTube(modMatrixId: string, chatLogId: string): Promise<void> {
  const { rows } = await pool.query<{ platform_msg_id: string | null }>(
    `SELECT platform_msg_id FROM stream.chat_log
     WHERE id = $1 AND platform ILIKE 'youtube' LIMIT 1`,
    [chatLogId]
  );
  const nativeId = rows[0]?.platform_msg_id;
  if (!nativeId) {
    await record({ action: "delete", platform: "youtube", performedBy: modMatrixId,
      messageId: chatLogId, ok: false, detail: "no_native_message_id" });
    return;
  }
  await deleteOnYouTubeByNativeId(modMatrixId, nativeId);
}

// Id-direct variant: delete by the platform's own message id — used by the
// fanOutDelete's native branch, whose ids come from the copies mapping (always
// Data-API "LCC." ids) rather than a chat_log row.
export async function deleteOnYouTubeByNativeId(modMatrixId: string, nativeId: string): Promise<void> {
  const base = { action: "delete" as const, platform: "youtube", performedBy: modMatrixId };

  if (!isYtApiMessageId(nativeId)) {
    // An ingest-captured innertube id — not deletable via the Data API; skip
    // instead of burning 20 quota units on a guaranteed 4xx.
    await record({ ...base, messageId: nativeId, ok: false, detail: "innertube_id_not_api_deletable" });
    return;
  }

  let cap = await getCapableToken(modMatrixId, "youtube", SCOPE_YT);
  if ("refused" in cap) {
    await record({ ...base, messageId: nativeId, ok: false, detail: cap.refused });
    return;
  }

  let r = await ytApi(cap, "DELETE", `/liveChat/messages?id=${encodeURIComponent(nativeId)}`);
  if (!r.ok && r.status === 403 && cap.actedVia === "self") {
    const bc = await getBroadcasterToken("youtube", SCOPE_YT, modMatrixId);
    if (bc) {
      cap = bc;
      r = await ytApi(cap, "DELETE", `/liveChat/messages?id=${encodeURIComponent(nativeId)}`);
    }
  }

  await record({ ...base, messageId: nativeId, actedVia: cap.actedVia,
    ok: r.ok, status: r.status, detail: r.detail });
}
