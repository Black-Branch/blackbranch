// Shared plumbing for the per-platform moderation modules: the audit trail
// (site.platform_mod_actions), identity-graph resolution of a target's platform
// user id, and capable-token selection (acting mod's own token when its stored
// scope grant covers the action, else the streamer's token for the configured
// channel as fallback; the choice itself is tokenPick.ts).

import pool from "@/lib/db";
import { getAccessToken, linkedAccounts } from "@/app/lib/platformTokens";
import { twitchBroadcasterId } from "@/app/lib/twitch";
import { grants } from "@/app/lib/linkOrder";
import { createTokenPicker, type CapableToken, type Refused } from "./tokenPick";
import { instanceString } from "@/app/lib/instanceConfigServer";
import { NATIVE_SQL } from "@/app/lib/nativePlatform";
import { recordDelivery, type DeliveryOutcome } from "@/app/lib/deliveries";

export type { CapableToken } from "./tokenPick";

export type PlatformModAction = "ban" | "timeout" | "unban" | "delete" | "purge" | "slowmode";

export type ActionRecord = {
  action: PlatformModAction;
  platform: string;
  performedBy: string;
  targetId?: string | null;
  targetPlatformId?: string | null;
  broadcasterId?: string | null;
  messageId?: string | null;
  durationSeconds?: number | null;
  ok: boolean;
  status?: number | null;
  detail?: string | null;
  actedVia?: "self" | "broadcaster" | null;
  platformRef?: string | null; // e.g. YouTube liveChatBans resource id (needed for unban)
  batchId?: string | null;     // groups a purge's fan-out rows
};

/** Answers that are not a platform refusing or failing: nothing to reach there, or nothing to do. */
const QUIET_DETAIL = /^(unsupported|no_messages|already_banned|waiting_for_stream|waiting_sending|waiting_send_out|waiting_ban_cancelled|waiting_cancelled|unban_more_left|target_no_\w+|\w+_unset)$/;

/** Our own short codes (no_capable_token, youtube_unreachable, target_no_kick_id …). */
const OUR_CODE = /^[a-z][a-z0-9_]{0,47}$/;

/** One server log line for an attempt a platform refused or that failed (modRefusal.ts's twin): the
 *  moderator and the target as ids, the platform's status, and a short code of OURS — never anything
 *  the platform sent (its words stay in the row's detail, read by moderators only):
 *  `code=platform_answer` when the platform answered (its status says how), else our own refusal. */
function logPlatformFailure(r: ActionRecord): void {
  if (r.ok || QUIET_DETAIL.test(r.detail ?? "")) return;
  const code = r.status != null ? "platform_answer" : OUR_CODE.test(r.detail ?? "") ? r.detail : "failed";
  console.warn(`[mod-platform] action=${r.action} platform=${r.platform} by=${r.performedBy} target=${r.targetId ?? "-"} status=${r.status ?? "-"} via=${r.actedVia ?? "-"} code=${code}`);
}

/** A mod action's result on `mod/<platform>` (deliveries.ts). A step that is not a result yet (a
 *  YouTube ban waiting for a live chat, a purge with more to lift) records nothing; an answer that is
 *  not a fault ("already banned", nothing to do, no id for the target there) is refused; any other
 *  failure is unexplained. */
function deliveryOutcome(r: ActionRecord): DeliveryOutcome | null {
  if (r.ok) return "ok";
  const d = r.detail ?? "";
  if (/^(waiting_\w+|unban_more_left)$/.test(d)) return null;
  return QUIET_DETAIL.test(d) ? "refused" : "unexplained";
}

// Append-only — logging must never break a mod action, and a failed write is said loudly.
export async function record(r: ActionRecord): Promise<void> {
  logPlatformFailure(r);
  const outcome = deliveryOutcome(r);
  if (outcome) {
    const code = r.ok ? null : r.status != null ? `${r.action}_http_${r.status}` : OUR_CODE.test(r.detail ?? "") ? `${r.action}_${r.detail}` : `${r.action}_failed`;
    void recordDelivery(`mod/${r.platform}`, outcome, { code });
  }
  try {
    await pool.query(
      `INSERT INTO site.platform_mod_actions
         (action, platform, performed_by, target_id, target_platform_id,
          broadcaster_id, message_id, duration_seconds, ok, status, detail,
          acted_via, platform_ref, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        r.action, r.platform, r.performedBy, r.targetId ?? null,
        r.targetPlatformId ?? null, r.broadcasterId ?? null, r.messageId ?? null,
        r.durationSeconds ?? null, r.ok, r.status ?? null, r.detail ?? null,
        r.actedVia ?? null, r.platformRef ?? null, r.batchId ?? null,
      ]
    );
  } catch (e) {
    console.error(`[mod-platform] audit write failed action=${r.action} platform=${r.platform} target=${r.targetId ?? "-"}: ${(e as Error)?.message ?? e}`);
  }
}

// The target user's platform user id, resolved from our identity graph. The
// target may be a matrix id (a direct site.platform_links row if they linked
// the platform, else via their canonical stream identity) OR a canonical
// stream id directly — a platform-only chatter with no site account, which is
// what the UserCard's mod actions on platform-origin messages carry. Returns
// null if we have no platform id for them.
export async function targetPlatformId(target: string, platform: string): Promise<string | null> {
  const direct = await pool.query<{ platform_id: string }>(
    `SELECT platform_id FROM site.platform_links
     WHERE matrix_id = $1 AND platform = $2 LIMIT 1`,
    [target, platform]
  );
  if (direct.rows[0]?.platform_id) return direct.rows[0].platform_id;

  const viaCanonical = await pool.query<{ platform_id: string }>(
    `WITH canon AS (
       SELECT canonical_id AS c FROM site.platform_links WHERE matrix_id = $1
       UNION
       SELECT canonical   AS c FROM stream.links
         WHERE platform IN ${NATIVE_SQL} AND platform_id = $1
       UNION
       SELECT id          AS c FROM stream.users WHERE id = $1
     )
     SELECT l.platform_id
     FROM stream.links l JOIN canon ON l.canonical = canon.c
     WHERE l.platform = $2 LIMIT 1`,
    [target, platform]
  );
  return viaCanonical.rows[0]?.platform_id ?? null;
}

// The fallback actor is the streamer's site identity (instance key streamer.matrixId, env
// STREAMER_MATRIX_ID, alias BROADCASTER_MATRIX_ID), acting as the configured channel's own link.
// Fail-closed: unset means no fallback, never a guessed identity.
function homeChannelAccount(platform: string): string | null {
  if (platform === "twitch") return twitchBroadcasterId();
  if (platform === "kick") return instanceString("platform.kick.userId");
  if (platform === "youtube") return instanceString("platform.youtube.channelId");
  return null;
}

const picker = createTokenPicker({
  links: linkedAccounts,
  token: getAccessToken,
  streamer: () => instanceString("streamer.matrixId"),
  channel: homeChannelAccount,
});

/**
 * Pick the token to act with: the mod's own linked account if its STORED scope grant covers
 * `neededScope` (links predating a scope addition degrade to the fallback instead of guaranteed
 * 401s), else the streamer's link for the configured channel under the same scope test. The link
 * whose scope was checked is the one whose token is used (tokenPick.ts). With none, `refused`
 * says why; callers record it as the row's detail.
 */
export function getCapableToken(modMatrixId: string, platform: string, neededScope: string): Promise<CapableToken | Refused> {
  return picker.capable(modMatrixId, platform, neededScope);
}

/**
 * Availability probe: WHO could perform an action needing `neededScope` ("self", "broadcaster",
 * or null for nobody). The same choice as getCapableToken but WITHOUT decrypting/refreshing any
 * token, so it's cheap enough for read endpoints (the mod panel / UserCard availability view). A
 * token that later fails to refresh still surfaces at action time: this is a best-effort preview.
 */
export function capabilityFor(modMatrixId: string, platform: string, neededScope: string): Promise<"self" | "broadcaster" | null> {
  return picker.capability(modMatrixId, platform, neededScope);
}

/** Whether the streamer's link for the configured channel is there, still signs in and grants
 *  `scope` — read from what is stored, no token asked for. */
export async function streamerLinkGrants(platform: string, scope: string): Promise<boolean> {
  const mx = instanceString("streamer.matrixId");
  const row = mx ? (await linkedAccounts(mx, platform)).find((r) => r.accountId === homeChannelAccount(platform)) : undefined;
  return !!row && !row.identityOnly && !row.refreshFailed && grants(row.scope, scope);
}

/**
 * The streamer's token alone, for the configured channel (the YouTube per-target-403 retry, the
 * Twitch AutoMod queue). `skipIfSameAs` avoids a pointless second attempt when the acting mod IS
 * the streamer.
 */
export async function getBroadcasterToken(
  platform: string,
  neededScope: string,
  skipIfSameAs?: string
): Promise<CapableToken | null> {
  const r = await picker.broadcaster(platform, neededScope, skipIfSameAs);
  return "refused" in r ? null : r;
}
