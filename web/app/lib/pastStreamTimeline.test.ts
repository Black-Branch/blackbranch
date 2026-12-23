// One timeline over a past stream's recordings: which piece plays a moment, where a gap is, where
// playback carries on. Run: node --test app/lib/pastStreamTimeline.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTimeline, chapterAt, clock, locate, parseStreamTime, playOrder, type TimelinePiece } from "./pastStreamTimeline.ts";

const pt = (recordingId: string, at: number, length: number): TimelinePiece => ({ platform: "peertube", recordingId, at, length });
const yt = (recordingId: string, at: number): TimelinePiece => ({ platform: "youtube", recordingId, at, length: null });

// A one-hour stream: PeerTube recorded 0–1500 s, dropped, and recorded again 1800–3600 s.
const twoPieces = () => buildTimeline([pt("first", 0, 1500), pt("second", 1800, 1800)], 3600);

test("a moment inside a piece plays that piece at the moment's offset into it", () => {
  const p = locate(twoPieces(), 2000);
  assert.equal(p.kind, "piece");
  if (p.kind !== "piece") return;
  assert.equal(p.piece.recordingId, "second");
  assert.equal(p.offset, 200);
});

test("at a piece's edge: its last moment is still it, its end belongs to what follows", () => {
  const tl = twoPieces();
  const before = locate(tl, 1499.9);
  assert.equal(before.kind === "piece" && before.piece.recordingId, "first");
  assert.equal(locate(tl, 1500).kind, "gap");
  const start = locate(tl, 1800);
  assert.ok(start.kind === "piece" && start.piece.recordingId === "second" && start.offset === 0);
});

test("a moment in the gap is a gap, and playback carries on at the next piece's start", () => {
  const tl = twoPieces();
  const g = locate(tl, 1600);
  assert.deepEqual(g.kind === "gap" && { from: g.span.from, to: g.span.to, next: g.next }, { from: 1500, to: 1800, next: 1800 });
});

test("past the end there is nothing to play", () => {
  const tl = twoPieces();
  assert.equal(locate(tl, 3600).kind, "end");
  assert.equal(locate(tl, 99999).kind, "end");
});

test("a gap at the very end has nothing to carry on to", () => {
  const tl = buildTimeline([pt("only", 0, 1000)], 1200);
  const g = locate(tl, 1100);
  assert.ok(g.kind === "gap" && g.next === null);
});

test("with no PeerTube piece the YouTube recording plays the whole stream", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0)], 3600);
  const p = locate(tl, 3000);
  assert.ok(p.kind === "piece" && p.piece.platform === "youtube" && p.offset === 3000);
  assert.deepEqual(tl.spans.map((s) => [s.from, s.to]), [[0, 3600]]);
});

test("chosen, PeerTube plays where it has the moment; YouTube fills PeerTube's gap at the same moment", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0), pt("first", 0, 1500), pt("second", 1800, 1800)], 3600, "peertube");
  const inGap = locate(tl, 1600);
  assert.ok(inGap.kind === "piece" && inGap.piece.platform === "youtube" && inGap.offset === 1600);
  const after = locate(tl, 1900);
  assert.ok(after.kind === "piece" && after.piece.recordingId === "second" && after.offset === 100);
  assert.equal(tl.spans.filter((s) => !s.piece).length, 0, "no gap is left");
});

// Nothing chosen: the platform that holds the most of the stream plays it; the fixed order
// (PeerTube, YouTube, Twitch) only breaks a tie within the clock's two minutes.
const spansOf = (tl: ReturnType<typeof buildTimeline>) => tl.spans.map((s) => [s.from, s.to, s.piece?.recordingId ?? null]);
const tw = (recordingId: string, at: number, length: number): TimelinePiece => ({ platform: "twitch", recordingId, at, length });
// A 7.2-hour night whose PeerTube was killed 22 times: 20 fragments, YouTube and Twitch whole.
const BROKEN_NIGHT = 25906;
const FRAGMENTS: [number, number][] = [[0, 334], [537, 15], [667, 18], [13594, 62], [13801, 236], [14924, 34], [14984, 89],
  [15148, 66], [15238, 50], [15347, 81], [16387, 58], [16469, 93], [16755, 58], [16933, 77], [17110, 54], [17316, 34],
  [17521, 46], [17767, 42], [17966, 38], [18196, 38]];
const brokenNight = () => [
  ...FRAGMENTS.map(([at, len], i) => pt(`frag${i}`, at, len)),
  { platform: "youtube" as const, recordingId: "ytwhole0001", at: 0, length: BROKEN_NIGHT },
  tw("twwhole", 0, BROKEN_NIGHT),
];

test("a whole recording outranks a broken-up one: last night's shape plays YouTube in one span", () => {
  assert.deepEqual(spansOf(buildTimeline(brokenNight(), BROKEN_NIGHT)), [[0, BROKEN_NIGHT, "ytwhole0001"]]);
});

test("PeerTube whole beside YouTube whole plays PeerTube", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0), pt("whole", 0, 3600)], 3600);
  assert.deepEqual(spansOf(tl), [[0, 3600, "whole"]]);
});

test("the install's play order breaks the tie: YouTube named first plays where both are whole; a chosen platform still wins", () => {
  const pieces = [yt("abcdefghijk", 0), pt("whole", 0, 3600)];
  assert.deepEqual(spansOf(buildTimeline(pieces, 3600, undefined, playOrder(["youtube"]))), [[0, 3600, "abcdefghijk"]]);
  assert.deepEqual(spansOf(buildTimeline(pieces, 3600, "peertube", playOrder(["youtube"]))), [[0, 3600, "whole"]]);
  // More of the stream still outranks the order: PeerTube five minutes short plays YouTube either way.
  assert.deepEqual(spansOf(buildTimeline([yt("abcdefghijk", 0), pt("short", 0, 3300)], 3600, undefined, playOrder(["peertube"]))), [[0, 3600, "abcdefghijk"]]);
});

test("the play order setting read back: known platforms in its order, each once, the rest after in the default order", () => {
  assert.deepEqual(playOrder(["youtube"]), ["youtube", "peertube", "twitch"]);
  assert.deepEqual(playOrder([" Twitch ", "kick", "twitch", "youtube"]), ["twitch", "youtube", "peertube"]);
  assert.deepEqual(playOrder(null), ["peertube", "youtube", "twitch"]);
  assert.deepEqual(playOrder("youtube"), ["peertube", "youtube", "twitch"]);
});

test("PeerTube lacking five minutes in the middle plays YouTube throughout", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0), pt("first", 0, 1500), pt("second", 1800, 1800)], 3600);
  assert.deepEqual(spansOf(tl), [[0, 3600, "abcdefghijk"]]);
});

test("PeerTube chosen on last night's shape still plays its pieces where it holds them", () => {
  const tl = buildTimeline(brokenNight(), BROKEN_NIGHT, "peertube");
  assert.equal(playing(tl, 100), "frag0@100");
  assert.equal(playing(tl, 13900), "frag4@99");
  assert.equal(playing(tl, 5000), "ytwhole0001@5000", "the stretch PeerTube lacks plays the next platform");
  assert.equal(tl.spans.filter((s) => !s.piece).length, 0, "no gap");
});

test("with every platform broken the pieces are still joined", () => {
  // Covers: YouTube 2700 s, Twitch 2400 s, PeerTube 1800 s; none holds the whole.
  const tl = buildTimeline([pt("p1", 0, 1000), pt("p2", 2000, 800), yt("abcdefghijk", 900), tw("t1", 0, 1200), tw("t2", 2400, 1200)], 3600);
  assert.deepEqual(spansOf(tl), [[0, 900, "t1"], [900, 3600, "abcdefghijk"]], "no gap: together they hold the stream");
});

// The clock's rule: a stretch the chosen platform lacks for two minutes or less is no reason to play
// another platform.
const playing = (tl: ReturnType<typeof buildTimeline>, t: number) => {
  const p = locate(tl, t);
  return p.kind === "piece" ? `${p.piece.recordingId}@${p.offset}` : p.kind;
};

test("the chosen platform starting 8 s late still plays the stream from its start, on that platform", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0), pt("late", 8, 3592)], 3600, "peertube");
  assert.equal(playing(tl, 0), "late@0", "from its first frame");
  assert.equal(playing(tl, 100), "late@92");
  assert.ok(tl.spans.every((s) => s.piece?.platform === "peertube"), "YouTube never plays");
  const ytChosen = buildTimeline([yt("abcdefghijk", 3), pt("first", 0, 3600)], 3600, "youtube");
  assert.equal(playing(ytChosen, 1), "abcdefghijk@0", "the same for YouTube chosen");
});

test("a 60 s hole mid-stream stays on the chosen platform: the hole is jumped to its next recording", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0), pt("first", 0, 1500), pt("second", 1560, 2040)], 3600, "peertube");
  assert.equal(playing(tl, 1499), "first@1499");
  assert.equal(playing(tl, 1500), "second@0", "the hole plays the next recording from its start");
  assert.equal(playing(tl, 1530), "second@0");
  assert.deepEqual(tl.spans.map((s) => [s.from, s.to, s.piece?.recordingId]), [[0, 1500, "first"], [1500, 3600, "second"]], "no gap, no YouTube");
});

test("a 10-minute hole is a difference: the other platform plays it, or with none it is a gap", () => {
  const pieces = [pt("first", 0, 1500), pt("second", 2100, 1500)];
  const both = buildTimeline([yt("abcdefghijk", 0), ...pieces], 3600, "peertube");
  assert.equal(playing(both, 1800), "abcdefghijk@1800");
  assert.equal(playing(both, 2100), "second@0", "back on the chosen platform after it");
  const alone = buildTimeline(pieces, 3600, "peertube");
  const g = locate(alone, 1800);
  assert.ok(g.kind === "gap" && g.next === 2100);
});

test("a recording ending 20 s before the stream's end is the end: nothing else plays the last seconds", () => {
  const tl = buildTimeline([yt("abcdefghijk", 0), pt("first", 0, 3580)], 3600, "peertube");
  assert.equal(playing(tl, 3590), "first@3580", "its last frame: it ends, and so does the stream");
  assert.deepEqual(tl.spans.map((s) => [s.from, s.to, s.piece?.recordingId]), [[0, 3600, "first"]]);
});

test("a piece whose first frame came before the stream's start plays from its offset", () => {
  const p = locate(buildTimeline([pt("early", -30, 600)], 570), 0);
  assert.ok(p.kind === "piece" && p.offset === 30);
});

test("a stream still without an end takes its length from the pieces", () => {
  assert.equal(buildTimeline([pt("a", 0, 700)], 0).length, 700);
});

test("?t= takes plain seconds or 1h2m3s; anything else is not a time", () => {
  assert.equal(parseStreamTime("3723"), 3723);
  assert.equal(parseStreamTime("1h2m3s"), 3723);
  assert.equal(parseStreamTime("2m"), 120);
  assert.equal(parseStreamTime("45s"), 45);
  for (const bad of ["", null, "abc", "1x", "-5", "h"]) assert.equal(parseStreamTime(bad), null, String(bad));
});

test("a moment lies in the last chapter starting at or before it; before the first, in none", () => {
  const chapters = [{ t: 120 }, { t: 600 }, { t: 2400 }];
  assert.equal(chapterAt(chapters, 0), -1);
  assert.equal(chapterAt(chapters, 119), -1);
  assert.equal(chapterAt(chapters, 120), 0, "a chapter's own start is in it");
  assert.equal(chapterAt(chapters, 599), 0);
  assert.equal(chapterAt(chapters, 600), 1);
  assert.equal(chapterAt(chapters, 3599), 2, "the last runs to the end");
  assert.equal(chapterAt([], 50), -1);
});

test("a time reads as h:mm:ss, or m:ss under an hour", () => {
  assert.equal(clock(3723), "1:02:03");
  assert.equal(clock(65), "1:05");
});
