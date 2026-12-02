// Send a chat message to a streaming platform via the user's linked OAuth token.
// Called from /api/chat/send when the user replies to a platform message.

import pool from "@/lib/db";
import { getAccessToken, linkedAccounts } from "@/app/lib/platformTokens";
import { getAtprotoClient } from "@/app/lib/atprotoClient";
import { Agent } from "@atproto/api";
import { twitchBroadcasterId, twitchClientId } from "@/app/lib/twitch";
import { escapeLeadingCommand } from "@/app/lib/outgoingText";
import { getManifest } from "@/app/api/emotes/route";
import { instanceString } from "@/app/lib/instanceConfigServer";
import { sendInParts } from "@/app/lib/youtubeParts";
import { youtubeQuota } from "@/app/lib/youtubeQuota";
import {
  twitchSendOutcome, twitchDropCode, kickSendOutcome, refusalByClass, httpUnavailable, youtubeErrorOutcome, thrownFailure,
  kickForbiddenOutcome, kickChatModes, kickStanding, bodyShape, noTokenFailure, FOLLOWERS_ONLY,
  type Unavailable, type KickChatModes, type KickStanding, type FollowTarget,
} from "@/app/lib/sendDelivery";

/** An answer body as JSON, or null when it is not JSON (then it carries no words to show). */
function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

// Instance keys, read per call (env first, then the stored values).
const streamplaceDid = () => instanceString("platform.streamplace.did");

// The home Kick channel: its numeric user id, else (as this line always did) the slug.
const kickBroadcasterId = () => instanceString("platform.kick.userId") ?? instanceString("platform.kick.slug") ?? "";
// Deliberately NOT non-null-asserted: a missing YouTube config must read as a
// loud config error, not silently build ".../channel/undefined/live" and
// masquerade as "not_live" (which is what the old `!` asserts did).
const youtubeChannelId = () => instanceString("platform.youtube.channelId");
const youtubeApiKey = () => instanceString("youtube.apiKey");

export type PlatformSendResult =
  // platformMsgId = the platform's own id for the message we just posted (when
  // the send API returns one). /api/chat/send persists it in
  // site.chat_message_platform_copies so a later site-side delete/purge can
  // remove the cross-posted copies (platformMod's fanOutDelete native branch).
  | { ok: true; platformMsgId?: string }
  // "refused" = the platform answered and declined this message (followers-only,
  // AutoMod, duplicate…); `reason` is a short phrase for the sender (sendDelivery.ts).
  // `dropCode` = Twitch's drop_reason.code on a dropped message, for the operator's log only.
  // `follow` = where a followers-only refusal's Follow button goes (sendToPlatform adds it).
  // `httpStatus` = the platform's status on a worded refusal, for the operator's log only.
  | { ok: false; error: "not_linked" | "needs_reconnect" | "not_live" | "send_failed" | "missing_scope" | "unsupported_platform" | "refused"; reason?: string; dropCode?: string; follow?: FollowTarget; httpStatus?: number }
  // Infrastructure — quota, rate limit, 5xx, timeout, our own config/throw: nothing
  // the viewer can act on (sendDelivery.ts). `code` is for the journal only.
  | ({ ok: false } & Unavailable);

// ─── Twitch ──────────────────────────────────────────────────────────────────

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

async function sendTwitch(
  matrixId: string,
  message: string,
  broadcasterLogin?: string,
  replyParentId?: string
): Promise<PlatformSendResult> {
  // With two Twitch links the copy posts as the first in linkOrder (a working one, the newest);
  // sender_id and the token are that one link's, or Twitch refuses the pair.
  const [acct] = await linkedAccounts(matrixId, "twitch");
  if (!acct) return { ok: false, error: "not_linked" };
  const token = await getAccessToken(matrixId, "twitch", acct.accountId);
  if (!token) return { ok: false, ...noTokenFailure((await linkedAccounts(matrixId, "twitch"))[0]) };

  // Default target is the home channel; a relay supplies the featured streamer's login.
  const broadcasterId = broadcasterLogin
    ? await resolveTwitchId(broadcasterLogin, token)
    : twitchBroadcasterId();
  if (!broadcasterId) return { ok: false, error: "not_live" };

  const res = await fetch("https://api.twitch.tv/helix/chat/messages", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Client-Id": twitchClientId(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      broadcaster_id: broadcasterId,
      sender_id: acct.accountId,
      // Twitch ALONE reads a leading `.` as a command and posts only the rest
      // — see lib/outgoingText. Applied here rather than in sendToPlatform so
      // Kick/YouTube/Streamplace, which have no such bug, keep the exact text.
      message: escapeLeadingCommand(message),
      ...(replyParentId && { reply_parent_message_id: replyParentId }),
    }),
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // A 4xx in Twitch's own words is Twitch declining the message: the sender reads them.
    const refusal = refusalByClass(res.status, parseJson(text));
    if (refusal) return { ok: false, error: "refused", reason: refusal.reason, httpStatus: res.status };
    // 429/5xx without words: Twitch, not the viewer — logged rate-limited by the route.
    const down = httpUnavailable("twitch", res.status);
    if (down) return { ok: false, ...down };
    console.error("[platformChat:twitch]", res.status, text);
    return { ok: false, error: "send_failed" };
  }
  // A 200 is not delivery: Helix answers is_sent:false (with a drop_reason) for a
  // message it dropped — AutoMod, followers-only, a duplicate.
  const body: unknown = await res.json().catch(() => null);
  const outcome = twitchSendOutcome(body);
  // The drop code goes to the operator's log only (copyFailureLog.ts); failureOf never passes it on.
  const dropCode = twitchDropCode(body);
  if (!outcome.sent) return { ok: false, error: "refused", ...(outcome.reason ? { reason: outcome.reason } : {}), ...(dropCode ? { dropCode } : {}) };
  return { ok: true, ...(outcome.id ? { platformMsgId: outcome.id } : {}) };
}

// ─── Kick ─────────────────────────────────────────────────────────────────────

// Resolve a Kick slug to its numeric broadcaster_user_id via the v2 channel
// endpoint (best-effort: Kasada may 403 from the server). Cached per slug.
const kickIdCache = new Map<string, { id: number; ts: number }>();
const KICK_ID_CACHE_MS = 30 * 60 * 1000;

async function resolveKickBroadcasterId(slug: string): Promise<number | null> {
  const key = slug.toLowerCase();
  const cached = kickIdCache.get(key);
  if (cached && Date.now() - cached.ts < KICK_ID_CACHE_MS) return cached.id;
  const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(key)}`, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = await res.json().catch(() => null) as { user_id?: number; user?: { id?: number } } | null;
  const id = data?.user_id ?? data?.user?.id ?? null;
  if (id) kickIdCache.set(key, { id, ts: Date.now() });
  return id;
}

// The two things a bare Kick 403 is decided by (sendDelivery.ts kickForbiddenOutcome, ADR 0151):
// the chat's modes and the sender's standing in the channel. Both are kick.com's public JSON,
// read only after a 403, never per line. An unreadable answer (bot protection, a timeout) is null
// and never assumed. The chat's modes are cached 2 minutes (the streamer toggles them mid-stream),
// a standing 1 minute (the Follow button sends the person to change it).
const KICK_JSON_HEADERS = {
  Accept: "application/json",
  "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};
const kickJsonCache = new Map<string, { at: number; value: unknown }>();
async function kickPublicJson(path: string, ttlMs: number): Promise<unknown> {
  const hit = kickJsonCache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const res = await fetch(`https://kick.com${path}`, { headers: KICK_JSON_HEADERS, signal: AbortSignal.timeout(5_000) }).catch(() => null);
  const value: unknown = res?.ok ? await res.json().catch(() => null) : null;
  // An unreadable answer is asked again after 30 s, not held for the whole window.
  kickJsonCache.set(path, { at: value === null ? Date.now() - ttlMs + 30_000 : Date.now(), value });
  if (kickJsonCache.size > 500) { const oldest = kickJsonCache.keys().next().value; if (oldest !== undefined) kickJsonCache.delete(oldest); }
  return value;
}

async function kickModesOf(slug: string | null | undefined): Promise<KickChatModes | null> {
  const key = (slug ?? "").trim().toLowerCase();
  if (!key) return null;
  return kickChatModes(await kickPublicJson(`/api/v2/channels/${encodeURIComponent(key)}/chatroom`, 2 * 60_000));
}

/** The standing of the Kick account the copy was sent as (`accountId`), not another link's. */
async function kickStandingOf(slug: string | null | undefined, matrixId: string, accountId: string): Promise<KickStanding | null> {
  const key = (slug ?? "").trim().toLowerCase();
  if (!key) return null;
  const { rows } = await pool.query<{ account_display_name: string | null }>(
    `SELECT account_display_name FROM site.accounts
     WHERE matrix_id = $1 AND provider = 'kick' AND type = 'oauth' AND provider_account_id = $2`,
    [matrixId, accountId],
  ).catch(() => ({ rows: [] as { account_display_name: string | null }[] }));
  // The Kick username the link stored (Kick's own `name`); anything not username-shaped is not asked about.
  const name = (rows[0]?.account_display_name ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(name)) return null;
  return kickStanding(await kickPublicJson(`/api/v2/channels/${encodeURIComponent(key)}/users/${encodeURIComponent(name)}`, 60_000));
}

// One line per status + body shape per 10 minutes: the SHAPE only, never Kick's text (contract 10,
// the round-7 shape-only rule). 1,265 identical lines in 14 days said nothing the first did not.
const kickShapeLogged = new Map<string, number>();
function logKickShape(status: number, body: unknown): void {
  const shape = bodyShape(body);
  const key = `${status} ${shape}`;
  const last = kickShapeLogged.get(key);
  if (last !== undefined && Date.now() - last < 10 * 60_000) return;
  kickShapeLogged.set(key, Date.now());
  console.warn(`[platformChat:kick] ${status} ${shape} (shape only; repeats are not logged for 10 min)`);
}

async function sendKick(
  matrixId: string,
  message: string,
  slug?: string,
  replyParentId?: string
): Promise<PlatformSendResult> {
  const [acct] = await linkedAccounts(matrixId, "kick");
  if (!acct) return { ok: false, error: "not_linked" };
  const token = await getAccessToken(matrixId, "kick", acct.accountId);
  if (!token) return { ok: false, ...noTokenFailure((await linkedAccounts(matrixId, "kick"))[0]) };

  // `slug` exists for a relay to target the featured streamer's channel, but no
  // caller supplies one: the community embed has no cross-post path. The only
  // live path is the fallback: the home channel's kickBroadcasterId().
  const broadcasterId = slug
    ? await resolveKickBroadcasterId(slug)
    : parseInt(kickBroadcasterId(), 10);
  if (!broadcasterId || Number.isNaN(broadcasterId)) return { ok: false, error: "not_live" };

  const res = await fetch("https://api.kick.com/public/v1/chat", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      broadcaster_user_id: broadcasterId,
      content: message,
      type: "user",
      ...(replyParentId && { reply_to_message_id: replyParentId }),
    }),
    signal: AbortSignal.timeout(8_000),
  });

  if (res.status === 404) {
    console.warn("[platformChat:kick] 404 — channel likely offline");
    return { ok: false, error: "not_live" };
  }
  if (!res.ok) {
    const body = parseJson(await res.text().catch(() => ""));
    logKickShape(res.status, body);
    // Any 4xx in Kick's own words is Kick declining the message — a 429 saying "slow mode" too.
    const refusal = refusalByClass(res.status, body);
    if (refusal) return { ok: false, error: "refused", reason: refusal.reason, httpStatus: res.status };
    // 429/5xx without words: Kick, not the viewer.
    const down = httpUnavailable("kick", res.status);
    if (down) return { ok: false, ...down };
    // A bare 403 ("Forbidden"): read the chat's modes and the sender's standing (ADR 0151).
    if (res.status === 403) {
      const channel = slug ?? instanceString("platform.kick.slug");
      const [modes, standing] = await Promise.all([kickModesOf(channel), kickStandingOf(channel, matrixId, acct.accountId)]);
      const out = kickForbiddenOutcome(modes, standing);
      if ("refused" in out) return { ok: false, error: "refused", reason: out.reason };
      return { ok: false, ...out };
    }
    return { ok: false, error: "send_failed" };
  }
  // Kick's v1 chat POST returns { data: { is_sent, message_id } }; is_sent:false is a refusal.
  const outcome = kickSendOutcome(await res.json().catch(() => null));
  if (!outcome.sent) return { ok: false, error: "refused", ...(outcome.reason ? { reason: outcome.reason } : {}) };
  return { ok: true, ...(outcome.id ? { platformMsgId: outcome.id } : {}) };
}

// ─── YouTube ──────────────────────────────────────────────────────────────────
// liveChatId is per-broadcast; fetched from the channel's /live page (zero quota)
// then confirmed via the Data API. Cached for 5 minutes.

type YtChatCache = { liveChatId: string; videoId: string; ts: number };
const ytCache = new Map<string, YtChatCache>(); // keyed by channelId
const YT_CACHE_MS = 5 * 60 * 1000;

/** For moderation, which must tell the two apart: the live chat id, the channel is not live (a ban
 *  waits for the next stream), or YouTube could not be asked (that is a failure, with a Retry). */
export async function ytLiveChatState(channelId: string): Promise<{ liveChatId: string } | { notLive: true } | { unavailable: true }> {
  const chat = await resolveYtLiveChat(channelId).catch(() => ({ error: "unavailable" }) as const);
  if (typeof chat === "string") return { liveChatId: chat };
  return chat === null ? { notLive: true } : { unavailable: true };
}

// The live chat id; null when the channel is not live; `Unavailable` when YouTube
// could not be asked (the quota is spent, a 5xx, a timeout, no API key) — which a
// send must NOT report as "not live": on a quota-out night that is every send.
async function resolveYtLiveChat(channelId: string): Promise<string | null | Unavailable> {
  if (!youtubeApiKey()) {
    console.error("[platformChat:youtube] YOUTUBE_API_KEY not configured");
    return { error: "unavailable", reason: "internal", code: "youtube.no_api_key" };
  }
  const cached = ytCache.get(channelId);
  if (cached && Date.now() - cached.ts < YT_CACHE_MS) return cached.liveChatId;

  // Step 1: scrape the channel's /live page for the video ID. YouTube serves
  // this page in inconsistent variants (the canonical link is sometimes
  // absent MID-STREAM), so an expired cache entry's videoId stays as fallback
  // candidate — step 2 re-verifies whatever we pick authoritatively.
  let videoId = cached?.videoId ?? null;
  const pageRes = await fetch(`https://www.youtube.com/channel/${channelId}/live`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);

  if (pageRes?.ok) {
    const scraped = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})"/
      .exec(await pageRes.text())?.[1];
    if (scraped) videoId = scraped;
  }
  // The /live page could not be READ and there is no earlier video to re-check: YouTube was not
  // reached — not "not live" (infrastructure failures stay silent unless YouTube alone was picked).
  if (!videoId && !pageRes?.ok) {
    return pageRes
      ? (httpUnavailable("youtube", pageRes.status) ?? { error: "unavailable", reason: "upstream", code: `youtube.live_page_${pageRes.status}` })
      : { error: "unavailable", reason: "upstream", code: "youtube.live_page" };
  }
  if (!videoId) return null;

  // Step 2: verify via Data API (1 unit — videos.list). Two gates:
  //  • OWNERSHIP — the /live scrape can resolve to a *recommended* (foreign)
  //    video on degraded page variants; sends must never route to a stranger's
  //    live chat.
  //  • STARTED — a scheduled (waiting-room) broadcast already carries an
  //    activeLiveChatId, but liveChatMessages.insert 404s until the stream
  //    actually starts — only a started, un-ended broadcast counts.
  const apiRes = await fetch(
    `https://www.googleapis.com/youtube/v3/videos?part=snippet,liveStreamingDetails&id=${videoId}&key=${youtubeApiKey()}`,
    { signal: AbortSignal.timeout(8_000) }
  ).catch((err: unknown) => thrownFailure(err));

  if (!(apiRes instanceof Response)) return apiRes;
  if (!apiRes.ok) {
    const out = youtubeErrorOutcome(apiRes.status, await apiRes.text().catch(() => ""));
    return out.error === "unavailable" ? out : null;
  }
  const data = await apiRes.json() as {
    items?: {
      snippet?: { channelId?: string };
      liveStreamingDetails?: {
        activeLiveChatId?: string; actualStartTime?: string; actualEndTime?: string;
      };
    }[];
  };

  const item = data.items?.[0];
  if (item?.snippet?.channelId !== channelId) {
    console.warn(`[platformChat:youtube] /live resolved to foreign video ${videoId} (owner ${item?.snippet?.channelId ?? "?"}) — ignored`);
    return null;
  }
  const details = item.liveStreamingDetails;
  if (!details?.actualStartTime || details.actualEndTime) return null;
  const liveChatId = details.activeLiveChatId ?? null;
  if (liveChatId) ytCache.set(channelId, { liveChatId, videoId, ts: Date.now() });
  return liveChatId;
}

// YouTube has no concept of our 7TV/BTTV/FFZ/Twitch emotes — they cross over
// as literal text. Names over 20 chars are novelty/joke emote names that will
// never read as an intentional word to a YouTube viewer, so drop just those
// tokens (short emote names at least still read as plausible words/slang).
// Exported for chat/send/route.ts: the caller must strip BEFORE arming the
// echo-dedup window (stream-api's allSendDedup keys on a single shared
// normalized text — see the "all" fan-out path, which does NOT use this,
// since a single armed key can't match one platform's stripped text and
// another's raw text; only single-explicit-target YouTube sends are safe to
// pre-strip).
const MAX_YT_EMOTE_NAME_LEN = 20;

export async function stripLongEmoteNames(text: string): Promise<string> {
  const manifest = await getManifest();
  return text
    .split(/(\s+)/)
    .filter((tok) => !(manifest[tok] && tok.length > MAX_YT_EMOTE_NAME_LEN))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

async function sendYouTube(
  matrixId: string,
  message: string,
  channelId?: string
): Promise<PlatformSendResult> {
  const target = channelId ?? youtubeChannelId();
  if (!target) {
    console.error("[platformChat:youtube] YOUTUBE_CHANNEL_ID not configured");
    return { ok: false, error: "unavailable", reason: "internal", code: "youtube.no_channel" };
  }
  const [acct] = await linkedAccounts(matrixId, "youtube");
  if (!acct) return { ok: false, error: "not_linked" };
  const token = await getAccessToken(matrixId, "youtube", acct.accountId);
  if (!token) return { ok: false, ...noTokenFailure((await linkedAccounts(matrixId, "youtube"))[0]) };

  const liveChatId = await resolveYtLiveChat(target);
  if (liveChatId && typeof liveChatId === "object") return { ok: false, ...liveChatId };
  if (!liveChatId) return { ok: false, error: "not_live" };

  // Over 200 characters (a staff line): sent as parts, in order (youtubeParts.ts).
  return sendInParts(message, (part) => postYouTubeLine(token, liveChatId, part, target));
}

async function postYouTubeLine(token: string, liveChatId: string, message: string, target: string): Promise<PlatformSendResult> {
  // NB: the REST path is liveChat/messages (with a slash) — liveChatMessages is
  // only the resource's docs name and 404s with an empty body. part=id makes
  // the response carry the created message's Data-API id ("LCC." format — the
  // one liveChat/messages DELETE accepts), captured for the copies mapping.
  const res = await fetch("https://www.googleapis.com/youtube/v3/liveChat/messages?part=id,snippet", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      snippet: {
        liveChatId,
        type: "textMessageEvent",
        textMessageDetails: { messageText: message },
      },
    }),
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // 404 = liveChatNotFound: the cached chat id is stale (broadcast restarted
    // or ended) — drop it so the next attempt re-resolves instead of retrying
    // a dead chat for the rest of the cache window.
    if (res.status === 404) ytCache.delete(target);
    // youtube.quota / rate limit / 5xx → `unavailable` (the route logs it, rate-
    // limited); insufficient scope → re-link; anything else → send_failed.
    const out = youtubeErrorOutcome(res.status, body);
    // The day's allowance is spent: the Stream info card says so and holds its YouTube send (chat copies are unchanged).
    if (out.error === "unavailable" && out.reason === "quota") youtubeQuota.note();
    if (out.error !== "unavailable") console.error("[platformChat:youtube]", res.status, body);
    return { ok: false, ...out };
  }
  const sent = await res.json().catch(() => null) as { id?: string } | null;
  return { ok: true, ...(sent?.id ? { platformMsgId: sent.id } : {}) };
}

// ─── stream.place (AT Protocol) ────────────────────────────────────────────────
// Posting = writing a place.stream.chat.message record to the user's repo via
// their DPoP OAuth session, with streamer = the channel DID.

async function sendStreamplace(matrixId: string, message: string): Promise<PlatformSendResult> {
  const { rows } = await pool.query<{ provider_account_id: string }>(
    `SELECT provider_account_id FROM site.accounts
     WHERE matrix_id = $1 AND provider = 'streamplace' AND type = 'atproto'
     ORDER BY linked_at DESC NULLS LAST, provider_account_id LIMIT 1`,
    [matrixId]
  );
  const did = rows[0]?.provider_account_id;
  if (!did) return { ok: false, error: "not_linked" };

  try {
    const client = await getAtprotoClient();
    const oauthSession = await client.restore(did);
    const agent = new Agent(oauthSession);
    // createRecord returns the new record's AT-URI, which is exactly the id
    // stream-ingest reports for the echo (platforms/streamplace.js sends
    // `platformMsgId: e.uri`). Discarding it costs two things at once: the
    // echo can only be matched by text, and recordPlatformCopies never gets a
    // stream.place row, so a site-side delete cannot reach the stream.place
    // copy.
    const created = await agent.com.atproto.repo.createRecord({
      repo: did,
      collection: "place.stream.chat.message",
      record: {
        $type: "place.stream.chat.message",
        text: message,
        streamer: streamplaceDid() ?? "",
        createdAt: new Date().toISOString(),
      },
    });
    const uri = created?.data?.uri;
    return { ok: true, ...(uri ? { platformMsgId: uri } : {}) };
  } catch (e) {
    console.error("[platformChat:streamplace]", e);
    return { ok: false, error: "send_failed" };
  }
}

// ─── Router ───────────────────────────────────────────────────────────────────

// Routing predicate lives in the shared, server-safe platforms module; re-export
// here so existing server-side importers of platformChat keep working.
export { isRoutablePlatform } from "@/app/lib/platforms";

// Optional target channel. Omitted → the home channel (the streamer's). Supplied by
// /api/chat/send when a community streamer is featured, so outbound chat goes
// to whoever is being relayed. Only ever resolved server-side from the current
// stream/status — never from client input.
export type SendTarget = {
  youtubeChannelId?: string;
  twitchLogin?: string;
  kickSlug?: string;
};

// The exact text a platform receives for a (possibly reply) send. Only used as
// a FALLBACK when no native reply_parent_message_id is available for the
// target platform (YouTube always; Twitch/Kick when the replied-to message has
// no platform_msg_id on file) — a real native reply must NOT also get this
// text prefix, since the platform's own reply UI already shows who it's to.
// /api/chat/send arms stream-api's echo-dedup window on this same text so the
// reply's platform copy is suppressed instead of double-posting.
export function platformOutgoingText(message: string, replyToUsername?: string | null): string {
  return replyToUsername ? `@${replyToUsername} ${message}` : message;
}

export async function sendToPlatform(
  matrixId: string,
  platform: string,
  message: string,
  replyToUsername?: string,
  target?: SendTarget,
  replyParentId?: string
): Promise<PlatformSendResult> {
  // A native reply thread (Twitch/Kick) carries the plain message — the
  // @-mention prefix is only needed when there's no native field to lean on.
  const msg = replyParentId ? message : platformOutgoingText(message, replyToUsername);
  const result = await sendBy(platform, matrixId, msg, target, replyParentId);
  if (!result.ok && result.error === "refused" && result.reason === FOLLOWERS_ONLY) {
    const follow = followTarget(platform, target);
    if (follow) return { ...result, follow };
  }
  return result;
}

function sendBy(platform: string, matrixId: string, msg: string, target?: SendTarget, replyParentId?: string): Promise<PlatformSendResult> {
  switch (platform) {
    case "twitch":      return sendTwitch(matrixId, msg, target?.twitchLogin, replyParentId);
    case "kick":        return sendKick(matrixId, msg, target?.kickSlug, replyParentId);
    case "youtube":     return sendYouTube(matrixId, msg, target?.youtubeChannelId);
    case "streamplace": return sendStreamplace(matrixId, msg);
    default:            return Promise.resolve({ ok: false, error: "unsupported_platform" });
  }
}

/**
 * The channel page a followers-only refusal's Follow button opens, from the install's settings
 * (a relay's own channel when the line went to one), and the streamer's name for the sentence —
 * the home channel only. None when the channel is not configured.
 */
function followTarget(platform: string, target?: SendTarget): FollowTarget | null {
  const name = instanceString("streamer.displayName") ?? undefined;
  if (platform === "kick") {
    const relay = target?.kickSlug;
    const slug = relay ?? instanceString("platform.kick.slug");
    return slug ? { url: `https://kick.com/${encodeURIComponent(slug)}`, ...(name && !relay ? { name } : {}) } : null;
  }
  if (platform === "twitch") {
    const relay = target?.twitchLogin;
    const login = relay ?? instanceString("platform.twitch.channel");
    return login ? { url: `https://www.twitch.tv/${encodeURIComponent(login)}`, ...(name && !relay ? { name } : {}) } : null;
  }
  return null;
}
