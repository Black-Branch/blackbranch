// The Stream info card's core (ROADMAP 28): one form — title, category, tags, and for YouTube a
// description, a thumbnail and a start time — shaped into each platform's own request, with the
// old → new diff the card shows before anything is written, the words for what a platform cannot
// take, and YouTube's cost against its daily allowance. Pure: the reads and writes are
// streamInfoPlatforms.ts's, the wiring streamInfoServer.ts's.
//
// Rules the shaping keeps:
//   • an empty field is left as each platform has it — never cleared;
//   • a value a platform refuses by its documented limits (a title too long, a tag it cannot take)
//     is left out THERE and named, never cut to fit;
//   • a category goes by the platform's own id, looked up by name; a name it does not know is said.
//
// `.ts` extensions on imports: exercised under `node --test`.

export type InfoPlatform = "twitch" | "youtube" | "kick" | "streamplace";
export type InfoField = "title" | "category" | "tags" | "description" | "thumbnail" | "scheduledStart";

/** What each platform takes from the form, from its write API (vault briefs/platform-api-survey-2026-11-06).
 *  The Platforms card's per-row change offers a platform's title, and its category where listed here. */
export const INFO_FIELDS: Record<InfoPlatform, readonly InfoField[]> = {
  twitch: ["title", "category", "tags"],
  kick: ["title", "category", "tags"],
  streamplace: ["title", "tags"],
  youtube: ["title", "description", "thumbnail", "scheduledStart"],
};

/** The scope a write needs on the streamer's stored link. YouTube's one link scope already covers
 *  broadcasts and thumbnails; a Streamplace (AT Protocol) session writes any record of its own repo. */
export const OWNER_WRITE_SCOPES: Record<InfoPlatform, string> = {
  twitch: "channel:manage:broadcast",
  kick: "channel:write",
  youtube: "https://www.googleapis.com/auth/youtube",
  streamplace: "transition:generic",
};

/** YouTube Data API units (developers.google.com/youtube/v3/determine_quota_cost, read 2026-11-09;
 *  `videoUpdate`, videos.update, read 2026-12-06; the captions calls, read 2026-12-11). The plan and
 *  cost functions in this file read it, and a recording's chapters and subtitles writes count their
 *  units by it (streamInfoPlatforms.ts writeVideoChapters, writeVideoCaptions). */
export const YT_UNITS = {
  read: 1, update: 1, insert: 1, streamList: 1, bind: 1, thumbnail: 50, videoUpdate: 50, chatCopy: 20,
  captionList: 50, captionInsert: 400, captionUpdate: 450, daily: 10_000,
} as const;
/** The scope YouTube's captions calls need (captions.list, insert, update); the link asks for it
 *  beside `youtube` (platformOAuth.ts). A link made before it can do everything else. */
export const YT_CAPTIONS_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
/** How long after its start time a scheduled YouTube stream that has not gone live still counts as
 *  "the next scheduled stream": two hours. A stream set for 7:00 that is edited at 7:20 — or after a
 *  long delay — before going live is still the one; a stream whose time passed earlier in the day
 *  (or in 2024) is a leftover, never edited by the card. */
export const YT_UPCOMING_GRACE_MS = 2 * 60 * 60_000;
const YT_THUMB_MAX = 2 * 1024 * 1024;
const YT_THUMB_TYPES = new Set(["image/jpeg", "image/png"]);
const TITLE_MAX: Partial<Record<InfoPlatform, number>> = { twitch: 140, youtube: 100, streamplace: 140 };
const YT_DESCRIPTION_MAX = 5000;
const TAGS_MAX = 10;
const TWITCH_TAG = /^[\p{L}\p{N}]{1,25}$/u;
const STREAMPLACE_TAG = /^[A-Za-z0-9:]+$/;

export type StreamInfoForm = {
  title: string;
  category: string;
  tags: string[];
  description: string;
  /** ISO time, or null. */
  scheduledStart: string | null;
};

export type YtBroadcast = {
  id: string; live: boolean; title: string; description: string; scheduledStartTime: string; scheduledEndTime: string | null;
  /** status.privacyStatus; absent = not known. */
  privacy?: "public" | "unlisted" | "private";
  /** A stream key is attached (contentDetails.boundStreamId); absent = not known. */
  bound?: boolean;
};
/** The stream key a NEW YouTube stream is attached to, picked at read time so the check step can
 *  say it: the key YouTube flags default, else the channel's only key, else the key the most recent
 *  finished stream was on; with none of those, no key — and the keys there are, by name. */
export type YtNewKey =
  | { streamId: string; name: string; why: "default" | "only" | "last" }
  | { streamId: null; names: string[] };
export type SpRecord = { rkey: string; cid: string; value: Record<string, unknown> };
export type PlatformNow =
  | { platform: "twitch"; title: string; categoryId: string; categoryName: string; tags: string[] }
  /** `tags` null: Kick does not return them while the channel is offline. */
  | { platform: "kick"; title: string; categoryId: number | null; categoryName: string; tags: string[] | null }
  /** The broadcast the card edits: the live one, else the next scheduled one; null = neither.
   *  `newKey`: read only when there is neither — where a new stream would go. */
  | { platform: "youtube"; broadcast: YtBroadcast | null; newKey?: YtNewKey }
  /** The open livestream record (no endedAt); null = no stream open there. */
  | { platform: "streamplace"; record: SpRecord | null };

type ReadBase = { key: InfoPlatform; label: string };
/** One platform as the card reads it. `reconnect`: the stored link lacks the write permission or
 *  stopped working; `link`: the streamer's account for this channel is not linked; `unreadable`: the
 *  platform did not answer the read. */
export type InfoRead =
  /** `accountId`: the streamer's linked account it was read as — the configured channel's own.
   *  `slug`: Kick only, the configured slug the read was for (its id is known only from the read). */
  | (ReadBase & { status: "ready"; now: PlatformNow; accountId: string; slug?: string })
  | (ReadBase & { status: "reconnect" | "link" | "unreadable"; why: string });

/** A category name looked up on a platform: its id, or the closest names it offered. */
export type CategoryHit = { id: string; name: string } | { id: null; near: string[] };

export type PlanContext = {
  now: number;
  resolved: Partial<Record<"twitch" | "kick", CategoryHit>>;
  /** YouTube said its daily allowance is spent; it is back at this time (ms). */
  youtubeSpentUntil: number | null;
  thumbnail: { type: string; size: number } | null;
};

export type Change = { field: InfoField; from: string; to: string };
export type YtSnippet = { title: string; description?: string; scheduledStartTime: string; scheduledEndTime?: string };
export type PlatformRequest =
  | { platform: "twitch"; body: { title?: string; game_id?: string; tags?: string[] } }
  | { platform: "kick"; body: { stream_title?: string; category_id?: number; custom_tags?: string[] } }
  | { platform: "youtube"; mode: "update"; broadcastId: string; snippet: YtSnippet | null; thumbnail: boolean }
  /** `streamId`: the key the new stream is attached to; `keyWords`: what the result says when there is none. */
  | { platform: "youtube"; mode: "insert"; broadcastId: null; snippet: YtSnippet; thumbnail: boolean; streamId: string | null; keyWords: string | null }
  | { platform: "streamplace"; rkey: string; cid: string; record: Record<string, unknown> };

export type PlatformPlan = {
  key: InfoPlatform;
  label: string;
  status: InfoRead["status"];
  /** The linked account the write must run as (the ready read's); null when not ready. */
  accountId: string | null;
  /** Kick: the slug the read was for; the send refuses when the configured one has changed. */
  slug: string | null;
  changes: Change[];
  /** Quiet words: what this platform does not take, or left out. */
  notes: string[];
  /** Why nothing can be sent here (permission, offline, the day's allowance). */
  blocked: string | null;
  /** What on the platform is edited, in words ("the live stream"); `targetAt` its start time. */
  target: string | null;
  targetAt: string | null;
  /** The edited stream's title, and its visibility / missing stream key when those matter. */
  targetDetail: string | null;
  /** YouTube units this platform's send would use. */
  units: number;
  /** What would be written; null = nothing. */
  request: PlatformRequest | null;
};

/** The form as the route receives it, or null when it is not that shape or past any sane size (the
 *  platforms' own limits are the plan's, per platform). */
export function parseInfoForm(raw: unknown): StreamInfoForm | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max: number) => (v === undefined ? "" : typeof v === "string" && v.length <= max ? v : null);
  const title = str(r.title, 1000);
  const category = str(r.category, 200);
  const description = str(r.description, 20_000);
  const tags = r.tags === undefined ? [] : Array.isArray(r.tags) && r.tags.length <= 50 && r.tags.every((t) => typeof t === "string" && t.length <= 200) ? (r.tags as string[]) : null;
  const start = r.scheduledStart === undefined || r.scheduledStart === null ? null
    : typeof r.scheduledStart === "string" && Number.isFinite(Date.parse(r.scheduledStart)) ? new Date(r.scheduledStart).toISOString() : undefined;
  if (title === null || category === null || description === null || tags === null || start === undefined) return null;
  return { title, category, tags: parseTags(tags.join(",")), description, scheduledStart: start };
}

/** "English, Sci-Fi news #Politics" → ["English", "Sci-Fi", "news", "Politics"]: comma or space
 *  separated, a leading # dropped, no repeats (case-insensitive). */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const t = raw.replace(/^#+/, "").trim();
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

const graphemes = (s: string) => [...new Intl.Segmenter().segment(s)].length;
const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].map((t) => t.toLowerCase()).sort().join("\n") === [...b].map((t) => t.toLowerCase()).sort().join("\n");
const shown = (s: string | null | undefined) => (s && s.trim() ? s : "none");
const list = (xs: readonly string[]) => xs.join(", ");

const FIELD_WORDS: Record<InfoField, string> = {
  title: "a title", category: "a category", tags: "tags", description: "a description", thumbnail: "a thumbnail", scheduledStart: "a start time",
};
function orList(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`;
}

/** The form's filled fields. */
function filled(form: StreamInfoForm, thumb: boolean): InfoField[] {
  const out: InfoField[] = [];
  if (form.title.trim()) out.push("title");
  if (form.category.trim()) out.push("category");
  if (form.tags.length) out.push("tags");
  if (form.description.trim()) out.push("description");
  if (thumb) out.push("thumbnail");
  if (form.scheduledStart) out.push("scheduledStart");
  return out;
}

/** The tags a platform takes, at most 10, with the words for what was left out. */
function fitTags(label: string, tags: readonly string[], ok: (t: string) => boolean, rule: string, notes: string[]): string[] {
  const good = tags.filter(ok);
  const bad = tags.filter((t) => !ok(t));
  if (bad.length) notes.push(`${label} tags are ${rule} — left out: ${list(bad)}.`);
  if (good.length > TAGS_MAX) notes.push(`${label} takes ${TAGS_MAX} tags — left out: ${list(good.slice(TAGS_MAX))}.`);
  return good.slice(0, TAGS_MAX);
}

function fitTitle(key: InfoPlatform, label: string, title: string, notes: string[]): string | null {
  const max = TITLE_MAX[key];
  const len = key === "streamplace" ? graphemes(title) : [...title].length;
  if (max && len > max) { notes.push(`The title is longer than ${label}'s ${max} characters — not sent there.`); return null; }
  return title;
}

function categoryChange(label: string, typed: string, currentName: string, hit: CategoryHit | undefined, notes: string[]): { id: string; name: string } | null {
  if (!typed || typed.toLowerCase() === currentName.toLowerCase()) return null;
  if (!hit) { notes.push(`${label}'s categories could not be looked up — the category is not sent.`); return null; }
  if (hit.id === null) {
    notes.push(`${label} has no category called “${typed}”${hit.near.length ? ` — closest: ${list(hit.near)}` : ""}.`);
    return null;
  }
  return hit.name.toLowerCase() === currentName.toLowerCase() ? null : hit;
}

const STUDIO_LIVE = "YouTube Studio › Content › Live";
const KEY_WHY: Record<"default" | "only" | "last", string> = {
  default: " — the one YouTube marks as this channel's default",
  only: " — this channel's only one",
  last: " — the one your last finished stream used",
};
/** No key for a new stream: the words before Send, and the result's after it. */
function noKeyWords(names: readonly string[]): { before: string; after: string } {
  if (names.length < 2) return {
    before: `The site couldn't see this channel's stream keys, so the new stream gets none. Pick one for it in ${STUDIO_LIVE} before going live.`,
    after: " It has no stream key yet: pick one there before going live.",
  };
  return {
    before: `This channel has ${names.length} stream keys (${list(names)}) and none is marked default, so the new stream gets none. Pick one for it in ${STUDIO_LIVE} before going live.`,
    after: ` It has no stream key yet — this channel has ${names.length} (${list(names)}): pick one there before going live.`,
  };
}

/** The words for a spent day (also the cost line's). */
const SPENT = "YouTube's daily allowance is used up (chat copies to YouTube stop too). It comes back at midnight Pacific time. Nothing goes to YouTube until then.";

function planPlatform(read: InfoRead, form: StreamInfoForm, ctx: PlanContext): PlatformPlan {
  const plan: PlatformPlan = { key: read.key, label: read.label, status: read.status, accountId: read.status === "ready" ? read.accountId : null, slug: read.status === "ready" ? read.slug ?? null : null, changes: [], notes: [], blocked: null, target: null, targetAt: null, targetDetail: null, units: 0, request: null };
  if (read.status !== "ready") { plan.blocked = read.why; return plan; }
  const { label } = read;
  const title = form.title.trim();
  const category = form.category.trim();
  const description = form.description.trim();
  const cannot = filled(form, !!ctx.thumbnail).filter((f) => !INFO_FIELDS[read.key].includes(f));
  if (cannot.length) plan.notes.push(`${label} doesn't take ${orList(cannot.map((f) => FIELD_WORDS[f]))} here.`);
  const n = read.now;

  if (n.platform === "twitch") {
    const body: { title?: string; game_id?: string; tags?: string[] } = {};
    const t = title && title !== n.title ? fitTitle("twitch", label, title, plan.notes) : null;
    if (t) { body.title = t; plan.changes.push({ field: "title", from: shown(n.title), to: t }); }
    const cat = categoryChange(label, category, n.categoryName, ctx.resolved.twitch, plan.notes);
    if (cat && cat.id !== n.categoryId) { body.game_id = cat.id; plan.changes.push({ field: "category", from: shown(n.categoryName), to: cat.name }); }
    if (form.tags.length) {
      const tags = fitTags(label, form.tags, (x) => TWITCH_TAG.test(x), "letters and numbers only, up to 25", plan.notes);
      if (tags.length && !sameTags(tags, n.tags)) { body.tags = tags; plan.changes.push({ field: "tags", from: shown(list(n.tags)), to: list(tags) }); }
    }
    if (Object.keys(body).length) plan.request = { platform: "twitch", body };
    return plan;
  }

  if (n.platform === "kick") {
    const body: { stream_title?: string; category_id?: number; custom_tags?: string[] } = {};
    if (title && title !== n.title) { body.stream_title = title; plan.changes.push({ field: "title", from: shown(n.title), to: title }); }
    const cat = categoryChange(label, category, n.categoryName, ctx.resolved.kick, plan.notes);
    if (cat && Number(cat.id) !== n.categoryId) { body.category_id = Number(cat.id); plan.changes.push({ field: "category", from: shown(n.categoryName), to: cat.name }); }
    if (form.tags.length) {
      const tags = fitTags(label, form.tags, () => true, "", plan.notes);
      if (tags.length && (n.tags === null || !sameTags(tags, n.tags))) {
        body.custom_tags = tags;
        plan.changes.push({ field: "tags", from: n.tags === null ? "(Kick doesn't show them while offline)" : shown(list(n.tags)), to: list(tags) });
      }
    }
    if (Object.keys(body).length) plan.request = { platform: "kick", body };
    return plan;
  }

  if (n.platform === "streamplace") {
    if (!n.record) { plan.blocked = "No stream is open on Streamplace — it takes the title when you go live there."; return plan; }
    const v = n.record.value;
    const record: Record<string, unknown> = { ...v };
    const oldTitle = typeof v.title === "string" ? v.title : "";
    const oldTags = Array.isArray(v.tags) ? v.tags.filter((x): x is string => typeof x === "string") : [];
    const t = title && title !== oldTitle ? fitTitle("streamplace", label, title, plan.notes) : null;
    if (t) { record.title = t; plan.changes.push({ field: "title", from: shown(oldTitle), to: t }); }
    if (form.tags.length) {
      const tags = fitTags(label, form.tags, (x) => STREAMPLACE_TAG.test(x) && graphemes(x) <= 64, "letters, numbers and “:” only", plan.notes);
      if (tags.length && !sameTags(tags, oldTags)) { record.tags = tags; plan.changes.push({ field: "tags", from: shown(list(oldTags)), to: list(tags) }); }
    }
    plan.target = "the stream that is on now";
    if (plan.changes.length) plan.request = { platform: "streamplace", rkey: n.record.rkey, cid: n.record.cid, record };
    return plan;
  }

  // YouTube
  if (ctx.youtubeSpentUntil !== null && ctx.now < ctx.youtubeSpentUntil) { plan.blocked = SPENT; return plan; }
  const b = n.broadcast;
  const start = form.scheduledStart;
  const startOk = (s: string) => {
    const ms = Date.parse(s);
    if (Number.isFinite(ms) && ms > ctx.now) return true;
    plan.notes.push("The start time has to be in the future.");
    return false;
  };
  const t = title ? fitTitle("youtube", label, title, plan.notes) : null;
  let d: string | null = null;
  if (description) {
    if (new TextEncoder().encode(description).length > YT_DESCRIPTION_MAX) plan.notes.push(`The description is longer than YouTube's ${YT_DESCRIPTION_MAX} bytes — not sent there.`);
    else d = description;
  }
  let thumb = false;
  if (ctx.thumbnail) {
    if (YT_THUMB_TYPES.has(ctx.thumbnail.type) && ctx.thumbnail.size <= YT_THUMB_MAX) thumb = true;
    else plan.notes.push("YouTube takes a PNG or JPEG thumbnail up to 2 MB — this one is not sent.");
  }

  if (!b) {
    if (!start) { plan.blocked = "YouTube has no scheduled stream to edit. Give a start time and the card makes a new one."; return plan; }
    if (!startOk(start)) return plan;
    if (!t) { plan.blocked = title ? plan.blocked : "A new YouTube stream needs a title."; return plan; }
    plan.target = "a new scheduled stream (Public)";
    plan.targetAt = start;
    plan.changes.push({ field: "scheduledStart", from: "none", to: start }, { field: "title", from: "none", to: t });
    if (d) plan.changes.push({ field: "description", from: "none", to: d });
    if (thumb) plan.changes.push({ field: "thumbnail", from: "none", to: "the new image" });
    const key: YtNewKey = n.newKey ?? { streamId: null, names: [] };
    let keyWords: string | null = null;
    if (key.streamId !== null) {
      plan.notes.push(`It goes on the stream key “${key.name}”${KEY_WHY[key.why]}.`);
    } else {
      const { before, after } = noKeyWords(key.names);
      plan.notes.push(before);
      keyWords = after;
    }
    plan.units = YT_UNITS.insert + (key.streamId !== null ? YT_UNITS.bind : 0) + (thumb ? YT_UNITS.thumbnail : 0);
    plan.request = { platform: "youtube", mode: "insert", broadcastId: null, thumbnail: thumb, streamId: key.streamId, keyWords,
      snippet: { title: t, ...(d ? { description: d } : {}), scheduledStartTime: start } };
    return plan;
  }

  plan.target = b.live ? "the live stream" : "the next scheduled stream";
  plan.targetAt = b.scheduledStartTime;
  const hidden = b.privacy === "unlisted" ? "Unlisted" : b.privacy === "private" ? "Private" : null;
  plan.targetDetail = [`“${b.title || "untitled"}”`, ...(hidden ? [hidden] : []), ...(b.bound === false ? ["no stream key attached"] : [])].join(" · ");
  if (hidden) plan.notes.push(`It stays ${hidden} — the card doesn't change who can see it. Change that in YouTube Studio.`);
  if (b.bound === false && !b.live) plan.notes.push(`It has no stream key attached — pick one in ${STUDIO_LIVE} before going live.`);
  let newStart: string | null = null;
  if (start) {
    if (b.live) plan.notes.push("YouTube is live — its start time stays.");
    else if (startOk(start) && Date.parse(start) !== Date.parse(b.scheduledStartTime)) newStart = start;
  }
  if (t && t !== b.title) plan.changes.push({ field: "title", from: shown(b.title), to: t });
  if (d && d !== b.description) plan.changes.push({ field: "description", from: shown(b.description), to: d });
  if (newStart) plan.changes.push({ field: "scheduledStart", from: b.scheduledStartTime, to: newStart });
  const snippetChanged = plan.changes.length > 0;
  if (thumb) plan.changes.push({ field: "thumbnail", from: "the current image", to: "the new image" });
  if (!snippetChanged && !thumb) return plan;
  // The update overwrites every mutable snippet field: what the form leaves alone goes back as it is.
  const snippet: YtSnippet | null = snippetChanged ? {
    title: t && t !== b.title ? t : b.title,
    ...((d ?? b.description) ? { description: d ?? b.description } : {}),
    scheduledStartTime: newStart ?? b.scheduledStartTime,
    ...(b.scheduledEndTime ? { scheduledEndTime: b.scheduledEndTime } : {}),
  } : null;
  plan.units = (snippet ? YT_UNITS.update : 0) + (thumb ? YT_UNITS.thumbnail : 0);
  plan.request = { platform: "youtube", mode: "update", broadcastId: b.id, snippet, thumbnail: thumb };
  return plan;
}

export function planAll(reads: readonly InfoRead[], form: StreamInfoForm, ctx: PlanContext): PlatformPlan[] {
  return reads.map((r) => planPlatform(r, form, ctx));
}

/** The YouTube units of the platforms ticked for this send. */
export function youtubeCost(plans: readonly PlatformPlan[], picked: readonly string[]): number {
  if (!picked.includes("youtube")) return 0;
  const p = plans.find((x) => x.key === "youtube");
  return p && p.request ? p.units : 0;
}

/** The cost line, in plain words, against the allowance chat copies to YouTube draw from too. */
export function youtubeCostWords(units: number, spentUntil: number | null, now: number): string {
  if (spentUntil !== null && now < spentUntil) return SPENT;
  // Task 105: a value, plus the one consequence (the same allowance copies site chat to YouTube).
  if (units <= 0) return "No YouTube units";
  const lines = Math.round(units / YT_UNITS.chatCopy);
  const worth = lines < 1 ? "under 1 chat copy" : lines === 1 ? "about 1 chat copy" : `about ${lines} chat copies`;
  return `${units} of YouTube's ${YT_UNITS.daily.toLocaleString("en-US")} daily units · ${worth}`;
}

/** Google's zone for the quota day — the same for every install, never the install's own zone
 *  (the IANA US Pacific rules zone). */
const YOUTUBE_QUOTA_ZONE = "PST8PDT";

/** YouTube's quota day ends at midnight Pacific time, whatever the install's own time zone. */
export function nextPacificMidnight(now: number): number {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: YOUTUBE_QUOTA_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const offsetAt = (ms: number) => {
    const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - Math.floor(ms / 1000) * 1000;
  };
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  const wallMidnight = Date.UTC(+p.year!, +p.month! - 1, +p.day! + 1);
  // The offset at the guess, not at `now`: the clocks may change between the two.
  let at = wallMidnight - offsetAt(now);
  at = wallMidnight - offsetAt(at);
  return at;
}

export type LinkFact = { accountId: string; scope: string | null; refreshFailed: boolean; identityOnly?: boolean };
/** The streamer's stored links, per platform (site.accounts): a site account may hold more than one. */
export type InfoLinks = Partial<Record<InfoPlatform, readonly LinkFact[]>>;

/** The streamer's link for THIS channel (the row whose account is `channelId`), when it can write
 *  the channel's info; else the state the card shows. Another linked account is never used. */
export function linkGate(key: InfoPlatform, label: string, links: readonly LinkFact[], channelId: string): InfoRead | LinkFact {
  if (!links.length) return { key, label, status: "link", why: `The streamer's ${label} account isn't linked to the site.` };
  const link = links.find((l) => l.accountId === channelId);
  if (!link) return { key, label, status: "link", why: `The linked ${label} account isn't this site's ${label} channel.` };
  if (link.refreshFailed) return { key, label, status: "reconnect", why: `Needs reconnecting: ${label} stopped accepting the site's saved sign-in.` };
  // Linked by signing in with it: the identity only, nothing allowed yet — the posting step.
  if (link.identityOnly) return { key, label, status: "reconnect", why: `Needs the posting step: the ${label} account was linked by signing in with it and hasn't allowed the site to change anything there yet.` };
  const have = new Set((link.scope ?? "").split(/[\s,]+/).filter(Boolean));
  if (!have.has(OWNER_WRITE_SCOPES[key])) {
    return { key, label, status: "reconnect", why: `Needs reconnecting to allow this: the linked ${label} account hasn't allowed changing the stream's info.` };
  }
  return link;
}
