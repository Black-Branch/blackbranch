// The read-only Matrix reader behind the Forums tab and Home's Active-threads
// widget. A SERVICE ACCOUNT, not the viewer: an ordinary member of
// the forum rooms with no powers, whose MAS compatibility token is one env
// line (MATRIX_READER_TOKEN). Forum rooms are DISCOVERED by the
// ROOM_TYPE state event (matrixNamespace.ts) across the rooms the reader has joined —
// never a hardcoded space id. Joining the reader to a room is the admin step
// that makes that forum public.
//
// Plain fetch against the constant local homeserver (publicAvatar.ts says
// why: no host to inject, and the SSRF guard's aliased imports would make this
// module unloadable under node --test). Relative `.ts` imports for the same
// reason.
//
// Failure shape: no token → ForumReaderUnavailable; an upstream non-2xx → a
// thrown Error. Neither is remembered (ttlCache leaves a rejected load
// uncached), so one blip is one failed request, not 60s of a blank tab.
//
// FRESHNESS — the one statement every answer derives from: which rooms are forums is decided by ONE
// discovery, trusted only while the live feed's since-based /sync request is alive AND holds a
// position taken strictly before that discovery began (any later change re-discovers at once), or
// for COLD_FORUMS_MS after it finished; else the next read re-discovers first, all concurrent reads
// sharing one. A room's posts, threads and media are as old as their own read (POSTS_TTL_MS at most,
// dropped at once on a change the feed reports or the site makes), and are served only for a room
// in that forum set. So the oldest fact an answer rests on: a minute for words and pictures, and for
// whether a room is a forum at all, a second unless the feed watched it the whole time.
//
// Signed-out MEDIA follows ONE written rule: "THE RULE for a visitor who is not signed in", above
// mediaKeysOf() below. Every change to what media() serves is checked against it.
import { createTtlCache } from "./ttlCache.ts";
import { titleFromContent, previewFromContent, tagsFromContent, thumbnailFromContent, descriptionFromContent } from "./matrixForum.ts";
import type { ForumRoomInfo, ForumPostView, ForumReplyView, ForumMessageParts, ForumAttachment } from "./forumModel.ts";
import type { ReactionInput } from "./matrixReactions.ts";
import { attachmentsByMessage, answersTo } from "./forumAttachments.ts";
import { readJsonCapped } from "./boundedBody.ts";
import { MXC_RE, sanitizeMatrixHtml, type MxNode, type ParserLike } from "./matrixHtml.ts";
import { JSDOM } from "jsdom";
import { stripReplyFallback } from "./stripReplyFallback.ts";
import { matrixBaseUrl, matrixServerName } from "./matrixConfig.ts";
import { ROOM_TYPE } from "./matrixNamespace.ts";
const PAGE = 100;
const MAX_EVENTS = 300;
const POSTS_TTL_MS = 60_000;
const ROOMS_TTL_MS = 5 * 60_000;
/** With no live feed running: how old a forum set a read may still trust (one page's burst of reads). */
const COLD_FORUMS_MS = 1_000;
const TIMEOUT_MS = 8000;
const MSG_FILTER = encodeURIComponent(JSON.stringify({ types: ["m.room.message", "m.sticker"] }));
const MAX_THREAD_CACHES = 200;
/** A thread's comments AND the reactions and edits on them. */
const MAX_THREAD_EVENTS = 1000;
/** A thread's reactions: one annotation read per message, this many at once, for this many messages. */
const ANNOTATION_READS = 6;
const MAX_REACTED = 200;
/** /sync for the live feed (forumLive.ts): only "something happened in this room" — its last ten timeline
 *  events (enough to see a state change; a fuller page says limited), no presence, receipts or account data. */
const SYNC_WAIT_MS = 25_000;
const MAX_SYNC_BYTES = 2 * 1024 * 1024;
/** State events whose change can change which rooms are forums a visitor may read (changes()). */
const FORUM_STATE = new Set<string>([...ROOM_TYPE.read, "m.room.join_rules", "m.room.history_visibility", "m.room.member", "m.space.child", "m.space.parent"]);
/** `first`: the first sync only takes the position — one event, and no rooms the reader left before
 *  (a reader that has left many would be over MAX_SYNC_BYTES, and the feed would never start). */
const syncFilter = (first: boolean) => ({
  presence: { types: [] }, account_data: { types: [] },
  room: { timeline: { limit: first ? 1 : 10 }, state: { types: [] }, ephemeral: { types: [] }, account_data: { types: [] }, include_leave: !first },
});

type RawUnsigned = {
  redacted_because?: unknown;
  "m.relations"?: {
    "m.thread"?: { count?: number; latest_event?: RawEvent; current_user_participated?: boolean };
    "m.replace"?: { content?: Record<string, unknown> };
  };
};
export type RawEvent = {
  event_id: string;
  sender: string;
  origin_server_ts: number;
  type: string;
  content: Record<string, unknown>;
  unsigned?: RawUnsigned;
  room_id?: string;
};
export type RawMember = { state_key: string; content: { displayname?: string; avatar_url?: string; membership?: string } };

/** A post as the reader sees it: everything but the per-viewer joins (score, own vote, pin) and the proxied thumbnail. */
export type ReaderPost = Omit<ForumPostView, "score" | "myVote" | "pinned" | "thumbnail"> & { thumbnailMxc: string | null };
/** The per-viewer parts (reactions' `mine`, votes) are joined by the route (forumJoins.ts). */
type ReaderParts = Omit<ForumMessageParts, "reactions">;
export type ReaderReply = Omit<ForumReplyView, "reactions" | "score" | "myVote"> & ReaderParts;
export type ReaderThread = {
  root: ReaderPost & ReaderParts & { description: string };
  replies: ReaderReply[];
  /** Every reaction in the thread, unaggregated: the route aggregates per viewer (matrixReactions.ts). */
  reactions: ReactionInput[];
  /** The room's power levels as the reader read them (null: unreadable — nobody is offered moderation). */
  power: PowerLevels | null;
};
export type PowerLevels = { users: Record<string, number>; usersDefault: number; redact: number };

export type ForumReader = {
  /** The forum rooms the reader has joined, cached 5 min. */
  rooms(): Promise<ForumRoomInfo[]>;
  /** One room's posts, cached 60s, single-flight. */
  posts(roomId: string): Promise<ReaderPost[]>;
  /** One thread, cached 60s; null when the event is not a post of that room. */
  thread(roomId: string, eventId: string): Promise<ReaderThread | null>;
  /** Who sent an event in a forum room, or null (not a forum room / not found).
   *  For the vote route's author lookup when the voter is not a member yet:
   *  the reader's view IS the public view. Not cached — the vote route is
   *  rate-limited per user. */
  sender(roomId: string, eventId: string): Promise<string | null>;
  /** Drop the room's posts snapshot and every thread of it (after a viewer posts). */
  invalidate(roomId: string): void;
  /** A forum picture for someone the homeserver would not serve (not signed in): fetched with the
   *  reader's token ONLY when the reader itself read that mxc in a forum room; else null. */
  media(op: string, server: string, mediaId: string, search: string, signal?: AbortSignal): Promise<Response | null>;
  /** One long-poll of the reader's /sync: the forum rooms that changed since `since` (their snapshots
   *  and threads dropped). `since` null = the first call: no rooms, just the position. */
  changes(since: string | null, signal: AbortSignal): Promise<{ next: string; rooms: string[] }>;
};

export class ForumReaderUnavailable extends Error {
  constructor(msg = "MATRIX_READER_TOKEN is not set") {
    super(msg);
    this.name = "ForumReaderUnavailable";
  }
}

type Content = Record<string, unknown>;
type Member = { name: string; avatar: string | null };

const localpart = (id: string) => id.replace(/^@/, "").replace(/:.*$/, "");

/** @test-only the reader's own member parser, exported so the fixture tests can drive it; the caches call it in-file. */
export function memberIndex(chunk: RawMember[]): Map<string, Member> {
  const m = new Map<string, Member>();
  for (const e of chunk) {
    if (!e?.state_key) continue;
    const dn = e.content?.displayname;
    const name = typeof dn === "string" && dn.trim() ? dn.trim() : localpart(e.state_key);
    const av = e.content?.avatar_url;
    const avatar = typeof av === "string" && av.startsWith("mxc://") ? av : null;
    m.set(e.state_key, { name, avatar });
  }
  return m;
}

function isRedacted(ev: RawEvent): boolean {
  if (ev.unsigned?.redacted_because) return true;
  // A redaction strips content; a message with neither body nor msgtype is one.
  return ev.type === "m.room.message" && typeof ev.content?.body !== "string" && ev.content?.msgtype === undefined;
}
function relType(c: Content): string | null {
  const rel = c["m.relates_to"] as { rel_type?: string } | undefined;
  return rel?.rel_type ?? null;
}
function threadRootOf(c: Content): string | null {
  const rel = c["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined;
  return rel?.rel_type === "m.thread" && rel.event_id ? rel.event_id : null;
}

/** The content to show: a bundled edit's m.new_content wins over the original.
 *  @test-only exported for the fixture and parity tests; the parsers call it in-file. */
export function effectiveContent(ev: RawEvent): Content {
  const rep = ev.unsigned?.["m.relations"]?.["m.replace"]?.content;
  if (!rep) return ev.content;
  const nc = rep["m.new_content"] as Content | undefined;
  if (nc && typeof nc === "object") return nc;
  const strip = (v: unknown) => (typeof v === "string" ? v.replace(/^\* /, "") : v);
  return { ...rep, body: strip(rep.body), formatted_body: strip(rep.formatted_body) };
}

function who(members: Map<string, Member>, id: string): Member {
  return members.get(id) ?? { name: localpart(id), avatar: null };
}
function formattedOf(c: Content): string | null {
  return c.format === "org.matrix.custom.html" && typeof c.formatted_body === "string" ? c.formatted_body : null;
}

/** What a post shows when it was deleted but has comments: the thread keeps its place.
 *  @test-only exported so the fixture tests pin the word; the parsers use it in-file. */
export const REMOVED_TITLE = "[removed]";

const asInput = (ev: RawEvent) => ({ id: ev.event_id, sender: ev.sender, type: ev.type, content: ev.content });
const isMessage = (ev: RawEvent) => ev.type === "m.room.message" || ev.type === "m.sticker";

/** Top-level posts out of a page of raw events (replies, edits, reactions excluded; a deleted post is
 *  kept as "[removed]" only while it has comments).
 *  @test-only exported for the real-row fixture and the listPosts parity test; the snapshot cache calls it in-file. */
export function parsePosts(events: RawEvent[], members: Map<string, Member>, room: ForumRoomInfo): ReaderPost[] {
  const live = events.filter((ev) => isMessage(ev) && !isRedacted(ev));
  // A Discord message's later files are grouped under its first file — not comments.
  const grouped = attachmentsByMessage(live.map(asInput)).ids;
  // Replies seen on this page, for rooms/servers that bundle no aggregation.
  const seen = new Map<string, { count: number; grouped: number; lastTs: number }>();
  for (const ev of live) {
    const root = threadRootOf(ev.content);
    if (!root) continue;
    const s = seen.get(root) ?? { count: 0, grouped: 0, lastTs: 0 };
    if (grouped.has(ev.event_id)) s.grouped += 1;
    else s.count += 1;
    s.lastTs = Math.max(s.lastTs, ev.origin_server_ts);
    seen.set(root, s);
  }
  const out: ReaderPost[] = [];
  for (const ev of events) {
    if (!isMessage(ev)) continue;
    const removed = isRedacted(ev);
    const rt = relType(ev.content);
    if (rt === "m.thread" || rt === "m.replace" || rt === "m.annotation") continue;
    const bundled = ev.unsigned?.["m.relations"]?.["m.thread"];
    const s = seen.get(ev.event_id);
    const replyCount = Math.max((bundled?.count ?? 0) - (s?.grouped ?? 0), s?.count ?? 0, 0);
    if (removed && replyCount === 0) continue;
    const lastTs = Math.max(bundled?.latest_event?.origin_server_ts ?? 0, s?.lastTs ?? 0) || ev.origin_server_ts;
    if (removed) {
      out.push({
        roomId: room.roomId, roomName: room.name, id: ev.event_id, sender: "", senderName: "", senderAvatar: null,
        title: REMOVED_TITLE, preview: "", body: "", formatted: null, tags: [], thumbnailMxc: null,
        replyCount, lastTs, postedTs: ev.origin_server_ts, removed: true,
      });
      continue;
    }
    const c = effectiveContent(ev);
    const m = who(members, ev.sender);
    out.push({
      roomId: room.roomId,
      roomName: room.name,
      id: ev.event_id,
      sender: ev.sender,
      senderName: m.name,
      senderAvatar: m.avatar,
      title: titleFromContent(c),
      preview: previewFromContent(c),
      body: typeof c.body === "string" ? c.body : "",
      formatted: formattedOf(c),
      tags: tagsFromContent(c),
      thumbnailMxc: thumbnailFromContent(ev.type, c),
      replyCount,
      lastTs,
      postedTs: ev.origin_server_ts,
      removed: false,
    });
  }
  return out;
}

// The content keys a row reads (messageRowParts.tsx). Anything else an event carries stays out of
// the payload; an `info` object past a few KB is dropped (it is only sizes and a thumbnail).
const ROW_KEYS = ["msgtype", "body", "format", "formatted_body", "url", "filename", "info"] as const;
const MAX_INFO_JSON = 4096;

/** @test-only exported for the fixture tests; the parsers call it in-file.
 *  A reply's quote fallback (its `> ` lines and <mx-reply>) is cut: it holds the words it answered
 *  as they were then — perhaps since edited away or deleted. The page quotes the comment as it is now. */
export function rowContent(c: Content, isReply = false): Content {
  const out: Content = {};
  for (const k of ROW_KEYS) {
    const v = c[k];
    if (v === undefined) continue;
    if (k === "info") {
      if (v && typeof v === "object" && JSON.stringify(v).length <= MAX_INFO_JSON) out.info = v;
      continue;
    }
    if (typeof v === "string") out[k] = v;
  }
  if (isReply) {
    if (typeof out.body === "string") out.body = stripReplyFallback(out.body);
    if (typeof out.formatted_body === "string") out.formatted_body = out.formatted_body.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, "");
  }
  return out;
}

const replaceTarget = (ev: RawEvent): string | null => {
  const rel = ev.content["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined;
  return rel?.rel_type === "m.replace" && typeof rel.event_id === "string" ? rel.event_id : null;
};

/** Edits among the related events: newest first wins, and ONLY an edit by the message's own sender —
 *  a /relations page carries anyone's m.replace, unlike the homeserver's bundled one. */
function editsBySender(related: RawEvent[], senderOf: (id: string) => string | undefined): Map<string, Content> {
  const best = new Map<string, { ts: number; content: Content }>();
  for (const ev of related) {
    if (ev.type !== "m.room.message" || isRedacted(ev)) continue;
    const target = replaceTarget(ev);
    if (!target || senderOf(target) !== ev.sender) continue;
    const nc = ev.content["m.new_content"];
    if (!nc || typeof nc !== "object") continue;
    const prev = best.get(target);
    if (!prev || ev.origin_server_ts > prev.ts) best.set(target, { ts: ev.origin_server_ts, content: nc as Content });
  }
  return new Map([...best].map(([k, v]) => [k, v.content]));
}

function partsOf(ev: RawEvent, edit: Content | undefined, grouped: Map<string, string[]>, byId: Map<string, RawEvent>): ReaderParts {
  const bundled = ev.unsigned?.["m.relations"]?.["m.replace"];
  const shown = edit ?? effectiveContent(ev);
  const edited = !!edit || !!bundled;
  const attachments: ForumAttachment[] = (grouped.get(ev.event_id) ?? [])
    .map((id) => byId.get(id))
    .filter((e): e is RawEvent => !!e)
    .map((e) => ({ id: e.event_id, content: rowContent(effectiveContent(e)) }));
  // The words an edit replaced are not carried: whoever edited them away expects them gone from view.
  return {
    content: rowContent(shown, answersTo(ev.content) !== null),
    edited,
    attachments,
  };
}

/** A thread from its root and the events related to it (`/relations?recurse=true`: the comments,
 *  reactions on the root and on comments, and edits). Null when the root is not a post, or was
 *  deleted and has no comments left.
 *  @test-only exported for the fixture tests; the thread cache calls it in-file. */
export function parseThread(rootRaw: RawEvent, related: RawEvent[], members: Map<string, Member>, room: ForumRoomInfo, power: PowerLevels | null): ReaderThread | null {
  const rootRel = relType(rootRaw.content);
  if (!isMessage(rootRaw) || rootRel === "m.thread" || rootRel === "m.replace" || rootRel === "m.annotation") return null;
  const msgs = related.filter((ev) => isMessage(ev) && !isRedacted(ev) && threadRootOf(ev.content) === rootRaw.event_id);
  const byId = new Map<string, RawEvent>([[rootRaw.event_id, rootRaw], ...msgs.map((m) => [m.event_id, m] as const)]);
  const removed = isRedacted(rootRaw);
  const grouping = attachmentsByMessage((removed ? msgs : [rootRaw, ...msgs]).map(asInput));
  const edits = editsBySender(related, (id) => byId.get(id)?.sender);
  const comments = msgs.filter((m) => !grouping.ids.has(m.event_id)).sort((a, b) => a.origin_server_ts - b.origin_server_ts);
  if (removed && comments.length === 0) return null;

  const replies: ReaderReply[] = comments.map((ev) => {
    const parts = partsOf(ev, edits.get(ev.event_id), grouping.of, byId);
    const m = who(members, ev.sender);
    return {
      id: ev.event_id, sender: ev.sender, senderName: m.name, senderAvatar: m.avatar,
      body: typeof parts.content.body === "string" ? parts.content.body : "",
      formatted: formattedOf(parts.content), ts: ev.origin_server_ts,
      replyTo: answersTo(ev.content),
      ...parts,
    };
  });
  const last = replies[replies.length - 1];
  const lastTs = last ? Math.max(last.ts, rootRaw.origin_server_ts) : rootRaw.origin_server_ts;
  let root: ReaderThread["root"];
  if (removed) {
    root = {
      roomId: room.roomId, roomName: room.name, id: rootRaw.event_id, sender: "", senderName: "", senderAvatar: null,
      title: REMOVED_TITLE, preview: "", body: "", formatted: null, tags: [], thumbnailMxc: null,
      replyCount: replies.length, lastTs, postedTs: rootRaw.origin_server_ts, removed: true,
      content: {}, edited: false, attachments: [], description: "",
    };
  } else {
    const post = parsePosts([rootRaw], members, room)[0];
    if (!post) return null;
    const editedRoot = edits.get(rootRaw.event_id);
    const shown = editedRoot ?? effectiveContent(rootRaw);
    root = {
      ...post,
      ...(editedRoot ? {
        title: titleFromContent(shown), preview: previewFromContent(shown), tags: tagsFromContent(shown),
        body: typeof shown.body === "string" ? shown.body : "", formatted: formattedOf(shown),
        thumbnailMxc: thumbnailFromContent(rootRaw.type, shown),
      } : {}),
      replyCount: replies.length,
      lastTs: Math.max(post.lastTs, lastTs),
      ...partsOf(rootRaw, editedRoot, grouping.of, byId),
      description: descriptionFromContent(shown),
    };
  }

  const reactions: ReactionInput[] = related
    .filter((ev) => ev.type === "m.reaction")
    .map((ev) => ({ type: ev.type, redacted: isRedacted(ev) || !!ev.unsigned?.redacted_because, content: ev.content, sender: ev.sender, id: ev.event_id }));
  return { root, replies, reactions, power };
}

// ── THE RULE for a visitor who is not signed in (the homeserver serves media to accounts only) ──
// The reader fetches an mxc for them ONLY when ALL of these hold, decided at the moment of asking:
//   1. it is on OUR homeserver (never a relay for another server; remote media shows signed in,
//      through the person's own session);
//   2. its UPLOADER is known to be the sender of a live, non-redacted MESSAGE in a forum room the
//      visitor may read NOW (the discovered forum set, re-read; a read no older than a read lives);
//   3. it is that message's own file or thumbnail, or a custom emoji the page RENDERS from that
//      message — read through the page's own reading: the same row content (rowContent: a reply's
//      quoted fallback cut) through the same sanitizer (sanitizeMatrixHtml, here with jsdom's parser),
//      the <img data-mx-emoticon> nodes it keeps. Never a second parse of the raw markup.
// Naming an mxc grants nothing: any account can name anyone's upload in a url, a thumbnail_url, an
// <img> or a reaction's key. Reactions are never a source: a reaction-only custom emoji shows its
// :shortcode: signed out (ReactionPicker MxcReactionKey). Without the homeserver's admin media API (the
// site holds no admin credential) the site can know an upload's owner for ONE kind of sender: this
// server's Discord bridge, which uploads every file it sends (OOYE's d2m: read in 3.7 for task 77's report, and
// again in 3.8.3, where matrix/file.js still does the upload itself and only how it fetches the file changed).
// Which accounts are the bridge's is decided by the matcher built FROM the user pattern the bridge's
// registration reports EXCLUSIVE (bridgeNamespace.ts bridgeTrust: our server AND that pattern; no
// knowledge → no matcher → nothing served). So Discord-origin pictures and emoji are public, as their
// words are; a site account's pictures show to signed-in readers only ("Sign in to see it"). An edit
// never widens this: an m.replace event is never a source, and an edit's content is never read for media.
// A member's profile picture is not forum media either (a profile can name any mxc).
const MEDIA_MSGTYPES = new Set(["m.image", "m.video", "m.audio", "m.file"]);
const MAX_EMOJI_PER_EVENT = 20;
const RENDERED_MEDIA = /^\/api\/matrix\/media\/download\/([^/]+)\/([^/?#]+)$/;

let jsdomParser: ParserLike | null = null;
function serverParser(): ParserLike {
  jsdomParser ??= new new JSDOM("").window.DOMParser();
  return jsdomParser;
}

/** The media these messages show, each with the accounts that sent it (THE RULE, point 3), from
 *  senders on our own server only. media() keeps a key only when one of its senders is the bridge's
 *  (point 2) by the matcher it holds at that moment. @test-only exported so the one-reading test feeds
 *  the renderer and this the same text. */
export function mediaKeysOf(events: RawEvent[], serverName: string): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  for (const ev of events) {
    if (!isMessage(ev) || isRedacted(ev) || relType(ev.content) === "m.replace") continue;
    if (typeof ev.sender !== "string" || ev.sender.slice(ev.sender.indexOf(":") + 1) !== serverName) continue;
    const add = (server: string, id: string) => {
      const k = `${server}/${id}`;
      const s = keys.get(k) ?? new Set<string>();
      s.add(ev.sender);
      keys.set(k, s);
    };
    const addMxc = (v: unknown) => {
      const m = typeof v === "string" ? v.match(MXC_RE) : null;
      if (m) add(m[1]!, m[2]!);
    };
    const c = ev.content;
    if (ev.type === "m.sticker" || MEDIA_MSGTYPES.has(c.msgtype as string)) {
      addMxc(c.url);
      addMxc((c.info as { thumbnail_url?: unknown } | undefined)?.thumbnail_url);
    }
    const shown = rowContent(c, answersTo(c) !== null);
    if (shown.format !== "org.matrix.custom.html" || typeof shown.formatted_body !== "string") continue;
    let n = 0;
    const walk = (nodes: MxNode[]) => {
      for (const node of nodes) {
        if (node.t !== "el" || n >= MAX_EMOJI_PER_EVENT) continue;
        if (node.tag === "img" && node.attrs.emote && typeof node.attrs.src === "string") {
          const m = node.attrs.src.match(RENDERED_MEDIA);
          if (m) { n++; add(m[1]!, m[2]!); }
        }
        walk(node.children);
      }
    };
    walk(sanitizeMatrixHtml(shown.formatted_body, serverParser()).nodes);
  }
  return keys;
}

function parsePower(raw: unknown): PowerLevels | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { users?: unknown; users_default?: unknown; redact?: unknown };
  const users: Record<string, number> = {};
  if (r.users && typeof r.users === "object") {
    for (const [k, v] of Object.entries(r.users as Record<string, unknown>)) if (typeof v === "number") users[k] = v;
  }
  return {
    users,
    usersDefault: typeof r.users_default === "number" ? r.users_default : 0,
    redact: typeof r.redact === "number" ? r.redact : 50,
  };
}

/** @test-only the factory, exported so tests inject a fake fetch and clock; product code uses the `forumReader` singleton below. */
export function createForumReader({
  token, fetch: f = globalThis.fetch, now = Date.now, base = matrixBaseUrl(), serverName = matrixServerName(),
  bridgeTrust = async () => null,
}: {
  token: string | null; fetch?: typeof globalThis.fetch; now?: () => number; base?: string; serverName?: string;
  /** "This account IS the bridge's", built from the user pattern its registration reports EXCLUSIVE
   *  (bridgeNamespace.ts bridgeTrust). Absent, null or failing: no Discord media is served signed out. */
  bridgeTrust?: () => Promise<((userId: string) => boolean) | null>;
}): ForumReader {
  const enc = encodeURIComponent;
  async function raw(path: string): Promise<Response> {
    if (!token) throw new ForumReaderUnavailable();
    return f(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  }
  async function get<T>(path: string): Promise<T> {
    const res = await raw(path);
    if (!res.ok) throw new Error(`matrix ${res.status} for ${path.split("?")[0]}`);
    return res.json() as Promise<T>;
  }
  async function getOr404<T>(path: string): Promise<T | null> {
    const res = await raw(path);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`matrix ${res.status} for ${path.split("?")[0]}`);
    return res.json() as Promise<T>;
  }

  // The media a visitor who is not signed in may load (mediaKeysOf): rebuilt from each read of a room's
  // posts and of a thread — never only added to — and dropped with that read (a redaction seen on
  // /sync, the site's own refresh after an action, a full thread cache). Judged against a FRESH read
  // at request time (media() below), so an unwatched deletion is caught within a read's life, and a
  // restart starts empty.
  type MediaRead = { roomId: string; at: number; keys: Map<string, Set<string>>; reread: () => Promise<unknown> };
  const roomMedia = new Map<string, MediaRead>();
  const threadMedia = new Map<string, MediaRead>();
  const fresh = (m: MediaRead) => now() - m.at < POSTS_TTL_MS;
  // A read that began before a drop must not put back what the drop took away.
  const epochs = new Map<string, number>();
  const epochOf = (roomId: string) => epochs.get(roomId) ?? 0;
  function dropMedia(roomId: string) {
    epochs.set(roomId, epochOf(roomId) + 1);
    roomMedia.delete(roomId);
    for (const k of threadMedia.keys()) if (k.startsWith(`${roomId}\u0000`)) threadMedia.delete(k);
  }


  // ── FRESHNESS (the reader's one statement; see the file's header) ──
  // An answer about which rooms are forums rests on ONE discovery, and that discovery is trusted only
  // while one of these is true:
  //   WATCHED — the live feed's since-based /sync request is in flight right now, and the position it
  //     watches from was taken strictly BEFORE that discovery began (so any change after its read
  //     is reported, and re-discovers at once);
  //   COLD — it finished no more than COLD_FORUMS_MS ago.
  // Otherwise the next read re-discovers first. Concurrent reads share ONE pending discovery; a
  // discovery a change superseded never becomes the trusted set.
  let discoveryGen = 0;
  let pendingGen: number | null = null;
  let trusted: { gen: number; startedAt: number; finishedAt: number } | null = null;
  let positionFrom: number | null = null; // when the request that took the feed's position began
  let watchRequests = 0; // since-based /sync requests in flight
  const watched = () => watchRequests > 0 && positionFrom !== null && trusted !== null && trusted.startedAt > positionFrom;
  const cold = () => trusted !== null && now() - trusted.finishedAt <= COLD_FORUMS_MS;
  /** A change (or a stale set): drop the set; a discovery already running for it is superseded. */
  function dropForums() {
    discoveryGen += 1;
    pendingGen = null;
    trusted = null;
    roomsCache.invalidate();
  }
  function forumsNow(): Promise<ForumRoomInfo[]> {
    if (pendingGen === null && !watched() && !cold()) dropForums();
    return roomsCache.get();
  }
  const roomsCache = createTtlCache<ForumRoomInfo[]>({ ttlMs: ROOMS_TTL_MS, now, load: async () => {
    const gen = discoveryGen;
    const startedAt = now();
    pendingGen = gen;
    try {
      const { joined_rooms } = await get<{ joined_rooms: string[] }>("/_matrix/client/v3/joined_rooms");
      const infos = await Promise.all((joined_rooms ?? []).map(async (roomId) => {
        // Product name first; the legacy flag is read only when the room has no product one
        // (same rule as matrixRooms.isForumRoom — a cleared flag, {}, counts as none).
        let type: unknown;
        for (const name of ROOM_TYPE.read) {
          type = (await getOr404<{ type?: unknown }>(`/_matrix/client/v3/rooms/${enc(roomId)}/state/${name}/`))?.type;
          if (typeof type === "string") break;
        }
        if (type !== "forum") return null;
        const n = await getOr404<{ name?: string }>(`/_matrix/client/v3/rooms/${enc(roomId)}/state/m.room.name/`);
        return { roomId, name: typeof n?.name === "string" && n.name ? n.name : roomId };
      }));
      if (gen === discoveryGen) trusted = { gen, startedAt, finishedAt: now() };
      return { data: infos.filter((x): x is ForumRoomInfo => x !== null), cacheable: true };
    } finally {
      if (pendingGen === gen) pendingGen = null;
    }
  } });

  /** Only a DISCOVERED forum room is ever read: the join is the admin step that
   *  makes a forum public, and an undiscovered id must not become a
   *  cache entry or a token-bearing fetch. A discovery failure
   *  rejects, as any reader failure does — never "unknown". */
  async function isForum(roomId: string): Promise<boolean> {
    return (await forumsNow()).some((r) => r.roomId === roomId);
  }

  async function roomInfo(roomId: string): Promise<ForumRoomInfo> {
    // Discovery failing must not sink a read of a room we were asked about by id.
    const rooms = await roomsCache.get().catch(() => [] as ForumRoomInfo[]);
    return rooms.find((r) => r.roomId === roomId) ?? { roomId, name: roomId };
  }

  type Snapshot = { posts: ReaderPost[]; members: Map<string, Member> };
  const snapshots = new Map<string, ReturnType<typeof createTtlCache<Snapshot>>>();
  function snapshotOf(roomId: string) {
    let c = snapshots.get(roomId);
    if (!c) {
      c = createTtlCache<Snapshot>({ ttlMs: POSTS_TTL_MS, now, load: async () => {
        const startedAt = epochOf(roomId);
        const [membersRes, room] = await Promise.all([
          get<{ chunk: RawMember[] }>(`/_matrix/client/v3/rooms/${enc(roomId)}/members?membership=join`),
          roomInfo(roomId),
        ]);
        const members = memberIndex(membersRes.chunk ?? []);
        const events: RawEvent[] = [];
        let from: string | undefined;
        do {
          const page = await get<{ chunk: RawEvent[]; end?: string }>(
            `/_matrix/client/v3/rooms/${enc(roomId)}/messages?dir=b&limit=${PAGE}&filter=${MSG_FILTER}${from ? `&from=${enc(from)}` : ""}`,
          );
          events.push(...(page.chunk ?? []));
          from = page.end;
        } while (from && events.length < MAX_EVENTS);
        if (epochOf(roomId) === startedAt) roomMedia.set(roomId, { roomId, at: now(), keys: mediaKeysOf(events, serverName), reread: () => snapshotOf(roomId).get() });
        return { data: { posts: parsePosts(events, members, room), members }, cacheable: true };
      } });
      snapshots.set(roomId, c);
    }
    return c;
  }

  const threads = new Map<string, ReturnType<typeof createTtlCache<ReaderThread | null>>>();
  function threadCache(roomId: string, eventId: string) {
    const key = `${roomId}\u0000${eventId}`;
    let c = threads.get(key);
    if (!c) {
      if (threads.size > MAX_THREAD_CACHES) { threads.clear(); threadMedia.clear(); }
      c = createTtlCache<ReaderThread | null>({ ttlMs: POSTS_TTL_MS, now, load: async () => {
        const startedAt = epochOf(roomId);
        const [rootRaw, snap] = await Promise.all([
          getOr404<RawEvent>(`/_matrix/client/v3/rooms/${enc(roomId)}/event/${enc(eventId)}`),
          snapshotOf(roomId).get(),
        ]);
        if (!rootRaw) return { data: null, cacheable: true };
        const [room, powerRaw] = await Promise.all([
          roomInfo(roomId),
          getOr404<unknown>(`/_matrix/client/v3/rooms/${enc(roomId)}/state/m.room.power_levels/`).catch(() => null),
        ]);
        // recurse: the comments, and the reactions and edits on each of them, in one paged read.
        const related: RawEvent[] = [];
        let from: string | undefined;
        do {
          const page = await get<{ chunk: RawEvent[]; next_batch?: string }>(
            `/_matrix/client/v1/rooms/${enc(roomId)}/relations/${enc(eventId)}?dir=f&recurse=true&limit=${PAGE}${from ? `&from=${enc(from)}` : ""}`,
          );
          related.push(...(page.chunk ?? []));
          from = page.next_batch;
        } while (from && related.length < MAX_THREAD_EVENTS);
        // Reactions from each message's OWN annotation read: Synapse's recursive read lags behind a
        // reaction on a comment (measured on the pair: a reaction the homeserver refused as a duplicate
        // was missing from it). One read per message, ANNOTATION_READS at a time, MAX_REACTED messages.
        const ids = [rootRaw.event_id, ...related
          .filter((ev) => isMessage(ev) && !isRedacted(ev) && threadRootOf(ev.content) === rootRaw.event_id)
          .map((ev) => ev.event_id)].slice(0, MAX_REACTED);
        const reacts: RawEvent[] = [];
        for (let i = 0; i < ids.length; i += ANNOTATION_READS) {
          const pages = await Promise.all(ids.slice(i, i + ANNOTATION_READS).map((id) =>
            get<{ chunk: RawEvent[] }>(`/_matrix/client/v1/rooms/${enc(roomId)}/relations/${enc(id)}/m.annotation?limit=${PAGE}`)));
          for (const pg of pages) reacts.push(...(pg.chunk ?? []).filter((ev) => ev?.type === "m.reaction"));
        }
        const once = new Map(reacts.map((ev) => [ev.event_id, ev]));
        const data = parseThread(rootRaw, [...related.filter((ev) => ev.type !== "m.reaction"), ...once.values()], snap.members, room, parsePower(powerRaw));
        if (data && epochOf(roomId) === startedAt) {
          threadMedia.set(key, { roomId, at: now(), keys: mediaKeysOf([rootRaw, ...related], serverName), reread: () => threadCache(roomId, eventId).get() });
        }
        return { data, cacheable: true };
      } });
      threads.set(key, c);
    }
    return c;
  }

  return {
    rooms: () => forumsNow(),
    posts: async (roomId) => ((await isForum(roomId)) ? (await snapshotOf(roomId).get()).posts : []),
    thread: async (roomId, eventId) => ((await isForum(roomId)) ? threadCache(roomId, eventId).get() : null),
    sender: async (roomId, eventId) => {
      if (!(await isForum(roomId))) return null;
      const ev = await getOr404<RawEvent>(`/_matrix/client/v3/rooms/${enc(roomId)}/event/${enc(eventId)}`);
      return typeof ev?.sender === "string" ? ev.sender : null;
    },
    invalidate(roomId) {
      snapshots.get(roomId)?.invalidate();
      for (const k of threads.keys()) if (k.startsWith(`${roomId}\u0000`)) threads.delete(k);
      dropMedia(roomId);
    },
    media: async (op, server, mediaId, search, signal = AbortSignal.timeout(TIMEOUT_MS)) => {
      if (!token || server !== serverName || (op !== "download" && op !== "thumbnail")) return null;
      // The whole rule rests on one fact: only the bridge can be a bridge-shaped account here. Without
      // positive knowledge of it, nothing (THE RULE, "known uploader").
      const isBridge = await bridgeTrust().catch(() => null);
      if (!isBridge) return null;
      const want = `${server}/${mediaId}`;
      // Decided against the forums a visitor may read NOW: a room taken out of the forums takes its
      // pictures with it (and is never re-read for them).
      const forums = new Set((await forumsNow().catch(() => [] as ForumRoomInfo[])).map((r) => r.roomId));
      for (const id of new Set([...roomMedia.values(), ...threadMedia.values()].map((m) => m.roomId))) if (!forums.has(id)) dropMedia(id);
      const byBridge = (m: MediaRead) => [...(m.keys.get(want) ?? [])].some((sender) => isBridge(sender));
      const holding = [...roomMedia.values(), ...threadMedia.values()].filter(byBridge);
      if (holding.length === 0) return null;
      if (!holding.some(fresh)) {
        // Every read that showed it is older than a read lives: read again, then judge the new read.
        await Promise.all(holding.map((m) => m.reread().catch(() => null)));
        if (![...roomMedia.values(), ...threadMedia.values()].some((m) => fresh(m) && byBridge(m))) return null;
      }
      const res = await f(`${base}/_matrix/client/v1/media/${op}/${server}/${mediaId}${search}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "image/*,*/*" }, signal, cache: "no-store",
      }).catch(() => null);
      if (res && res.ok) return res;
      void res?.body?.cancel().catch(() => {});
      return null;
    },
    changes: async (since, signal) => {
      if (!token) throw new ForumReaderUnavailable();
      const filter = enc(JSON.stringify(syncFilter(!since)));
      const q = since ? `since=${enc(since)}&timeout=${SYNC_WAIT_MS}` : "timeout=0";
      type SyncRoom = { timeline?: { limited?: unknown; events?: { type?: unknown; state_key?: unknown }[] } };
      type SyncBody = { next_batch?: unknown; rooms?: { join?: Record<string, SyncRoom>; leave?: Record<string, unknown> } } | null;
      const requestStartedAt = now();
      // WATCHED (the freshness statement) holds only while a since-based request is alive.
      if (since) watchRequests += 1;
      let body: SyncBody;
      try {
        const res = await f(`${base}/_matrix/client/v3/sync?${q}&filter=${filter}&set_presence=offline`, {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(SYNC_WAIT_MS + TIMEOUT_MS)]), cache: "no-store",
        });
        if (!res.ok) { void res.body?.cancel().catch(() => {}); throw new Error(`matrix ${res.status} for /sync`); }
        body = (await readJsonCapped(res, MAX_SYNC_BYTES)) as SyncBody;
      } finally {
        if (since) watchRequests -= 1;
      }
      if (!body || typeof body.next_batch !== "string") throw new Error("matrix /sync: no next_batch");
      // A new position: changes from here on are reported. A set discovered before it is not watched.
      if (!since) {
        positionFrom = requestStartedAt;
        return { next: body.next_batch, rooms: [] };
      }
      const joined = Object.entries(body.rooms?.join ?? {});
      const left = Object.keys(body.rooms?.leave ?? {});
      // What makes a room a forum a visitor may read can change in the room itself: its type flag, its
      // join or history rules, a space link, a member's (the reader's own) membership, or the reader
      // leaving. Any such change — or a page too full to tell — re-reads the forum set NOW, not in 5 min.
      const changesWhatIsAForum = (r: SyncRoom) => r.timeline?.limited === true
        || (r.timeline?.events ?? []).some((e) => typeof e?.state_key === "string" && typeof e.type === "string" && FORUM_STATE.has(e.type));
      const before = new Set((await roomsCache.get()).map((r) => r.roomId));
      if (since && (left.length > 0 || joined.some(([, r]) => changesWhatIsAForum(r)))) dropForums();
      const after = new Set((await roomsCache.get()).map((r) => r.roomId));
      const touched = [...joined.filter(([, r]) => (r.timeline?.events?.length ?? 0) > 0).map(([id]) => id), ...left];
      const rooms = since ? [...new Set(touched)].filter((id) => before.has(id) || after.has(id)) : [];
      for (const id of rooms) {
        snapshots.get(id)?.invalidate();
        for (const k of threads.keys()) if (k.startsWith(`${id}\u0000`)) threads.delete(k);
        dropMedia(id);
      }
      return { next: body.next_batch, rooms };
    },
  };
}

/** The process-wide reader the routes use. */
export const forumReader: ForumReader = createForumReader({
  token: process.env.MATRIX_READER_TOKEN ?? null,
  bridgeTrust: () => import("./bridgeNamespace.ts").then((m) => m.bridgeTrust()),
});
