// The server-side forum reader, pinned on the SHAPE of real rows from a forum room (every key
// real; names, ids and bodies made up): an edited post, a threaded post, its reply, an image
// post, a redacted post and a member row.
import "./testInstallValues.ts"; // the test build's bridge template (which ids are Discord bridge accounts) — before the prefix below adds to it
import "./legacyNamespace.setup.test.ts"; // then: this suite pins read-both (a legacy prefix is set)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createForumReader, effectiveContent, memberIndex, parsePosts, parseThread, rowContent, mediaKeysOf, REMOVED_TITLE, ForumReaderUnavailable, type RawEvent, type RawMember } from "./forumReader.ts";
import { applyJoins, applyThreadJoins } from "./forumJoins.ts";
import { topThreads } from "./forumModel.ts";
import { isTrustedBridgeAccount } from "./bridgeTrust.ts";
import { sanitizeMatrixHtml, type MxNode } from "./matrixHtml.ts";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { listPosts } from "./matrixForum.ts";
import type { Room, MatrixEvent } from "matrix-js-sdk";

// A post that was EDITED: the bundled m.replace carries the new content.
const EDITED: RawEvent = {
  event_id: "$editedPost0000000000000000000000000000000001", sender: "@.wren.:example.org", origin_server_ts: 1789804104129, type: "m.room.message",
  content: { body: "# Example\nA documentary worth a look.", format: "org.matrix.custom.html", formatted_body: "<h1>Example</h1><p>A documentary worth a look.</p>", msgtype: "m.text" },
  unsigned: { "m.relations": { "m.replace": { content: { body: "* # Example\n\nA documentary worth a look (edited).", format: "org.matrix.custom.html", formatted_body: "* <h1>Example</h1><p>A documentary worth a look (edited).</p>", msgtype: "m.text", "m.new_content": { body: "# Example\n\nA documentary worth a look (edited).", format: "org.matrix.custom.html", formatted_body: "<h1>Example</h1><p>A documentary worth a look (edited).</p>", msgtype: "m.text" }, "m.relates_to": { rel_type: "m.replace", event_id: "$editedPost0000000000000000000000000000000001" } } } } },
};
// A post WITH a thread: the bundled m.thread carries count + latest_event.
const THREADED: RawEvent = {
  event_id: "$threadedPost00000000000000000000000000000002", sender: "@morgan:site.test", origin_server_ts: 1788735930619, type: "m.room.message",
  content: { body: "Stream lead-up videos\nA few ideas for the pre-stream.\n#ideas", "net.prior.forum.title": "Stream lead-up videos", "net.prior.forum.tags": ["ideas"], "net.prior.forum.body": "A few ideas for the pre-stream.", msgtype: "m.text" },
  unsigned: { "m.relations": { "m.thread": { count: 1, current_user_participated: false, latest_event: { event_id: "$threadReply000000000000000000000000000000003", sender: "@bram:site.test", origin_server_ts: 1788746815623, type: "m.room.message", content: { body: "https://www.youtube.com/watch?v=w5KnFmKjFTA this one first probably for the lead-up", msgtype: "m.text", "m.relates_to": { rel_type: "m.thread", event_id: "$threadedPost00000000000000000000000000000002", is_falling_back: true, "m.in_reply_to": { event_id: "$threadedPost00000000000000000000000000000002" } } } } } } },
};
// The reply itself, as /messages and /relations both return it.
const REPLY: RawEvent = {
  event_id: "$threadReply000000000000000000000000000000003", sender: "@bram:site.test", origin_server_ts: 1788746815623, type: "m.room.message",
  content: { body: "https://www.youtube.com/watch?v=w5KnFmKjFTA this one first probably for the lead-up", msgtype: "m.text", "m.relates_to": { rel_type: "m.thread", event_id: "$threadedPost00000000000000000000000000000002", is_falling_back: true, "m.in_reply_to": { event_id: "$threadedPost00000000000000000000000000000002" } } },
  unsigned: { membership: "join" } as RawEvent["unsigned"],
};
// An image post (real content keys: body is the filename, url is the mxc).
const IMAGE: RawEvent = { event_id: "$img", sender: "@pebble:site.test", origin_server_ts: 1788700000000, type: "m.room.message", content: { body: "screenshot.png", filename: "screenshot.png", msgtype: "m.image", url: "mxc://site.test/AbC123", info: { w: 800, h: 600, mimetype: "image/png", size: 1234 } } };
// A redacted post (spec shape: empty content, unsigned.redacted_because).
const REDACTED: RawEvent = { event_id: "$gone", sender: "@x:site.test", origin_server_ts: 1788600000000, type: "m.room.message", content: {}, unsigned: { redacted_because: { type: "m.room.redaction", sender: "@casey:site.test" } } };
// One real member row.
const MEMBER: RawMember = { state_key: "@pebble:site.test", content: { displayname: "pebblehook", membership: "join" } };

const ROOM = { roomId: "!forumRoom0000000000000000000000000000000004", name: "Content" };
const members = memberIndex([MEMBER, { state_key: "@morgan:site.test", content: { displayname: "morgan", avatar_url: "mxc://site.test/av1", membership: "join" } }]);

test("effectiveContent: an edited post reads its m.new_content; an unedited one its content", () => {
  assert.equal((effectiveContent(EDITED).body as string).startsWith("# Example"), true);
  assert.match(effectiveContent(EDITED).body as string, /\(edited\)/);
  assert.doesNotMatch(effectiveContent(EDITED).formatted_body as string, /^\* /);
  assert.equal(effectiveContent(THREADED), THREADED.content);
});

test("parsePosts: replies, redactions and edits are not posts; counts and times come from the bundled thread", () => {
  const posts = parsePosts([REPLY, THREADED, EDITED, IMAGE, REDACTED], members, ROOM);
  assert.deepEqual(posts.map((p) => p.id), [THREADED.event_id, EDITED.event_id, IMAGE.event_id]);
  const t = posts[0]!;
  assert.equal(t.title, "Stream lead-up videos");
  assert.deepEqual(t.tags, ["ideas"]);
  assert.equal(t.preview, "A few ideas for the pre-stream.");
  assert.equal(t.replyCount, 1);
  assert.equal(t.lastTs, 1788746815623, "latest_event's time");
  assert.equal(t.postedTs, 1788735930619);
  assert.equal(t.senderName, "morgan");
  assert.equal(t.senderAvatar, "mxc://site.test/av1");
  assert.equal(t.roomName, "Content");
  const e = posts[1]!;
  assert.equal(e.title, "Example");
  assert.match(e.preview, /\(edited\)/, "the edit is what the reader shows");
  assert.equal(e.senderName, ".wren.", "no member row → the localpart");
  assert.equal(posts[2]!.thumbnailMxc, "mxc://site.test/AbC123");
  assert.equal(posts[2]!.senderName, "pebblehook");
});

test("Home's Active threads: an image post's picture is its own file through the media proxy, as the Forums tab's; a text post and a removed one have none", () => {
  const removed: RawEvent = { ...IMAGE, event_id: "$imgGone", content: {}, unsigned: { redacted_because: { sender: "@pebble:site.test" }, "m.relations": { "m.thread": { count: 1, latest_event: REPLY } } } };
  const none = { scores: new Map<string, number>(), myVotes: new Map<string, -1 | 1>(), pins: new Set<string>() };
  const rows = topThreads(parsePosts([THREADED, IMAGE, removed], members, ROOM).map((p) => applyJoins(p, none)), 8);
  const picture = new Map(rows.map((t) => [t.eventId, t.picture]));
  // The proxy decides for each viewer (THE RULE above): a signed-out visitor is refused a site account's upload.
  assert.equal(picture.get(IMAGE.event_id), "/api/matrix/media/thumbnail/site.test/AbC123?width=256&height=256&method=crop");
  assert.equal(picture.get(THREADED.event_id), null, "a text post: no picture");
  assert.equal(picture.get("$imgGone"), null, "a removed post shows no picture");
});

test("parsePosts counts replies seen in the page when the server bundles nothing", () => {
  const bare: RawEvent = { ...THREADED, unsigned: {} };
  const posts = parsePosts([REPLY, bare], members, ROOM);
  assert.equal(posts[0]!.replyCount, 1);
  assert.equal(posts[0]!.lastTs, REPLY.origin_server_ts);
});

// ── A thread from /relations?recurse=true: comments, reactions and edits in one read ──
const R = THREADED.event_id;
const msg = (id: string, sender: string, ts: number, content: Record<string, unknown>): RawEvent => ({ event_id: id, sender, origin_server_ts: ts, type: "m.room.message", content });
const inThread = (extra: Record<string, unknown> = {}) => ({ "m.relates_to": { rel_type: "m.thread", event_id: R, is_falling_back: true, "m.in_reply_to": { event_id: R }, ...extra } });
const react = (id: string, sender: string, target: string, key: string, more: Record<string, unknown> = {}): RawEvent => ({ event_id: id, sender, origin_server_ts: 9, type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: target, key }, ...more } });
const edit = (id: string, sender: string, target: string, body: string, ts: number): RawEvent => msg(id, sender, ts, { msgtype: "m.text", body: `* ${body}`, "m.new_content": { msgtype: "m.text", body }, "m.relates_to": { rel_type: "m.replace", event_id: target } });

test("parseThread: comments in time order; a deleted one drops; reactions are handed on unaggregated", () => {
  const later = msg("$c2", "@morgan:site.test", 3000, { msgtype: "m.text", body: "second", ...inThread() });
  const first = msg("$c1", "@bram:site.test", 2000, { msgtype: "m.text", body: "first", ...inThread() });
  const gone = { ...REDACTED, event_id: "$c0" };
  const t = parseThread(THREADED, [later, react("$x", "@bram:site.test", "$c2", "👍"), first, gone], members, ROOM, null)!;
  assert.deepEqual(t.replies.map((r) => r.id), ["$c1", "$c2"]);
  assert.equal(t.replies[0]!.senderName, "bram");
  assert.deepEqual(t.reactions.map((r) => r.id), ["$x"]);
  assert.equal(t.root.replyCount, 2);
});

test("parseThread: an edit counts only from the message's own sender — a /relations page carries anyone's", () => {
  const c = msg("$c1", "@bram:site.test", 2000, { msgtype: "m.text", body: "original", ...inThread() });
  const forged = edit("$e1", "@morgan:site.test", "$c1", "forged words", 5000);
  const real = edit("$e2", "@bram:site.test", "$c1", "fixed typo", 4000);
  const t = parseThread(THREADED, [c, forged, real], members, ROOM, null)!;
  assert.equal(t.replies[0]!.content.body, "fixed typo");
  assert.equal(t.replies[0]!.edited, true);
  assert.equal("originalBody" in t.replies[0]!, false, "the replaced words are not carried");
  const only = parseThread(THREADED, [c, forged], members, ROOM, null)!;
  assert.equal(only.replies[0]!.content.body, "original", "someone else's m.replace changes nothing");
  assert.equal(only.replies[0]!.edited, false);
});

test("parseThread: a reply to a comment carries whom it answers; the thread's fallback does not", () => {
  const a = msg("$c1", "@bram:site.test", 2000, { msgtype: "m.text", body: "first", ...inThread() });
  const b = msg("$c2", "@morgan:site.test", 3000, { msgtype: "m.text", body: "answer", "m.relates_to": { rel_type: "m.thread", event_id: R, is_falling_back: false, "m.in_reply_to": { event_id: "$c1" } } });
  const t = parseThread(THREADED, [a, b], members, ROOM, null)!;
  assert.equal(t.replies[0]!.replyTo, null, "is_falling_back: just the thread's context");
  assert.equal(t.replies[1]!.replyTo, "$c1");
});

test("parseThread: a Discord message's later files group under its first; a site send's later files stay comments", () => {
  const img = (id: string, sender: string, ts: number, rel: Record<string, unknown>) => msg(id, sender, ts, { msgtype: "m.image", body: `${id}.png`, url: `mxc://site.test/${id.slice(1)}`, "m.relates_to": rel });
  const first = img("$f1", "@_ooye_d:site.test", 2000, { rel_type: "m.thread", event_id: R, is_falling_back: true, "m.in_reply_to": { event_id: R } });
  const second = img("$f2", "@_ooye_d:site.test", 2001, { rel_type: "m.thread", event_id: R, is_falling_back: false, "m.in_reply_to": { event_id: "$f1" } });
  const siteLater = img("$s2", "@bram:site.test", 2002, { rel_type: "m.thread", event_id: R, is_falling_back: true, "m.in_reply_to": { event_id: "$f2" } });
  // Someone else's picture answering the first is a comment that is a picture, never grouped.
  const other = img("$o1", "@morgan:site.test", 2003, { rel_type: "m.thread", event_id: R, is_falling_back: false, "m.in_reply_to": { event_id: "$f1" } });
  const t = parseThread(THREADED, [first, second, siteLater, other], members, ROOM, null)!;
  assert.deepEqual(t.replies.map((r) => r.id), ["$f1", "$s2", "$o1"]);
  assert.deepEqual(t.replies[0]!.attachments.map((a) => a.id), ["$f2"]);
  assert.equal(t.replies[0]!.content.url, "mxc://site.test/f1");
  assert.equal(t.root.replyCount, 3, "a grouped file is not a comment");
});

test("parseThread: a deleted post with comments keeps its place as [removed] — no words, no author; without comments it is gone", () => {
  const c = msg("$c1", "@bram:site.test", 2000, { msgtype: "m.text", body: "still here", ...inThread() });
  const deletedRoot: RawEvent = { ...THREADED, content: {}, unsigned: { redacted_because: { sender: "@morgan:site.test" } } };
  const t = parseThread(deletedRoot, [c], members, ROOM, null)!;
  assert.equal(t.root.removed, true);
  assert.equal(t.root.title, REMOVED_TITLE);
  assert.equal(t.root.sender, "");
  assert.deepEqual(t.replies.map((r) => r.id), ["$c1"]);
  assert.equal(parseThread(deletedRoot, [], members, ROOM, null), null);
  // The list keeps it too, while it has comments.
  const listed = parsePosts([c, deletedRoot], members, ROOM);
  assert.deepEqual(listed.map((p) => [p.id, p.title, p.removed]), [[R, REMOVED_TITLE, true]]);
});

test("rowContent: only the keys a row reads; an outsized info object is dropped", () => {
  const c = rowContent({ msgtype: "m.image", body: "a", url: "mxc://s/x", info: { w: 1 }, secret: "x", "m.relates_to": {}, formatted_body: "<b>a</b>", format: "org.matrix.custom.html" });
  assert.deepEqual(Object.keys(c).sort(), ["body", "format", "formatted_body", "info", "msgtype", "url"]);
  assert.equal(rowContent({ msgtype: "m.image", info: { pad: "x".repeat(5000) } }).info, undefined);
});

function fakeMatrix(routes: Record<string, unknown | (() => unknown)>, log: string[] = []) {
  return (async (url: string | URL) => {
    const u = String(url); log.push(u);
    const key = Object.keys(routes).find((k) => u.includes(k));
    if (!key) return new Response(JSON.stringify({ errcode: "M_NOT_FOUND" }), { status: 404 });
    const v = routes[key]; const body = typeof v === "function" ? (v as () => unknown)() : v;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
}

test("rooms(): only joined rooms flagged net.prior.room_type=forum, named", async () => {
  const log: string[] = [];
  const r = createForumReader({ token: "t", fetch: fakeMatrix({
    "/joined_rooms": { joined_rooms: ["!forum:x", "!chat:x"] },
    "/rooms/!forum%3Ax/state/net.prior.room_type/": { type: "forum" },
    "/rooms/!forum%3Ax/state/m.room.name/": { name: "Content" },
  }, log) });
  assert.deepEqual(await r.rooms(), [{ roomId: "!forum:x", name: "Content" }]);
  assert.ok(log.every((u) => !/access_token=|[?&]t=/.test(u)), "the token travels in a header, never a URL");
});

test("rooms(): read-both — a room flagged with the PRODUCT name is a forum too; the product flag wins", async () => {
  const r = createForumReader({ token: "t", fetch: fakeMatrix({
    "/joined_rooms": { joined_rooms: ["!new:x", "!old:x", "!both:x", "!chat:x"] },
    "/rooms/!new%3Ax/state/app.blackbranch.room_type/": { type: "forum" },
    "/rooms/!old%3Ax/state/net.prior.room_type/": { type: "forum" },
    "/rooms/!both%3Ax/state/app.blackbranch.room_type/": { type: "chat" },
    "/rooms/!both%3Ax/state/net.prior.room_type/": { type: "forum" },
    "/state/m.room.name/": { name: "N" },
  }) });
  assert.deepEqual((await r.rooms()).map((x) => x.roomId), ["!new:x", "!old:x"]);
});

test("posts(): pages /messages until no end, caches 60s single-flight, invalidate() drops it", async () => {
  let clock = 0; let pages = 0;
  const r = createForumReader({ token: "t", now: () => clock, fetch: fakeMatrix({
    "/joined_rooms": { joined_rooms: [ROOM.roomId] },
    [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`]: { type: "forum" },
    [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/m.room.name/`]: { name: "Content" },
    "/members?membership=join": { chunk: [MEMBER] },
    "/messages?": () => (++pages % 2 === 1 ? { chunk: [THREADED], start: "s", end: "e1" } : { chunk: [EDITED], start: "e1" }),
  }) });
  const [a, b] = await Promise.all([r.posts(ROOM.roomId), r.posts(ROOM.roomId)]);
  assert.equal(pages, 2, "two pages, fetched once for two concurrent callers");
  assert.equal(a, b);
  assert.deepEqual(a.map((p) => p.id), [THREADED.event_id, EDITED.event_id]);
  clock = 30_000; await r.posts(ROOM.roomId); assert.equal(pages, 2, "still cached");
  r.invalidate(ROOM.roomId); await r.posts(ROOM.roomId); assert.equal(pages, 4, "reloaded after invalidate");
});

test("thread(): root + relations, null when the root is not a post", async () => {
  const r = createForumReader({ token: "t", fetch: fakeMatrix({
    "/joined_rooms": { joined_rooms: [ROOM.roomId] },
    [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`]: { type: "forum" },
    [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/m.room.name/`]: { name: "Content" },
    "/members?membership=join": { chunk: [MEMBER] },
    "/messages?": { chunk: [THREADED, REPLY], start: "s" },
    [`/event/${encodeURIComponent(THREADED.event_id)}`]: THREADED,
    "/relations/": { chunk: [REPLY] },
    "/event/%24reply": REPLY,
  }) });
  const t = await r.thread(ROOM.roomId, THREADED.event_id);
  assert.equal(t?.root.title, "Stream lead-up videos");
  assert.deepEqual(t?.replies.map((x) => x.id), [REPLY.event_id]);
  assert.equal(await r.thread(ROOM.roomId, "$reply"), null, "a reply is not a thread root");
});

test("no token → ForumReaderUnavailable; an upstream 5xx → a thrown error, nothing cached", async () => {
  await assert.rejects(createForumReader({ token: null }).rooms(), ForumReaderUnavailable);
  let calls = 0;
  const r = createForumReader({ token: "t", fetch: (async () => { calls++; return new Response("x", { status: 502 }); }) as unknown as typeof globalThis.fetch });
  await assert.rejects(r.posts("!r:x"), /502/);
  const firstAttempt = calls;
  assert.ok(firstAttempt > 0);
  await assert.rejects(r.posts("!r:x"), /502/);
  assert.equal(calls, firstAttempt * 2, "a failure is not remembered: the second read fetches everything again");
});

// ── Parity with the client adapter: the same raw events, wrapped
// as the SDK would, through listPosts — the two readers must agree.
function asEvent(raw: RawEvent): MatrixEvent {
  // What the SDK exposes for an edited event: getContent() is the replacement.
  const content = effectiveContent(raw);
  return {
    getId: () => raw.event_id, getType: () => raw.type, getSender: () => raw.sender, getTs: () => raw.origin_server_ts,
    getContent: () => content, isRedacted: () => !!raw.unsigned?.redacted_because,
  } as unknown as MatrixEvent;
}
function asRoom(events: MatrixEvent[], raws: RawEvent[]): Room {
  const counts = new Map(raws.map((r) => [r.event_id, r.unsigned?.["m.relations"]?.["m.thread"]?.count ?? 0]));
  return {
    roomId: ROOM.roomId, name: ROOM.name, client: null,
    getLiveTimeline: () => ({ getEvents: () => events }),
    findEventById: (id: string) => events.find((e) => e.getId() === id) ?? null,
    getThread: (id: string) => (counts.get(id) ? { length: counts.get(id) } : null),
  } as unknown as Room;
}

test("parity: parsePosts and listPosts agree on the same events (title, tags, preview, count, times, thumbnail)", () => {
  const raws = [REPLY, THREADED, EDITED, IMAGE, REDACTED];
  const evs = raws.map(asEvent);
  const client = listPosts(asRoom(evs, raws));
  const server = parsePosts(raws, members, ROOM);
  assert.deepEqual(
    client.map((p) => ({ id: p.root.getId(), title: p.title, tags: p.tags, replyCount: p.replyCount, lastTs: p.lastTs, postedTs: p.postedTs, thumbnail: p.thumbnail })),
    server.map((p) => ({ id: p.id, title: p.title, tags: p.tags, replyCount: p.replyCount, lastTs: p.lastTs, postedTs: p.postedTs, thumbnail: p.thumbnailMxc })),
  );
});

test("rooms are discovered by the state event — no space id lives in the reader", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./forumReader.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /FORUM_SPACE_IDS|!lembZf8h/);
  assert.match(src, /ROOM_TYPE\.read/); // discovery by the namespaced flag (matrixNamespace.ts)
  assert.match(src, /\}\);\s*$/); // END anchor (the singleton line)
});

test("a room the reader has not discovered as a forum is refused before any cache or fetch", async () => {
  const log: string[] = [];
  const r = createForumReader({ token: "t", fetch: fakeMatrix({
    "/joined_rooms": { joined_rooms: ["!forum:x"] },
    "/rooms/!forum%3Ax/state/net.prior.room_type/": { type: "forum" },
    "/rooms/!forum%3Ax/state/m.room.name/": { name: "Content" },
  }, log) });
  assert.equal(await r.thread("!not-a-forum:x", "$e"), null);
  assert.deepEqual(await r.posts("!not-a-forum:x"), []);
  assert.ok(log.every((u) => !u.includes("not-a-forum")), `no fetch for an unknown room: ${log.join(", ")}`);
});

test("sender(): the event's sender in a forum room, null elsewhere (the vote route's fallback author lookup)", async () => {
  const log: string[] = [];
  const r = createForumReader({ token: "t", fetch: fakeMatrix({
    "/joined_rooms": { joined_rooms: [ROOM.roomId] },
    [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`]: { type: "forum" },
    [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/m.room.name/`]: { name: "Content" },
    [`/event/${encodeURIComponent(THREADED.event_id)}`]: THREADED,
  }, log) });
  assert.equal(await r.sender(ROOM.roomId, THREADED.event_id), "@morgan:site.test");
  assert.equal(await r.sender(ROOM.roomId, "$missing"), null);
  assert.equal(await r.sender("!elsewhere:x", THREADED.event_id), null);
  assert.ok(log.every((u) => !u.includes("elsewhere")));
});

const forumRoutes = (extra: Record<string, unknown | (() => unknown)> = {}) => ({
  "/joined_rooms": { joined_rooms: [ROOM.roomId] },
  [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`]: { type: "forum" },
  [`/rooms/${encodeURIComponent(ROOM.roomId)}/state/m.room.name/`]: { name: "Content" },
  "/members?membership=join": { chunk: [MEMBER, { state_key: "@morgan:site.test", content: { displayname: "morgan", avatar_url: "mxc://site.test/av1", membership: "join" } }] },
  "/messages?": { chunk: [THREADED, IMAGE], start: "s" },
  ...extra,
});

test("thread(): the comments from one recursive read; the reactions from each message's OWN annotation read (Synapse's recursive read lags for reactions on comments, found on the pair)", async () => {
  const log: string[] = [];
  const r = createForumReader({ token: "t", fetch: fakeMatrix(forumRoutes({
    [`/event/${encodeURIComponent(THREADED.event_id)}`]: THREADED,
    [`/relations/${encodeURIComponent(REPLY.event_id)}/m.annotation`]: { chunk: [react("$fresh", "@morgan:site.test", REPLY.event_id, "🔥")] },
    [`/relations/${encodeURIComponent(THREADED.event_id)}/m.annotation`]: { chunk: [react("$onRoot", "@bram:site.test", THREADED.event_id, "🎲")] },
    // The recursive read: the comment, and a stale copy of a reaction (also in the annotation read) that must not count twice.
    "/relations/": { chunk: [REPLY, react("$onRoot", "@bram:site.test", THREADED.event_id, "🎲")] },
    "/state/m.room.power_levels/": { users: { "@morgan:site.test": 50 }, users_default: 0, redact: 50 },
  }), log) });
  const t = await r.thread(ROOM.roomId, THREADED.event_id);
  assert.ok(log.some((u) => /\/relations\/[^?/]+\?dir=f&recurse=true/.test(u)), "recurse=true, no rel_type filter");
  assert.deepEqual(t?.reactions.map((x) => x.id).sort(), ["$fresh", "$onRoot"], "each reaction once, the comment's included");
  assert.deepEqual(t?.power, { users: { "@morgan:site.test": 50 }, usersDefault: 0, redact: 50 });
});

// ── Signed-out media: only the media OF a live event in a forum room, on our own server ──
// A picture a Discord bridge account sent: the one kind whose uploader the site can know (the reader's rule).
const DIMAGE: RawEvent = { ...IMAGE, sender: "@discord_100000000000000001:site.test" };
// The bridge's accounts as a reserved registration reports them (bridgeNamespace.ts bridgeTrust).
const TRUST = async () => (id: string) => /^@discord_[0-9]+:site\.test$/.test(id);
function mediaHarness(messages: () => RawEvent[], opts: { now?: () => number; trust?: () => Promise<((id: string) => boolean) | null> } = {}) {
  const log: { url: string; auth: string | null }[] = [];
  let pages = 0;
  const base = fakeMatrix(forumRoutes({ "/messages?": () => { pages++; return { chunk: messages(), start: "s" }; } }));
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    log.push({ url: u, auth: new Headers(init?.headers).get("authorization") });
    if (u.includes("/_matrix/client/v1/media/")) return new Response("img", { status: 200, headers: { "content-type": "image/png" } });
    return base(url, init);
  }) as unknown as typeof globalThis.fetch;
  const r = createForumReader({ token: "t", fetch: f, serverName: "site.test", bridgeTrust: opts.trust ?? TRUST, ...(opts.now ? { now: opts.now } : {}) });
  return { r, log, pages: () => pages, fetched: () => log.filter((x) => x.url.includes("/_matrix/client/v1/media/")).length };
}

test("media(): an image post's picture, once read, with the reader's token in a header; nothing before", async () => {
  const h = mediaHarness(() => [THREADED, DIMAGE]);
  assert.equal(await h.r.media("thumbnail", "site.test", "AbC123", "?width=96"), null, "nothing read yet: refused");
  assert.equal(h.fetched(), 0, "and nothing fetched");
  await h.r.posts(ROOM.roomId);
  assert.equal((await h.r.media("thumbnail", "site.test", "AbC123", "?width=96"))?.status, 200);
  const hit = h.log.find((x) => x.url.includes("/_matrix/client/v1/media/"))!;
  assert.match(hit.url, /\/_matrix\/client\/v1\/media\/thumbnail\/site\.test\/AbC123\?width=96$/);
  assert.equal(hit.auth, "Bearer t");
  assert.equal(await h.r.media("upload", "site.test", "AbC123", ""), null, "only reads");
});

test("media(): a deleted post's picture is refused at once — no restart — and after a restart", async () => {
  let deleted = false;
  const gone: RawEvent = { ...DIMAGE, content: {}, unsigned: { redacted_because: { sender: "@casey:site.test" } } };
  const h = mediaHarness(() => [THREADED, deleted ? gone : DIMAGE]);
  await h.r.posts(ROOM.roomId);
  assert.equal((await h.r.media("download", "site.test", "AbC123", ""))?.status, 200);
  deleted = true;
  h.r.invalidate(ROOM.roomId); // what /sync (changes) and the site's own refresh do on a redaction
  assert.equal(await h.r.media("download", "site.test", "AbC123", ""), null, "dropped with the room's snapshot");
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "AbC123", ""), null, "and the new read does not bring it back");
  const restarted = mediaHarness(() => [THREADED, gone]);
  await restarted.r.posts(ROOM.roomId);
  assert.equal(await restarted.r.media("download", "site.test", "AbC123", ""), null, "after a restart");
});

test("media(): a picture is judged against a FRESH read — an unwatched deletion is caught within the snapshot's life", async () => {
  let clock = 0;
  let deleted = false;
  const gone: RawEvent = { ...DIMAGE, content: {}, unsigned: { redacted_because: { sender: "@casey:site.test" } } };
  const h = mediaHarness(() => [THREADED, deleted ? gone : DIMAGE], { now: () => clock });
  await h.r.posts(ROOM.roomId);
  deleted = true; // no /sync watcher saw it
  clock = 61_000;
  assert.equal(await h.r.media("download", "site.test", "AbC123", ""), null, "the stale read is re-read before answering");
  assert.equal(h.pages(), 2);
});

test("media(): naming an mxc in text grants nothing; a site author's <img> grants nothing; only a bridge account's kept emoji does, capped", async () => {
  const htmlBy = (sender: string, html: string, id: string): RawEvent => ({ event_id: id, sender, origin_server_ts: 5, type: "m.room.message", content: { msgtype: "m.text", body: "x", format: "org.matrix.custom.html", formatted_body: html } });
  const many = Array.from({ length: 30 }, (_, i) => `<img data-mx-emoticon height="32" src="mxc://site.test/emo${i}" alt=":e${i}:">`).join("");
  const h = mediaHarness(() => [
    THREADED,
    htmlBy("@bram:site.test", `look mxc://site.test/Private1 and <img src="mxc://site.test/Private2">`, "$t1"),
    htmlBy("@bram:site.test", `<img data-mx-emoticon src="mxc://site.test/Private3" alt=":x:">`, "$t2"),
    htmlBy("@discord_100000000000000001:site.test", many, "$t3"),
    htmlBy("@discord_100000000000000001:site.test", `<p>mxc://site.test/Private4</p>`, "$t4"),
  ]);
  await h.r.posts(ROOM.roomId);
  for (const id of ["Private1", "Private2", "Private3", "Private4"]) assert.equal(await h.r.media("download", "site.test", id, ""), null, id);
  assert.equal((await h.r.media("download", "site.test", "emo0", ""))?.status, 200, "a Discord custom emoji the bridge wrote");
  assert.equal(await h.r.media("download", "site.test", "emo29", ""), null, "past the per-event cap");
});

test("media(): only our own server's media — never a relay for another server", async () => {
  const foreign: RawEvent = { ...IMAGE, event_id: "$foreign", content: { ...IMAGE.content, url: "mxc://elsewhere.example/Zz9" } };
  const h = mediaHarness(() => [THREADED, foreign]);
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "elsewhere.example", "Zz9", ""), null);
  assert.equal(h.fetched(), 0);
});

test("media(): a member's profile picture is not forum media (a profile can name any mxc)", async () => {
  const h = mediaHarness(() => [THREADED]);
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "av1", ""), null);
});

test("media(): a comment's picture, from a thread read — and dropped with the room", async () => {
  const pic: RawEvent = { event_id: "$cpic", sender: "@discord_100000000000000001:site.test", origin_server_ts: 6, type: "m.room.message", content: { msgtype: "m.image", body: "a.png", url: "mxc://site.test/CommentPic", "m.relates_to": { rel_type: "m.thread", event_id: THREADED.event_id, is_falling_back: true, "m.in_reply_to": { event_id: THREADED.event_id } } } };
  const h = mediaHarness(() => [THREADED]);
  const r = createForumReader({ token: "t", serverName: "site.test", bridgeTrust: TRUST, fetch: (async (url: string | URL) => {
    if (String(url).includes("/_matrix/client/v1/media/")) return new Response("img", { status: 200 });
    return fakeMatrix(forumRoutes({ [`/event/${encodeURIComponent(THREADED.event_id)}`]: THREADED, "/relations/": { chunk: [pic] } }))(url);
  }) as unknown as typeof globalThis.fetch });
  void h;
  await r.thread(ROOM.roomId, THREADED.event_id);
  assert.equal((await r.media("download", "site.test", "CommentPic", ""))?.status, 200);
  r.invalidate(ROOM.roomId);
  assert.equal(await r.media("download", "site.test", "CommentPic", ""), null);
});

test("changes(): the first call takes the position; later calls name the forum rooms that changed and drop their snapshots", async () => {
  let pages = 0;
  let sync = 0;
  const r = createForumReader({ token: "t", fetch: fakeMatrix(forumRoutes({
    "/messages?": () => { pages++; return { chunk: [THREADED], start: "s" }; },
    "/sync?": () => (++sync === 1
      ? { next_batch: "b1", rooms: { join: { [ROOM.roomId]: { timeline: { events: [{}] } } } } }
      : { next_batch: "b2", rooms: { join: { [ROOM.roomId]: { timeline: { events: [{}] } }, "!chat:x": { timeline: { events: [{}] } } } } }),
  })) });
  await r.posts(ROOM.roomId);
  assert.equal(pages, 1);
  const first = await r.changes(null, new AbortController().signal);
  assert.deepEqual(first, { next: "b1", rooms: [] }, "no since: a position, no change");
  const next = await r.changes("b1", new AbortController().signal);
  assert.deepEqual(next, { next: "b2", rooms: [ROOM.roomId] }, "only forum rooms");
  await r.posts(ROOM.roomId);
  assert.equal(pages, 2, "the changed room is read again");
});

// ── The public payload carries what is rendered and nothing else ──
test("an edited post or comment: the signed-out payload has the new words and NOT the old ones, anywhere", () => {
  const c = msg("$c1", "@bram:site.test", 2000, { msgtype: "m.text", body: "REGRETTED words", ...inThread() });
  const fix = edit("$e1", "@bram:site.test", "$c1", "kinder words", 4000);
  const editedRoot: RawEvent = { ...THREADED, content: { ...THREADED.content, body: "OLD TITLE\nOLD BODY" }, unsigned: { "m.relations": { "m.replace": { content: { "m.new_content": { msgtype: "m.text", body: "New title\nnew body", "net.prior.forum.title": "New title" } } } } } };
  const t = parseThread(editedRoot, [c, fix], members, ROOM, null)!;
  const json = JSON.stringify(t);
  assert.match(json, /kinder words/);
  assert.match(json, /new body/);
  assert.doesNotMatch(json, /REGRETTED/);
  assert.doesNotMatch(json, /OLD BODY|OLD TITLE/);
  assert.equal(t.replies[0]!.edited, true, "the mark stays — the words it replaced do not");
});

test("a reply's quote fallback is not carried: the words it quoted may since be edited or deleted", () => {
  const answer = msg("$c2", "@morgan:site.test", 3000, {
    msgtype: "m.text", body: "> <@bram:site.test> DELETED SECRET\n\nmy answer",
    format: "org.matrix.custom.html", formatted_body: "<mx-reply><blockquote>DELETED SECRET</blockquote></mx-reply>my answer",
    "m.relates_to": { rel_type: "m.thread", event_id: R, is_falling_back: false, "m.in_reply_to": { event_id: "$c1" } },
  });
  const t = parseThread(THREADED, [answer], members, ROOM, null)!;
  const json = JSON.stringify(t);
  assert.match(json, /my answer/);
  assert.doesNotMatch(json, /DELETED SECRET/);
});

test("media(): a room that stops being a public forum stops serving its pictures — decided against the forum set NOW", async () => {
  let clock = 0;
  let listed = true;
  const log: string[] = [];
  const routes = forumRoutes({ "/joined_rooms": () => ({ joined_rooms: listed ? [ROOM.roomId] : [] }), "/messages?": { chunk: [THREADED, DIMAGE], start: "s" } });
  const r = createForumReader({ token: "t", serverName: "site.test", bridgeTrust: TRUST, now: () => clock, fetch: (async (url: string | URL) => {
    log.push(String(url));
    if (String(url).includes("/_matrix/client/v1/media/")) return new Response("img", { status: 200 });
    return fakeMatrix(routes)(url);
  }) as unknown as typeof globalThis.fetch });
  await r.posts(ROOM.roomId);
  assert.equal((await r.media("download", "site.test", "AbC123", ""))?.status, 200);
  listed = false; // the reader was taken out of the room: the forum is no longer public
  clock = 5 * 60_000 + 1; // the forum list is re-read
  const n = log.length;
  assert.equal(await r.media("download", "site.test", "AbC123", ""), null);
  assert.ok(!log.slice(n).some((u) => u.includes("/messages")), "and the room is never re-read for it");
});

// ── The uploader rule (the file's header): a signed-out reader gets a forum picture only when its
// uploader is KNOWN to be the sender of a live event in a forum room it may see now. Without the
// homeserver's admin media API the site can know that for one kind of sender only: a Discord bridge
// account, which uploads every file it sends. A site account's event can name anyone's upload. ──
const GHOST = "@discord_100000000000000001:site.test";
const pictureBy = (id: string, sender: string, url: string, extra: Record<string, unknown> = {}): RawEvent =>
  ({ event_id: id, sender, origin_server_ts: 7, type: "m.room.message", content: { msgtype: "m.image", body: "p.png", url, ...extra } });

test("uploader rule: a bridge-uploaded Discord picture → served; deleted → refused", async () => {
  let gone = false;
  const h = mediaHarness(() => [THREADED, gone ? { ...pictureBy("$d1", GHOST, "mxc://site.test/Disc1"), content: {}, unsigned: { redacted_because: {} } } : pictureBy("$d1", GHOST, "mxc://site.test/Disc1")]);
  await h.r.posts(ROOM.roomId);
  assert.equal((await h.r.media("download", "site.test", "Disc1", ""))?.status, 200);
  gone = true;
  h.r.invalidate(ROOM.roomId);
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "Disc1", ""), null);
});

test("uploader rule: a site account's m.image naming someone else's private upload → refused (and so is its own: unprovable)", async () => {
  const h = mediaHarness(() => [THREADED, pictureBy("$s1", "@bram:site.test", "mxc://site.test/SomeonesDM"), pictureBy("$s2", "@bram:site.test", "mxc://site.test/BramsOwn")]);
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "SomeonesDM", ""), null);
  assert.equal(await h.r.media("download", "site.test", "BramsOwn", ""), null, "the site cannot prove a site account uploaded it: signed in only");
  assert.equal(h.fetched(), 0);
});

test("uploader rule: an edit never widens it — an m.replace naming media grants nothing, even from a bridge account", async () => {
  const swap: RawEvent = { event_id: "$e9", sender: GHOST, origin_server_ts: 8, type: "m.room.message",
    content: { msgtype: "m.image", body: "* p.png", url: "mxc://site.test/Swapped", "m.new_content": { msgtype: "m.image", body: "p.png", url: "mxc://site.test/Swapped" }, "m.relates_to": { rel_type: "m.replace", event_id: "$d1" } } };
  const h = mediaHarness(() => [THREADED, pictureBy("$d1", GHOST, "mxc://site.test/Disc1"), swap]);
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "Swapped", ""), null);
  assert.equal((await h.r.media("download", "site.test", "Disc1", ""))?.status, 200, "the original file stays");
});

// ── Round 4: trust is LOCAL, and the emoji the reader grants are the emoji the page renders ──
test("trust: a bridge-shaped account on ANOTHER server is not the bridge — its pictures and emoji grant nothing", async () => {
  const remote = "@discord_100000000000000001:evil.example";
  const h = mediaHarness(() => [THREADED,
    pictureBy("$r1", remote, "mxc://site.test/Victim1"),
    { event_id: "$r2", sender: remote, origin_server_ts: 9, type: "m.room.message", content: { msgtype: "m.text", body: "x", format: "org.matrix.custom.html", formatted_body: `<img data-mx-emoticon src="mxc://site.test/Victim2" alt=":x:">` } },
  ]);
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "Victim1", ""), null);
  assert.equal(await h.r.media("download", "site.test", "Victim2", ""), null);
  assert.equal(isTrustedBridgeAccount("@discord_100000000000000001:site.test", "site.test"), true);
  assert.equal(isTrustedBridgeAccount(remote, "site.test"), false);
  assert.equal(isTrustedBridgeAccount("@discord_1:site.test.evil.example", "site.test"), false, "a server name that only starts like ours");
  assert.equal(isTrustedBridgeAccount("@bram:site.test", "site.test"), false);
});

test("one reading: the reader's emoji are exactly the emoji the page's sanitizer keeps — never one it would drop or a quoted one", () => {
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const parser = new new JSDOM("").window.DOMParser();
  const hostile = [
    `<mx-reply><blockquote><img data-mx-emoticon src="mxc://site.test/Quoted" alt=":q:"></blockquote></mx-reply>`,
    `<img data-mx-emoticon src="mxc://site.test/Kept" alt=":k:">`,
    `<script><img data-mx-emoticon src="mxc://site.test/InScript"></script>`,
    `<noscript><img data-mx-emoticon src="mxc://site.test/InNoscript"></noscript>`,
    `<!-- <img data-mx-emoticon src="mxc://site.test/InComment"> -->`,
    `<img src="mxc://site.test/NotAnEmoji" alt="pic">`,
    `<img data-mx-emoticon src='mxc://site.test/Single' alt=":s:">`,
    `<img data-mx-emoticon src=mxc://site.test/Unquoted alt=":u:">`,
  ].join("");
  const ev: RawEvent = { event_id: "$h", sender: "@discord_100000000000000001:site.test", origin_server_ts: 1, type: "m.room.message",
    content: { msgtype: "m.text", body: "x", format: "org.matrix.custom.html", formatted_body: hostile, "m.relates_to": { rel_type: "m.thread", event_id: R, is_falling_back: false, "m.in_reply_to": { event_id: "$c1" } } } };
  const granted = [...mediaKeysOf([ev], "site.test").keys()].sort();
  // What the page renders: the same row content, through the same sanitizer.
  const shown = rowContent(ev.content, true).formatted_body as string;
  const rendered: string[] = [];
  const walk = (ns: MxNode[]) => { for (const n of ns) if (n.t === "el") { if (n.tag === "img" && n.attrs.emote && n.attrs.src) rendered.push(n.attrs.src.replace("/api/matrix/media/download/", "")); walk(n.children); } };
  walk(sanitizeMatrixHtml(shown, parser).nodes);
  for (const k of granted) assert.ok(rendered.includes(k), `${k} is granted but never rendered`);
  assert.ok(granted.includes("site.test/Kept"), "the plain bridge emoji");
  for (const bad of ["Quoted", "InScript", "InNoscript", "InComment", "NotAnEmoji"]) assert.ok(!granted.some((k) => k.endsWith(`/${bad}`)), bad);
});

test("a real-shaped bridge message through the server's own parser: every emoji in it is found, the quoted one is not", () => {
  // The shape the Discord bridge sends: a reply fallback, a mention pill, bold and spoiler text, a code
  // block holding markup, a link, and custom emoji inline and at the end.
  const html = `<mx-reply><blockquote><a href="https://matrix.to/#/!r:site.test/$c1">In reply to</a> ` +
    `<a href="https://matrix.to/#/@discord_100000000000000002:site.test">@pat</a><br>` +
    `<img data-mx-emoticon src="mxc://site.test/QuotedWave" alt=":wave:" title=":wave:" height="32"></blockquote></mx-reply>` +
    `<a href="https://matrix.to/#/@casey:site.test">casey</a> <strong>agreed</strong>, see <a href="https://news.test/a">the article</a> ` +
    `<img data-mx-emoticon src="mxc://site.test/EmojiNod" alt=":nod:" title=":nod:" height="32"><br>` +
    `<span data-mx-spoiler>the twist</span><pre><code class="language-html">&lt;img data-mx-emoticon src="mxc://site.test/InCode"&gt;\n</code></pre>` +
    `last word <img data-mx-emoticon src="mxc://site.test/EmojiEnd" alt=":end:" title=":end:" height="32">`;
  const ev: RawEvent = { event_id: "$real", sender: "@discord_100000000000000001:site.test", origin_server_ts: 1, type: "m.room.message",
    content: { msgtype: "m.text", body: "> <@pat> :wave:\n\ncasey agreed, see the article :nod: ||the twist|| last word :end:", format: "org.matrix.custom.html", formatted_body: html,
      "m.relates_to": { rel_type: "m.thread", event_id: R, is_falling_back: false, "m.in_reply_to": { event_id: "$c1" } } } };
  assert.deepEqual([...mediaKeysOf([ev], "site.test").keys()].sort(), ["site.test/EmojiEnd", "site.test/EmojiNod"]);
});

// ── Round 5 (the second seat) ──
test("P1: no Discord picture is served signed out unless the site KNOWS the bridge's names are reserved — fails closed", async () => {
  for (const [label, trust] of [["not reserved", async () => null], ["cannot tell", async () => { throw new Error("door down"); }]] as const) {
    const h = mediaHarness(() => [THREADED, DIMAGE], { trust });
    await h.r.posts(ROOM.roomId);
    assert.equal(await h.r.media("download", "site.test", "AbC123", ""), null, label);
    assert.equal(h.fetched(), 0, `${label}: nothing fetched`);
  }
  const ok = mediaHarness(() => [THREADED, DIMAGE]);
  await ok.r.posts(ROOM.roomId);
  assert.equal((await ok.r.media("download", "site.test", "AbC123", ""))?.status, 200);
  const fallback = createForumReader({ token: "t", serverName: "site.test" });
  assert.equal(await fallback.media("download", "site.test", "AbC123", ""), null, "a reader built without the fact is closed");
});

test("the gate and the trust are one value: a sender outside the pattern REPORTED exclusive is not the bridge", async () => {
  // The registration reports @_ooye_… exclusive; a ghost-shaped @discord_… account is not covered by it.
  const reported = async () => (id: string) => /^@_ooye_.*:site\.test$/.test(id);
  const h = mediaHarness(() => [THREADED, DIMAGE], { trust: reported });
  await h.r.posts(ROOM.roomId);
  assert.equal(await h.r.media("download", "site.test", "AbC123", ""), null);
  assert.equal(h.fetched(), 0);
});

test("P3: reactions are never a source — a bridge account's reaction-only emoji is not served; one the bridge also SENT in a message is", async () => {
  const GH = "@discord_100000000000000001:site.test";
  const sent = { event_id: "$m", sender: GH, origin_server_ts: 5, type: "m.room.message", content: { msgtype: "m.text", body: ":wave:", format: "org.matrix.custom.html", formatted_body: `<img data-mx-emoticon src="mxc://site.test/SentEmoji" alt=":wave:">`, "m.relates_to": { rel_type: "m.thread", event_id: THREADED.event_id, is_falling_back: true, "m.in_reply_to": { event_id: THREADED.event_id } } } };
  const r = createForumReader({ token: "t", serverName: "site.test", bridgeTrust: TRUST, fetch: (async (url: string | URL) => {
    if (String(url).includes("/_matrix/client/v1/media/")) return new Response("img", { status: 200 });
    return fakeMatrix(forumRoutes({
      [`/event/${encodeURIComponent(THREADED.event_id)}`]: THREADED,
      [`/relations/${encodeURIComponent(THREADED.event_id)}/m.annotation`]: { chunk: [
        react("$g", GH, THREADED.event_id, "mxc://site.test/ReactionOnly", { "com.beeper.reaction.shortcode": ":wave:" }),
        react("$h", GH, THREADED.event_id, "mxc://site.test/SentEmoji", { "com.beeper.reaction.shortcode": ":wave:" }),
        react("$b", GH, THREADED.event_id, "👍", { "fi.mau.discord.reaction": { mxc: "mxc://site.test/MautrixField" } }),
      ] },
      "/relations/": { chunk: [sent] },
    }))(url);
  }) as unknown as typeof globalThis.fetch });
  await r.thread(ROOM.roomId, THREADED.event_id);
  assert.equal(await r.media("download", "site.test", "ReactionOnly", ""), null, "a reaction's key is free text: never proof");
  assert.equal(await r.media("download", "site.test", "MautrixField", ""), null, "nor a field another bridge writes");
  assert.equal((await r.media("download", "site.test", "SentEmoji", ""))?.status, 200, "an emoji the bridge sent in a message");
});

test("P6: the public thread carries reaction COUNTS and the emoji — no reactor id or name anywhere; votes are counts", () => {
  const t = parseThread(THREADED, [REPLY, react("$x", "@casey:site.test", REPLY.event_id, "🎲"), react("$y", "@dana:site.test", REPLY.event_id, "🎲")], members, ROOM, null)!;
  const view = applyThreadJoins(t, { scores: new Map([[REPLY.event_id, 2]]), myVotes: new Map(), pins: new Set() }, null);
  const json = JSON.stringify(view);
  assert.match(json, /"count":2/);
  assert.doesNotMatch(json, /casey|dana/, "no reactor id or display name");
  // Signed in: the viewer's OWN reaction is known (to take it back), still nobody else's.
  const mine = applyThreadJoins(t, { scores: new Map(), myVotes: new Map(), pins: new Set() }, "@dana:site.test");
  assert.equal(mine.replies[0]!.reactions[0]!.mine, "$y");
  assert.deepEqual(mine.replies[0]!.reactions[0]!.senders, []);
});

// ── The reviewer's two should-fix items: gone from every surface at once ──
test("takedown race: a post-list read in flight when a redaction lands never becomes the fresh list", async () => {
  let deleted = false;
  let hold: (() => void) | null = null;
  const gone: RawEvent = { ...EDITED, content: {}, unsigned: { redacted_because: { sender: "@casey:site.test" } } };
  const r = createForumReader({ token: "t", fetch: fakeMatrix(forumRoutes({
    "/messages?": () => ({ chunk: [THREADED, deleted ? gone : EDITED], start: "s" }),
  })) });
  await r.rooms();
  // Hold the first page read open, as a slow homeserver would.
  const slowFetch = createForumReader({ token: "t", fetch: (async (url: string | URL) => {
    // The homeserver answers with the page as it was when asked (before the redaction), then is slow to deliver it.
    if (String(url).includes("/messages?") && !deleted) {
      const answer = await fakeMatrix(forumRoutes({ "/messages?": { chunk: [THREADED, EDITED], start: "s" } }))(url);
      await new Promise<void>((res) => { hold = res; });
      return answer;
    }
    return fakeMatrix(forumRoutes({ "/messages?": () => ({ chunk: [THREADED, deleted ? gone : EDITED], start: "s" }) }))(url);
  }) as unknown as typeof globalThis.fetch });
  void r;
  const inFlight = slowFetch.posts(ROOM.roomId);
  while (!hold) await new Promise((res) => setTimeout(res, 1));
  deleted = true;
  slowFetch.invalidate(ROOM.roomId); // what /sync (changes) does on the redaction
  (hold as () => void)();
  await inFlight;
  const next = await slowFetch.posts(ROOM.roomId);
  assert.ok(!next.some((p) => p.id === EDITED.event_id), "the deleted post's words are gone at the next read");
});

test("a room stops being a forum: the reader's /sync sees the state change and the forum set is re-read at once — no clock", async () => {
  let isForum = true;
  let syncs = 0;
  const flag = `/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`;
  const r = createForumReader({ token: "t", serverName: "site.test", bridgeTrust: TRUST, fetch: (async (url: string | URL) => {
    if (String(url).includes("/_matrix/client/v1/media/")) return new Response("img", { status: 200 });
    return fakeMatrix(forumRoutes({
      [flag]: () => (isForum ? { type: "forum" } : {}),
      "/messages?": { chunk: [THREADED, DIMAGE], start: "s" },
      "/sync?": () => (++syncs === 1
        ? { next_batch: "b1" }
        : { next_batch: "b2", rooms: { join: { [ROOM.roomId]: { timeline: { limited: false, events: [{ type: "net.prior.room_type", state_key: "", content: {} }] } } } } }),
    }))(url);
  }) as unknown as typeof globalThis.fetch });
  assert.equal((await r.posts(ROOM.roomId)).length > 0, true);
  assert.equal((await r.media("download", "site.test", "AbC123", ""))?.status, 200);
  await r.changes(null, new AbortController().signal);
  isForum = false; // an admin cleared the room's forum type; the reader stays joined
  await r.changes("b1", new AbortController().signal);
  assert.deepEqual(await r.posts(ROOM.roomId), [], "no longer read as a forum");
  assert.equal(await r.media("download", "site.test", "AbC123", ""), null, "nor its pictures");
});

test("the reader leaving a room (sync's leave section) re-reads the forum set at once", async () => {
  let joined = true;
  let syncs = 0;
  const r = createForumReader({ token: "t", fetch: fakeMatrix(forumRoutes({
    "/joined_rooms": () => ({ joined_rooms: joined ? [ROOM.roomId] : [] }),
    "/sync?": () => (++syncs === 1 ? { next_batch: "b1" } : { next_batch: "b2", rooms: { leave: { [ROOM.roomId]: {} } } }),
  })) });
  assert.equal((await r.rooms()).length, 1);
  await r.changes(null, new AbortController().signal);
  joined = false;
  await r.changes("b1", new AbortController().signal);
  assert.equal((await r.rooms()).length, 0);
});

// ── The re-review of 28500f76 ──
test("no tab open (no /sync running): a room that stops being a forum is refused at the next read — not after 5 minutes", async () => {
  let clock = 0;
  let isForum = true;
  const flag = `/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`;
  const r = createForumReader({ token: "t", serverName: "site.test", bridgeTrust: TRUST, now: () => clock, fetch: (async (url: string | URL) => {
    if (String(url).includes("/_matrix/client/v1/media/")) return new Response("img", { status: 200 });
    return fakeMatrix(forumRoutes({ [flag]: () => (isForum ? { type: "forum" } : {}), "/messages?": { chunk: [THREADED, DIMAGE], start: "s" } }))(url);
  }) as unknown as typeof globalThis.fetch });
  assert.ok((await r.posts(ROOM.roomId)).length > 0);
  assert.equal((await r.media("download", "site.test", "AbC123", ""))?.status, 200);
  isForum = false; // an admin cleared the forum type; nobody has the tab open, so no /sync sees it
  clock += 1_001;
  assert.deepEqual(await r.posts(ROOM.roomId), [], "the next read re-discovers first");
  assert.equal(await r.media("download", "site.test", "AbC123", ""), null);
});

test("the live feed's FIRST /sync asks for no left rooms (only leaves from now on); later ones do", async () => {
  const filters: unknown[] = [];
  let calls = 0;
  const r = createForumReader({ token: "t", fetch: (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("/sync?")) {
      const f = JSON.parse(decodeURIComponent(/filter=([^&]+)/.exec(u)![1]!));
      filters.push(f);
      calls += 1;
      // A reader that has left a great many rooms: asking for them on the first sync is over the cap.
      if (f.room.include_leave === true && !u.includes("since=")) return new Response("x".repeat(3 * 1024 * 1024), { status: 200 });
      return new Response(JSON.stringify({ next_batch: `b${calls}` }), { status: 200 });
    }
    return fakeMatrix(forumRoutes())(url);
  }) as unknown as typeof globalThis.fetch });
  assert.deepEqual(await r.changes(null, new AbortController().signal), { next: "b1", rooms: [] }, "the first sync takes the position");
  await r.changes("b1", new AbortController().signal);
  assert.equal((filters[0] as { room: { include_leave: boolean } }).room.include_leave, false);
  assert.equal((filters[1] as { room: { include_leave: boolean } }).room.include_leave, true);
});

// ── The reader's ONE freshness statement (top of forumReader.ts), run ──
function discoveryHarness(opts: { slow?: boolean } = {}) {
  let isForum = true;
  let discoveries = 0;
  let syncs = 0;
  let releaseSync: (() => void) | null = null;
  const flag = `/rooms/${encodeURIComponent(ROOM.roomId)}/state/net.prior.room_type/`;
  const base = fakeMatrix(forumRoutes({ [flag]: () => (isForum ? { type: "forum" } : {}) }));
  let clock = 0;
  const r = createForumReader({ token: "t", now: () => clock, fetch: (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/joined_rooms")) { discoveries++; if (opts.slow) await new Promise((res) => setTimeout(res, 20)); }
    if (u.includes("/sync?")) {
      syncs++;
      if (!u.includes("since=")) return new Response(JSON.stringify({ next_batch: "b1" }), { status: 200 });
      // A since-based long-poll: held open until released (or aborted), then nothing changed.
      await new Promise<void>((res, rej) => { releaseSync = res; (init?.signal as AbortSignal | undefined)?.addEventListener("abort", () => rej(new Error("aborted"))); });
      return new Response(JSON.stringify({ next_batch: `b${syncs}` }), { status: 200 });
    }
    return base(url, init);
  }) as unknown as typeof globalThis.fetch });
  return {
    r, tick: (ms: number) => { clock += ms; }, stopBeingForum: () => { isForum = false; },
    discoveries: () => discoveries, release: () => (releaseSync as (() => void) | null)?.(),
  };
}

test("freshness: 50 concurrent cold reads share ONE discovery", async () => {
  const h = discoveryHarness({ slow: true });
  await Promise.all(Array.from({ length: 50 }, () => h.r.rooms()));
  assert.equal(h.discoveries(), 1);
  h.tick(1_001);
  await Promise.all(Array.from({ length: 50 }, () => h.r.rooms()));
  assert.equal(h.discoveries(), 2, "one more for the next cold burst, still shared");
});

test("freshness: a set discovered BEFORE the feed took its position is not trusted as watched", async () => {
  const h = discoveryHarness();
  assert.equal((await h.r.rooms()).length, 1);
  h.stopBeingForum(); // changes before the feed has a position: nothing will ever report it
  await h.r.changes(null, new AbortController().signal); // the first, positionless sync
  const ac = new AbortController();
  const watch = h.r.changes("b1", ac.signal).catch(() => null); // the feed is now live
  await new Promise((res) => setTimeout(res, 5));
  h.tick(1_001);
  assert.deepEqual(await h.r.rooms(), [], "the next read re-discovers: the set is older than the position");
  ac.abort();
  await watch;
});

test("freshness: while the feed's request is alive the set is trusted; the moment it stops, the next read does not treat it as watched", async () => {
  const h = discoveryHarness();
  await h.r.changes(null, new AbortController().signal);
  h.tick(10);
  assert.equal((await h.r.rooms()).length, 1); // discovered after the position
  const ac = new AbortController();
  const watch = h.r.changes("b1", ac.signal).catch(() => null);
  await new Promise((res) => setTimeout(res, 5));
  h.tick(60_000);
  await h.r.rooms();
  assert.equal(h.discoveries(), 1, "watched: no re-discovery while the feed's request is alive");
  ac.abort(); // the loop stops (the last tab left, or the process is stopping)
  await watch;
  h.stopBeingForum();
  h.tick(1);
  assert.deepEqual(await h.r.rooms(), [], "the very next read is a cold read: re-discovered, refused");
});
