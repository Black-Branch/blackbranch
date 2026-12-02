// The forum mirror's way to the bridge's relay: the bridge's door (install/ooye/door.js,
// /v1/forum/*), with the door's own address rule, key, deadlines and size cap (discordDoor.ts
// askDoor). SERVER ONLY. Every answer is checked for its shape here: what the door says is never
// passed on as it came.
import { askDoor, type DoorConfig } from "../community/discordDoor.ts";
import { isUnicodeEmoji } from "./mirrorText.ts";
import type { CarriedFile, DiscordEmoji, DiscordFile, JanitorCounts, JanitorView, MediaOutcome, ForumChannel, MirrorTransport, ReactionEmoji, RelayAnswer, RelayConfig, RelayEvent, RelayFeature, RelayLimits, RelayStatus } from "./mirror.ts";

type Fetch = (input: string, init: RequestInit) => Promise<Response>;
const READ_MS = 10_000;
// A relay call may wait out one short Discord limit, then seat the person and send (each of its own
// calls has a 15 s deadline).
const SEND_MS = 60_000;
const SNOW = /^\d{17,20}$/;
const EVENT = /^\$[^\s]{1,255}$/;
const OUTCOMES = new Set(["refused", "limited", "unsure", "unreachable"]);
const WHYS = new Set(["notOurs", "noRecord", "tooMany", "ambiguous", "noEmoji", "expired"]);
const MXC = /^mxc:\/\/[^/\s]{1,255}\/[A-Za-z0-9_-]{1,255}$/;
/** The files a Matrix write carried (M1): Discord's id, the address on the homeserver, the size. */
const mediaFrom = (v: unknown): CarriedFile[] | undefined => (Array.isArray(v) ? v.slice(0, 10).flatMap((x: Record<string, unknown>) =>
  (x && SNOW.test(String(x.id ?? "")) && typeof x.mxc === "string" && MXC.test(x.mxc) ? [{ id: x.id as string, mxc: x.mxc, size: Number.isInteger(x.size) ? Math.max(0, x.size as number) : 0 }] : [])) : undefined);
const eventsFrom = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && EVENT.test(x)).slice(0, 10) : []);
const FEATURES = new Set<RelayFeature>(["files", "emoji", "reactions", "replies", "mediaDelete"]);
/** What the bridge may answer to a removal of a copied file (anything else: unreachable). */
const MEDIA_OUTCOMES = new Set<MediaOutcome>(["deleted", "gone", "notOurs", "unsupported", "notAllowed", "unreachable", "refused", "off", "limited"]);
/** The file types the site knows are safe to show (a relay naming another is not believed). */
const SAFE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/webm", "application/pdf", "text/plain"]);
const EMOJI_NAME = /^[A-Za-z0-9_]{1,32}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function answerFrom(j: unknown): RelayAnswer {
  const a = j as Record<string, unknown> | null;
  if (a?.ok === true) {
    return {
      ok: true,
      ...(SNOW.test(String(a.threadId ?? "")) ? { threadId: a.threadId as string } : {}),
      ...(SNOW.test(String(a.messageId ?? "")) ? { messageId: a.messageId as string } : {}),
      ...(EVENT.test(String(a.eventId ?? "")) ? { eventId: a.eventId as string } : {}),
      ...(typeof a.as === "string" && /^@[^\s:]{1,255}:\S{1,255}$/.test(a.as) ? { as: a.as } : {}),
      ...(typeof a.gone === "boolean" ? { gone: a.gone } : {}),
      // A post's removal that took its whole thread (install/ooye/forum.js): only a true is a yes.
      ...(a.whole === true ? { whole: true } : {}),
      ...(typeof a.reacted === "boolean" ? { reacted: a.reacted } : {}),
      ...(SNOW.test(String(a.webhookId ?? "")) ? { webhookId: a.webhookId as string } : {}),
      ...(Number.isInteger(a.files) ? { files: Math.max(0, a.files as number) } : {}),
      ...(Number.isInteger(a.skipped) ? { skipped: Math.max(0, a.skipped as number) } : {}),
      ...(Array.isArray(a.parts) ? { parts: eventsFrom(a.parts) } : {}),
      ...(mediaFrom(a.media) ? { media: mediaFrom(a.media) } : {}),
    };
  }
  const outcome = typeof a?.outcome === "string" && OUTCOMES.has(a.outcome) ? (a.outcome as "refused") : "unreachable";
  // The relay's cause, one of its three (what the admin card says rides on it).
  const why = typeof a?.why === "string" && WHYS.has(a.why) ? { why: a.why as "notOurs" } : {};
  // A Matrix write that stopped half way (S3) says what it wrote; every upload made for it (M1).
  const pa = a?.partial as Record<string, unknown> | null | undefined;
  const partial = pa && EVENT.test(String(pa.eventId ?? "")) ? { partial: { eventId: pa.eventId as string, as: typeof pa.as === "string" && /^@[^\s:]{1,255}:\S{1,255}$/.test(pa.as) ? pa.as : null, parts: eventsFrom(pa.parts), media: mediaFrom(pa.media) ?? [] } } : {};
  return { ok: false, outcome, ...why, ...partial };
}

const authorFrom = (v: unknown) => {
  const a = v as Record<string, unknown> | null;
  if (!a || !SNOW.test(String(a.id ?? ""))) return null;
  // The bridge account: null = the bridge has none for them; a missing or malformed one = unknown (undefined).
  const ghost = a.ghost === null ? null : typeof a.ghost === "string" && /^@[^\s:]{1,255}:\S{1,255}$/.test(a.ghost) ? a.ghost : undefined;
  return { id: a.id as string, username: str(a.username, 40), globalName: a.globalName ? str(a.globalName, 100) : null, nick: a.nick ? str(a.nick, 100) : null, bot: a.bot === true, ghost };
};
/** Task 78: a message's files, custom emoji, and a reaction's emoji, each checked for its shape. */
const filesFrom = (v: unknown): DiscordFile[] | undefined => (Array.isArray(v) ? v.slice(0, 10).flatMap((x: Record<string, unknown>) => (x && SNOW.test(String(x.id ?? "")) && typeof x.url === "string" ? [{
  id: x.id as string, filename: str(x.filename, 100), size: Number.isInteger(x.size) ? Math.max(0, x.size as number) : 0, contentType: typeof x.contentType === "string" ? x.contentType.slice(0, 100) : null,
  width: Number.isInteger(x.width) ? (x.width as number) : null, height: Number.isInteger(x.height) ? (x.height as number) : null,
  description: typeof x.description === "string" ? x.description.slice(0, 500) : null, url: x.url.slice(0, 2000),
}] : [])) : undefined);
const customEmoji = (x: Record<string, unknown> | null): DiscordEmoji | null => (x && SNOW.test(String(x.id ?? "")) && EMOJI_NAME.test(String(x.name ?? "")) ? { id: x.id as string, name: x.name as string, animated: x.animated === true } : null);
const emojiListFrom = (v: unknown): DiscordEmoji[] | undefined => (Array.isArray(v) ? v.slice(0, 20).map((x) => customEmoji(x as Record<string, unknown>)).filter((x): x is DiscordEmoji => x !== null) : undefined);
/** A reaction's emoji: a custom one, or a real Unicode emoji (no letters, no markup). */
const reactionFrom = (v: unknown): ReactionEmoji | null => {
  const x = v as Record<string, unknown> | null;
  if (!x) return null;
  if (typeof x.unicode === "string") return isUnicodeEmoji(x.unicode) ? { unicode: x.unicode } : null;
  return customEmoji(x);
};
const extrasFrom = (e: Record<string, unknown>) => {
  const files = filesFrom(e.files), emoji = emojiListFrom(e.emoji);
  return { ...(files ? { files } : {}), ...(emoji ? { emoji } : {}), ...(SNOW.test(String(e.replyTo ?? "")) ? { replyTo: e.replyTo as string } : {}) };
};
const tagsFrom = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && SNOW.test(x)).slice(0, 5) : []);

/** One event as the relay says it → the shape the mirror reads, or null. */
function eventFrom(v: unknown): RelayEvent | null {
  const e = v as Record<string, unknown> | null;
  if (!e || !Number.isInteger(e.seq) || !SNOW.test(String(e.threadId ?? ""))) return null;
  const base = { seq: e.seq as number, threadId: e.threadId as string };
  const msg = SNOW.test(String(e.messageId ?? "")) ? (e.messageId as string) : null;
  const n = Number.isInteger(e.attachments) ? Math.min(Math.max(e.attachments as number, 0), 20) : 0;
  switch (e.kind) {
    case "post": { const author = authorFrom(e.author); return author ? { ...base, kind: "post", title: str(e.title, 100), tags: tagsFrom(e.tags), author, content: str(e.content, 4000), attachments: n, ...extrasFrom(e) } : null; }
    case "comment": { const author = authorFrom(e.author); return author && msg ? { ...base, kind: "comment", messageId: msg, author, content: str(e.content, 4000), attachments: n, ...extrasFrom(e) } : null; }
    case "react": { const author = authorFrom(e.author); const emoji = reactionFrom(e.emoji); return author && msg && emoji && SNOW.test(String(e.userId ?? "")) && author.id === e.userId ? { ...base, kind: "react", messageId: msg, userId: e.userId as string, emoji, author } : null; }
    case "unreact": { const emoji = reactionFrom(e.emoji); return msg && emoji && SNOW.test(String(e.userId ?? "")) ? { ...base, kind: "unreact", messageId: msg, userId: e.userId as string, emoji } : null; }
    case "unreact-all": { const emoji = e.emoji === undefined ? undefined : reactionFrom(e.emoji); return msg && emoji !== null ? { ...base, kind: "unreact-all", messageId: msg, ...(emoji ? { emoji } : {}) } : null; }
    case "edit": return msg ? { ...base, kind: "edit", messageId: msg, content: str(e.content, 4000), attachments: n } : null;
    case "delete": return msg ? { ...base, kind: "delete", messageId: msg } : null;
    case "retitle": return { ...base, kind: "retitle", title: str(e.title, 100), tags: tagsFrom(e.tags) };
    case "thread-delete": return { ...base, kind: "thread-delete" };
    default: return null;
  }
}

const JANITOR_KINDS = ["deleted", "gone", "notOurs", "limited", "notAllowed", "unsupported", "unreachable", "off"] as const;
/** The relay's report of its media janitor, field by field; anything else is null. */
function janitorFrom(v: unknown): JanitorView | null {
  const j = v as Record<string, unknown> | null;
  if (!j || typeof j !== "object") return null;
  const counts = (o: unknown) => Object.fromEntries(JANITOR_KINDS.map((k) => {
    const n = (o as Record<string, unknown> | null)?.[k];
    return [k, Number.isInteger(n) && (n as number) >= 0 ? Math.min(n as number, 1e6) : 0];
  })) as JanitorCounts;
  return {
    ready: j.ready === true, matches: j.matches === true,
    accountsProblem: typeof j.accountsProblem === "string" ? j.accountsProblem.slice(0, 200) : null,
    cap: Number.isInteger(j.cap) && (j.cap as number) > 0 ? (j.cap as number) : null,
    capHitAt: typeof j.capHitAt === "number" && Number.isFinite(j.capHitAt) ? j.capHitAt : null,
    hour: counts(j.hour), day: counts(j.day),
  };
}

function limitsFrom(v: unknown): RelayLimits | null {
  const l = v as Record<string, unknown> | null;
  if (!l || !Number.isInteger(l.fileMax) || !Number.isInteger(l.filesMax) || !Array.isArray(l.types)) return null;
  return { fileMax: Math.min(l.fileMax as number, 25 * 1024 * 1024), filesMax: Math.min(l.filesMax as number, 10), types: l.types.filter((t): t is string => typeof t === "string" && SAFE_TYPES.has(t)),
    // The relay's stated wait for the site (task 113a): only a positive whole number of ms.
    ...(Number.isInteger(l.siteWaitMs) && (l.siteWaitMs as number) > 0 ? { siteWaitMs: l.siteWaitMs as number } : {}) };
}

export function doorTransport(config: () => DoorConfig | null | "bad", f?: Fetch): MirrorTransport {
  const cfg = () => { const c = config(); return c && c !== "bad" ? c : null; };
  const get = async (p: string) => { const c = cfg(); return c ? askDoor(c, p, { method: "GET" }, READ_MS, f) : null; };
  const post = async (p: string, body: unknown, ms: number) => { const c = cfg(); return c ? askDoor(c, p, { method: "POST", body }, ms, f) : null; };
  return {
    async status(): Promise<RelayStatus | null> {
      const a = await get("/v1/forum");
      const j = a?.status === 200 ? (a.json as Record<string, unknown> | null) : null;
      if (!j) return null;
      const c = j.config as Record<string, unknown> | null;
      const g = j.gateway as Record<string, unknown> | null;
      return {
        config: c ? { channelId: SNOW.test(String(c.channelId ?? "")) ? (c.channelId as string) : null, guildId: SNOW.test(String(c.guildId ?? "")) ? (c.guildId as string) : null,
          roomId: typeof c.roomId === "string" ? c.roomId.slice(0, 255) : null, hubId: typeof c.hubId === "string" ? c.hubId.slice(0, 255) : null, on: c.on === true } : null,
        gateway: { state: str(g?.state, 20) || "unknown", words: str(g?.words, 200) },
        head: Number.isInteger(j.head) ? (j.head as number) : 0,
        lastEventAt: typeof j.lastEventAt === "number" ? j.lastEventAt : null,
        features: Array.isArray(j.features) ? j.features.filter((x): x is RelayFeature => FEATURES.has(x as RelayFeature)) : [],
        limits: limitsFrom(j.limits),
        emojiTable: typeof j.emojiTable === "string" ? j.emojiTable.slice(0, 100) : null,
        janitor: janitorFrom(j.janitor),
      };
    },
    async configure(c: RelayConfig) {
      const a = await post("/v1/forum/config", c, READ_MS);
      return a?.status === 200 && (a.json as { ok?: unknown } | null)?.ok === true;
    },
    async events(after: number) {
      // `reactions=1`: this site reads reaction events (an older site never asks, so never gets one).
      const a = await get(`/v1/forum/events?after=${Math.max(0, Math.floor(after))}&reactions=1`);
      const j = a?.status === 200 ? (a.json as Record<string, unknown> | null) : null;
      if (!j || !Number.isInteger(j.head) || !Array.isArray(j.events)) return null;
      const raw = j.events.slice(0, 500);
      const events = raw.map(eventFrom).filter((e): e is RelayEvent => e !== null);
      // The page's highest seq as the relay sent it (an older relay: the highest among its events).
      const seqs = raw.map((e: Record<string, unknown>) => (Number.isInteger(e?.seq) ? (e.seq as number) : 0));
      const last = Math.max(Number.isInteger(j.last) ? (j.last as number) : 0, ...seqs, 0);
      return { head: j.head as number, gap: j.gap === true, last, skipped: raw.length - events.length, events };
    },
    async mediaDelete(op) {
      const a = await post("/v1/forum/media/delete", op, SEND_MS);
      // An older door has no such route: "not offered" (nothing deleted, the card says so).
      if (a?.status === 404) return "notOffered";
      const o = a?.status === 200 ? (a.json as { outcome?: unknown } | null)?.outcome : null;
      return typeof o === "string" && MEDIA_OUTCOMES.has(o as MediaOutcome) ? (o as MediaOutcome) : "unreachable";
    },
    async discord(op) {
      const a = await post("/v1/forum/discord", op, SEND_MS);
      return a?.status === 200 ? answerFrom(a.json) : { ok: false, outcome: "unreachable" };
    },
    async matrix(op) {
      const a = await post("/v1/forum/matrix", op, SEND_MS);
      return a?.status === 200 ? answerFrom(a.json) : { ok: false, outcome: "unreachable" };
    },
    async channels(guildId: string): Promise<ForumChannel[] | null> {
      if (!SNOW.test(guildId)) return null;
      const a = await get(`/v1/forum/channels?guild=${guildId}`);
      const list = a?.status === 200 ? (a.json as { channels?: unknown } | null)?.channels : null;
      if (!Array.isArray(list)) return null;
      return list.slice(0, 200).flatMap((c: Record<string, unknown>) => (SNOW.test(String(c?.id ?? "")) ? [{
        id: c.id as string, name: str(c.name, 100),
        tags: (Array.isArray(c.tags) ? c.tags : []).slice(0, 20).flatMap((t: Record<string, unknown>) => (SNOW.test(String(t?.id ?? "")) ? [{ id: t.id as string, name: str(t.name, 20) }] : [])),
      }] : []));
    },
  };
}
