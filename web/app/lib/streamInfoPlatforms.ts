// The Stream info card's platform calls (ROADMAP 28): read what each connected platform has now,
// look a category name up, and write a plan (streamInfo.ts) — each over injected dependencies, so
// the tests run them against a scripted transport. The wiring with the real tokens and config is
// streamInfoServer.ts.
//
// Whose token: the STREAMER's own linked accounts (site.accounts under streamer.matrixId — the
// same accounts the moderation fan-out falls back to). Reads that any app may make (a Kick channel,
// category look-ups) use the site's app tokens. A platform's refusal reaches the card in its own
// words through the chat's refusal rule (sendDelivery.ts); one platform failing never stops another.
//
// `.ts` extensions on imports: exercised under `node --test`.
import {
  linkGate, type InfoLinks, type LinkFact, type InfoPlatform, type InfoRead, type PlatformPlan, type SpRecord, type StreamInfoForm,
  type CategoryHit, type YtBroadcast, type YtNewKey, YT_UPCOMING_GRACE_MS, YT_UNITS, YT_CAPTIONS_SCOPE,
} from "./streamInfo.ts";
import { applyChapters } from "./recordingChapters.ts";
import { httpUnavailable, refusalWords, thrownFailure, youtubeErrorOutcome } from "./sendDelivery.ts";
import { readBodyCapped } from "./boundedBody.ts";

export type InfoTransport = (url: string, init?: RequestInit) => Promise<Response>;
/** The streamer's own AT Protocol repo: the newest place.stream.livestream record, and a write of
 *  it that fails if the record changed since it was read (`swapCid`). */
export type AtRepo = {
  latest(): Promise<SpRecord | null>;
  put(rkey: string, record: Record<string, unknown>, swapCid: string): Promise<void>;
};
export type InfoDeps = {
  fetch: InfoTransport;
  /** The clock "the next scheduled stream" is judged by. */
  now(): number;
  /** The streamer's access token for this platform's linked account `accountId` (refreshed), or null. */
  userToken(platform: "twitch" | "kick" | "youtube", accountId: string): Promise<string | null>;
  appToken(platform: "twitch" | "kick"): Promise<string | null>;
  twitchClientId: string;
  /** The streamer's restored Streamplace session for that DID, or null. */
  repo(did: string): Promise<AtRepo | null>;
  noteYoutubeQuota(): void;
};
/** The install's channels; null = that platform is not set up here (the card does not show it).
 *  `twitchId` "" = set up, but its id could not be found. */
export type InfoChannels = { twitchId: string | null; kickSlug: string | null; youtubeChannelId: string | null; streamplaceDid: string | null };
export type SendOutcome = "sent" | "partly" | "refused" | "failed" | "reconnect";
export type SendResult = { key: InfoPlatform; label: string; outcome: SendOutcome; words: string };

const LABEL: Record<InfoPlatform, string> = { twitch: "Twitch", youtube: "YouTube", kick: "Kick", streamplace: "Streamplace" };
const TIMEOUT_MS = 8_000;
const UPLOAD_TIMEOUT_MS = 20_000;
const YT = "https://www.googleapis.com/youtube/v3";
/** A platform's answer past this is not read (50 YouTube broadcasts with full descriptions fit). */
const REPLY_MAX_BYTES = 2 * 1024 * 1024;
const UNREAD_WORDS = "YouTube's answer could not be read — Refresh to try again.";
const SPENT_WORDS = "YouTube's daily allowance is used up — nothing more goes to YouTube until midnight Pacific time.";

const unreadable = (key: InfoPlatform, why: string): InfoRead => ({ key, label: LABEL[key], status: "unreadable", why });
const reconnect = (key: InfoPlatform, why: string): InfoRead => ({ key, label: LABEL[key], status: "reconnect", why });
const signInRefused = (key: InfoPlatform) => `Needs reconnecting: ${LABEL[key]} refused the saved sign-in.`;
const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

async function getJson(d: InfoDeps, url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown; text: string }> {
  const r = await d.fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  const text = (await readBodyCapped(r, REPLY_MAX_BYTES).catch(() => null)) ?? "";
  return { status: r.status, body: parse(text), text };
}

// ── Reads ────────────────────────────────────────────────────────────────────

const isRead = (g: InfoRead | LinkFact): g is InfoRead => "status" in g;

async function readTwitch(d: InfoDeps, id: string, links: InfoLinks): Promise<InfoRead> {
  if (!id) return unreadable("twitch", "Twitch did not find the channel.");
  const gate = linkGate("twitch", LABEL.twitch, links.twitch ?? [], id);
  if (isRead(gate)) return gate;
  const token = await d.userToken("twitch", gate.accountId);
  if (!token) return reconnect("twitch", signInRefused("twitch"));
  const r = await getJson(d, `https://api.twitch.tv/helix/channels?broadcaster_id=${encodeURIComponent(id)}`, { Authorization: `Bearer ${token}`, "Client-Id": d.twitchClientId });
  if (r.status === 401) return reconnect("twitch", signInRefused("twitch"));
  const c = (r.body as { data?: { title?: string; game_id?: string; game_name?: string; tags?: unknown }[] } | null)?.data?.[0];
  if (r.status !== 200 || !c) return unreadable("twitch", `Twitch answered ${r.status}.`);
  return { key: "twitch", label: LABEL.twitch, status: "ready", accountId: gate.accountId, now: { platform: "twitch", title: c.title ?? "", categoryId: c.game_id ?? "", categoryName: c.game_name ?? "",
    tags: Array.isArray(c.tags) ? c.tags.filter((t): t is string => typeof t === "string") : [] } };
}

async function readKick(d: InfoDeps, slug: string, links: InfoLinks): Promise<InfoRead> {
  // The channel's own id is only known from the read, so the account is picked after it.
  if (!links.kick?.length) return linkGate("kick", LABEL.kick, [], "") as InfoRead;
  const app = await d.appToken("kick");
  if (!app) return unreadable("kick", "The site's Kick app credentials are missing (Admin → Platforms → Kick).");
  const r = await getJson(d, `https://api.kick.com/public/v1/channels?slug=${encodeURIComponent(slug)}`, { Authorization: `Bearer ${app}`, Accept: "application/json" });
  type K = { broadcaster_user_id?: number; stream_title?: string; category?: { id?: number; name?: string }; stream?: { custom_tags?: unknown } };
  const c = (r.body as { data?: K[] } | null)?.data?.[0];
  if (r.status !== 200 || !c) return unreadable("kick", `Kick answered ${r.status}.`);
  const gate = linkGate("kick", LABEL.kick, links.kick, String(c.broadcaster_user_id ?? ""));
  if (isRead(gate)) return gate;
  const tags = c.stream?.custom_tags;
  return { key: "kick", label: LABEL.kick, status: "ready", accountId: gate.accountId, slug, now: { platform: "kick", title: c.stream_title ?? "", categoryId: c.category?.id ?? null,
    categoryName: c.category?.name ?? "", tags: Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : null } };
}

type YtItem = {
  id?: string;
  snippet?: { title?: string; description?: string; scheduledStartTime?: string; scheduledEndTime?: string; actualStartTime?: string; actualEndTime?: string };
  status?: { privacyStatus?: string };
  contentDetails?: { boundStreamId?: string };
};
const PRIVACY = new Set(["public", "unlisted", "private"]);
/** A broadcast the card may edit. An upcoming one needs a real start time — never `publishedAt`,
 *  which once made a private test stream with no start time "the next scheduled stream". A live
 *  one with no scheduled time goes by when it started. */
const broadcastOf = (it: YtItem, live: boolean): YtBroadcast | null => {
  const s = it.snippet;
  const start = live ? s?.scheduledStartTime ?? s?.actualStartTime : s?.scheduledStartTime;
  if (!it.id || !s || !start || !Number.isFinite(Date.parse(start))) return null;
  const privacy = it.status?.privacyStatus;
  return {
    id: it.id, live, title: s.title ?? "", description: s.description ?? "", scheduledStartTime: start, scheduledEndTime: s.scheduledEndTime ?? null,
    ...(privacy && PRIVACY.has(privacy) ? { privacy: privacy as YtBroadcast["privacy"] } : {}),
    ...(it.contentDetails ? { bound: !!it.contentDetails.boundStreamId } : {}),
  };
};

/** The upcoming stream the card edits: the soonest whose start is ahead, or passed less than the
 *  grace ago (late, not yet live). Older ones — leftovers YouTube still lists as upcoming — never. */
function nextScheduled(items: readonly YtItem[], now: number): YtBroadcast | null {
  const next = items.map((i) => broadcastOf(i, false))
    .filter((b): b is YtBroadcast => b !== null && Date.parse(b.scheduledStartTime) >= now - YT_UPCOMING_GRACE_MS);
  next.sort((a, b) => Date.parse(a.scheduledStartTime) - Date.parse(b.scheduledStartTime));
  return next[0] ?? null;
}

type YtKey = { id?: string; snippet?: { title?: string; isDefaultStream?: boolean } };
/** Where a new stream would go (1 unit for the keys, 1 more for finished streams when there are
 *  several keys and none is flagged default). YouTube attaches no key by itself, and with several
 *  it has no rule of its own; the key the most recent finished stream was on is the streamer's own
 *  last choice. Any failure here means no key, said with the names the site saw. */
async function newStreamKey(d: InfoDeps, h: Record<string, string>, units: { n: number }): Promise<YtNewKey> {
  units.n += 1;
  const s = await getJson(d, `${YT}/liveStreams?${new URLSearchParams({ part: "id,snippet", mine: "true", maxResults: "50" })}`, h);
  const keys = s.status === 200 ? ((s.body as { items?: YtKey[] } | null)?.items ?? []).filter((k): k is YtKey & { id: string } => typeof k.id === "string") : [];
  const name = (k: YtKey) => k.snippet?.title?.trim() || "untitled key";
  const flagged = keys.find((k) => k.snippet?.isDefaultStream === true);
  if (flagged) return { streamId: flagged.id, name: name(flagged), why: "default" };
  if (keys.length === 1) return { streamId: keys[0]!.id, name: name(keys[0]!), why: "only" };
  const names = keys.map(name);
  if (keys.length === 0) return { streamId: null, names };
  units.n += 1;
  const q = new URLSearchParams({ part: "snippet,contentDetails", broadcastStatus: "completed", broadcastType: "all", maxResults: "50" });
  const done = await getJson(d, `${YT}/liveBroadcasts?${q}`, h);
  const items = done.status === 200 ? (done.body as { items?: YtItem[] } | null)?.items ?? [] : [];
  // Newest first by when it ended (or started): the API documents no order for this list.
  const at = (i: YtItem) => Date.parse(i.snippet?.actualEndTime ?? i.snippet?.actualStartTime ?? "") || 0;
  const last = [...items].sort((a, b) => at(b) - at(a)).find((i) => i.contentDetails?.boundStreamId);
  const used = last && keys.find((k) => k.id === last.contentDetails!.boundStreamId);
  return used ? { streamId: used.id, name: name(used), why: "last" } : { streamId: null, names };
}

/** A YouTube non-2xx as a read state; a spent day is latched. */
function youtubeReadFailure(d: InfoDeps, status: number, text: string): InfoRead {
  const out = youtubeErrorOutcome(status, text);
  if (out.error === "unavailable" && out.reason === "quota") { d.noteYoutubeQuota(); return unreadable("youtube", SPENT_WORDS); }
  if (out.error === "missing_scope" || status === 401) return reconnect("youtube", signInRefused("youtube"));
  return unreadable("youtube", `YouTube answered ${status}.`);
}

async function readYoutube(d: InfoDeps, channelId: string, links: InfoLinks, units: { n: number }): Promise<InfoRead> {
  const gate = linkGate("youtube", LABEL.youtube, links.youtube ?? [], channelId);
  if (isRead(gate)) return gate;
  const token = await d.userToken("youtube", gate.accountId);
  if (!token) return reconnect("youtube", signInRefused("youtube"));
  const h = { Authorization: `Bearer ${token}` };
  const list = (status: "active" | "upcoming") => {
    units.n += 1;
    // 50, the most one page holds (still 1 unit): YouTube documents no order for this list.
    const q = new URLSearchParams({ part: "snippet,status,contentDetails", broadcastStatus: status, broadcastType: "all", maxResults: "50" });
    return getJson(d, `${YT}/liveBroadcasts?${q}`, h);
  };
  const active = await list("active");
  if (active.status !== 200) return youtubeReadFailure(d, active.status, active.text);
  // An answer that can't be read (over the size cap, not JSON) is never "nothing scheduled":
  // that would offer a new stream beside one that exists.
  if (!active.body) return unreadable("youtube", UNREAD_WORDS);
  const live = ((active.body as { items?: YtItem[] } | null)?.items ?? []).map((i) => broadcastOf(i, true)).find(Boolean) ?? null;
  if (live) return { key: "youtube", label: LABEL.youtube, status: "ready", accountId: gate.accountId, now: { platform: "youtube", broadcast: live } };
  const up = await list("upcoming");
  if (up.status !== 200) return youtubeReadFailure(d, up.status, up.text);
  if (!up.body) return unreadable("youtube", UNREAD_WORDS);
  const broadcast = nextScheduled((up.body as { items?: YtItem[] } | null)?.items ?? [], d.now());
  if (broadcast) return { key: "youtube", label: LABEL.youtube, status: "ready", accountId: gate.accountId, now: { platform: "youtube", broadcast } };
  const newKey = await newStreamKey(d, h, units).catch((): YtNewKey => ({ streamId: null, names: [] }));
  return { key: "youtube", label: LABEL.youtube, status: "ready", accountId: gate.accountId, now: { platform: "youtube", broadcast: null, newKey } };
}

async function readStreamplace(d: InfoDeps, did: string, links: InfoLinks): Promise<InfoRead> {
  const gate = linkGate("streamplace", LABEL.streamplace, links.streamplace ?? [], did);
  if (isRead(gate)) return gate;
  const repo = await d.repo(gate.accountId);
  if (!repo) return reconnect("streamplace", signInRefused("streamplace"));
  const latest = await repo.latest();
  const open = latest && !latest.value.endedAt ? latest : null;
  return { key: "streamplace", label: LABEL.streamplace, status: "ready", accountId: gate.accountId, now: { platform: "streamplace", record: open } };
}

async function guarded(key: InfoPlatform, run: () => Promise<InfoRead>): Promise<InfoRead> {
  try { return await run(); } catch { return unreadable(key, `${LABEL[key]} did not answer.`); }
}

/** Every connected platform's state, in the card's order; YouTube's read units counted. */
export async function readPlatforms(d: InfoDeps, ch: InfoChannels, links: InfoLinks): Promise<{ reads: InfoRead[]; youtubeUnits: number }> {
  const units = { n: 0 };
  const jobs: Promise<InfoRead>[] = [];
  if (ch.twitchId !== null) jobs.push(guarded("twitch", () => readTwitch(d, ch.twitchId!, links)));
  if (ch.youtubeChannelId) jobs.push(guarded("youtube", () => readYoutube(d, ch.youtubeChannelId!, links, units)));
  if (ch.kickSlug) jobs.push(guarded("kick", () => readKick(d, ch.kickSlug!, links)));
  if (ch.streamplaceDid) jobs.push(guarded("streamplace", () => readStreamplace(d, ch.streamplaceDid!, links)));
  return { reads: await Promise.all(jobs), youtubeUnits: units.n };
}

// ── Category look-ups ────────────────────────────────────────────────────────

const pick = (name: string, items: { id?: unknown; name?: unknown }[]): CategoryHit => {
  const exact = items.find((c) => typeof c.name === "string" && c.name.toLowerCase() === name.toLowerCase() && c.id != null);
  if (exact) return { id: String(exact.id), name: String(exact.name) };
  return { id: null, near: items.map((c) => c.name).filter((n): n is string => typeof n === "string").slice(0, 3) };
};

async function twitchCategory(d: InfoDeps, name: string): Promise<CategoryHit | undefined> {
  const token = await d.appToken("twitch");
  if (!token) return undefined;
  const r = await getJson(d, `https://api.twitch.tv/helix/search/categories?${new URLSearchParams({ query: name, first: "10" })}`, { Authorization: `Bearer ${token}`, "Client-Id": d.twitchClientId });
  return r.status === 200 ? pick(name, (r.body as { data?: { id?: string; name?: string }[] } | null)?.data ?? []) : undefined;
}

// Kick's v2 list matches a name exactly (any case); its v1 search (deprecated) finds near names.
async function kickCategory(d: InfoDeps, name: string): Promise<CategoryHit | undefined> {
  const token = await d.appToken("kick");
  if (!token) return undefined;
  const h = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const exact = await getJson(d, `https://api.kick.com/public/v2/categories?${new URLSearchParams({ name })}`, h);
  if (exact.status !== 200) return undefined;
  const hit = pick(name, (exact.body as { data?: { id?: number; name?: string }[] } | null)?.data ?? []);
  if (hit.id !== null) return hit;
  const near = await getJson(d, `https://api.kick.com/public/v1/categories?${new URLSearchParams({ q: name })}`, h).catch(() => null);
  return near?.status === 200 ? pick(name, (near.body as { data?: { id?: number; name?: string }[] } | null)?.data ?? []) : hit;
}

/** The typed category on Twitch and Kick, asked only where it differs from what they have now. */
export async function resolveCategories(d: InfoDeps, form: StreamInfoForm, reads: readonly InfoRead[]): Promise<Partial<Record<"twitch" | "kick", CategoryHit>>> {
  const name = form.category.trim();
  const out: Partial<Record<"twitch" | "kick", CategoryHit>> = {};
  if (!name) return out;
  await Promise.all(reads.map(async (r) => {
    if (r.status !== "ready" || (r.now.platform !== "twitch" && r.now.platform !== "kick")) return;
    if (r.now.categoryName.toLowerCase() === name.toLowerCase()) return;
    const hit = await (r.now.platform === "twitch" ? twitchCategory(d, name) : kickCategory(d, name)).catch(() => undefined);
    if (hit) out[r.now.platform] = hit;
  }));
  return out;
}

// ── Writes ───────────────────────────────────────────────────────────────────

/** A platform's non-2xx answer to a write, as the card says it. */
function answered(d: InfoDeps, key: InfoPlatform, status: number, text: string): { outcome: SendOutcome; words: string } {
  if (key === "youtube") {
    const out = youtubeErrorOutcome(status, text);
    if (out.error === "unavailable" && out.reason === "quota") { d.noteYoutubeQuota(); return { outcome: "failed", words: SPENT_WORDS }; }
    if (out.error === "missing_scope" || status === 401) return { outcome: "reconnect", words: signInRefused(key) };
    if (out.error === "refused") return { outcome: "refused", words: refusalWords(status, parse(text)) ?? out.reason };
    if (out.error === "unavailable") return { outcome: "failed", words: `YouTube did not take it just now (it answered ${status}) — try again in a minute.` };
    return { outcome: "failed", words: `YouTube answered ${status}.` };
  }
  if (status === 401) return { outcome: "reconnect", words: signInRefused(key) };
  const words = refusalWords(status, parse(text));
  if (words) return { outcome: "refused", words };
  if (httpUnavailable(key, status)) return { outcome: "failed", words: `${LABEL[key]} did not take it just now (it answered ${status}) — try again in a minute.` };
  return { outcome: "failed", words: `${LABEL[key]} answered ${status}.` };
}

/** A write that threw instead of answering, as the card says it. */
function threw(key: InfoPlatform, e: unknown): { outcome: SendOutcome; words: string } {
  const f = thrownFailure(e);
  if (f.reason === "timeout") return { outcome: "failed", words: `${LABEL[key]} did not answer in time — it may or may not have taken it; Refresh to see.` };
  if (f.reason === "upstream") return { outcome: "failed", words: `${LABEL[key]} could not be reached — try again in a minute.` };
  return { outcome: "failed", words: "Something went wrong on the site — try again." };
}

async function send(d: InfoDeps, url: string, method: string, headers: Record<string, string>, body: BodyInit, timeout = TIMEOUT_MS): Promise<{ status: number; text: string }> {
  const r = await d.fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout), cache: "no-store" });
  return { status: r.status, text: (await readBodyCapped(r, REPLY_MAX_BYTES).catch(() => null)) ?? "" };
}
const ok = (s: number) => s >= 200 && s < 300;

async function sendJsonPlatform(d: InfoDeps, key: "twitch" | "kick", account: string, url: string, headers: Record<string, string>, body: unknown): Promise<{ outcome: SendOutcome; words: string }> {
  const token = await d.userToken(key, account);
  if (!token) return { outcome: "reconnect", words: signInRefused(key) };
  const r = await send(d, url, "PATCH", { ...headers, Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, JSON.stringify(body));
  return ok(r.status) ? { outcome: "sent", words: "Sent." } : answered(d, key, r.status, r.text);
}

type Thumb = { type: string; bytes: Uint8Array };

async function sendYoutube(d: InfoDeps, account: string, req: Extract<PlatformPlan["request"], { platform: "youtube" }>, thumb: Thumb | null): Promise<{ outcome: SendOutcome; words: string }> {
  const token = await d.userToken("youtube", account);
  if (!token) return { outcome: "reconnect", words: signInRefused("youtube") };
  const auth = { Authorization: `Bearer ${token}` };
  const jsonH = { ...auth, "Content-Type": "application/json" };
  let videoId = req.broadcastId;
  let done = "Sent.";
  let extra = "";
  if (req.mode === "insert") {
    const q = new URLSearchParams({ part: "snippet,status,contentDetails" });
    const r = await send(d, `${YT}/liveBroadcasts?${q}`, "POST", jsonH, JSON.stringify({
      snippet: req.snippet, status: { privacyStatus: "public" }, contentDetails: { enableAutoStart: true, enableAutoStop: true },
    }));
    if (!ok(r.status)) return answered(d, "youtube", r.status, r.text);
    videoId = (parse(r.text) as { id?: string } | null)?.id ?? null;
    done = "Scheduled. Find it in YouTube Studio › Content › Live.";
    // A new broadcast plays nothing until it is attached to a stream key: the one the read picked
    // and the check step named, or none (the words name the keys there are).
    if (videoId && req.streamId) {
      const b = await send(d, `${YT}/liveBroadcasts/bind?${new URLSearchParams({ id: videoId, part: "id", streamId: req.streamId })}`, "POST", auth, "");
      if (!ok(b.status)) extra = ` Not attached to a stream key: ${answered(d, "youtube", b.status, b.text).words} Pick one there before going live.`;
    } else {
      extra = req.keyWords ?? " It has no stream key yet: pick one there before going live.";
    }
  } else if (req.snippet) {
    const r = await send(d, `${YT}/liveBroadcasts?part=snippet`, "PUT", jsonH, JSON.stringify({ id: req.broadcastId, snippet: req.snippet }));
    if (!ok(r.status)) return answered(d, "youtube", r.status, r.text);
  }
  if (req.thumbnail && thumb && videoId) {
    const wrote = req.mode === "insert" || req.snippet !== null;
    try {
      const t = await send(d, `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?${new URLSearchParams({ videoId, uploadType: "media" })}`, "POST",
        { ...auth, "Content-Type": thumb.type }, thumb.bytes as unknown as BodyInit, UPLOAD_TIMEOUT_MS);
      if (!ok(t.status)) {
        const a = answered(d, "youtube", t.status, t.text);
        if (!wrote) return a;
        return { outcome: "partly", words: `The stream's details are sent. Thumbnail ${a.outcome === "refused" ? "refused" : "not sent"}: ${a.words}${extra}` };
      }
    } catch (e) {
      if (!wrote) throw e;
      return { outcome: "partly", words: `The stream's details are sent. Thumbnail not sent: ${threw("youtube", e).words}${extra}` };
    }
  }
  return { outcome: extra ? "partly" : "sent", words: done + extra };
}

async function sendStreamplace(d: InfoDeps, account: string, req: Extract<PlatformPlan["request"], { platform: "streamplace" }>): Promise<{ outcome: SendOutcome; words: string }> {
  const repo = await d.repo(account);
  if (!repo) return { outcome: "reconnect", words: signInRefused("streamplace") };
  try {
    await repo.put(req.rkey, req.record, req.cid);
    return { outcome: "sent", words: "Sent." };
  } catch (e) {
    // An XRPC answer (a status and the server's error) is Streamplace's own refusal; anything else
    // is the network.
    const x = e as { status?: unknown; message?: unknown };
    if (typeof x?.status === "number" && x.status >= 400 && x.status < 500) {
      if (x.status === 401) return { outcome: "reconnect", words: signInRefused("streamplace") };
      return { outcome: "refused", words: typeof x.message === "string" && x.message ? x.message.slice(0, 300) : `Streamplace answered ${x.status}.` };
    }
    return threw("streamplace", e);
  }
}

// ── A recording's chapters ───────────────────────────────────────────────────

export type ChaptersOutcome = "written" | "unchanged" | "refused" | "failed";
export type ChaptersAnswer = { outcome: ChaptersOutcome; words: string; units: number };
type YtVideo = { snippet?: Record<string, unknown>; status?: { uploadStatus?: unknown } };

/** Write a chapters block into the description of one of the configured channel's videos, through
 *  recordingChapters.ts's one function, as the streamer's linked account. The rest of the snippet goes
 *  back exactly as read (videos.update replaces the whole snippet: the title and category are
 *  required, and a field left out is cleared). One update call or none: never half-written. A day
 *  already spent (`spentUntil`, youtubeQuota.ts) asks YouTube nothing. */
export async function writeVideoChapters(d: InfoDeps, channelId: string, links: InfoLinks, videoId: string, chapters: { block: string; replaces?: string }, spentUntil: number | null): Promise<ChaptersAnswer> {
  const { block, replaces } = chapters;
  const units = { n: 0 };
  const said = (outcome: ChaptersOutcome, words: string): ChaptersAnswer => ({ outcome, words, units: units.n });
  const platform = (a: { outcome: SendOutcome; words: string }) => said(a.outcome === "refused" ? "refused" : "failed", a.words);
  const precheck = applyChapters("", block, replaces);
  if (!precheck.ok) return said("refused", precheck.reason);
  if (spentUntil !== null && d.now() < spentUntil) return said("failed", SPENT_WORDS);
  const gate = linkGate("youtube", LABEL.youtube, links.youtube ?? [], channelId);
  if ("why" in gate) return said("failed", gate.why);
  const token = await d.userToken("youtube", gate.accountId);
  if (!token) return said("failed", signInRefused("youtube"));
  const auth = { Authorization: `Bearer ${token}` };
  try {
    units.n += YT_UNITS.read;
    const r = await getJson(d, `${YT}/videos?${new URLSearchParams({ part: "snippet,status", id: videoId })}`, auth);
    if (r.status !== 200) return platform(answered(d, "youtube", r.status, r.text));
    if (!r.body) return said("failed", UNREAD_WORDS);
    const v = (r.body as { items?: YtVideo[] }).items?.[0];
    const snippet = v?.snippet;
    if (!snippet) return said("refused", "YouTube did not find that video on the site's channel.");
    if (snippet.channelId !== channelId) return said("refused", "That video is not on the site's YouTube channel.");
    if (snippet.liveBroadcastContent !== undefined && snippet.liveBroadcastContent !== "none") return said("refused", "That video is still live or scheduled; write its chapters once the recording is finished.");
    if (v.status?.uploadStatus !== undefined && v.status.uploadStatus !== "processed") return said("failed", "YouTube is still processing that video; try again once it is done.");
    const next = applyChapters(typeof snippet.description === "string" ? snippet.description : "", block, replaces);
    if (!next.ok) return said("refused", next.reason);
    if (!next.changed) return said("unchanged", "The description already has these chapters.");
    units.n += YT_UNITS.videoUpdate;
    const u = await send(d, `${YT}/videos?part=snippet`, "PUT", { ...auth, "Content-Type": "application/json" },
      JSON.stringify({ id: videoId, snippet: { ...snippet, description: next.description } }));
    return ok(u.status) ? said("written", "Written.") : platform(answered(d, "youtube", u.status, u.text));
  } catch (e) {
    return platform(threw("youtube", e));
  }
}

// ── A recording's subtitles ──────────────────────────────────────────────────

/** The name of the one caption track the site writes on a video, per language, when the setting
 *  `captions.youtubeTrackName` is blank (its default is the same): the track found by the name in use
 *  (and language) is the site's own to update; every other track is never touched. */
export const SITE_TRACK_NAME = "Every speaker";
export type CaptionsAnswer = { outcome: "written" | "refused" | "failed"; words: string; units: number };
type YtCaption = { id?: unknown; snippet?: { name?: unknown; language?: unknown; trackKind?: unknown } };
const YT_UPLOAD = "https://www.googleapis.com/upload/youtube/v3";

/** A multipart/related body: the JSON metadata, then the WebVTT file (captions.insert / update). */
function captionUpload(meta: unknown, vtt: string): { body: string; type: string } {
  const b = `bb-${crypto.randomUUID()}`;
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`
    + `--${b}\r\nContent-Type: text/vtt; charset=UTF-8\r\n\r\n${vtt}\r\n--${b}--\r\n`;
  return { body, type: `multipart/related; boundary=${b}` };
}

/** Put a WebVTT track on one of the configured channel's videos, as the streamer's linked account:
 *  captions.list, then captions.insert when the site has no track of this language there, or
 *  captions.update of its own (found by `trackName`). A track the site did not write is never
 *  touched. Needs `youtube.force-ssl` on the link; a link without it is told to link again. A day
 *  already spent asks YouTube nothing; YouTube saying it is spent latches the day. */
export async function writeVideoCaptions(d: InfoDeps, channelId: string, links: InfoLinks, videoId: string, language: string, vtt: string, spentUntil: number | null, trackName: string = SITE_TRACK_NAME): Promise<CaptionsAnswer> {
  const units = { n: 0 };
  const said = (outcome: CaptionsAnswer["outcome"], words: string): CaptionsAnswer => ({ outcome, words, units: units.n });
  const platform = (a: { outcome: SendOutcome; words: string }) => said(a.outcome === "refused" ? "refused" : "failed", a.words);
  if (spentUntil !== null && d.now() < spentUntil) return said("failed", SPENT_WORDS);
  const gate = linkGate("youtube", LABEL.youtube, links.youtube ?? [], channelId);
  if (isRead(gate)) return said("failed", "why" in gate ? gate.why : signInRefused("youtube"));
  if (!(gate.scope ?? "").split(/[\s,]+/).includes(YT_CAPTIONS_SCOPE)) {
    return said("failed", "Link YouTube again: the linked YouTube account hasn't allowed the site to write subtitles.");
  }
  const token = await d.userToken("youtube", gate.accountId);
  if (!token) return said("failed", signInRefused("youtube"));
  const auth = { Authorization: `Bearer ${token}` };
  try {
    units.n += YT_UNITS.captionList;
    const r = await getJson(d, `${YT}/captions?${new URLSearchParams({ part: "snippet", videoId })}`, auth);
    if (r.status !== 200) return platform(answered(d, "youtube", r.status, r.text));
    if (!r.body) return said("failed", UNREAD_WORDS);
    const ours = ((r.body as { items?: YtCaption[] }).items ?? []).find((c) =>
      c.snippet?.name === trackName && c.snippet?.language === language && c.snippet?.trackKind !== "asr" && typeof c.id === "string");
    const q = new URLSearchParams({ part: "snippet", uploadType: "multipart" });
    const up = ours
      ? captionUpload({ id: ours.id, snippet: { isDraft: false } }, vtt)
      : captionUpload({ snippet: { videoId, language, name: trackName, isDraft: false } }, vtt);
    units.n += ours ? YT_UNITS.captionUpdate : YT_UNITS.captionInsert;
    const u = await send(d, `${YT_UPLOAD}/captions?${q}`, ours ? "PUT" : "POST", { ...auth, "Content-Type": up.type }, up.body, UPLOAD_TIMEOUT_MS);
    return ok(u.status) ? said("written", "Written.") : platform(answered(d, "youtube", u.status, u.text));
  } catch (e) {
    return platform(threw("youtube", e));
  }
}

/** Write the ticked platforms' plans, all at once; each platform's result on its own. */
export async function sendPlans(d: InfoDeps, ch: InfoChannels, plans: readonly PlatformPlan[], picked: readonly string[], thumb: Thumb | null): Promise<SendResult[]> {
  const todo = plans.filter((p) => picked.includes(p.key) && p.request && p.accountId);
  // The channel each platform is configured for NOW. Kick's id is known only from its read, which
  // matched the pinned account to the slug configured then; the slug is compared here.
  const configured: Record<InfoPlatform, string | null> = { twitch: ch.twitchId, youtube: ch.youtubeChannelId, streamplace: ch.streamplaceDid, kick: null };
  return Promise.all(todo.map(async (p): Promise<SendResult> => {
    const req = p.request!;
    const account = p.accountId!;
    let r: { outcome: SendOutcome; words: string };
    try {
      const want = configured[p.key];
      if (p.key !== "kick" && want !== account) {
        r = { outcome: "reconnect", words: `The linked ${p.label} account isn't this site's ${p.label} channel — Refresh.` };
      } else if (p.key === "kick" && (!ch.kickSlug || !p.slug || ch.kickSlug.toLowerCase() !== p.slug.toLowerCase())) {
        // Kick's PATCH edits the token's own channel: the one read before a slug change.
        r = { outcome: "failed", words: "The site's Kick channel changed after the card read it. Refresh, then check again." };
      } else if (req.platform === "twitch") {
        r = await sendJsonPlatform(d, "twitch", account, `https://api.twitch.tv/helix/channels?broadcaster_id=${encodeURIComponent(account)}`, { "Client-Id": d.twitchClientId }, req.body);
      } else if (req.platform === "kick") {
        r = await sendJsonPlatform(d, "kick", account, "https://api.kick.com/public/v1/channels", { Accept: "application/json" }, req.body);
      } else if (req.platform === "youtube") {
        r = await sendYoutube(d, account, req, thumb);
      } else {
        r = await sendStreamplace(d, account, req);
      }
    } catch (e) {
      r = threw(p.key, e);
    }
    return { key: p.key, label: p.label, ...r };
  }));
}
