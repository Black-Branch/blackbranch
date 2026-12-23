// Where a chat line actually went, and what the sender is told about it.
//
// The site line is posted FIRST (it arms the echo-suppression window), so by the
// time a platform answers, the message is already visible here. A platform
// refusing it is therefore never "message not sent": it is "posted here, not
// there", and the copy, the composer and the line itself must all say that.
//
// Pure — shared by the platform senders (server), the send route (server) and the
// send hook (client).
//
// `.ts` extensions on imports: exercised under `node --test`.
import { platformLabel, isRoutablePlatform } from "./platforms.ts";

/** One platform the line did not reach, and why. `reason` is a short phrase for
 *  the parenthesis ("followers-only"); absent when the platform gave none. */
export type DeliveryFailure = { platform: string; error: string; reason?: string; follow?: FollowTarget };

/** Where a followers-only refusal's Follow button goes: the channel's page on that platform, and
 *  the streamer's name for the sentence. Written by the server from the install's settings. */
export type FollowTarget = { url: string; name?: string };

/** What the send route answers about a line that went to the site and/or platforms. */
export type DeliveryReport = {
  /** Is the line on the site? */
  posted?: boolean;
  /** The site line's id, so the sender's own copy can be marked. */
  id?: number;
  failed?: DeliveryFailure[];
};

// The reason phrases a refusal can carry. ONE spelling each: the senders below
// write them, `deliveryFailureKind` reads them, and every client sees the same
// word because the server is the one that writes it.
export const FOLLOWERS_ONLY = "followers-only";
export const SUBSCRIBERS_ONLY = "subscribers-only";
export const BANNED_THERE = "you're banned there";
const TIMED_OUT_THERE = "you're timed out there";
const CHANNEL_SUSPENDED = "channel suspended";
const NEEDS_VERIFIED_EMAIL = "needs a verified email";
const NEEDS_VERIFIED_PHONE = "needs a verified phone";
/** YouTube's `youtube.liveChat` / `forbidden`: this account may not post in this chat (for example
 *  hidden or banned there, or a members-only chat). The scope is granted, so relinking does not fix it. */
export const NO_CHAT_PERMISSION = "no permission to post in this chat";

/**
 * A link the platform stopped honouring: its refresh was refused (site.accounts
 * refresh_failed_at, platformTokens.ts) and only linking again fixes it. NOT `not_linked`, which
 * said "your Kick account isn't linked" to people whose account is linked (task 83: two links
 * aimed at on every line for days). Persistent: one note with a Reconnect button, then skipped.
 */
export const NEEDS_RECONNECT = "needs_reconnect";

/** Why a sender found no token for the link it chose: the platform refused that link (it is
 *  refused first in linkOrder, so the first row refused means every row is), or there is none. */
export function noTokenFailure(link: { refreshFailed: boolean } | undefined): { error: typeof NEEDS_RECONNECT | "not_linked" } {
  return link?.refreshFailed ? { error: NEEDS_RECONNECT } : { error: "not_linked" };
}

/**
 * Refusals that will refuse the NEXT message too: the channel's mode, or the
 * sender's standing there. Explained once and skipped for the session
 * (platformRefusals.ts). Everything else — this message's content (AutoMod,
 * duplicate), a passing state (slow mode, a timeout) — is transient.
 */
const PERSISTENT_REFUSALS: ReadonlySet<string> = new Set([
  FOLLOWERS_ONLY, SUBSCRIBERS_ONLY, BANNED_THERE, CHANNEL_SUSPENDED, NEEDS_VERIFIED_EMAIL, NEEDS_VERIFIED_PHONE,
  NO_CHAT_PERMISSION,
]);

// Twitch's documented drop codes (Helix "Send Chat Message" → drop_reason.code),
// and the phrase each one becomes. Unknown codes fall back to the platform's own
// message, which Twitch writes for people to read.
const TWITCH_DROP: Record<string, string> = {
  msg_duplicate: "duplicate message",
  msg_r9k: "unique-chat mode",
  msg_followersonly: FOLLOWERS_ONLY,
  msg_followersonly_followed: FOLLOWERS_ONLY,
  msg_followersonly_zero: FOLLOWERS_ONLY,
  msg_subsonly: SUBSCRIBERS_ONLY,
  msg_emoteonly: "emote-only",
  msg_slowmode: "slow mode",
  msg_banned: BANNED_THERE,
  msg_timedout: TIMED_OUT_THERE,
  msg_verified_email: NEEDS_VERIFIED_EMAIL,
  msg_requires_verified_phone_number: NEEDS_VERIFIED_PHONE,
  msg_channel_suspended: CHANNEL_SUSPENDED,
  // No phrase for `msg_rejected`: Twitch's reference gives it as "could not be sent, see message for
  // details", not an AutoMod hold (that is `automod_held`). Twitch's own sentence is shown instead.
  msg_rejected_mandatory: "blocked term",
  automod_held: "held by AutoMod",
};

// A platform's words that name a state the site ACTS on: the channel's mode or the
// sender's standing there, which will refuse the next message too. Mapped to the one
// phrase the once-per-session note is written for. Every other sentence reaches the
// sender as the platform wrote it.
const STANDING_PATTERNS: [RegExp, string][] = [
  [/follow/i, FOLLOWERS_ONLY],
  [/subscri/i, SUBSCRIBERS_ONLY],
  [/bann/i, BANNED_THERE],
];

// An HTTP reason phrase is the status in words, not the platform saying anything
// about the message ("Forbidden" is Kick's bare 403, contract 10).
const STATUS_PHRASES: ReadonlySet<string> = new Set([
  "bad request", "unauthorized", "forbidden", "not found", "method not allowed", "conflict", "gone",
  "payload too large", "unprocessable entity", "unprocessable content", "too many requests", "request timeout",
]);

const MAX_REASON = 80;

/** A platform's own sentence, made safe to show: one line, bounded, no markup. */
function tidy(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const t = text.replace(/[\p{Cc}<>]/gu, " ").replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > MAX_REASON ? `${t.slice(0, MAX_REASON - 1)}…` : t;
}

type SendOutcome = { sent: true; id?: string } | { sent: false; reason?: string };

/** Helix answers 200 with `is_sent: false` for a message it dropped (AutoMod,
 *  followers-only, duplicate…). That is a refusal, not a success.
 *  @test-only a piece of twitchAnswer (its one caller), whose drop phrases are tested on their own. */
export function twitchSendOutcome(body: unknown): SendOutcome {
  const row = (body as { data?: { message_id?: string; is_sent?: boolean; drop_reason?: { code?: string; message?: string } | null }[] } | null)?.data?.[0];
  if (row?.is_sent === false) {
    const code = row.drop_reason?.code;
    return { sent: false, reason: (code && TWITCH_DROP[code]) || tidy(row.drop_reason?.message) };
  }
  return { sent: true, ...(row?.message_id ? { id: row.message_id } : {}) };
}

/**
 * The drop codes Twitch documents — the only ones the operator's log names. Helix "Send Chat
 * Message" (https://dev.twitch.tv/docs/api/reference/#send-chat-message) documents
 * `drop_reason.code` as a string without listing values; the values are the chat NOTICE msg-ids
 * listed at https://dev.twitch.tv/docs/chat/irc/#notice-reference (read 2026-10-24). An
 * allowlist, not a pattern: a one-word value outside it could be a name.
 */
const TWITCH_DROP_CODES: ReadonlySet<string> = new Set([
  "msg_bad_characters", "msg_banned", "msg_channel_blocked", "msg_channel_suspended", "msg_duplicate",
  "msg_emoteonly", "msg_followersonly", "msg_followersonly_followed", "msg_followersonly_zero", "msg_r9k",
  "msg_ratelimit", "msg_rejected", "msg_rejected_mandatory", "msg_requires_verified_phone_number",
  "msg_slowmode", "msg_subsonly", "msg_suspended", "msg_timedout", "msg_verified_email",
  "automod_held", // not in Twitch's list: the site's own viewer mapping (TWITCH_DROP in this file) already names it
]);

/** Twitch's drop code (`drop_reason.code`) on a dropped message, for the operator's log
 *  (copyFailureLog.ts) — never the message text beside it, which can name people. A documented
 *  code as Twitch sent it; any other value is "unknown". Undefined when nothing was dropped or no
 *  code came.
 *  @test-only a piece of twitchAnswer (its one caller), whose allowlist is tested on its own. */
export function twitchDropCode(body: unknown): string | undefined {
  const row = (body as { data?: { is_sent?: boolean; drop_reason?: { code?: unknown } | null }[] } | null)?.data?.[0];
  if (row?.is_sent !== false) return undefined;
  const code = row.drop_reason?.code;
  if (code == null) return undefined;
  return typeof code === "string" && TWITCH_DROP_CODES.has(code) ? code : "unknown";
}

/** An answer body as JSON, or null when it is not JSON (then it carries no words to show). */
function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

/** Helix Send Chat Message's answer, as the route reports a platform send. */
export type TwitchAnswer =
  | { ok: true; platformMsgId?: string }
  | { ok: false; error: "refused"; reason?: string; dropCode?: string; httpStatus?: number; follow?: FollowTarget }
  | { ok: false; error: "send_failed" }
  | ({ ok: false } & Unavailable);

/** THE rule for a followers-only refusal's Follow button, on every route a copy takes: the
 *  server's send (platformChat.ts sendToPlatform) and the browser's (twitchCopy.ts), with the
 *  target the server worked out (followTarget.ts). Any other answer is returned as it is. */
export function withFollow<R extends { ok: boolean; error?: string; reason?: string }>(r: R, follow: FollowTarget | null | undefined): R {
  return !r.ok && r.error === "refused" && r.reason === FOLLOWERS_ONLY && follow ? { ...r, follow } : r;
}

/**
 * Helix Send Chat Message's answer, judged ONE way wherever the call was made: by the server
 * (platformChat.ts) or by the sender's own browser (twitchCopy.ts). A 4xx in Twitch's own words is
 * Twitch declining the message; a 429/5xx without words is Twitch, not the viewer; a 200 is not
 * delivery (`is_sent: false` with a drop_reason). Any other answer, a 401 included, is a failure of
 * this one line (`send_failed`, transient): it never marks the link as needing a reconnect.
 */
export function twitchAnswer(status: number, text: string): TwitchAnswer {
  const body = parseJson(text);
  if (status < 200 || status >= 300) {
    const refusal = refusalByClass(status, body);
    if (refusal) return { ok: false, error: "refused", reason: refusal.reason, httpStatus: status };
    const down = httpUnavailable("twitch", status);
    if (down) return { ok: false, ...down };
    return { ok: false, error: "send_failed" };
  }
  const outcome = twitchSendOutcome(body);
  // The drop code goes to the operator's log only (copyFailureLog.ts); failureOf never passes it on.
  const dropCode = twitchDropCode(body);
  if (!outcome.sent) return { ok: false, error: "refused", ...(outcome.reason ? { reason: outcome.reason } : {}), ...(dropCode ? { dropCode } : {}) };
  return { ok: true, ...(outcome.id ? { platformMsgId: outcome.id } : {}) };
}

/** The platform's own words in an answer body, made safe to show, or null when it
 *  carries none: `message` (Kick, Twitch), a string `data` (Kick's
 *  `{"data":"MAX_SPECIAL_CHARS_ERROR"}`), a string `error`, or `error.message`
 *  (Google). A bare HTTP reason phrase is not words about the message. */
function platformSentence(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as { message?: unknown; data?: unknown; error?: unknown };
  const nested = b.error && typeof b.error === "object" ? (b.error as { message?: unknown }).message : undefined;
  for (const candidate of [b.message, b.data, nested, b.error]) {
    const t = tidy(candidate);
    if (t && !STATUS_PHRASES.has(t.toLowerCase())) return t;
  }
  return null;
}

/** The reason a refusal carries: a standing phrase when the words name one, else the words. */
function refusalReason(sentence: string): string {
  for (const [re, phrase] of STANDING_PATTERNS) if (re.test(sentence)) return phrase;
  return sentence;
}

/**
 * THE class rule for a platform's non-2xx answer: a 4xx that carries the platform's
 * own words is the platform refusing this message, and the sender is shown those
 * words. Everything else is not a refusal: a 5xx is infrastructure, 401 is the
 * viewer's link and 404 the channel being offline (each sender's own line), and a
 * 4xx with no words falls back to the sender's generic line.
 */
export function refusalByClass(status: number, body: unknown): { refused: true; reason: string } | null {
  const sentence = refusalWords(status, body);
  return sentence ? { refused: true, reason: refusalReason(sentence) } : null;
}

/** The same class rule's words, without the chat's standing phrases: for a refusal that is not
 *  about a chat line (the Stream info card's writes), where "banned" names a title, not a person. */
export function refusalWords(status: number, body: unknown): string | null {
  if (status < 400 || status >= 500 || status === 401 || status === 404) return null;
  return platformSentence(body);
}

/** Kick's 2xx answer: `{ data: { is_sent, message_id } }`; `is_sent: false` is a refusal. */
export function kickSendOutcome(body: unknown): SendOutcome {
  const b = body as { message?: string; data?: { message_id?: string | number; is_sent?: boolean } } | null;
  if (b?.data?.is_sent === false) {
    const sentence = tidy(b.message);
    return { sent: false, reason: sentence ? refusalReason(sentence) : undefined };
  }
  const id = b?.data?.message_id;
  return { sent: true, ...(id != null && id !== "" ? { id: String(id) } : {}) };
}

/** A Kick chat's modes, from `/api/v2/channels/<slug>/chatroom` (`followers_mode: {enabled,
 *  min_duration}` in minutes, `subscribers_mode: {enabled}`). NOT the channel page's
 *  `chatroom.followers_mode` boolean: on 11-06 and 11-08 that said false while the chat was
 *  followers-only. Null when the answer is not that shape (bot protection, an error page). */
export type KickChatModes = { followers: boolean; followMinutes: number; subscribers: boolean };
export function kickChatModes(body: unknown): KickChatModes | null {
  const b = body as { followers_mode?: { enabled?: unknown; min_duration?: unknown }; subscribers_mode?: { enabled?: unknown } } | null;
  const on = b && typeof b === "object" ? b.followers_mode?.enabled : undefined;
  if (typeof on !== "boolean") return null;
  const min = Number(b!.followers_mode?.min_duration);
  return { followers: on, followMinutes: Number.isFinite(min) && min > 0 ? min : 0, subscribers: b!.subscribers_mode?.enabled === true };
}

/** One sender's standing in a Kick channel, from `/api/v2/channels/<slug>/users/<name>`:
 *  when they followed (ms, null = not following), whether a ban or a running timeout holds them,
 *  whether they subscribe, and whether the chat's modes pass them by (the channel's owner or a
 *  moderator: on 11-08 the owner's copies landed without following). Null when not that shape. */
export type KickStanding = { followingSince: number | null; banned: "permanent" | "timeout" | null; subscribed: boolean; exempt: boolean };
export function kickStanding(body: unknown, now: number = Date.now()): KickStanding | null {
  if (!body || typeof body !== "object" || Array.isArray(body) || !("following_since" in body)) return null;
  const b = body as { following_since?: unknown; banned?: unknown; subscribed_for?: unknown; is_channel_owner?: unknown; is_moderator?: unknown };
  const since = typeof b.following_since === "string" ? Date.parse(b.following_since) : NaN;
  let banned: KickStanding["banned"] = null;
  if (b.banned && typeof b.banned === "object") {
    const ban = b.banned as { permanent?: unknown; expires_at?: unknown };
    const ends = typeof ban.expires_at === "string" ? Date.parse(ban.expires_at) : NaN;
    if (ban.permanent === true || (ban.permanent !== false && Number.isNaN(ends))) banned = "permanent";
    else if (Number.isNaN(ends) || ends > now) banned = "timeout";
  }
  return {
    followingSince: Number.isNaN(since) ? null : since, banned, subscribed: Number(b.subscribed_for) > 0,
    exempt: b.is_channel_owner === true || b.is_moderator === true,
  };
}

/**
 * Kick's bare 403 ("Forbidden", no sentence to read) on a chat send. Kick says the same word for
 * a followers-only chat, a ban, a timeout and a subscribers-only chat, so it is decided from the
 * two things Kick does publish (ADR 0151): the chat's modes and the sender's standing.
 *   banned / timed out (standing)                      → banned there / timed out there
 *   subscribers-only chat, sender not subscribed       → subscribers-only
 *   followers-only chat, sender not following (or for
 *   less than the chat's minimum follow time)          → followers-only: one note with Follow
 *   either signal unreadable                           → `kick.http_403`, silent infrastructure
 *   both read, nothing explains it                     → `kick.http_403_unexplained`, silent
 * Never assumed: a cause the signals do not show is logged, not told to the sender.
 */
export function kickForbiddenOutcome(modes: KickChatModes | null, standing: KickStanding | null, now: number = Date.now()): { refused: true; reason: string } | Unavailable {
  if (standing?.banned === "permanent") return { refused: true, reason: BANNED_THERE };
  if (standing?.banned === "timeout") return { refused: true, reason: TIMED_OUT_THERE };
  if (!modes || !standing) return { error: UNAVAILABLE, reason: "upstream", code: "kick.http_403" };
  if (standing.exempt) return { error: UNAVAILABLE, reason: "upstream", code: "kick.http_403_unexplained" };
  if (modes.subscribers && !standing.subscribed) return { refused: true, reason: SUBSCRIBERS_ONLY };
  if (modes.followers && (standing.followingSince === null || now - standing.followingSince < modes.followMinutes * 60_000)) {
    return { refused: true, reason: FOLLOWERS_ONLY };
  }
  return { error: UNAVAILABLE, reason: "upstream", code: "kick.http_403_unexplained" };
}

/** A JSON body's SHAPE for a log line — keys and value types, two levels deep, never a value:
 *  `{data:{},message:string}`. What a platform says can name people; its shape cannot. */
export function bodyShape(body: unknown, depth = 0): string {
  if (body === null) return "null";
  if (Array.isArray(body)) return depth >= 2 ? "[…]" : `[${body.length ? bodyShape(body[0], depth + 1) : ""}]`;
  if (typeof body !== "object") return typeof body;
  if (depth >= 2) return "{…}";
  return `{${Object.keys(body as Record<string, unknown>).slice(0, 12).map((k) => `${k}:${bodyShape((body as Record<string, unknown>)[k], depth + 1)}`).join(",")}}`;
}

// ── Infrastructure: failures the viewer cannot act on ───────────────────────
// The platform's API quota, a rate limit, an upstream 5xx, a timeout, our own
// token/DB throw. The route reports them as error `unavailable` with one of these
// causes as `reason`; `code` names the provider's own reason for the journal
// (`youtube.quota`) and never leaves the server (`failureOf` drops it).

/** Why a platform could not be reached. A stable word, never the provider's text. */
export type InfraCause = "quota" | "rate_limited" | "upstream" | "timeout" | "internal";
export type Unavailable = { error: "unavailable"; reason: InfraCause; code: string };

const UNAVAILABLE = "unavailable";
const YT_QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded"]);
const YT_RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

/** A Twitch/Kick/YouTube HTTP status that says the platform, not the viewer, failed: 429 or 5xx. */
export function httpUnavailable(platform: string, status: number): Unavailable | null {
  if (status === 429) return { error: UNAVAILABLE, reason: "rate_limited", code: `${platform}.http_${status}` };
  if (status >= 500) return { error: UNAVAILABLE, reason: "upstream", code: `${platform}.http_${status}` };
  return null;
}

/** YouTube's non-2xx answer (`{ error: { errors: [{ domain, reason }] } }`) to a Data API call. */
export function youtubeErrorOutcome(status: number, body: string): Unavailable | { error: "missing_scope" | "send_failed" } | { error: "refused"; reason: string } {
  let errs: { domain?: unknown; reason?: unknown }[] = [];
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(body);
    const list = (parsed as { error?: { errors?: unknown } } | null)?.error?.errors;
    if (Array.isArray(list)) errs = list.filter((e): e is { domain?: unknown; reason?: unknown } => !!e && typeof e === "object");
  } catch { /* not JSON — judged by the status alone */ }
  if (errs.some((e) => e.domain === "youtube.quota" || YT_QUOTA_REASONS.has(String(e.reason)))) {
    return { error: UNAVAILABLE, reason: "quota", code: "youtube.quota" };
  }
  const rate = errs.find((e) => YT_RATE_REASONS.has(String(e.reason)));
  if (rate) return { error: UNAVAILABLE, reason: "rate_limited", code: `youtube.${String(rate.reason)}` };
  // The viewer unchecked "Manage your YouTube account" on Google's consent screen: re-linking fixes it.
  if (status === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/.test(body)) return { error: "missing_scope" };
  // The chat refusing this account ("…because of insufficient permissions." — Google's words, but not
  // about the OAuth scope: prod's 25 answers came on links holding it). Standing, so persistent.
  if (status === 403 && errs.some((e) => e.domain === "youtube.liveChat" && e.reason === "forbidden")) {
    return { error: "refused", reason: NO_CHAT_PERMISSION };
  }
  // Google's 429 is always its own rate limit, whatever its words say.
  const refusal = status === 429 ? null : refusalByClass(status, parsed);
  if (refusal) return { error: "refused", reason: refusal.reason };
  return httpUnavailable("youtube", status) ?? { error: "send_failed" };
}

// A TypeError that is NOT fetch's own network failure is a bug in our code (an undefined read):
// silent to viewers like every infrastructure failure, but its stack is logged — at most once per
// STACK_LOG_MS per message — so it can be found. Server-side only in practice: the senders
// call this.
const STACK_LOG_MS = 10 * 60_000;
const stackLogged = new Map<string, number>();

/** A platform send that threw instead of answering: our own 8 s abort, the network, or our token/DB code. */
export function thrownFailure(err: unknown, now: number = Date.now(), log: Pick<Console, "error"> = console): Unavailable {
  const name = err instanceof Error ? err.name : "";
  if (name === "TimeoutError" || name === "AbortError") return { error: UNAVAILABLE, reason: "timeout", code: "timeout" };
  // fetch (undici) rejects a failed connection as TypeError("fetch failed") with the cause attached.
  if (err instanceof TypeError && (err.message === "fetch failed" || err.cause !== undefined)) {
    return { error: UNAVAILABLE, reason: "upstream", code: "network" };
  }
  if (err instanceof TypeError) {
    const key = err.message.slice(0, 200);
    const last = stackLogged.get(key);
    if (last === undefined || now - last >= STACK_LOG_MS) {
      stackLogged.set(key, now);
      log.error(`[sendDelivery] a platform send threw a TypeError (our code, not the network) — the viewer was not told:\n${err.stack ?? err.message}`);
    }
    return { error: UNAVAILABLE, reason: "internal", code: "type_error" };
  }
  return { error: UNAVAILABLE, reason: "internal", code: "exception" };
}

/** A call from the sender's BROWSER that threw: our own abort, or the network (a refused
 *  connection, a blocked request; a browser's fetch names no cause). Nothing of ours runs inside
 *  that fetch, so it is never `internal`. */
export function fetchRejection(err: unknown): Unavailable {
  const name = err instanceof Error ? err.name : "";
  if (name === "TimeoutError" || name === "AbortError") return { error: UNAVAILABLE, reason: "timeout", code: "timeout" };
  return { error: UNAVAILABLE, reason: "upstream", code: "network" };
}

/** A platform sender's failure as the route reports it — never its provider `code`. */
export function failureOf(platform: string, r: { error: string; reason?: string; follow?: FollowTarget }): DeliveryFailure {
  const follow = followTargetOf(r.follow);
  return { platform, error: r.error, ...(r.reason ? { reason: r.reason } : {}), ...(follow ? { follow } : {}) };
}

/** A follow target the client may render as a link: an https URL and a short plain name, else none. */
function followTargetOf(raw: unknown): FollowTarget | undefined {
  const f = raw as { url?: unknown; name?: unknown } | null | undefined;
  if (!f || typeof f.url !== "string" || f.url.length > 200 || !/^https:\/\/[^\s"'<>]+$/.test(f.url)) return undefined;
  const name = tidy(f.name);
  return { url: f.url, ...(name && name.length <= 40 ? { name } : {}) };
}

/**
 * Which of three classes a failure is. THE one place the split is made; the
 * send hook acts on it (platformRefusals.ts).
 *
 *   class          | what                                                     | the viewer sees
 *   ---------------|----------------------------------------------------------|-------------------------------
 *   persistent     | refused: followers-only, subscribers-only, banned there, | one note per session; the
 *                  | channel suspended, needs a verified email / phone, no    | platform skipped until re-picked
 *                  | permission in that chat (YouTube); needs_reconnect (the  | (a dead link's note carries
 *                  | platform refused the link's refresh)                     | Reconnect → Linked accounts)
 *   transient      | refused: duplicate, unique-chat, emote-only, slow mode,  | a note at most once per platform
 *                  | timed out there (a moderator's timeout), AutoMod,        | per window; the ⊘ on the line
 *                  | blocked term, any other 4xx in the platform's words;     |
 *                  | not_live, missing_scope, not_linked, crosspost_locked,   |
 *                  | command_native_only, send_failed (a 4xx with no words)   |
 *   infrastructure | unavailable: quota, rate_limited, upstream (5xx,         | nothing when the line went to
 *                  | network), timeout (our abort), internal (our token/DB    | All; ONE "Couldn't reach X chat
 *                  | throw, the channel not configured)                       | right now." per platform per
 *                  |                                                          | session when X alone was picked
 *
 * Viewer-facing notices only for what the viewer can act on or should know is
 * passing; infrastructure is logged for the operator instead
 * (copyFailureLog.ts).
 */
export function deliveryFailureKind(f: DeliveryFailure): "persistent" | "transient" | "infrastructure" {
  if (f.error === UNAVAILABLE) return "infrastructure";
  if (f.error === NEEDS_RECONNECT) return "persistent";
  return f.error === "refused" && f.reason != null && PERSISTENT_REFUSALS.has(f.reason) ? "persistent" : "transient";
}

/** More than every routable platform there is; a longer list is not a real client. */
const MAX_SKIP = 16;

/**
 * The send body's `skip_platforms`: platforms the sender's own client has
 * stopped posting to for this session (a persistent refusal). Only a routable
 * platform id survives, and the route only ever REMOVES these from the sender's
 * own targets — a skip list can never add a destination.
 */
export function skipPlatformsFrom(body: unknown): Set<string> {
  const raw = (body as { skip_platforms?: unknown } | null)?.skip_platforms;
  if (!Array.isArray(raw)) return new Set();
  const out = new Set<string>();
  for (const p of raw.slice(0, MAX_SKIP)) if (typeof p === "string" && isRoutablePlatform(p)) out.add(p);
  return out;
}

/** Where the route says a line's copy landed: `platforms` for a fan-out, `sentTo` for one platform. */
export function deliveredPlatforms(d: unknown): string[] {
  const r = d as { platforms?: unknown; sentTo?: unknown } | null;
  if (Array.isArray(r?.platforms)) return r.platforms.filter((p): p is string => typeof p === "string" && isRoutablePlatform(p));
  return typeof r?.sentTo === "string" && isRoutablePlatform(r.sentTo) ? [r.sentTo] : [];
}

/** What stream-api's /chat/native answered, as far as the sender is concerned:
 *  the site line's id, or the poll vote the line was counted as instead. */
export function nativeAnswer(json: unknown): { id?: number; pollVote?: { optionN: number } } {
  const j = json as { id?: unknown; pollVote?: { optionN?: unknown } } | null;
  const id = Number(j?.id);
  const n = Number(j?.pollVote?.optionN);
  return {
    ...(j?.id != null && Number.isInteger(id) ? { id } : {}),
    ...(j?.pollVote && Number.isInteger(n) ? { pollVote: { optionN: n } } : {}),
  };
}

/** One platform's failure as a clause: "Kick refused it (followers-only)". */
function failureClause(f: DeliveryFailure): string {
  // "all" is the fan-out destination, not a platform with a name of its own.
  const label = f.platform === "all" ? "your linked platforms" : platformLabel(f.platform);
  switch (f.error) {
    case "refused": return `${label} refused it${f.reason ? ` (${f.reason})` : ""}`;
    case "not_live": return `${label} isn't live`;
    case "not_linked": return `your ${label} account isn't linked`;
    case NEEDS_RECONNECT: return `your ${label} link stopped working (reconnect it in Settings → Linked accounts)`;
    case "missing_scope": return `your ${label} link needs re-linking (Settings → Linked accounts)`;
    case "crosspost_locked": return `posting to ${label} is paused right now`;
    case "command_native_only": return `commands aren't sent to ${label}`;
    case UNAVAILABLE: return `couldn't reach ${label}`;
    default: return `couldn't reach ${label}${f.reason ? ` (${f.reason})` : ""}`;
  }
}

/** The sentence for a line that reached the site but not everywhere it was aimed:
 *  "Posted here — Kick refused it (followers-only)". `null` when nothing failed. */
export function describeDelivery(report: DeliveryReport): string | null {
  const failed = report.failed ?? [];
  if (failed.length === 0) return null;
  const clauses = failed.map(failureClause).join("; ");
  return report.posted ? `Posted here — ${clauses}.` : `Not sent — ${clauses}.`;
}

/** The composer's note for a line stream-api counted as a poll vote instead of showing it. */
export function pollVoteNotice(optionN: number): string {
  return `Counted as a vote for option ${optionN}`;
}

/** The sender's own line's marker label (aria/title): "not delivered to Kick". */
export function undeliveredLabel(platforms: readonly string[]): string {
  if (platforms.includes("all")) return "not delivered to other platforms";
  return `not delivered to ${platforms.map((p) => platformLabel(p)).join(", ")}`;
}
