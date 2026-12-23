// Who sends a site line's Twitch copy: the server, or the sender's own browser.
//
// Twitch hides chat from people who are not moderators when it comes from the site's one server
// address in the home channel (since 2026-11-25: one ban there, and every other viewer's copy
// from the same address is refused as `msg_rejected`). Moderators and the streamer are exempt. So:
//
//   - `twitchRequest` builds THE request Helix's Send Chat Message is asked for a copy: the link
//     (the first in linkOrder), its token, the channel, the text after every transform, the reply
//     parent. The server's own send (platformChat.ts sendTwitch) and the hand-off below both use it.
//   - `handOffTwitch` is THE decision both send sites of /api/chat/send make before a Twitch copy:
//     a composer that says it can send the copy itself, and a link whose stored scopes are all ones an
//     ordinary viewer's link is given, get the request back instead of the server making it. stream-api is told the copy is
//     coming (the held-copy arm, heldCopyArm.ts), so Twitch's own echo is shown once and recorded as
//     the line's copy with Twitch's own id; nothing the browser reports is recorded. Everyone else
//     (a moderator's or the streamer's link, an old tab, no site line) is sent by the server, as before.

import { getAccessToken, linkedAccounts } from "@/app/lib/platformTokens";
import { twitchBroadcasterId, twitchClientId } from "@/app/lib/twitch";
import { escapeLeadingCommand, copyText, platformOutgoingText } from "@/app/lib/outgoingText";
import { noTokenFailure } from "@/app/lib/sendDelivery";
import { armHeldCopy, type HeldCopyRow } from "@/app/lib/heldCopyArm";
import { scopesFor } from "@/app/lib/platformOAuth";
import { followTarget } from "@/app/lib/followTarget";
import type { LinkRow } from "@/app/lib/linkOrder";
import type { TwitchChatBody, TwitchHandOff } from "@/app/lib/twitchCopy";

// Resolve a Twitch login to its numeric user id (Helix users — any valid token
// + our client-id works). Cached briefly so a relay session doesn't re-resolve
// the same login every message.
const twitchIdCache = new Map<string, { id: string; ts: number }>();
const TWITCH_ID_CACHE_MS = 30 * 60 * 1000;

async function resolveTwitchId(login: string, token: string): Promise<string | null> {
  const key = login.toLowerCase();
  const cached = twitchIdCache.get(key);
  if (cached && Date.now() - cached.ts < TWITCH_ID_CACHE_MS) return cached.id;
  const res = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}`, "Client-Id": twitchClientId() },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = await res.json() as { data?: { id: string }[] };
  const id = data.data?.[0]?.id ?? null;
  if (id) twitchIdCache.set(key, { id, ts: Date.now() });
  return id;
}

export type TwitchRequest = { acct: LinkRow; token: string; body: TwitchChatBody };
type NoRequest = { ok: false; error: "not_linked" | "needs_reconnect" | "not_live" };

/** The Send Chat Message request for one copy of `message` (already the copy's text), or why there is none. */
export async function twitchRequest(matrixId: string, message: string, broadcasterLogin?: string, replyParentId?: string): Promise<TwitchRequest | NoRequest> {
  // With two Twitch links the copy posts as the first in linkOrder (a working one, the newest);
  // sender_id and the token are that one link's, or Twitch refuses the pair.
  const [acct] = await linkedAccounts(matrixId, "twitch");
  if (!acct) return { ok: false, error: "not_linked" };
  const token = await getAccessToken(matrixId, "twitch", acct.accountId);
  if (!token) return { ok: false, ...noTokenFailure((await linkedAccounts(matrixId, "twitch"))[0]) };

  // Default target is the home channel; a relay supplies the featured streamer's login.
  const broadcasterId = broadcasterLogin ? await resolveTwitchId(broadcasterLogin, token) : twitchBroadcasterId();
  if (!broadcasterId) return { ok: false, error: "not_live" };

  return {
    acct, token,
    body: {
      broadcaster_id: broadcasterId,
      sender_id: acct.accountId,
      // Twitch ALONE reads a leading `.` as a command and posts only the rest
      // — see lib/outgoingText. Applied here rather than in sendToPlatform so
      // Kick/YouTube/Streamplace, which have no such bug, keep the exact text.
      message: escapeLeadingCommand(message),
      ...(replyParentId && { reply_parent_message_id: replyParentId }),
    },
  };
}

/** A link whose stored grant holds ONLY scopes the link flow gives an ordinary person
 *  (platformOAuth.ts scopesFor, the one source): no moderator's, no streamer's, nothing unknown.
 *  An empty grant is not one: its token stays on the server. */
function viewerLink(scope: string | null): boolean {
  const scopes = (scope ?? "").split(/[\s,]+/).filter(Boolean);
  const viewer = new Set(scopesFor("twitch", false, false));
  return scopes.length > 0 && scopes.every((s) => viewer.has(s));
}

// A hand-off kept for a replay of the same composed line: the composer retries a send it stopped
// waiting for, and the route answers that retry from the stored row; it carries the instruction
// again, so a lost answer does not lose the copy. Kept 20 s, inside the arm's 30 s in stream-api
// (chat.js HELD_COPY_TTL), so a copy sent from a replay is still recognised when Twitch echoes it.
const kept = new Map<string, { at: number; handOff: TwitchHandOff }>();
const KEEP_MS = 20_000;
const KEEP_MAX = 1_000;
const keyOf = (matrixId: string, clientMsgId: string) => `${matrixId}\n${clientMsgId}`;

function keep(matrixId: string, clientMsgId: string, handOff: TwitchHandOff): void {
  const now = Date.now();
  for (const [k, v] of kept) if (now - v.at > KEEP_MS) kept.delete(k);
  kept.set(keyOf(matrixId, clientMsgId), { at: now, handOff });
  if (kept.size > KEEP_MAX) { const oldest = kept.keys().next().value; if (oldest !== undefined) kept.delete(oldest); }
}

/** The instruction a replay of this composed line carries again, or null. */
export function keptHandOff(matrixId: string, clientMsgId: string | null): TwitchHandOff | null {
  if (!clientMsgId) return null;
  const hit = kept.get(keyOf(matrixId, clientMsgId));
  return hit && Date.now() - hit.at <= KEEP_MS ? hit.handOff : null;
}

export type HandOffInput = {
  matrixId: string;
  /** The composer said it can send a Twitch copy itself (an older tab does not). */
  capable: boolean;
  platform: string;
  /** The site line's id: the copy is recorded against it. No site line, no hand-off. */
  siteMsgId: number;
  /** As sendToPlatform takes them: the line's text, the replied-to name, the channel, the reply parent. */
  message: string;
  replyToUsername?: string;
  target?: { twitchLogin?: string };
  replyParentId?: string;
  clientMsgId: string | null;
};

/**
 * THE decision both send sites make before a Twitch copy. The instruction for the browser, with
 * stream-api armed for the copy's echo; or null, and the caller sends it through sendToPlatform
 * exactly as before. Never throws.
 */
export async function handOffTwitch(o: HandOffInput): Promise<TwitchHandOff | null> {
  if (!o.capable || o.platform !== "twitch" || !Number.isSafeInteger(o.siteMsgId) || o.siteMsgId <= 0) return null;
  const req = await twitchRequest(o.matrixId, copyText(o.message, o.replyToUsername, o.replyParentId), o.target?.twitchLogin, o.replyParentId)
    .catch(() => null);
  if (!req || !("body" in req) || !viewerLink(req.acct.scope)) return null;
  // What Twitch echoes for a native reply may carry the "@name " Twitch adds, so both texts are
  // armed (as the route's echoText / echoTextAlt are); the arm is taken once, by whichever comes.
  const arms: HeldCopyRow[] = [{ site_msg_id: o.siteMsgId, user_id: req.acct.accountId, text: req.body.message }];
  if (o.replyParentId && o.replyToUsername) {
    arms.push({ site_msg_id: o.siteMsgId, user_id: req.acct.accountId, text: platformOutgoingText(req.body.message, o.replyToUsername) });
  }
  // An arm that failed: stream-api would show Twitch's echo as a second line and record no copy (a
  // later site delete would miss it). Take back the arms that were made and let the server send it.
  const armed = await Promise.all(arms.map((a) => armHeldCopy(a)));
  if (armed.includes(false)) {
    await Promise.all(arms.filter((_, i) => armed[i]).map((a) => armHeldCopy(a, true)));
    return null;
  }
  const follow = followTarget("twitch", o.target);
  const handOff: TwitchHandOff = { clientId: twitchClientId(), token: req.token, body: req.body, ...(follow ? { follow } : {}) };
  if (o.clientMsgId) keep(o.matrixId, o.clientMsgId, handOff);
  return handOff;
}
