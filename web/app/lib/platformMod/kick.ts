// Kick public-API moderation on the home channel (api.kick.com/public/v1,
// verified against the swagger doc). Ban and timeout share one endpoint —
// `duration` (MINUTES, 1–10080) present = timeout, absent = permanent.
// Requires links that granted `moderation:ban` / `moderation:chat_message:manage`
// (older links carry the defunct `channel:moderate` and degrade to the
// broadcaster fallback via the scope check).

import pool from "@/lib/db";
import {
  record, targetPlatformId, getCapableToken, getBroadcasterToken,
  type PlatformModAction, type CapableToken,
} from "./shared";
import { queueItems, claimItems, markItem, purgeProgress, progressDetail, PER_PRESS, PACE_MS, PLATFORM_CALL_TIMEOUT_MS } from "./purgeWork";
import { instanceString } from "@/app/lib/instanceConfigServer";

const SCOPE_BAN = "moderation:ban";
const SCOPE_MSG = "moderation:chat_message:manage";

// The home channel's numeric Kick user id. Fail-closed like twitchBroadcasterId():
// a non-numeric or missing env must not silently target the wrong channel. (The
// legacy KICK_CHANNEL slug fallback is deliberately NOT accepted here — the
// moderation endpoints take only the numeric id.)
function kickBroadcasterUserId(): number | null {
  const n = parseInt(instanceString("platform.kick.userId") ?? "", 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function kickApi(
  cap: CapableToken,
  method: "POST" | "DELETE",
  path: string,
  body?: unknown
): Promise<{ ok: boolean; status: number | null; detail: string | null }> {
  try {
    const res = await fetch(`https://api.kick.com/public/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cap.token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(PLATFORM_CALL_TIMEOUT_MS),
    });
    const detail = res.ok ? null : (await res.text().catch(() => "")).slice(0, 500);
    return { ok: res.ok, status: res.status, detail };
  } catch (e) {
    return { ok: false, status: null, detail: (e as Error).message };
  }
}

type KickResult = { ok: boolean; status: number | null; detail: string | null };

/** A call made as the moderator's own Kick account that Kick refuses (403: not a moderator there)
 *  is made once more as the broadcaster, as YouTube's is. */
async function asModOrBroadcaster(modMatrixId: string, scope: string, cap: CapableToken, call: (cap: CapableToken) => Promise<KickResult>): Promise<{ r: KickResult; cap: CapableToken }> {
  const r = await call(cap);
  if (r.ok || r.status !== 403 || cap.actedVia !== "self") return { r, cap };
  const bc = await getBroadcasterToken("kick", scope, modMatrixId);
  if (!bc) return { r, cap };
  return { r: await call(bc), cap: bc };
}

// Ban (durationSeconds null) or timeout a user on the home Kick channel.
export async function banOnKick(
  modMatrixId: string,
  targetMatrixId: string,
  durationSeconds: number | null,
  reason: string | null,
  batchId: string | null = null
): Promise<void> {
  const action: PlatformModAction = durationSeconds ? "timeout" : "ban";
  const base = { action, platform: "kick", performedBy: modMatrixId, targetId: targetMatrixId, durationSeconds, batchId };

  const broadcasterId = kickBroadcasterUserId();
  if (!broadcasterId) {
    console.error("[platformMod] numeric KICK_USER_ID unset — refusing Kick ban/timeout");
    await record({ ...base, ok: false, detail: "kick_broadcaster_unset" });
    return;
  }

  const cap = await getCapableToken(modMatrixId, "kick", SCOPE_BAN);
  if ("refused" in cap) {
    await record({ ...base, broadcasterId: String(broadcasterId), ok: false, detail: cap.refused });
    return;
  }

  const rawTarget = await targetPlatformId(targetMatrixId, "kick");
  const userId = rawTarget ? parseInt(rawTarget, 10) : NaN;
  if (!Number.isInteger(userId)) {
    await record({ ...base, broadcasterId: String(broadcasterId), actedVia: cap.actedVia,
      ok: false, detail: "target_no_kick_id" });
    return;
  }

  // Kick durations are MINUTES 1–10080 (7 days); record when the clamp bites so
  // the audit shows the platform got a shorter timeout than the site did.
  const body: Record<string, unknown> = { broadcaster_user_id: broadcasterId, user_id: userId };
  let clampNote: string | null = null;
  if (durationSeconds) {
    const minutes = Math.min(Math.max(Math.ceil(durationSeconds / 60), 1), 10_080);
    body.duration = minutes;
    if (minutes === 10_080 && durationSeconds > 10_080 * 60) clampNote = "clamped_to_7d";
  }
  if (reason) body.reason = reason.slice(0, 100);

  const { r, cap: used } = await asModOrBroadcaster(modMatrixId, SCOPE_BAN, cap, (c) => kickApi(c, "POST", "/moderation/bans", body));
  // As on Twitch: banned there already is what a ban asks for.
  const already = !r.ok && r.status === 400 && /already banned/i.test(r.detail ?? "");
  await record({ ...base, targetPlatformId: String(userId), broadcasterId: String(broadcasterId),
    actedVia: used.actedVia, ok: r.ok || already, status: r.status,
    detail: already ? "already_banned" : r.detail ?? clampNote });
}

// Lift a Kick ban/timeout — DELETE on the same endpoint.
export async function unbanOnKick(modMatrixId: string, targetMatrixId: string, batchId: string | null = null): Promise<void> {
  const base = { action: "unban" as const, platform: "kick", performedBy: modMatrixId, targetId: targetMatrixId, batchId };

  const broadcasterId = kickBroadcasterUserId();
  if (!broadcasterId) {
    console.error("[platformMod] numeric KICK_USER_ID unset — refusing Kick unban");
    await record({ ...base, ok: false, detail: "kick_broadcaster_unset" });
    return;
  }

  const cap = await getCapableToken(modMatrixId, "kick", SCOPE_BAN);
  if ("refused" in cap) {
    await record({ ...base, broadcasterId: String(broadcasterId), ok: false, detail: cap.refused });
    return;
  }

  const rawTarget = await targetPlatformId(targetMatrixId, "kick");
  const userId = rawTarget ? parseInt(rawTarget, 10) : NaN;
  if (!Number.isInteger(userId)) {
    await record({ ...base, broadcasterId: String(broadcasterId), actedVia: cap.actedVia,
      ok: false, detail: "target_no_kick_id" });
    return;
  }

  const { r, cap: used } = await asModOrBroadcaster(modMatrixId, SCOPE_BAN, cap, (c) => kickApi(c, "DELETE", "/moderation/bans", {
    broadcaster_user_id: broadcasterId, user_id: userId,
  }));
  await record({ ...base, targetPlatformId: String(userId), broadcasterId: String(broadcasterId),
    actedVia: used.actedVia, ok: r.ok, status: r.status, detail: r.detail });
}

// Purge a user's recent Kick messages. Kick has no bulk clear, so this is per-message deletes, ~150 ms
// apart (polite pacing; a purge is fire-and-forget). The ids go on the purge's list (purgeWork.ts);
// a press sends at most PER_PRESS.kick of them, and ONE row per press says how far it got. Remove the
// rest calls this again with `continuing`.
export async function purgeOnKick(
  modMatrixId: string,
  targetMatrixId: string,
  messageIds: string[],
  batchId: string,
  opts: { continuing?: boolean } = {},
): Promise<void> {
  const base = { action: "purge" as const, platform: "kick", performedBy: modMatrixId,
    targetId: targetMatrixId, batchId };

  const broadcasterId = kickBroadcasterUserId();
  if (!broadcasterId) {
    await record({ ...base, ok: false, detail: "kick_broadcaster_unset" });
    return;
  }
  if (!opts.continuing) {
    if (messageIds.length === 0) {
      await record({ ...base, broadcasterId: String(broadcasterId), ok: true, detail: "no_messages" });
      return;
    }
  }

  // The moderator's permission refused: on a first press no list is kept (nothing would offer it:
  // the purge is pressed again once the link is fixed); on a later press the list stays, and so does
  // Remove the rest (modPropagation.ts restOf reads past a refusal to the press before it).
  const cap = await getCapableToken(modMatrixId, "kick", SCOPE_MSG);
  if ("refused" in cap) {
    await record({ ...base, broadcasterId: String(broadcasterId), ok: false, detail: cap.refused });
    return;
  }
  if (!opts.continuing) await queueItems(batchId, "kick", targetMatrixId, messageIds);

  const batch = await claimItems(batchId, "kick", PER_PRESS.kick);
  let lastStatus: number | null = null;
  for (const id of batch) {
    const r = await kickApi(cap, "DELETE", `/chat/${encodeURIComponent(id)}`);
    lastStatus = r.status;
    await markItem(batchId, "kick", id, r.ok ? "deleted" : r.status === 404 ? "gone" : "failed");
    await new Promise((resolve) => setTimeout(resolve, PACE_MS.kick));
  }
  const p = await purgeProgress(batchId, "kick");
  await record({ ...base, broadcasterId: String(broadcasterId), actedVia: cap.actedVia,
    ok: p.left === 0, status: lastStatus, detail: progressDetail(p, false) });
}

// Delete a single Kick message. Needs the Kick-native message UUID from
// stream.chat_log.platform_msg_id.
export async function deleteOnKick(modMatrixId: string, chatLogId: string): Promise<void> {
  const { rows } = await pool.query<{ platform_msg_id: string | null }>(
    `SELECT platform_msg_id FROM stream.chat_log
     WHERE id = $1 AND platform ILIKE 'kick' LIMIT 1`,
    [chatLogId]
  );
  const nativeId = rows[0]?.platform_msg_id;
  if (!nativeId) {
    await record({ action: "delete", platform: "kick", performedBy: modMatrixId,
      messageId: chatLogId, ok: false, detail: "no_native_message_id" });
    return;
  }
  await deleteOnKickByNativeId(modMatrixId, nativeId);
}

// Id-direct variant: delete by the Kick message UUID itself — used by the
// fanOutDelete's native branch (ids from site.chat_message_platform_copies).
export async function deleteOnKickByNativeId(modMatrixId: string, nativeId: string): Promise<void> {
  const base = { action: "delete" as const, platform: "kick", performedBy: modMatrixId };

  const broadcasterId = kickBroadcasterUserId();
  if (!broadcasterId) {
    console.error("[platformMod] numeric KICK_USER_ID unset — refusing Kick delete");
    await record({ ...base, messageId: nativeId, ok: false, detail: "kick_broadcaster_unset" });
    return;
  }

  const cap = await getCapableToken(modMatrixId, "kick", SCOPE_MSG);
  if ("refused" in cap) {
    await record({ ...base, messageId: nativeId, broadcasterId: String(broadcasterId),
      ok: false, detail: cap.refused });
    return;
  }

  const r = await kickApi(cap, "DELETE", `/chat/${encodeURIComponent(nativeId)}`);
  await record({ ...base, messageId: nativeId, broadcasterId: String(broadcasterId),
    actedVia: cap.actedVia, ok: r.ok, status: r.status, detail: r.detail });
}
