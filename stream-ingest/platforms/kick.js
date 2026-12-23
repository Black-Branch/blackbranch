// Kick connector — chat, Kick-side moderation, monetization and the on/off-air hints over Kick's
// realtime socket.
// No browser, except as the fallback for the one-time channel-id lookup.
//
// Transport: Kick runs its own realtime service on Centrifugo (JSON protocol). Kick names the
// transport per connection, so that is the place to look when Kick chat stops arriving:
//   1. POST web.kick.com/api/v1/realtime/channels/{channelId}/chat/connection — the descriptor:
//      which provider to speak and the socket URL (its region depends on where the caller is).
//   2. POST web.kick.com/api/v1/realtime/auth/connection — a short-lived guest JWT for that client.
//   3. Open the socket, `connect` with the token, `subscribe` to the channels, answer pings, and
//      `refresh` the token before its ttl runs out.
// A transport change shows here first: Kick's former Pusher app key refuses new connections
// (close 4001, "not in this cluster") while sockets already open keep working, so such a break
// shows only at the next restart. A descriptor naming another provider is logged as an error.

import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { launchBrowser } from '../lib/browser.js';
import { processMessage } from '../lib/pipeline.js';
import { normalizeKickEvent } from '../lib/alerts.js';
import { postAlert, postPlatformDelete, postPlatformUnban } from '../lib/api.js';
import { instanceConfig } from '../lib/instanceConfig.js';
import { payloadShape, shapedId } from '../lib/logShape.js';
import { noteHint } from '../lib/liveHints.js';
import { createReaderGap } from '../lib/readerGap.js';

const REALTIME_API = 'https://web.kick.com/api/v1/realtime';
const KICK_ORIGIN = 'https://kick.com';
const KICK_EMOTE_RE = /\[emote:(\d+):([^\]]+)\]/g;
// Kick's own on-air / off-air events on `channel.{id}` (undocumented). Each is a push hint
// (lib/liveHints.js): it wakes the poller, whose API read is the answer, never the event itself.
const KICK_STREAM_HINTS = new Map([
  ['App\\Events\\StreamerIsLive', 'live'],
  ['App\\Events\\StopStreamBroadcast', 'stop'],
]);
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const KICK_CHAT_MODES_EVENT = 'App\\Events\\ChatroomUpdatedEvent';
const KICK_MODE_KEYS = [
  ['followers', 'followers_mode'], ['subscribers', 'subscribers_mode'], ['slow', 'slow_mode'],
  ['emotes', 'emotes_mode'], ['account_age', 'account_age'],
];

/**
 * The streamer's chat modes as ONE journal line, from Kick's `ChatroomUpdatedEvent` (sent when
 * a mode is switched on kick.com): `followers=on(1m) subscribers=off slow=off emotes=off
 * account_age=on(1440m)`. On/off and minutes only — the event carries no person. It dates the
 * moment followers-only went on, which a viewer's refused Kick copies are read against (ADR 0151;
 * on 11-06 the switch at 18:47 PT showed only as `keys=[…]`).
 * @param {unknown} dataStr the event's data (a JSON string or an object)
 * @returns {string}
 */
export function kickChatModesLine(dataStr) {
  let d = dataStr;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return payloadShape(dataStr); } }
  if (!d || typeof d !== 'object') return payloadShape(dataStr);
  const parts = KICK_MODE_KEYS.map(([label, key]) => {
    const m = d[key];
    if (!m || typeof m !== 'object' || typeof m.enabled !== 'boolean') return `${label}=?`;
    const raw = m.min_duration ?? m.message_interval;
    const n = Number(raw);
    const unit = key === 'slow_mode' ? 's' : 'm';
    return `${label}=${m.enabled ? 'on' : 'off'}${m.enabled && raw != null && Number.isFinite(n) ? `(${n}${unit})` : ''}`;
  });
  // A shape we do not read at all still says where its fields went.
  return parts.every((p) => p.endsWith('=?')) ? payloadShape(d) : parts.join(' ');
}

function idsFrom(data) {
  const chatroomId = data?.chatroom?.id;
  if (!chatroomId) throw new Error('no chatroom.id in response');
  // Both are needed: the channel id names the realtime descriptor and the `channel.{id}`
  // subscription (subs, gifts, Kicks); chat itself is on `chatrooms.{chatroomId}.v2`.
  if (data?.id == null) throw new Error('no channel id in response');
  return { chatroomId: String(chatroomId), channelId: String(data.id) };
}

// Current live viewer count (poll-cadence, called by lib/poller.js).
// PRIMARY: the official public API (api.kick.com) with a client-credentials app
// token — the unauthenticated v2 endpoint is Kasada-guarded and can 403 on
// every tick. The v2 fetch is kept as the fallback for environments without KICK_CLIENT_* creds
// or when the official API errors. A failure reuses the last-good count if it's
// fresh enough, else returns null (unknown — the snapshot column stays NULL and
// doesn't drag `total` down). Deliberately NEVER escalates to the Chromium
// fallback: too heavy for a 60s tick.
let lastGoodViewers = null; // { count, at }
let loggedViewerShape = false;
let loggedOfficialShape = false;
let unknownSaid = false; // the keyless "live status unknown" line, once per episode
const KICK_VIEWER_STALE_MS = 5 * 60 * 1000;
const kickKeysSet = () => Boolean(instanceConfig.get('kick.clientId') && instanceConfig.get('kick.clientSecret'));

// App access token for the official public API (client credentials — no user).
let appToken = null; // { token, expiresAt }
async function getKickAppToken() {
  const id = instanceConfig.get('kick.clientId');
  const secret = instanceConfig.get('kick.clientSecret');
  if (!id || !secret) return null;
  if (appToken && Date.now() < appToken.expiresAt - 60_000) return appToken.token;
  const res = await fetch('https://id.kick.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`token HTTP ${res.status}`);
  const j = await res.json();
  if (!j.access_token) throw new Error('token response missing access_token');
  appToken = { token: j.access_token, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
  return appToken.token;
}

// Official API: GET /public/v1/channels?slug= → data[0].stream.{is_live,viewer_count,start_time}.
// Returns {live, viewers, key}: `key` is the stream's start_time, Kick's own id for this broadcast
// ('' when not live). Throws on HTTP/token errors so the caller can fall back to v2.
async function viewersViaOfficial(slug, token) {
  const res = await fetch(`https://api.kick.com/public/v1/channels?slug=${encodeURIComponent(slug)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401) { appToken = null; throw new Error('HTTP 401 (app token rejected)'); }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ch = (await res.json())?.data?.[0];
  if (!ch) throw new Error('no channel in official response');
  const st = ch.stream;
  if (!st || st.is_live === false) return { live: false, viewers: null, key: '' }; // confirmed offline
  const key = typeof st.start_time === 'string' ? st.start_time : '';
  const n = Number(st.viewer_count ?? st.viewers);
  if (!Number.isFinite(n)) {
    if (!loggedOfficialShape) {
      loggedOfficialShape = true;
      console.log(`[kick] official stream shape (map viewer field): ${payloadShape(st)}`);
    }
    return { live: true, viewers: null, key }; // confirmed live, count unparseable
  }
  return { live: true, viewers: n, key };
}

// Legacy v2 scrape — works only when Kasada isn't challenging.
async function viewersViaV2(slug) {
  const res = await fetch(`https://kick.com/api/v2/channels/${slug}`, {
    headers: { Accept: 'application/json', 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ls = (await res.json())?.livestream;
  if (!ls || ls.is_live === false) return { live: false, viewers: null, key: '' }; // confirmed offline
  const n = Number(ls.viewer_count ?? ls.viewers);
  if (!Number.isFinite(n)) {
    if (!loggedViewerShape) {
      loggedViewerShape = true;
      console.log(`[kick] livestream shape (map viewer field): ${payloadShape(ls)}`);
    }
    return { live: true, viewers: null, key: '' }; // confirmed live, count unparseable
  }
  return { live: true, viewers: n, key: '' };
}

const answered = (r) => (r.live
  ? { state: 'live', viewers: r.viewers, key: r.key, evidence: 'kick-live' }
  : { state: 'offline', viewers: r.viewers, key: '', evidence: 'kick-not-live' });
const unknown = (viewers) => ({ state: 'unknown', viewers, key: '', evidence: 'kick-error' });

// Current live state + viewer count (poll-cadence, called by lib/poller.js).
// Returns { state: 'live'|'offline'|'unknown', viewers: number|null, key, evidence }. 'offline'
// is a genuine is_live:false answer from Kick; 'unknown' means every fetch path
// errored (a fresh last-good count may still ride along). The caller
// must NOT treat 'unknown' as 'offline' — that would make a network blip
// indistinguishable from Kick actually ending. `key` is the official API's start_time ('' from
// the v2 fallback or when not live); `evidence` is kick-live / kick-not-live / kick-error.
export async function fetchKickState(slug = instanceConfig.get('platform.kick.slug')) {
  let usedOfficial = false;
  try {
    const token = await getKickAppToken().catch((e) => {
      console.warn('[kick] app token:', e.message);
      return null;
    });
    usedOfficial = token != null;
    const r = usedOfficial ? await viewersViaOfficial(slug, token) : await viewersViaV2(slug);
    if (r.live && r.viewers != null) lastGoodViewers = { count: r.viewers, at: Date.now() };
    unknownSaid = false;
    return answered(r);
  } catch (e) {
    if (!usedOfficial && !kickKeysSet()) {
      // No app keys: only kick.com's bot-protected page is left to ask, and when it refuses, live
      // status is UNKNOWN — never offline. Said once per episode, with what fixes it, instead of a
      // bare "HTTP 403" every tick.
      if (!unknownSaid) {
        unknownSaid = true;
        console.warn(`[kick] live status unknown: kick.com refused the lookup (${e.message}) and no Kick app keys are set — add the Kick app client id + secret in the Admin Panel for live detection`);
      }
      return unknown(lastGoodViewers && Date.now() - lastGoodViewers.at < KICK_VIEWER_STALE_MS ? lastGoodViewers.count : null);
    }
    if (usedOfficial) {
      try {
        const r = await viewersViaV2(slug);
        if (r.live && r.viewers != null) lastGoodViewers = { count: r.viewers, at: Date.now() };
        return answered(r);
      } catch { /* fall through to last-good/unknown */ }
    }
    if (lastGoodViewers && Date.now() - lastGoodViewers.at < KICK_VIEWER_STALE_MS) {
      return unknown(lastGoodViewers.count);
    }
    console.warn('[kick] viewer fetch:', e.message);
    return unknown(null);
  }
}

// Plain fetch — works when Kick's API isn't actively challenging.
async function resolveViaApi(slug) {
  const res = await fetch(`https://kick.com/api/v2/channels/${slug}`, {
    headers: { Accept: 'application/json', 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return idsFrom(await res.json());
}

// Fallback: hit the same JSON endpoint inside a real Chromium context, which
// satisfies Kick's Kasada bot check far more often than a bare fetch. Reuses the
// Playwright dependency already needed for YouTube. One-shot at startup.
async function resolveViaBrowser(slug) {
  const browser = await launchBrowser({
    headless: true,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  try {
    const ctx = await browser.newContext({ userAgent: UA, locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(`https://kick.com/api/v2/channels/${slug}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const text = await page.evaluate(() => document.body.innerText);
    return idsFrom(JSON.parse(text));
  } finally {
    await browser.close().catch(() => {});
  }
}

// What to tell the operator when no lookup works. Kick's own public API (api.kick.com, the one the
// app keys open) has NO chatroom or channel id in its channel answer — only the slug and the
// broadcaster's user id (docs.kick.com, checked 2026-10-21) — so app keys cannot stand in for this
// lookup; the settings can.
// One line the Doctor shows whole: the host cuts a reader's reason at 160 characters, and the
// no-browser variant adds 24 (install/doctor.test.mjs holds both).
export const KICK_IDS_HELP = 'Kick refused the lookup. Open kick.com/api/v2/channels/YOUR-CHANNEL and set "Kick chatroom id" to chatroom.id, "Kick channel id" to id';

/**
 * The chatroom + channel id of a Kick channel. Tried in order: the settings (kick.chatroomId +
 * kick.channelId — env KICK_CHATROOM_ID / KICK_CHANNEL_ID through the same schema keys), kick.com's
 * v2 API, the same API in a browser. Home channel only for the settings: a relay for another
 * streamer resolves its own.
 * @returns {Promise<{ ids: { chatroomId: string, channelId: string } | null, error: string }>}
 */
export async function resolveIds(slug, {
  allowOverride = true, get = (k) => instanceConfig.get(k), viaApi = resolveViaApi, viaBrowser = resolveViaBrowser,
} = {}) {
  if (allowOverride) {
    const chatroomId = String(get('kick.chatroomId') ?? '').trim();
    const channelId = String(get('kick.channelId') ?? '').trim();
    // Chat needs both (the channel id names the realtime descriptor): one alone is not enough.
    if (chatroomId && channelId) return { ids: { chatroomId, channelId }, error: '' };
    if (chatroomId || channelId) console.warn('[kick] only one of "Kick chatroom id" / "Kick channel id" is set — chat needs both, so looking them up');
  }
  try {
    return { ids: await viaApi(slug), error: '' };
  } catch (e1) {
    console.warn(`[kick] api channel lookup failed (${e1.message}); retrying via browser`);
    try {
      return { ids: await viaBrowser(slug), error: '' };
    } catch (e2) {
      // A missing browser is its own reason (lib/browser.js); otherwise the bot check refused both.
      const missing = /^browser missing:/.test(e2.message);
      const error = missing ? `${KICK_IDS_HELP}; no browser to retry in` : KICK_IDS_HELP;
      console.warn(`[kick] browser channel lookup failed (${e2.message}) — ${allowOverride ? KICK_IDS_HELP : 'relay channel unavailable'}`);
      return { ids: null, error };
    }
  }
}

// Map a raw Kick monetization event → /alert. Home connection only. Field names vary and can't
// be tested synthetically, so every event logs its SHAPE — the event id and the payload's
// top-level keys (lib/logShape.js) — which is enough to see where a field moved and to find the
// event again on Kick's side. Never the values: the raw payload names the subscriber, the gifter
// and every giftee, and the journal keeps it for months. Exported for platforms/kickLogs.test.js.
export function handleKickMonetization(eventName, dataStr) {
  let d;
  try { d = JSON.parse(dataStr); } catch { d = {}; }
  console.log(`[kick] monetization ${eventName} ${payloadShape(dataStr)}`);
  let evt = null;
  if (eventName.endsWith('SubscriptionEvent')) {
    evt = { kind: 'sub', username: d.username || d.user?.username, months: d.months ?? d.duration, id: d.id };
  } else if (eventName.endsWith('GiftedSubscriptionsEvent')) {
    const giftees = d.gifted_usernames || d.giftees || d.usernames || [];
    evt = { kind: 'giftsub',
      gifter: d.gifter_username || d.gifter?.username || d.username,
      count: Array.isArray(giftees) && giftees.length ? giftees.length : (Number(d.gifted_quantity) || 1),
      recipient: Array.isArray(giftees) && giftees.length === 1 ? giftees[0] : '',
      id: d.id };
  } else if (eventName.includes('Kicks')) {
    evt = { kind: 'kicks', username: d.sender?.username || d.username, kicks: d.amount ?? d.gift?.amount ?? d.kicks, id: d.id };
  }
  const alert = evt && normalizeKickEvent(evt);
  if (alert) {
    console.log(`[kick] alert ${alert.eventType} event=${alert.eventId ?? '?'}`);
    postAlert(alert).catch((e) => console.error(`[kick] postAlert FAILED type=${alert.eventType} id=${evt.id ?? '?'} ${evt.kind === 'kicks' ? `kicks=${evt.kicks}` : evt.kind === 'giftsub' ? `count=${evt.count}` : ''}: ${e.message}`));
  }
}

// Kick-side moderation → site mirror. These ride the chatrooms.{id}.v2 channel
// (same as chat). Parsed defensively — payload shapes come from observed
// frames and Kick can drift them; an unparsable frame is logged, never thrown.
const KICK_MODERATION_EVENTS = new Set([
  'App\\Events\\MessageDeletedEvent',
  'App\\Events\\UserBannedEvent',
  'App\\Events\\UserUnbannedEvent',
]);

// Pure parser (exported for tests): Kick moderation event → the site mirror's payload (kind 'unban'
// goes to postPlatformUnban, everything else to postPlatformDelete), or null for shapes we don't mirror.
export function parseKickModeration(eventName, dataStr) {
  let d;
  try { d = JSON.parse(dataStr); } catch { return null; }
  if (eventName === 'App\\Events\\MessageDeletedEvent') {
    // Observed shape: { id: <event id>, message: { id: <deleted msg uuid> } }.
    const msgId = d?.message?.id ?? d?.messageId ?? null;
    return msgId ? { platform: 'kick', platformMsgId: String(msgId) } : null;
  }
  if (eventName === 'App\\Events\\UserBannedEvent' || eventName === 'App\\Events\\UserUnbannedEvent') {
    // Observed shape: { id, user: {id, username, slug}, banned_by: {id, username, slug}, permanent,
    // created_at } for a ban; a timeout adds an end (expires_at, or duration in minutes) with
    // permanent false. The unban event names unbanned_by. What Kick says that the others do not: WHO
    // did it. What it may leave out: the length of a timeout (then it is a timeout of unknown length).
    const userId = d?.user?.id != null ? String(d.user.id) : undefined;
    const username = d?.user?.username || d?.user?.slug || undefined;
    if (!userId && !username) return null;
    const out = { platform: 'kick', platformUserId: userId, username };
    const unban = eventName === 'App\\Events\\UserUnbannedEvent';
    const by = unban ? d?.unbanned_by : d?.banned_by;
    if (unban) out.kind = 'unban';
    else {
      const start = kickTime(d?.created_at);
      const end = kickTime(d?.expires_at);
      const mins = Number(d?.duration);
      const timed = d?.permanent === false || end != null || (Number.isFinite(mins) && mins > 0);
      out.kind = timed ? 'timeout' : 'ban';
      if (timed) {
        const secs = end != null ? Math.round((end - (start ?? Date.now())) / 1000) : Number.isFinite(mins) && mins > 0 ? Math.round(mins * 60) : NaN;
        if (Number.isFinite(secs) && secs > 0) out.durationSeconds = secs;
      }
    }
    if (by?.id != null) out.byPlatformUserId = String(by.id);
    const byName = by?.username || by?.slug;
    if (byName) out.byName = String(byName).slice(0, 64);
    const at = kickTime(d?.created_at);
    if (!unban && at != null) out.at = new Date(at).toISOString();
    return out;
  }
  return null;
}

/** A Kick time (epoch seconds or milliseconds, or a date string) as epoch ms, or null. */
function kickTime(v) {
  let ms = NaN;
  if (typeof v === 'number' && Number.isFinite(v)) ms = v < 1e12 ? v * 1000 : v;
  else if (typeof v === 'string' && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(v)) ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

// Kick's own time on a moderation event, as ISO, or 'none'. Kick documents no field for it, so
// the two usual names are read (epoch seconds or milliseconds, or a date string); the receipt
// line's `keys=[…]` shows which fields the first real event carries, so a miss is visible.
function kickEventTime(dataStr) {
  let d;
  try { d = JSON.parse(dataStr); } catch { return 'none'; }
  const ms = kickTime(d?.created_at ?? d?.timestamp);
  return ms != null ? new Date(ms).toISOString() : 'none';
}

// One Kick moderation event (home connection only): ONE journal line the moment it arrives, then
// the site mirror. The line is what the #185 lag read times a site ban against
// (site.platform_mod_actions.created_at, whose target_platform_id is the `user=` here): a site
// ban's own echo flags nothing at stream-api — the site already removed those rows — so
// stream-api's `[platform-delete]` line never shows it, and before this line the journal held no
// record that Kick sent the event at all. Ids only: the deleted message's uuid or the banned
// user's numeric id, the event id and the payload's keys. Never the text, never a name: the
// banned user's username rides in the mirror's request (stream-api's fallback match), not in the
// journal. Exported for platforms/kickLogs.test.js. Resolves true when the mirror took it.
export function handleKickModeration(eventName, dataStr, receivedAt = new Date()) {
  const payload = parseKickModeration(eventName, dataStr);
  if (!payload) {
    console.log(`[kick] moderation event ${eventName} unparsed (shape drift?): ${payloadShape(dataStr)}`);
    return Promise.resolve(false);
  }
  const target = payload.platformMsgId ? `msg=${shapedId(payload.platformMsgId)}` : `user=${shapedId(payload.platformUserId)}`;
  const kind = eventName.slice(eventName.lastIndexOf('\\') + 1);
  console.log(`[kick] moderation ${kind} ${target} kickAt=${kickEventTime(dataStr)} receivedAt=${receivedAt.toISOString()} ${payloadShape(dataStr)}`);
  // An unban to its own route (task 112): never the ban route, whatever stream-api version answers.
  return (payload.kind === 'unban' ? postPlatformUnban(payload) : postPlatformDelete(payload)).then(() => true, (e) => {
    console.warn(`[kick] moderation mirror failed event=${eventName} id=${shapedId(payload.platformMsgId ?? payload.platformUserId)} keys=[${Object.keys(payload).join(',')}]: ${e.message}`);
    return false;
  });
}

const KICK_MONETIZATION_EVENTS = new Set([
  'App\\Events\\SubscriptionEvent',
  'App\\Events\\GiftedSubscriptionsEvent',
  'App\\Events\\LuckyUsersWhoGotGiftSubEvent',
  'App\\Events\\KicksGifted',
]);

// Replace [emote:id:name] markup with the bare name; collect {name:url}.
function extractEmotes(content) {
  const emotes = {};
  const text = String(content || '').replace(KICK_EMOTE_RE, (_m, id, name) => {
    emotes[name] = `https://files.kick.com/emotes/${id}/fullsize`;
    return name;
  });
  return { text, emotes };
}

// The streamer on their OWN channel carries no `moderator` badge, so without this every line they
// typed on Kick arrived as an ordinary viewer's: the platform automod checked it and the bot refused
// their remember_lore. The owner is the sender whose slug is the channel being read — a slug is
// platform-assigned and unique (a username stands in when a frame has none: Kick keeps those unique
// too), never a display name — or anyone Kick badges `broadcaster`.
function isChannelOwner(sender, types, channelSlug) {
  if (types.has('broadcaster')) return true;
  const own = String(channelSlug || '').trim().toLowerCase();
  const who = String(sender?.slug || sender?.username || '').trim().toLowerCase();
  return Boolean(own) && who === own;
}

function flagsFromBadges(identity, sender, channelSlug) {
  const badges = identity?.badges || [];
  const types = new Set(badges.map((b) => (b?.type || '').toLowerCase()));
  const info = identity?.badge_info || {};
  return {
    isMod: types.has('moderator') || Boolean(info.moderator || info.mod),
    isBroadcaster: isChannelOwner(sender, types, channelSlug),
    isVip: types.has('vip') || Boolean(info.vip),
    // `og` is not a sub: it is a status the channel gives by hand (Kick's /og, beside /vip).
    isMember: types.has('subscriber') || types.has('founder'),
    tier: types.has('founder') ? 'founder' : types.has('subscriber') ? 'subscriber' : '',
  };
}

// One chat event to the sink. Answers Kick's message id ('' when the frame has none or is not JSON).
function handleChatEvent(dataStr, sink, channelSlug) {
  let payload;
  try {
    payload = typeof dataStr === 'string' ? JSON.parse(dataStr) : dataStr;
  } catch {
    return '';
  }
  if (!payload || typeof payload !== 'object') return '';
  const sender = payload.sender || {};
  const { text, emotes } = extractEmotes(payload.content);
  const flags = flagsFromBadges(sender.identity, sender, channelSlug);
  // Kick delivers reply context inline when a message is a reply.
  // (Shape per Kick's ChatMessageEvent — verify against a live reply frame.)
  const meta = payload.metadata || {};
  const replyToUsername = meta.original_sender?.username || undefined;
  const replyToText = meta.original_message?.content
    ? extractEmotes(meta.original_message.content).text
    : undefined;
  sink({
    platform: 'kick',
    userId: sender.id != null ? String(sender.id) : '',
    username: sender.username || sender.slug || 'Kick viewer',
    message: text,
    ...flags,
    emotes,
    replyToUsername,
    replyToText,
    platformMsgId: payload.id != null ? String(payload.id) : undefined,
    usernameColor: sender.identity?.color || undefined,
  });
  return payload.id != null ? String(payload.id) : '';
}

// ── After a gap: what was said while the socket was gone ────────────────────────────────────
// Kick's socket keeps no history (the subscribe answer is empty, `recover` is not honoured, the
// `history` command answers error 108). Its web page's history route answers a guest: newest first,
// 25 a page, `?cursor=` the next older 25 with no overlap. Each message has the socket's chat-event
// shape (id, content, type, metadata, sender, created_at at second resolution). Paid events ride
// `channel.<id>`, not chat, so none can arrive this way: a sub, a gift or Kicks sent during a gap is
// not read back.
const HISTORY_API = 'https://web.kick.com/api/v1/chat';
const HISTORY_MAX_PAGES = 20;
const CHAT_TYPES = new Set(['message', 'reply']);

async function fetchHistoryPage(channelId, cursor) {
  const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const headers = { Accept: 'application/json', 'User-Agent': UA, Origin: KICK_ORIGIN, Referer: `${KICK_ORIGIN}/` };
  const res = await fetch(`${HISTORY_API}/${encodeURIComponent(channelId)}/history${q}`, { headers, signal: AbortSignal.timeout(10_000) });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`history ${res.status} ${refusalText(res, text)}`);
  return JSON.parse(text);
}

/**
 * Read back what was said on Kick from `from` (ms) to `to` (ms) and store it as caught-up: through the
 * normal pipeline with its own time and `caughtUp`, so nothing reacts to it (lib/pipeline.js,
 * stream-api chat.js). Pages back until a page reaches `from`, at most 20 pages. A message the socket
 * already delivered (`seen`) is dropped here; stream-api drops one already stored. Exported for
 * platforms/kickGap.test.js. Resolves to { stored, pages, reached }.
 */
export async function fillKickGap({ channelId, from, to, seen, sink, channelSlug, fetchPage = fetchHistoryPage, maxPages = HISTORY_MAX_PAGES }) {
  const fromSec = Math.floor(from / 1000) * 1000;
  const toSec = Math.floor(to / 1000) * 1000 + 1000; // the second the socket came back is still read
  const found = [];
  let cursor = null;
  let pages = 0;
  let reached = false;
  while (pages < maxPages) {
    const page = await fetchPage(channelId, cursor);
    pages += 1;
    const msgs = Array.isArray(page?.data?.messages) ? page.data.messages : [];
    for (const m of msgs) {
      const t = Date.parse(m?.created_at);
      if (!Number.isFinite(t)) continue;
      if (t < fromSec) { reached = true; continue; }
      if (t < toSec) found.push({ m, t });
    }
    cursor = typeof page?.data?.cursor === 'string' && page.data.cursor ? page.data.cursor : null;
    if (!msgs.length || !cursor) reached = true; // nothing older exists
    if (reached) break;
  }
  found.sort((a, b) => a.t - b.t);
  let stored = 0;
  for (const { m, t } of found) {
    const id = m.id != null ? String(m.id) : '';
    if (!id || seen.has(id)) continue;
    if (typeof m.type === 'string' && !CHAT_TYPES.has(m.type)) continue;
    seen.add(id);
    handleChatEvent(m, (msg) => sink({ ...msg, caughtUp: true, at: new Date(t).toISOString() }), channelSlug);
    stored += 1;
  }
  return { stored, pages, reached };
}

// ── Realtime transport ──────────────────────────────────────────────────────────────────────

function realtimeHeaders() {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': UA,
    Origin: KICK_ORIGIN,
    Referer: `${KICK_ORIGIN}/`,
  };
}

// A refused answer's body for the journal, at most 200 characters. Kick's web.kick.com refuses with
// a Cloudflare HTML page whose first 200 characters are comments that name nothing, so an HTML body
// is reported by its <title>, Cloudflare's `cf-mitigated` header and its error code — never markup.
function refusalText(res, text) {
  const html = /html/i.test(res.headers.get('content-type') || '') || /^\s*</.test(text);
  if (!html) return text.slice(0, 200);
  const title = text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1].trim();
  const code = text.match(/cf-error-code[^>]*>\s*(\d+)/i)?.[1] || text.match(/error code:?\s*(\d{4})/i)?.[1];
  const mitigated = res.headers.get('cf-mitigated');
  const parts = [title ? `"${title}"` : 'an HTML page', mitigated && `cf-mitigated: ${mitigated}`, code && `error ${code}`].filter(Boolean);
  return parts.join(', ').replace(/[<>]/g, '').slice(0, 200);
}

// `what` leads the message so a journal line says which step failed: "descriptor 403 …", "token …".
async function postRealtime(what, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: realtimeHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Error(`${what} request failed: ${e.cause?.message || e.message}`, { cause: e });
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`${what} ${res.status} ${refusalText(res, text)}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} ${res.status} answered non-JSON: ${text.slice(0, 200)}`);
  }
}

// Step 1. Both providers are offered because that is what Kick's own page offers: the answer is
// then the one the site gets, and a switch of provider shows up here instead of as a dead socket.
async function fetchSocketUrl(channelId, clientId) {
  const j = await postRealtime('descriptor', `${REALTIME_API}/channels/${encodeURIComponent(channelId)}/chat/connection`, {
    client: { id: clientId, type: 'web' },
    capabilities: { accepted_providers: [{ provider: 'pusher' }, { provider: 'centrifugo' }] },
  });
  const conns = Array.isArray(j?.data?.connections) ? j.data.connections : [];
  const ours = conns.find((c) => c?.provider === 'centrifugo' && typeof c?.credentials?.url === 'string');
  if (ours) return ours.credentials.url;
  const offered = conns.map((c) => c?.provider ?? '?').join(', ') || 'nothing';
  const e = new Error(`descriptor offers ${offered}, and this reader speaks only centrifugo — Kick has changed its chat transport; see the header of platforms/kick.js (${JSON.stringify(j).slice(0, 200)})`);
  e.unsupported = true;
  throw e;
}

// Step 2: a guest token (HS256 JWT, sub `guest:<clientId>`). Fetched again for every refresh.
async function fetchToken(clientId) {
  const j = await postRealtime('token', `${REALTIME_API}/auth/connection`, { client_id: clientId });
  const token = j?.data?.token;
  if (typeof token !== 'string' || !token) throw new Error(`token: no data.token in ${JSON.stringify(j).slice(0, 200)}`);
  return token;
}

// Before the server's connect reply states its ping interval: two of Centrifugo's default 25 s
// pings plus slack. After it, the same rule applied to the interval the server states.
const DEFAULT_STALE_MS = 65_000;
const staleFromPing = (pingSec) => (pingSec * 2 + 15) * 1000;
// The first refresh try is at half the token's life: the open socket keeps delivering until expiry,
// so a refused try (Kick's token call is refused in stretches since 2026-12-01, the longest 1443 s
// of a 2700 s token) has the whole second half to be retried in. Retries: 30 s, then every 60 s —
// soon enough to catch a short stretch, slow enough not to press on a refusing server.
const refreshDelayMs = (ttlSec) => ttlSec * 500;
const DEFAULT_REFRESH_RETRY_MS = 30_000;

/**
 * @param {object} [opts]
 * @param {string} [opts.slug] channel slug (default: home channel from env)
 * @param {(msg:object)=>void} [opts.onMessage] relay sink. When set, messages
 *   go here instead of the home pipeline and the env chatroom override is ignored.
 */
export async function startKick(opts = {}) {
  const slug = opts.slug || instanceConfig.get('platform.kick.slug');
  if (!slug) throw new Error('platform.kick.slug is not set (KICK_CHANNEL_SLUG)');
  const onMessage = opts.onMessage || null;
  const sink = onMessage || ((m) => processMessage(m));
  const tag = onMessage ? 'kick:relay' : 'kick';
  // Resolution is retried, never surrendered: a single attempt would let ONE
  // transient Kick API blip during boot disable Kick chat for the lifetime of the
  // process. Resolution runs in the background with capped backoff so a slow or
  // briefly unavailable Kick API self-heals. startKick still returns immediately, so a
  // failing Kick never delays the boot of the other connectors.
  let chatroomId = null;
  let channelId = null;
  // Monetization (subs/gifts/Kicks) is HOME-only and lives on the channel.{id}
  // subscription; relays skip it (chat still works).
  let wantMonetization = false;

  let ws = null;
  let stopped = false;
  let backoff = 1000;
  let reconnectTimer = null;
  let refreshTimer = null;
  let watchdog = null;
  let resolveTimer = null;
  let resolveWake = null; // resolver of the current retry sleep — called by stop()
  // For /health (lib/platformStarter.js): `starting` until chat is subscribed, `failed` while the
  // chatroom cannot be found (with the reason), `running` once subscribed.
  let lookupError = '';
  let subscribed = false;
  // Home connection only: each stretch without the chat subscription is a recorded fact
  // (lib/readerGap.js), and one that touched a live stream is read back from Kick's history.
  const gap = onMessage ? null : createReaderGap('kick');
  const seenIds = new Set(); // the socket's recent message ids, so a read-back never repeats one
  let filling = Promise.resolve();
  const fillAfter = (stretch) => {
    filling = filling.then(() => fillKickGap({ channelId, from: stretch.from, to: stretch.to, seen: seenIds, sink, channelSlug: slug }))
      .then((r) => console.log(`[${tag}] gap ${Math.round((stretch.to - stretch.from) / 1000)}s read back: ${r.stored} line${r.stored === 1 ? '' : 's'} from ${r.pages} page${r.pages === 1 ? '' : 's'}${r.reached ? '' : ' (stopped at the page cap before the gap\'s start)'}`),
        (e) => console.warn(`[${tag}] gap read-back failed: ${e.message}`));
  };
  const STALE_OVERRIDE_MS = Number(process.env.KICK_STALE_MS) || 0;
  const REFRESH_RETRY_MS = Number(process.env.KICK_REFRESH_RETRY_MS) || DEFAULT_REFRESH_RETRY_MS;

  const clearSocketTimers = () => {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    clearInterval(watchdog);
    watchdog = null;
  };

  // The ONLY place a reconnect is scheduled, and it holds at most one pending: a failed setup
  // step and a socket close can both ask, and one start must never end up with two sockets.
  // The descriptor and token calls ride the same capped ladder as the socket, so a Kick API
  // outage is retried forever and never surrendered.
  const scheduleReconnect = (why, level = 'warn') => {
    if (stopped || reconnectTimer) return;
    console[level](`[${tag}] ${why}; reconnecting in ${backoff}ms`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch((e) => scheduleReconnect(`connect threw: ${e.message}`));
    }, backoff);
    backoff = Math.min(backoff * 2, 30_000);
  };

  // One raw Kick event — `{event, data, channel}`, `data` a JSON string. Kick's events kept this
  // shape across the change of transport, so the handlers above are transport-independent.
  const dispatch = ({ event, data, channel }) => {
    if (event === 'App\\Events\\ChatMessageEvent') {
      const id = handleChatEvent(data, sink, slug);
      if (id && gap) {
        seenIds.add(id);
        if (seenIds.size > 2000) seenIds.delete(seenIds.values().next().value);
      }
    } else if (!onMessage && KICK_MODERATION_EVENTS.has(event)) {
      // Home connection only: log it, then mirror Kick-side deletes/bans into site chat.
      handleKickModeration(event, data);
    } else if (!onMessage && event === KICK_CHAT_MODES_EVENT) {
      // Home connection only: the streamer switched a chat mode on kick.com.
      console.log(`[kick] chat modes ${kickChatModesLine(data)}`);
    } else if (!onMessage && KICK_STREAM_HINTS.has(event)) {
      // Home connection only: a relay's channel going live or off is not ours.
      console.log(`[kick] ${event.slice(event.lastIndexOf('\\') + 1)} — checking now`);
      noteHint('kick', KICK_STREAM_HINTS.get(event));
    } else if (wantMonetization && KICK_MONETIZATION_EVENTS.has(event)) {
      handleKickMonetization(event, data);
    } else if (wantMonetization && event) {
      // Discovery net: any other non-chat event (so a real sub/gift/Kicks whose
      // exact event name we don't yet bind still surfaces in journalctl).
      console.log(`[${tag}] unbound event ${event} on ${channel || '?'}: ${payloadShape(data)}`);
    }
  };

  const openSocket = (url, clientId, token) => {
    // handshakeTimeout: a socket that never completes the handshake (SYN blackhole, TLS stall)
    // emits neither 'open' nor 'close'; with the timeout ws emits error+close and the ladder runs.
    const sock = new WebSocket(url, { handshakeTimeout: 15_000, headers: { Origin: KICK_ORIGIN, 'User-Agent': UA } });
    ws = sock;
    const host = (() => { try { return new URL(url).host; } catch { return url; } })();
    let nextId = 1;
    const pending = new Map(); // command id → what it was, so a reply (or an error) can name it
    const send = (cmd, what) => {
      const id = nextId++;
      pending.set(id, what);
      sock.send(JSON.stringify({ ...cmd, id }));
    };

    // Liveness: a half-open socket stays readyState===OPEN while receiving nothing. The server
    // pings every `ping` seconds, so silence well past two pings means the socket is dead even
    // though nothing has said so; terminate() makes 'close' run, which reconnects.
    let lastFrameAt = Date.now();
    let staleMs = STALE_OVERRIDE_MS || DEFAULT_STALE_MS;
    watchdog = setInterval(() => {
      if (Date.now() - lastFrameAt <= staleMs) return;
      console.warn(`[${tag}] no frames for ${Math.round((Date.now() - lastFrameAt) / 1000)}s — socket is half-open, forcing reconnect`);
      try { sock.terminate(); } catch { /* already gone */ }
    }, Math.min(5_000, Math.max(250, staleMs / 2)));

    // One timer (refreshTimer, cleared by clearSocketTimers): the first try at half the ttl, then a
    // refused try retried while this socket is the current one, open and short of its expiry.
    const scheduleRefresh = (ttlSec) => {
      const expiresAt = Date.now() + ttlSec * 1000;
      const current = () => !stopped && ws === sock && sock.readyState === WebSocket.OPEN;
      const attempt = async (tries) => {
        refreshTimer = null;
        try {
          const fresh = await fetchToken(clientId);
          if (!current()) return;
          send({ refresh: { token: fresh } }, 'refresh');
        } catch (e) {
          if (!current()) return;
          const wait = tries === 0 ? REFRESH_RETRY_MS : REFRESH_RETRY_MS * 2;
          const left = expiresAt - Date.now();
          if (wait < left) {
            console.warn(`[${tag}] ${e.message} — token refresh refused; retrying in ${Math.round(wait / 1000)}s, socket still open, token expires in ${Math.round(left / 1000)}s`);
            refreshTimer = setTimeout(() => attempt(tries + 1), wait);
            return;
          }
          // Not fatal: at expiry the server closes the socket and the ladder reconnects with a new token.
          console.warn(`[${tag}] ${e.message} — token refresh failed; the socket will be closed at expiry and reconnect`);
        }
      };
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => attempt(0), refreshDelayMs(ttlSec));
    };

    const onConnected = (c) => {
      backoff = 1000;
      if (!STALE_OVERRIDE_MS && Number(c.ping) > 0) staleMs = staleFromPing(Number(c.ping));
      console.log(`[${tag}] connected to ${host} (centrifugo ${c.version || '?'}, ping ${c.ping ?? '?'}s, token ttl ${c.ttl ?? 'none'}s)`);
      // `flag: 1` as Kick's own page sends it.
      send({ subscribe: { channel: `chatrooms.${chatroomId}.v2`, flag: 1 } }, `chatrooms.${chatroomId}.v2`);
      if (wantMonetization) send({ subscribe: { channel: `channel.${channelId}`, flag: 1 } }, `channel.${channelId}`);
      if (c.expires && Number(c.ttl) > 0) scheduleRefresh(Number(c.ttl));
    };

    const handleFrame = (frame) => {
      if (!frame || typeof frame !== 'object') return;
      // A bare {} is the server's ping; the connect reply says `pong: true`, so it must be answered.
      if (Object.keys(frame).length === 0) {
        sock.send('{}');
        return;
      }
      if (frame.error) {
        const what = pending.get(frame.id) || 'unknown command';
        pending.delete(frame.id);
        console.error(`[${tag}] error reply to ${what} (id ${frame.id ?? '?'}): code ${frame.error.code} ${frame.error.message || ''}`.trimEnd());
        // A refused connect leaves a socket that will never carry chat; drop it and start over.
        if (what === 'connect') { try { sock.terminate(); } catch { /* already gone */ } }
        return;
      }
      const disconnect = frame.disconnect || frame.push?.disconnect;
      if (disconnect) {
        console.warn(`[${tag}] server disconnect: code ${disconnect.code} ${disconnect.reason || ''}`.trimEnd());
        return;
      }
      if (frame.id != null) {
        const what = pending.get(frame.id);
        pending.delete(frame.id);
        if (frame.connect) onConnected(frame.connect);
        else if (frame.subscribe) {
          if (what?.startsWith('chatrooms.')) {
            subscribed = true;
            const stretch = gap?.up();
            if (stretch) fillAfter(stretch);
          }
          console.log(`[${tag}] subscribed ${what}${what?.startsWith('channel.') ? ' for monetization' : ''}`);
        }
        else if (frame.refresh) {
          console.log(`[${tag}] token refreshed (ttl ${frame.refresh.ttl ?? 'none'}s)`);
          if (frame.refresh.expires && Number(frame.refresh.ttl) > 0) scheduleRefresh(Number(frame.refresh.ttl));
        }
        return;
      }
      const push = frame.push;
      if (!push) return;
      const pub = push.pub?.data;
      if (pub?.event) {
        // `data` has always been a JSON string; re-encode an object so the handlers see one shape.
        dispatch({ event: pub.event, data: typeof pub.data === 'string' ? pub.data : JSON.stringify(pub.data ?? {}), channel: push.channel });
      } else if (push.unsubscribe) {
        console.warn(`[${tag}] server unsubscribed ${push.channel}: code ${push.unsubscribe.code} ${push.unsubscribe.reason || ''}`.trimEnd());
      }
    };

    sock.on('open', () => {
      lastFrameAt = Date.now();
      send({ connect: { token, name: 'js' } }, 'connect');
    });

    // One websocket message may carry several commands, one JSON document per line.
    sock.on('message', (buf) => {
      lastFrameAt = Date.now();
      for (const line of String(buf).split('\n')) {
        if (!line.trim()) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          console.warn(`[${tag}] unparsable frame: ${line.slice(0, 200)}`);
          continue;
        }
        handleFrame(frame);
      }
    });

    sock.on('close', (code, reason) => {
      subscribed = false;
      clearSocketTimers();
      if (ws === sock) ws = null;
      if (stopped) return;
      const why = reason?.length ? ` ${String(reason).slice(0, 200)}` : '';
      gap?.down(`close ${code}`);
      scheduleReconnect(`disconnected (close ${code}${why})`);
    });

    sock.on('error', (e) => console.warn(`[${tag}] ws error: ${e.message}`));
  };

  // One attempt: descriptor → token → socket. A fresh client id each time, as a fresh page load has.
  const connect = async () => {
    if (stopped) return;
    const clientId = randomUUID();
    let url;
    let token;
    try {
      url = await fetchSocketUrl(channelId, clientId);
      token = await fetchToken(clientId);
    } catch (e) {
      gap?.down(String(e.message).split(' ').slice(0, 2).join(' ')); // "descriptor 403", "token request" — the step and its code
      scheduleReconnect(e.message, e.unsupported ? 'error' : 'warn');
      return;
    }
    if (stopped) return;
    openSocket(url, clientId, token);
  };

  // Resolve (retrying forever, capped at 60s) then connect. Runs detached so a
  // failing Kick API never blocks startup of the other platform connectors.
  const resolveThenConnect = async () => {
    for (let attempt = 1; !stopped; attempt++) {
      const r = await resolveIds(slug, { allowOverride: !onMessage }).catch((e) => {
        console.warn(`[${tag}] resolveIds threw: ${e.message}`);
        return { ids: null, error: `chatroom lookup failed: ${e.message}` };
      });
      if (stopped) return;
      const ids = r.ids;
      lookupError = ids ? '' : r.error;
      if (ids?.chatroomId && ids?.channelId) {
        chatroomId = ids.chatroomId;
        channelId = ids.channelId;
        wantMonetization = !onMessage;
        console.log(`[${tag}] chatroom ${chatroomId}, channel ${channelId} (${slug})`);
        await connect().catch((e) => scheduleReconnect(`connect threw: ${e.message}`));
        return;
      }
      const wait = Math.min(60_000, 5_000 * attempt);
      console.warn(`[${tag}] no chatroom/channel id for ${slug} — retrying in ${Math.round(wait / 1000)}s (attempt ${attempt})`);
      await new Promise((r) => { resolveTimer = setTimeout(r, wait); resolveWake = r; });
      resolveWake = null;
    }
  };
  resolveThenConnect();

  let lastHealth = null; // { state, since }
  return {
    health: () => {
      const state = lookupError ? 'failed' : subscribed ? 'running' : 'starting';
      if (lastHealth?.state !== state) lastHealth = { state, since: Date.now() };
      return { state, error: lookupError, since: lastHealth.since };
    },
    stop: () => {
      stopped = true;
      // Resolve (not just clear) the retry sleep: clearing alone would leave the
      // await pending forever, leaking resolveThenConnect's async frame on
      // every start/stop cycle. The loop then exits on `stopped`.
      if (resolveTimer) clearTimeout(resolveTimer);
      if (resolveWake) resolveWake();
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      clearSocketTimers();
      gap?.stop();
      if (ws) ws.close();
    },
  };
}
