// Task 84, part 2, item C — the Community player's fallback playlist (the YouTube videos that loop
// when nobody is live).
//
// 1. The bug with two videos. Measured in a real browser on the embed itself (the IFrame API's
//    getPlaylist(), 2026-11-17): YouTube takes `playlist=` AS the playlist; an id only in the path is
//    dropped. The old URL put the first id in the path and only the REST in `playlist=`, so with two
//    videos the embed's list was the second alone: the first never played, the second looped, and the
//    player's own back button reloaded it. With one video `playlist=` held that video — which is why
//    one worked. Now the whole list is in `playlist=`: it advances, wraps at the end, and back goes
//    to the previous video.
// 2. One parser for every link a person copies, refusing anything else in a plain sentence.
// 3. A viewer resumes where they were (video and second); a video removed since hands over to the
//    next one. "Replay the last stream" puts that stream's recording first.
// 4. The rows show the video's title (oEmbed: no key, no quota), the id as the fallback.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/fallbackPlaylist.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "./testSource.ts";
import { resetStorage, dom } from "./testDom.ts";
import { loopPlaylistSrc, resumePlan } from "./loopPlaylist.ts";
import { parseYoutubeLink, parseYoutubeVideoId, YOUTUBE_LINK_REFUSAL } from "./youtubeId.ts";
import { LOOP_RESUME_KEY, readLoopResume, saveLoopResume } from "./loopResume.ts";
import { cleanTitle, youtubeTitleLookup } from "./youtubeTitle.ts";

const youtubeTitle = async (id: string, f: typeof fetch) => { const r = await youtubeTitleLookup(id, f); return r.kind === "title" ? r.title : null; };
import { lastStream, withLastVod } from "./lastStreamVod.ts";

const vids = (...ids: string[]) => ids.map((video_id) => ({ video_id }));
const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));

// ── 1. the embed's list ──────────────────────────────────────────────────────────────────────
test("two and three videos: every one is in the embed's list, in order, the first named in the path", () => {
  for (const ids of [["aaaaaa1", "bbbbbb2"], ["aaaaaa1", "bbbbbb2", "cccccc3"]]) {
    const u = new URL(loopPlaylistSrc(vids(...ids))!);
    assert.equal(u.pathname, `/embed/${ids[0]}`);
    assert.equal(u.searchParams.get("playlist"), ids.join(","), "the embed's playlist IS this list: a video left out never plays");
    assert.equal(u.searchParams.get("loop"), "1", "wraps from the last to the first");
  }
});

test("one video: its id is the list (it loops), as before", () => {
  const u = new URL(loopPlaylistSrc(vids("solo123"))!);
  assert.equal(u.pathname, "/embed/solo123");
  assert.equal(u.searchParams.get("playlist"), "solo123");
});

test("a resume offset rides `start` (whole seconds), absent at 0", () => {
  assert.equal(new URL(loopPlaylistSrc(vids("aaaaaa1", "bbbbbb2"), { start: 93.7 })!).searchParams.get("start"), "93");
  assert.equal(new URL(loopPlaylistSrc(vids("aaaaaa1"), { start: 0 })!).searchParams.get("start"), null);
});

test("recorded video gets no live-edge correction (a hidden tab's return seeked a VOD to its end)", () => {
  const area = read("../features/player/StreamPlayerArea.tsx");
  assert.match(area, /<YouTubeFrame[\s\S]{0,400}playerKey=\{ids\}[\s\S]{0,80}\bvod\b[\s\S]{0,40}onPosition=\{onPosition\}/, "the loop frame is a VOD frame");
  assert.match(area, /usePlayerAdapter\(\{\s*source: "youtube", key: playerKey, create, liveEdge: !vod, onPosition,/);
  const hook = read("../features/player/usePlayerAdapter.ts");
  assert.match(hook, /if \(hiddenAt === null \|\| !liveEdge\) return;/);
});

// ── 3. resume ────────────────────────────────────────────────────────────────────────────────
const L = ["aaaaaa1", "bbbbbb2", "cccccc3"];
test("resume: the video they were on comes first, at the second they were at; the cycle keeps its order", () => {
  assert.deepEqual(resumePlan(L, { id: "bbbbbb2", t: 312.4, list: L }), { order: ["bbbbbb2", "cccccc3", "aaaaaa1"], start: 312 });
  assert.deepEqual(resumePlan(L, { id: "cccccc3", t: 5, list: L }), { order: ["cccccc3", "aaaaaa1", "bbbbbb2"], start: 5 }, "the last one wraps to the first");
});

test("resume: at the very end of a video, the next one from its start", () => {
  assert.deepEqual(resumePlan(L, { id: "cccccc3", t: 598, d: 600, list: L }), { order: ["aaaaaa1", "bbbbbb2", "cccccc3"], start: 0 });
});

test("resume: their video was removed — the next one after it that is still there", () => {
  assert.deepEqual(resumePlan(["aaaaaa1", "cccccc3"], { id: "bbbbbb2", t: 40, list: L }), { order: ["cccccc3", "aaaaaa1"], start: 0 });
  assert.deepEqual(resumePlan(["aaaaaa1", "bbbbbb2"], { id: "cccccc3", t: 40, list: L }), { order: ["aaaaaa1", "bbbbbb2"], start: 0 }, "past the end wraps");
  assert.deepEqual(resumePlan(["dddddd4"], { id: "bbbbbb2", t: 40, list: L }), { order: ["dddddd4"], start: 0 }, "nothing of theirs left: the top");
  assert.deepEqual(resumePlan(L, null), { order: L, start: 0 }, "nothing saved: the top");
});

test("the place is kept per viewer in this browser, and a blocked store changes nothing", () => {
  resetStorage();
  assert.equal(readLoopResume(), null);
  saveLoopResume({ id: "bbbbbb2", t: 61.9, d: 600, list: L });
  assert.deepEqual(readLoopResume(), { id: "bbbbbb2", t: 61, d: 600, list: L });
  dom.window.localStorage.setItem(LOOP_RESUME_KEY, "{not json");
  assert.equal(readLoopResume(), null, "junk reads as nothing saved");
  dom.window.localStorage.setItem(LOOP_RESUME_KEY, JSON.stringify({ id: "<script>", t: 1, list: [] }));
  assert.equal(readLoopResume(), null, "not an id");
  const proto = Object.getPrototypeOf(dom.window.localStorage) as Storage;
  const [get, set] = [proto.getItem, proto.setItem];
  proto.getItem = () => { throw new Error("blocked"); };
  proto.setItem = () => { throw new Error("blocked"); };
  try {
    assert.equal(readLoopResume(), null, "a blocked store reads as nothing saved");
    assert.doesNotThrow(() => saveLoopResume({ id: "aaaaaa1", t: 1, list: L }), "and a write is a no-op");
  } finally { proto.getItem = get; proto.setItem = set; }
});

test("wired: the frame starts from the plan and keeps the place as it plays", () => {
  const area = read("../features/player/StreamPlayerArea.tsx");
  assert.match(area, /const \[plan\] = useState\(\(\) => resumePlan\(ids\.split\(","\), readLoopResume\(\)\)\);/);
  assert.match(area, /loopPlaylistSrc\(plan\.order\.map\(\(video_id\) => \(\{ video_id \}\)\), \{ start: plan\.start \}\)/);
  assert.match(area, /saveLoopResume\(\{ id: p\.videoId, t: p\.time, list: ids\.split\(","\)/);
  assert.match(area, /if \(!mounted\) return null;/, "rendered after mount: the place is in browser storage");
  const yt = read("../features/player/adapters/youtube.ts");
  assert.match(yt, /const videoId = player\.getVideoData\?\.\(\)\?\.video_id;/);
});

// ── 2. one parser ───────────────────────────────────────────────────────────────────────────
test("every form a person copies is read as its video", () => {
  const id = "dQw4w9WgXcQ";
  for (const s of [
    `https://www.youtube.com/watch?v=${id}`, `https://www.youtube.com/watch?v=${id}&t=1h2m3s&si=AbC`,
    `https://youtu.be/${id}`, `https://youtu.be/${id}?si=Xy_z&t=42`, `youtu.be/${id}`,
    `https://www.youtube.com/live/${id}`, `https://youtube.com/live/${id}?si=abc&feature=share`,
    `https://www.youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}?start=10`,
    `https://m.youtube.com/watch?v=${id}`, `https://music.youtube.com/watch?v=${id}&list=RD`,
    `https://www.youtube-nocookie.com/embed/${id}`, `www.youtube.com/watch?v=${id}`, `  ${id}  `, `HTTPS://WWW.YOUTUBE.COM/live/${id}`,
  ]) {
    assert.deepEqual(parseYoutubeLink(s), { id }, s);
    assert.equal(parseYoutubeVideoId(s), id, `${s} (the commands' and the route's reader)`);
  }
});

test("anything else is refused in a plain sentence, never echoed", () => {
  assert.deepEqual(parseYoutubeLink(""), { error: YOUTUBE_LINK_REFUSAL.empty });
  for (const s of ["https://vimeo.com/123456", "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ", "https://www.twitch.tv/videos/123", "javascript:alert(1)", "hello there"]) {
    assert.deepEqual(parseYoutubeLink(s), { error: YOUTUBE_LINK_REFUSAL.notYouTube }, s);
  }
  for (const s of ["https://www.youtube.com/@somechannel", "https://www.youtube.com/playlist?list=PL123", "https://youtu.be/"]) {
    assert.deepEqual(parseYoutubeLink(s), { error: YOUTUBE_LINK_REFUSAL.noVideo }, s);
  }
  for (const sentence of Object.values(YOUTUBE_LINK_REFUSAL)) assert.match(sentence, /^[A-Z][^<>]*\.$/);
});

test("one parser: the route and the card read links through it", () => {
  const route = read("../api/mod/loop-videos/route.ts");
  assert.match(route, /const parsed = parseYoutubeLink\(String\(body\.url \?\? ""\)\.slice\(0, 2048\)\);\s*if \("error" in parsed\) return Response\.json\(\{ error: parsed\.error \}, \{ status: 400 \}\);/);
  const card = read("../components/CommunityEmbedManager.tsx");
  assert.match(card, /const parsed = parseYoutubeLink\(loopUrl\);/);
  assert.doesNotMatch(route + card, /searchParams\.get\("v"\)|youtu\\?\.be\//, "a second parser");
});

// ── 4. titles ───────────────────────────────────────────────────────────────────────────────
test("a row's title comes from oEmbed (no key, no quota), bounded; anything off is no title", async () => {
  const calls: string[] = [];
  const ok = (body: unknown, status = 200) => (async (url: string | URL | Request) => { calls.push(String(url)); return new Response(JSON.stringify(body), { status }); }) as typeof fetch;
  assert.equal(await youtubeTitle("dQw4w9WgXcQ", ok({ title: "  A  title\nwith a break " })), "A title with a break");
  assert.match(calls[0]!, /^https:\/\/www\.youtube\.com\/oembed\?url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json$/, "oEmbed, never the Data API");
  assert.doesNotMatch(calls.join(" "), /googleapis|key=/);
  assert.equal(await youtubeTitle("dQw4w9WgXcQ", ok({}, 404)), null, "private or removed");
  assert.equal(await youtubeTitle("dQw4w9WgXcQ", (async () => { throw new Error("timeout"); }) as typeof fetch), null);
  assert.equal(await youtubeTitle("not an id!", ok({ title: "x" })), null, "never asks about a non-id");
  assert.equal(cleanTitle("x".repeat(300))!.length, 200);
  assert.equal(cleanTitle("‮evil"), "evil", "no bidi override reaches the list");
  const route = read("../api/mod/loop-videos/route.ts");
  assert.match(route, /const looked = typed \? null : await youtubeTitleLookup\(videoId\);/, "a new row gets its title");
  assert.match(route, /await backfillTitles\(rows, \{\n\s*lookup: \(v\) => youtubeTitleLookup\(v\), save: titleSaver\(pool\), deadlineMs: TITLE_LOOKUP_MS, perRead: BACKFILL_PER_READ,/, "older rows get theirs, a few per read, each asked once (loopVideoTitles.test.ts)");
  assert.match(read("../components/CommunityEmbedManager.tsx"), /\{v\.title \?\? v\.video_id\}/, "the id stays the fallback");
});

// ── 3b. replay the last stream ──────────────────────────────────────────────────────────────
test("the last stream: one of the site's own plays as a Replay; else its own YouTube id, else the newest cached VOD, else none — never a YouTube call", async () => {
  const db = (row: { stream_id: string | null; yt_video_id: string | null } | null) => ({ query: async () => ({ rows: row ? [row] : [] }) }) as never;
  const yes = async () => true;
  const no = async () => false;
  assert.deepEqual(await lastStream(db({ stream_id: "s-last", yt_video_id: "lastvod1" }), () => null, yes), { streamId: "s-last" }, "the site's own: a Replay");
  assert.deepEqual(await lastStream(db({ stream_id: "s-last", yt_video_id: "lastvod1" }), () => [{ id: "olderv1" }], no), { videoId: "lastvod1" }, "not openable: its recording leads the playlist");
  assert.deepEqual(await lastStream(db({ stream_id: "s-last", yt_video_id: null }), () => [{ id: "newestv" }], no), { videoId: "newestv" }, "the stream was not on YouTube: the VOD list's newest");
  assert.deepEqual(await lastStream(db({ stream_id: "s-last", yt_video_id: "lastvod1" }), () => null, async () => { throw new Error("db"); }), { videoId: "lastvod1" }, "a failed check is not openable");
  assert.equal(await lastStream(db(null), () => null, yes), null, "nothing known, nothing added");
  assert.equal(await lastStream({ query: async () => { throw new Error("db"); } } as never, () => null, yes), null);
  const list = [{ video_id: "aaaaaa1", title: "A" }, { video_id: "lastvod1", title: "L" }];
  assert.deepEqual(withLastVod(list, "lastvod1").map((v) => v.video_id), ["lastvod1", "aaaaaa1"], "first, once");
  assert.deepEqual(withLastVod(list, "newvid9").map((v) => v.video_id), ["newvid9", "aaaaaa1", "lastvod1"]);
  assert.equal(withLastVod(list, null), list);
  assert.match(read("./vods.ts"), /export function cachedVods\(\): Vod\[\] \| null \{\s*return cache\?\.vods \?\? null;\s*\}/, "a read of the cache, not a fetch");
  const schema = readFileSync(new URL("../../../config/instance-schema.mjs", import.meta.url), "utf8");
  assert.match(schema, /key: 'community\.replayLastVod', kind: 'bool', default: false, scope: 'server'/, "off by default");
  assert.match(read("../components/CommunityEmbedManager.tsx"), /<Toggle label="Replay the last stream first" on=\{replayLast\} onClick=\{toggleReplayLast\} busy=\{busy\} \/>/);
});
