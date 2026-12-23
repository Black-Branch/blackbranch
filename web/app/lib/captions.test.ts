// Live subtitles in the browser (captions.ts): what a viewer sees, and when. The words fold as the
// server folded them; each shows at its spoken time on this browser's clock plus how far this
// player's picture is behind; a word already due shows at once. A `clear` or `off` ends the words on
// the same clock, and the words are laid into rows that never move once placed.
// Run: node --test app/lib/captions.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addOffsetSample, captionDelayS, captionLangToAsk, captionLines, captionMenuRows, captionShadow, otherScale, captionView, captionsNow, captionsSeen, foldCaptions, layRows, parseCaptionDelays,
  receiveCaptions, captionsReopened, reopenCaptions, resetCaptions, rowLayout, stepCaptionDelay, steadyTime, DEFAULT_LAYOUT, ICON_CHARS, NO_CAPTIONS,
  ROW_BUDGET, translatedLines, captionWeightShown, captionWeightsFor, weightWidthFactor, type CaptionEvent, type CaptionsState,
} from "./captions.ts";
import { STREAM_CLOCK } from "./streamClock.generated.mjs";
import { FONTS, faceWeights, fontWidthFactor } from "./settingsFonts.ts";

const { TYPICAL_DELAY_S } = STREAM_CLOCK;

const S = 1_000_000_000_000; // server ms
const add = (src: string, id: string, w: string, a: number): CaptionEvent => ({ kind: "add", src, id, w, a, b: a + 300 });
/** `src` says `words`, one word every 100 ms from `at`; ids `<src><prefix><i>`. */
const said = (src: string, words: string, at: number, prefix = "") => words.split(" ").map((w, i) => add(src, `${src}${prefix}${i}`, w, at + i * 100));
const text = (lines: ReturnType<typeof captionLines>["lines"]) => lines.map((l) => `${l.label ? `${l.label}: ` : ""}${l.words.map((x) => x.w).join(" ")}`);

test("the events fold into the words a viewer reads: words only append, a clear and off end words without deleting them", () => {
  let s = foldCaptions(NO_CAPTIONS, [
    { kind: "sources", list: [{ src: "mic", label: "" }, { src: "discord", label: "Guest" }] },
    add("mic", "1", "hello", S),
    add("mic", "2", "big", S + 300),
    add("mic", "1", "again", S + 400),
  ], S);
  assert.deepEqual(s.words.mic?.map((x) => x.w), ["hello", "big"], "appended in order; a word already held stays as it is");
  // An older server's revisions of the unsettled tail, and the `settle` the server still sends for
  // older pages: nothing here changes for them.
  const older = [
    { kind: "change", src: "mic", id: "2", w: "planet", a: S + 600, b: S + 900 },
    { kind: "settle", src: "mic", ids: ["1", "2"] },
    { kind: "remove", src: "mic", ids: ["2"] },
  ] as unknown as CaptionEvent[];
  s = foldCaptions(s, [...older, add("discord", "g", "hi", S + 100)], S + 1000);
  assert.deepEqual(s.words.mic, [{ id: "1", w: "hello", a: S, b: S + 300 }, { id: "2", w: "big", a: S + 300, b: S + 600 }]);
  s = foldCaptions(s, [{ kind: "clear", src: "discord" }], S + 5000);
  assert.deepEqual(s.words.mic?.map((x) => x.w), ["hello", "big"]);
  assert.deepEqual(s.words.discord?.map((x) => [x.w, x.end]), [["hi", S + 5000]], "a clear stamps its time on the words it ends");
  const off = foldCaptions(s, [{ kind: "off" }], S + 6000);
  assert.deepEqual(off.words.mic?.map((x) => x.end), [S + 6000, S + 6000], "off ends every open word at its time");
  assert.deepEqual(off.words.discord?.map((x) => x.end), [S + 5000], "a word already ended keeps its end");
  assert.deepEqual(foldCaptions(off, [], S + 6000 + 120_000).words, {}, "ended words are dropped once long past");
  const snap = foldCaptions(s, [{ kind: "snapshot", sources: [{ src: "vm", label: "Clip" }], words: { vm: [{ id: "v", w: "yes", a: S, b: S }] } }], S + 5000);
  assert.deepEqual(snap.words.mic?.map((x) => x.end), [S + 5000, S + 5000], "a snapshot that leaves a source out ends its words, never deletes them");
  assert.deepEqual(snap.words.vm?.map((x) => x.w), ["yes"]);
});

test("each word waits for its spoken time plus the picture's delay; a word already due shows at once", () => {
  const s = foldCaptions(NO_CAPTIONS, [add("mic", "1", "one", S), add("mic", "2", "two", S + 1000)], S + 1000);
  const offset = 250; // this browser's clock runs 250 ms ahead of the server's
  const delay = 5;
  assert.deepEqual(captionLines(s, S + 250 + 4999, offset, delay).lines, [], "one is held until its picture arrives");
  let v = captionLines(s, S + 250 + 5000, offset, delay);
  assert.deepEqual(text(v.lines), ["one"]);
  assert.equal(v.next, S + 1000 + 250 + 5000, "the next word's due time, to wake for");
  v = captionLines(s, S + 60_000, offset, delay);
  assert.deepEqual(text(v.lines), ["one two"], "late words show at once");
  assert.equal(v.next, null);
});

// ── the picture's clock: a clear, off or remove acts when the picture reaches it ──
// Words spoken 0 to 3 s, the transcriber's `clear` 7 s in (after 4 s of silence), a player 8 s behind.
const SPOKEN = ["we", "start", "with", "the", "weather", "report", "today"];
function spokenRun(endKind: "clear" | "off"): CaptionsState {
  let s = NO_CAPTIONS;
  SPOKEN.forEach((w, i) => { s = foldCaptions(s, [add("mic", `w${i}`, w, S + i * 500)], S + i * 500 + 200); });
  return foldCaptions(s, [endKind === "clear" ? { kind: "clear", src: "mic" } : { kind: "off" }], S + 7000);
}

for (const endKind of ["clear", "off"] as const) {
  test(`a ${endKind} arriving before the picture reaches the words: they still show as each falls due, and go at its time plus the delay`, () => {
    const s = spokenRun(endKind);
    const at = (ms: number) => captionLines(s, S + ms, 0, 8);
    assert.deepEqual(at(7999).lines, [], "nothing before the picture reaches the first word");
    assert.deepEqual(text(at(8000).lines), ["we"]);
    assert.equal(at(8000).next, S + 8500, "wakes for the next word");
    assert.deepEqual(text(at(9600).lines), ["we start with the"]);
    assert.deepEqual(text(at(14_999).lines), ["we start with the weather report today"]);
    assert.equal(at(14_999).lines[0]?.leaving, false);
    assert.equal(at(14_999).next, S + 15_000, "wakes when the end is reached");
    // The last word's spoken end plus its reading hold (38 characters, 2.2 s) is 13.5 s: the end is later, and it is the end.
    assert.equal(at(15_000).lines[0]?.leaving, true, "at 15 s the words stop showing, not later: the block fades out");
    assert.equal(at(15_000).next, S + 15_500, "wakes when the fade is over");
    assert.equal(at(15_499).lines.length, 1, "fading for half a second");
    assert.deepEqual(at(15_500).lines, [], "and is gone once faded");
    assert.equal(at(15_500).next, null);
  });
}

test("an ended block whose end comes soon after its last word: the last word stays for its reading hold, then fades over 500 ms", () => {
  // "the quick brown fox jumps over it." is 34 characters: two seconds of reading at 17 a second.
  const s = foldCaptions(NO_CAPTIONS, [...said("mic", "the quick brown fox jumps over it.", S), { kind: "clear", src: "mic" }], S + 1000);
  const last = S + 600 + 300; // the last word's spoken end
  const at = (ms: number) => captionLines(s, ms, 0, 0);
  assert.equal(at(last + 1999).lines[0]?.leaving, false, "held while it is read");
  assert.equal(at(last + 1999).next, last + 2000);
  assert.equal(at(last + 2000).lines[0]?.leaving, true, "then it fades");
  assert.equal(at(last + 2499).lines.length, 1);
  assert.deepEqual(at(last + 2500).lines, [], "over 500 ms");
  // A short line still has a second and a half; a long one no more than four.
  const short = foldCaptions(NO_CAPTIONS, [add("mic", "1", "yes", S), { kind: "clear", src: "mic" }], S + 10);
  assert.equal(captionLines(short, S + 300 + 1499, 0, 0).lines[0]?.leaving, false);
  assert.equal(captionLines(short, S + 300 + 1500, 0, 0).lines[0]?.leaving, true);
  const long = foldCaptions(NO_CAPTIONS, [...said("mic", "x".repeat(30) + " " + "y".repeat(30) + " " + "z".repeat(30), S), { kind: "clear", src: "mic" }], S + 10);
  const lastLong = S + 200 + 300;
  assert.equal(captionLines(long, lastLong + 3999, 0, 0, { ...DEFAULT_LAYOUT, rows: 4 }).lines[0]?.leaving, false);
  assert.equal(captionLines(long, lastLong + 4000, 0, 0, { ...DEFAULT_LAYOUT, rows: 4 }).lines[0]?.leaving, true, "four seconds at most");
});

// ── a word once shown stays: the time the box is read at never steps back by a little ──
/** The word ids on screen, by row key. */
const onScreen = (lines: ReturnType<typeof captionLines>["lines"]) => lines.flatMap((l) => l.words.map((x) => `${l.key}|${x.id}`));
/** Every word shown at `before` is still shown, in the same row, at `after`. */
const noneLeft = (before: string[], after: string[], why: string) => {
  for (const x of before) assert.ok(after.includes(x), `${why}: ${x} left`);
};

test("the time only moves forward: a small step back is held, a large one (a seek, a mode change) and an explicit seek are followed", () => {
  assert.equal(steadyTime(null, 5000), 5000, "the first read is taken");
  assert.equal(steadyTime(5000, 5300), 5300, "forward is followed");
  assert.equal(steadyTime(5000, 4800), 5000, "0.2 s back is held");
  assert.equal(steadyTime(5000, 4500), 5000, "0.5 s back (a hold that rose by half a second) is held");
  assert.equal(steadyTime(5000, 3400), 3400, "1.6 s back: the picture went back, and the box follows");
  assert.equal(steadyTime(5000, 4900, true), 4900, "an explicit seek is followed however small");
});

test("live words spoken a word every 0.1 s: the position stepping back 0.2 s, the hold rising 0.5 s, a late settle: no shown word leaves", () => {
  // A long run of his words, a player 2 s behind; looked at every 50 ms through the steady time.
  const words = "the river was calm this morning and the boats stayed in the harbor until noon when a new bridge opened after three years of planning and building it".split(" ")
    .map((w, i) => add("mic", `m${i}`, w, S + i * 100));
  let s = foldCaptions(NO_CAPTIONS, words, S + 3000);
  let read: number | null = null;
  const look = (localNow: number, delayS: number) => {
    const hold = delayS * 1000;
    read = steadyTime(read, localNow - hold);
    return onScreen(captionLines(s, read + hold, 0, delayS).lines);
  };
  let before = look(S + 2000 + 1200, 2);
  assert.ok(before.length >= 5, "premise: words are showing");
  // The position steps back 0.2 s (a stale read).
  let after = look(S + 2000 + 1000, 2);
  noneLeft(before, after, "a 0.2 s step back");
  assert.ok(onScreen(captionLines(s, S + 2000 + 1000, 0, 2).lines).length < before.length, "premise: read raw, the step back would take words off");
  // The hold rises by half a second (a new delay sample).
  before = look(S + 2000 + 1300, 2);
  after = look(S + 2000 + 1350, 2.5);
  noneLeft(before, after, "the hold rising 0.5 s");
  // A settle arriving after its words showed (the server's batch for pages on an older build).
  before = look(S + 2000 + 1400, 2.5);
  s = foldCaptions(s, [{ kind: "settle", src: "mic", ids: words.map((e) => (e as { id: string }).id) }] as unknown as CaptionEvent[], S + 4000);
  after = look(S + 2000 + 1450, 2.5);
  noneLeft(before, after, "a late settle");
  // And on from there, every 50 ms for two seconds: nothing that showed leaves while its block is open.
  for (let t = 1500; t < 3500; t += 50) {
    before = after;
    after = look(S + 2000 + t, 2.5);
    for (const x of before) if (!after.includes(x)) assert.ok(!after.some((y) => y.endsWith(`|${x.split("|")[1]}`)), `${x} redrawn elsewhere at ${t}`);
  }
});

// ── rows ──
const SENTENCES = [
  "the river was calm this morning and the boats stayed in the harbor until noon",
  "a new bridge opens next spring after three years of planning and building",
  "everyone agreed that the library should stay open later on weekdays",
  "internationalization of the documentation continues",
].join(" ").split(" ");

test("rows: adding words never moves a word already placed, a row keeps to the budget, a long word gets its own row", () => {
  const words = SENTENCES.map((w, i) => ({ id: String(i), w }));
  const rowOf = (rows: { id: string }[][]) => new Map(rows.flatMap((r, i) => r.map((x) => [x.id, i] as const)));
  const full = rowOf(layRows(words, ROW_BUDGET));
  for (let n = 1; n <= words.length; n++) {
    const rows = layRows(words.slice(0, n), ROW_BUDGET);
    for (const [id, r] of rowOf(rows)) assert.equal(r, full.get(id), `word ${id} keeps its row with ${n} words`);
    for (const r of rows) assert.ok(r.map((x) => x.w).join(" ").length <= ROW_BUDGET || r.length === 1);
  }
  assert.deepEqual(layRows([{ w: "short" }, { w: "x".repeat(50) }, { w: "tail" }], ROW_BUDGET).map((r) => r.length), [1, 1, 1]);
});

test("as a run plays: a word's text and row never change, the two rows are shared, a row holds only its speaker", () => {
  // The streamer talks throughout; two guests and a third chime in; each word arrives a second
  // after it is spoken (when it settles).
  let s = foldCaptions(NO_CAPTIONS, [{ kind: "sources", list: [
    { src: "mic", label: "" }, { src: "g1", label: "Guest" }, { src: "g2", label: "Caller" }, { src: "g3", label: "Clip" },
  ] }], S);
  const delay = 2;
  const seen = new Map<string, string>(); // word id -> "rowKey|text"
  const due: { at: number; e: CaptionEvent }[] = [];
  let t = 0;
  const say = (src: string, i: number, w: string) => { due.push({ at: t + 1000, e: add(src, `${src}-${i}`, w, S + t) }); };
  for (let i = 0; i < SENTENCES.length; i++) {
    t = i * 350;
    say("mic", i, SENTENCES[i]!);
    if (i % 5 === 2) say("g1", i, SENTENCES[(i * 3) % SENTENCES.length]!);
    if (i % 7 === 4) say("g2", i, SENTENCES[(i * 5) % SENTENCES.length]!);
    if (i === 30) say("g3", i, "applause");
    const arrived = due.filter((x) => x.at <= t);
    if (arrived.length) s = foldCaptions(s, arrived.map((x) => x.e), S + t + 100);
    due.splice(0, arrived.length);
    // Look at the picture a few times per word.
    for (const look of [t + 2000, t + 2150, t + 2300]) {
      const { lines } = captionLines(s, S + look, 0, delay);
      const others = lines.filter((l) => l.src !== "mic");
      assert.ok(lines.filter((l) => l.src === "mic").length <= 2, "the streamer has at most the window's two rows");
      for (const src of new Set(others.map((l) => l.src))) {
        assert.equal(others.filter((l) => l.src === src).length, 1, "another speaker who began beside the streamer keeps one row");
      }
      assert.ok(lines.findIndex((l) => l.src === "mic") === -1 || lines.slice(lines.findIndex((l) => l.src === "mic")).every((l) => l.src === "mic"),
        "other speakers sit above the streamer");
      for (const l of lines) {
        assert.ok(l.words.every((x) => x.id.startsWith(`${l.src}-`)), "a row holds only its speaker");
        const budget = l.src === "mic" ? DEFAULT_LAYOUT.budget : DEFAULT_LAYOUT.otherBudget;
        assert.ok(l.words.map((x) => x.w).join(" ").length <= budget || l.words.length === 1);
        for (const x of l.words) {
          const now = `${l.key}|${x.w}`;
          const was = seen.get(x.id);
          if (was !== undefined) assert.equal(now, was, `word ${x.id} stays put`);
          seen.set(x.id, now);
        }
      }
    }
  }
  assert.ok(seen.size > 30, "the run was looked at while words showed");
});

// ── the window's shared rows ──
// A narrow window (12 characters for the streamer, 10 for another speaker) so a few words fill rows.
const NARROW = (rows: number) => ({ rows, budget: 12, otherBudget: 10 });
const words =(lines: ReturnType<typeof captionLines>["lines"]) => lines.map((l) => `${l.src}: ${l.words.map((x) => x.w).join(" ")}`);
const LABELS: CaptionEvent = { kind: "sources", list: [{ src: "mic", label: "" }, { src: "discord", label: "Guest" }, { src: "vm", label: "Bot" }] };

test("rows alone: whoever speaks alone has every row, filled from the bottom, never an empty one", () => {
  const mic = foldCaptions(NO_CAPTIONS, [LABELS, ...said("mic", "one two three four five six seven eight nine", S)], S + 1000);
  const at = (rows: number) => words(captionLines(mic, S + 5000, 0, 0, NARROW(rows)).lines);
  assert.deepEqual(at(4), ["mic: three four", "mic: five six", "mic: seven eight", "mic: nine"]);
  assert.deepEqual(at(2), ["mic: seven eight", "mic: nine"], "the last rows; the older roll off whole");
  assert.deepEqual(at(1), ["mic: nine"]);
  const short = foldCaptions(NO_CAPTIONS, [LABELS, ...said("mic", "hi there", S)], S + 1000);
  assert.deepEqual(words(captionLines(short, S + 5000, 0, 0, NARROW(4)).lines), ["mic: hi there"], "one row of words is one row: no empty rows under or above it");
  const guest = foldCaptions(NO_CAPTIONS, [LABELS, ...said("discord", "red green blue cyan pink", S)], S + 1000);
  const g = captionLines(guest, S + 5000, 0, 0, NARROW(3)).lines;
  assert.deepEqual(words(g), ["discord: red green", "discord: blue cyan", "discord: pink"], "another speaker alone has every row too");
  assert.deepEqual(g.map((l) => [l.icon, l.label]), [[true, "Guest"], [false, "Guest"], [false, "Guest"]], "the icon on their top row only; the rest indented");
});

test("rows together: another speaker who begins beside the streamer has one row directly above him; he has the rest", () => {
  const s = foldCaptions(NO_CAPTIONS, [
    LABELS,
    ...said("mic", "one two", S),
    ...said("discord", "red green blue cyan", S + 500),
    ...said("mic", "three four five six seven", S + 3000, "b"),
  ], S + 4000);
  const two = captionLines(s, S + 5000, 0, 0, NARROW(2)).lines;
  assert.deepEqual(words(two), ["discord: blue cyan", "mic: seven"]);
  assert.deepEqual(two.map((l) => l.icon), [true, false], "the guest's only row begins with the icon; the streamer has none");
  assert.deepEqual(words(captionLines(s, S + 5000, 0, 0, NARROW(3)).lines), ["discord: blue cyan", "mic: five six", "mic: seven"]);
  assert.deepEqual(words(captionLines(s, S + 5000, 0, 0, NARROW(1)).lines), ["mic: seven"], "one row: the streamer's");
});

test("another speaker starting removes no row already showing, and their stopping brings none back", () => {
  const two = NARROW(2);
  // The streamer fills both rows alone.
  let s = foldCaptions(NO_CAPTIONS, [LABELS, ...said("mic", "one two three four", S)], S + 400);
  assert.deepEqual(words(captionLines(s, S + 1000, 0, 0, two).lines), ["mic: one two", "mic: three four"]);
  // A guest begins: both of his rows stay, the guest's row comes in above them (one row more than
  // the window's count, until his next row).
  s = foldCaptions(s, said("discord", "hi there", S + 1000), S + 1100);
  const over = captionLines(s, S + 1200, 0, 0, two).lines;
  assert.deepEqual(words(over), ["discord: hi there", "mic: one two", "mic: three four"]);
  // His next row rolls his own off down to what the guest leaves him.
  s = foldCaptions(s, said("mic", "five six", S + 2000, "b"), S + 2100);
  assert.deepEqual(words(captionLines(s, S + 2200, 0, 0, two).lines), ["discord: hi there", "mic: five six"]);
  // The guest stops: their row holds for its reading, fades, and goes; none of his comes back.
  s = foldCaptions(s, [{ kind: "clear", src: "discord" }], S + 2500);
  const guestGone = S + 1100 + 300 + 1500 + 500; // last word's end, the hold of 8 characters, the fade
  assert.deepEqual(words(captionLines(s, guestGone - 1, 0, 0, two).lines), ["discord: hi there", "mic: five six"]);
  assert.deepEqual(words(captionLines(s, guestGone, 0, 0, two).lines), ["mic: five six"]);
  // His next row has the window to himself again.
  s = foldCaptions(s, said("mic", "seven", S + 4000, "c"), S + 4000);
  assert.deepEqual(words(captionLines(s, S + 4100, 0, 0, two).lines), ["mic: five six", "mic: seven"]);
});

test("the handover: when the streamer starts over another speaker's two rows, theirs stay whole and his comes in under them", () => {
  let s = foldCaptions(NO_CAPTIONS, [LABELS, ...said("discord", "red green blue cyan", S)], S + 1000);
  const before = captionLines(s, S + 5000, 0, 0, NARROW(2)).lines;
  assert.deepEqual(words(before), ["discord: red green", "discord: blue cyan"]);
  s = foldCaptions(s, [add("mic", "m0", "wait", S + 5000)], S + 5000);
  const after = captionLines(s, S + 5000, 0, 0, NARROW(2)).lines;
  assert.deepEqual(words(after), ["discord: red green", "discord: blue cyan", "mic: wait"]);
  assert.deepEqual(after.slice(0, 2).map((l) => l.key), before.map((l) => l.key), "the same rows, their words unmoved");
  // The guest's next row: one row, above him.
  s = foldCaptions(s, [add("discord", "g9", "pink", S + 5500)], S + 5500);
  assert.deepEqual(words(captionLines(s, S + 6200, 0, 0, NARROW(2)).lines), ["discord: pink", "mic: wait"]);
});

test("a row replaced in a one-row allotment waits for the one it replaces to be read, at most 0.3 s", () => {
  // The streamer speaks first, so a guest has one row; "alpha beta" (10 characters) takes 0.59 s to read.
  const base = [LABELS, add("mic", "m", "hello", S - 1000), add("discord", "g0", "alpha", S), add("discord", "g1", "beta", S + 100)];
  const guest = (lines: ReturnType<typeof captionLines>["lines"]) => words(lines).filter((x) => x.startsWith("discord"));
  // The next row's first word 0.2 s in: owed 0.39 s, held only 0.3 s.
  const late = foldCaptions(NO_CAPTIONS, [...base, add("discord", "g2", "gamma", S + 200)], S + 300);
  assert.deepEqual(guest(captionLines(late, S + 499, 0, 0, NARROW(2)).lines), ["discord: alpha beta"]);
  assert.equal(captionLines(late, S + 300, 0, 0, NARROW(2)).next, S + 500, "wakes when the held row is due");
  assert.deepEqual(guest(captionLines(late, S + 500, 0, 0, NARROW(2)).lines), ["discord: gamma"], "never later than 0.3 s");
  // 0.4 s in: owed 0.19 s, held that long.
  const soon = foldCaptions(NO_CAPTIONS, [...base, add("discord", "g2", "gamma", S + 400)], S + 500);
  assert.deepEqual(guest(captionLines(soon, S + 587, 0, 0, NARROW(2)).lines), ["discord: alpha beta"]);
  assert.deepEqual(guest(captionLines(soon, S + 589, 0, 0, NARROW(2)).lines), ["discord: gamma"]);
  // Read already: no wait.
  const read = foldCaptions(NO_CAPTIONS, [...base, add("discord", "g2", "gamma", S + 1000)], S + 1000);
  assert.deepEqual(guest(captionLines(read, S + 1000, 0, 0, NARROW(2)).lines), ["discord: gamma"]);
});

const shownRows = (v: ReturnType<typeof translatedLines>) => v.lines.map((l) => l.words.map((x) => x.w).join(" "));
test("a translated line uses the window's rows, at least two", () => {
  const line = (a: number, text: string): CaptionEvent => ({ kind: "line", lang: "es", src: "mic", a, b: a + 500, text });
  const s = foldCaptions(NO_CAPTIONS, [LABELS, line(S, "uno dos tres cuatro"), line(S + 600, "cinco seis siete ocho nueve")], S + 1200);
  const at = (rows: number) => shownRows(translatedLines(s, "es", S + 1500, 0, 0, NARROW(rows)));
  assert.deepEqual(at(1), ["siete ocho", "nueve"], "one row is too few for a whole line: two");
  assert.deepEqual(at(4), ["uno dos tres", "cuatro", "cinco seis", "siete ocho", "nueve"].slice(-4));
});

test("the row budget comes from the window's width and text size; another speaker's smaller text, less its icon", () => {
  const wide = rowLayout(2, 640, 18);
  assert.ok(wide.budget > rowLayout(2, 320, 18).budget, "a wider window holds more");
  assert.ok(wide.budget > rowLayout(2, 640, 36).budget, "bigger text holds less");
  assert.ok(wide.otherBudget > wide.budget - ICON_CHARS, "another speaker's text is smaller, so more fits beside the icon");
  assert.deepEqual([rowLayout(0, 640, 18).rows, rowLayout(9, 640, 18).rows], [1, 4], "one to four rows");
});

test("a wider font holds fewer characters a row: every monospace face counts as at least 1.25 Fira Sans", () => {
  const mono = FONTS.filter((f) => f.group === "Mono" || f.value.includes("monospace"));
  assert.ok(mono.length >= 4);
  for (const f of mono) {
    assert.ok(fontWidthFactor(f.value) >= 1.25, `${f.label}: ${fontWidthFactor(f.value)}`);
    assert.ok(rowLayout(2, 640, 18, fontWidthFactor(f.value)).budget < rowLayout(2, 640, 18).budget, f.label);
  }
  assert.equal(fontWidthFactor("var(--font-fira-sans)"), 1, "the default face is the measure");
});

// ── the delay ──
const native = { source: "native" as const, mode: "webrtc" as const };
const ntp = { source: "native" as const, mode: "webrtc" as const, seconds: 1.4, method: "ntp" as const };

test("the delay on Auto: this player's measured figure while it plays, else the typical one", () => {
  assert.equal(captionDelayS(native, ntp, true, {}), 1.4);
  assert.equal(captionDelayS(native, ntp, false, {}), TYPICAL_DELAY_S.native, "paused: the measured figure keeps growing, so it is not used");
  const hls = { source: "native" as const, mode: "hls" as const };
  assert.equal(captionDelayS(hls, ntp, true, {}), TYPICAL_DELAY_S.nativeHls, "a figure from the other transport is not this player's");
  assert.equal(captionDelayS(hls, { source: "native", mode: "hls", seconds: 3, method: "edge" }, true, {}), TYPICAL_DELAY_S.nativeHls,
    "edge is only the distance from the playlist's end, not the whole delay");
  const yt = { source: "youtube" as const, mode: null };
  assert.equal(captionDelayS(yt, { source: "youtube", mode: null, seconds: null, method: "none" }, true, {}), TYPICAL_DELAY_S.youtube);
  assert.equal(captionDelayS({ source: "twitch", mode: null }, { source: "twitch", mode: null, seconds: 4.2, method: "api" }, true, {}), 4.2);
});

test("the delay row: half-second steps, never below 0, kept per source, Auto puts the site's figure back", () => {
  const yt = { source: "youtube" as const, mode: null };
  let d = stepCaptionDelay(yt, null, true, {}, -1);
  assert.equal(captionDelayS(yt, null, true, d), TYPICAL_DELAY_S.youtube - 0.5, "YouTube's fixed figure, half a second less");
  assert.deepEqual(d, { youtube: TYPICAL_DELAY_S.youtube - 0.5 }, "an embed keeps the seconds themselves");
  for (let i = 0; i < 40; i++) d = stepCaptionDelay(yt, null, true, d, -1);
  assert.equal(captionDelayS(yt, null, true, d), 0, "0 is as early as it goes: each word as it arrives");
  const kick = { source: "kick" as const, mode: null };
  assert.equal(captionDelayS(kick, null, true, d), TYPICAL_DELAY_S.kick, "another source keeps its own (here Auto)");
  d = stepCaptionDelay(kick, null, true, d, 1);
  assert.equal(captionDelayS(yt, null, true, d), 0, "and a change for it leaves YouTube's alone");
  d = stepCaptionDelay(yt, null, true, d, null);
  assert.equal(captionDelayS(yt, null, true, d), TYPICAL_DELAY_S.youtube, "Auto");
  assert.equal(d.youtube, undefined);
});

test("the delay on our player follows its measurement: kept as the difference from it, shown as the total", () => {
  const d = stepCaptionDelay(native, ntp, true, {}, 1);
  assert.equal(captionDelayS(native, ntp, true, d), 2, "1.4 s measured, one step up onto the half-second grid");
  const later = { ...ntp, seconds: 2.4 };
  assert.equal(captionDelayS(native, later, true, d), 3, "the measurement grows a second; the total follows it");
  const low = stepCaptionDelay(native, ntp, true, {}, -1);
  assert.equal(captionDelayS(native, { ...ntp, seconds: 0.2 }, true, low), 0, "never below 0 when the measurement falls");
});

test("the stored delays read back: known sources with a number; anything else is Auto", () => {
  assert.deepEqual(parseCaptionDelays('{"youtube":4,"native":-0.5,"twitch":"x","nope":3,"kick":999}'), { youtube: 4, native: -0.5 });
  assert.deepEqual(parseCaptionDelays("not json"), {});
  assert.deepEqual(parseCaptionDelays(null), {});
});

test("this browser's offset to the server clock is the smallest of the last minute", () => {
  let o = addOffsetSample([], 10_000, 9_000); // 1000 ms (some of it transit)
  assert.equal(o.offset, 1000);
  o = addOffsetSample(o.samples, 20_000, 19_200); // 800: less transit
  assert.equal(o.offset, 800);
  o = addOffsetSample(o.samples, 30_000, 27_000); // a slow frame does not drag it
  assert.equal(o.offset, 800);
  o = addOffsetSample(o.samples, 85_000, 84_000); // the 800 sample is past a minute old
  assert.equal(o.offset, 1000);
});

test("the store: a frame folds in and carries the clock; an off ends the words at its frame's time", () => {
  assert.equal(captionsSeen(), false, "no caption feed seen yet: no CC control");
  receiveCaptions({ type: "captions", now: S, events: [add("mic", "1", "hello", S - 100)] }, S + 40);
  assert.equal(captionsSeen(), true, "a frame arrived: the feed is live");
  const { state, offset } = captionsNow();
  assert.equal(offset, 40);
  assert.deepEqual(text(captionLines(state, S + 40 + 2000, offset, 2).lines), ["hello"]);
  receiveCaptions({ type: "captions", now: S + 5, events: [{ kind: "off" }] }, S + 50);
  assert.deepEqual(text(captionLines(captionsNow().state, S + 40 + 2000, 40, 2).lines), ["hello"], "still showing: the picture has not reached the off");
  // The off came at once, so the word's reading hold (1.5 s after its spoken end) and the fade decide.
  assert.deepEqual(captionLines(captionsNow().state, S + 200 + 40 + 2000 + 1500 + 500, 40, 2).lines, [], "gone once the picture reaches it, read and faded");
  resetCaptions();
});

// ── the socket reopening ──
type SnapWord = { id: string; w: string; a: number; b: number };
const snapWords = (s: CaptionsState, src: string, from: number): SnapWord[] => s.words[src]!.slice(from).map(({ id, w, a, b }) => ({ id, w, a, b }));
const snapshot = (words: Record<string, SnapWord[]>, sources = [{ src: "mic", label: "" }]): CaptionEvent => ({ kind: "snapshot", sources, words });

test("a reopen then a snapshot sharing words: every word held stays the same object in the same block, the new ones appended", () => {
  const s = foldCaptions(NO_CAPTIONS, said("mic", "the river was calm this morning", S), S + 600);
  const r = reopenCaptions(s, S + 1000);
  assert.ok(r.words.mic === s.words.mic, "the reopen touches no word");
  const snap = foldCaptions(r, [snapshot({ mic: [...snapWords(s, "mic", 2), { id: "x", w: "again", a: S + 1100, b: S + 1300 }] })], S + 1200);
  s.words.mic!.forEach((x, i) => assert.ok(snap.words.mic![i] === x, `word ${i} is the same object`));
  assert.deepEqual(snap.words.mic!.map((x) => x.w), ["the", "river", "was", "calm", "this", "morning", "again"]);
  assert.ok(snap.words.mic!.every((x) => x.end === undefined), "the block continues, still open");
  assert.equal(snap.reopen, undefined, "the reopen is settled");
  const before = captionLines(s, S + 900 + 2000, 0, 2).lines;
  const after = captionLines(snap, S + 900 + 2000, 0, 2).lines;
  assert.deepEqual(after.map((l) => l.key), before.map((l) => l.key), "the rows keep their keys: nothing is laid again");
  assert.equal(after.some((l) => l.leaving), false);
});

test("a reopen then a snapshot sharing no word: the old block ends at the reopen and stays until its time, the snapshot starts a new one", () => {
  const s = foldCaptions(NO_CAPTIONS, said("mic", "calm river", S), S + 200);
  const r = reopenCaptions(s, S + 1000);
  const snap = foldCaptions(r, [snapshot({ mic: [{ id: "n", w: "later", a: S + 1500, b: S + 1700 }] })], S + 2000);
  assert.deepEqual(snap.words.mic!.map((x) => [x.w, x.end]), [["calm", S + 1000], ["river", S + 1000], ["later", undefined]]);
  const delay = 5;
  assert.deepEqual(text(captionLines(snap, S + 1600 + delay * 1000, 0, delay).lines), ["calm river", "later"], "a player behind still shows the old block");
  // It leaves at its last word's end plus its reading hold, then fades.
  assert.deepEqual(text(captionLines(snap, S + 400 + delay * 1000 + 1500 + 500, 0, delay).lines), ["later"]);
});

test("a reopen with no snapshot after it: the words leave on the picture's clock like an ended block; the next frame ends them for good", () => {
  const s = foldCaptions(NO_CAPTIONS, said("mic", "calm river", S), S + 200);
  const r = reopenCaptions(s, S + 3000);
  assert.ok(reopenCaptions(r, S + 4000) === r, "a second reopen keeps the first time");
  const delay = 2;
  assert.deepEqual(text(captionLines(r, S + 2000 + delay * 1000, 0, delay).lines), ["calm river"], "still showing until the picture reaches the reopen");
  const leaves = S + 3000 + delay * 1000;
  assert.equal(captionLines(r, leaves - 1, 0, delay).lines[0]!.leaving, false);
  assert.equal(captionLines(r, leaves, 0, delay).lines[0]!.leaving, true);
  assert.deepEqual(captionLines(r, leaves + 500, 0, delay).lines, [], "gone once faded");
  assert.deepEqual(captionLines(s, leaves + 500, 0, delay).lines.length, 1, "premise: without the reopen it would still show");
  const next = foldCaptions(r, [add("mic", "n", "new", S + 5000)], S + 5000);
  assert.deepEqual(next.words.mic!.map((x) => [x.w, x.end]), [["calm", S + 3000], ["river", S + 3000], ["new", undefined]], "a new word starts its own block");
});

test("a reopen and a snapshot that leaves a source out: that source ends at the reopen under its label, never deleted", () => {
  const s = foldCaptions(NO_CAPTIONS, [
    { kind: "sources", list: [{ src: "mic", label: "" }, { src: "discord", label: "Guest" }] },
    ...said("mic", "calm river", S), add("discord", "g", "hi", S),
  ], S + 200);
  const snap = foldCaptions(reopenCaptions(s, S + 1000), [snapshot({ mic: snapWords(s, "mic", 0) })], S + 1200);
  assert.deepEqual(snap.words.discord!.map((x) => x.end), [S + 1000]);
  assert.equal(snap.labels.discord, "Guest");
  assert.ok(snap.words.mic === s.words.mic, "the source the snapshot holds continues untouched");
  // A snapshot from the relay with no reopen ends what it leaves out at its own time.
  assert.deepEqual(foldCaptions(s, [snapshot({ mic: snapWords(s, "mic", 0) })], S + 1500).words.discord!.map((x) => x.end), [S + 1500]);
});

test("a quotation across a reopen stays while its first word is held", () => {
  const s = foldCaptions(NO_CAPTIONS, [...readRun(), quote("q1", "r1", "r2")], S + 3000);
  const snap = foldCaptions(reopenCaptions(s, S + 3100), [snapshot({ mic: snapWords(s, "mic", 3) })], S + 3200);
  assert.deepEqual(snap.quotes, s.quotes);
  assert.deepEqual(marked(captionLines(snap, S + 5000, 0, 0).lines), ["so “purple giraffes” dance okay"]);
});

test("the store: a reopen ends the open words at the server's time; a snapshot after it continues them", () => {
  receiveCaptions({ type: "captions", now: S, events: [add("mic", "9", "steady", S - 100)] }, S + 40);
  captionsReopened(S + 1040);
  assert.equal(captionsNow().state.reopen, S + 1000, "on the server's clock");
  receiveCaptions({ type: "captions", now: S + 1100, events: [snapshot({ mic: [{ id: "9", w: "steady", a: S - 100, b: S + 200 }] })] }, S + 1140);
  assert.deepEqual(captionsNow().state.words.mic!.map((x) => x.end), [undefined]);
  resetCaptions();
});

// ── translated lines ──
const line = (lang: string, a: number, b: number, t: string, src = "mic"): CaptionEvent => ({ kind: "line", lang, src, a, b, text: t });
const shown = (v: ReturnType<typeof translatedLines>) => v.lines.map((l) => `${l.label ? `${l.label}: ` : ""}${l.words.map((x) => x.w).join(" ")}`);

test("a translated line shows whole at its first word's time plus the delay, in the window's rows, in the language picked", () => {
  // Lines that arrived before their first word's time (a player far enough behind).
  const s = foldCaptions(NO_CAPTIONS, [
    { kind: "sources", list: [{ src: "mic", label: "" }, { src: "discord", label: "Guest" }] },
    line("es", S, S + 1500, "Hola a todos."),
    line("fr", S, S + 1500, "Bonjour à tous."),
    line("es", S + 2000, S + 3000, "¿Qué tal?", "discord"),
    line("es", S + 4000, S + 6000, "Empezamos."),
  ], S);
  const offset = 100;
  const delay = 5;
  const hold = offset + delay * 1000;
  assert.deepEqual(shown(translatedLines(s, "es", S + hold - 1, offset, delay)), [], "held until the picture reaches its first word");
  let v = translatedLines(s, "es", S + hold, offset, delay);
  assert.deepEqual(shown(v), ["Hola a todos."], "the whole line at once, only the picked language");
  assert.equal(v.next, S + 2000 + hold, "wakes for the next line");
  v = translatedLines(s, "es", S + 4000 + hold, offset, delay);
  assert.deepEqual(shown(v), ["Guest: ¿Qué tal?", "Empezamos."], "the newest rows in the window's two; another source is named");
  assert.deepEqual(shown(translatedLines(s, "fr", S + hold, offset, delay)), ["Bonjour à tous."]);
  assert.deepEqual(shown(translatedLines(s, "de", S + hold, offset, delay)), [], "a language nobody sent shows nothing");
  // "Empezamos." (10 characters) is held 1.5 s past its last word, then fades over 500 ms.
  v = translatedLines(s, "es", S + 6000 + hold + 1500, offset, delay);
  assert.equal(v.lines.at(-1)?.leaving, true);
  v = translatedLines(s, "es", S + 6000 + hold + 2000, offset, delay);
  assert.deepEqual(shown(v), [], "gone once read and faded, with nothing newer");
  assert.equal(v.next, null);
});

test("a translated line arriving late shows from its arrival, not held again for the delay, for its whole reading hold", () => {
  // Spoken from S to S + 1.5 s; translated and sent at S + 4 s; a player 2 s behind.
  const s = foldCaptions(NO_CAPTIONS, [line("es", S, S + 1500, "Hola a todos.")], S + 4000);
  const at = (ms: number) => translatedLines(s, "es", S + ms, 0, 2);
  assert.deepEqual(shown(at(3999)), [], "not before it arrived");
  assert.equal(at(3999).next, S + 4000);
  assert.deepEqual(shown(at(4000)), ["Hola a todos."]);
  assert.equal(at(5499).lines[0]?.leaving, false, "the reading hold of its 13 characters, 1.5 s, counted from when it showed");
  assert.equal(at(5500).lines[0]?.leaving, true);
  assert.deepEqual(shown(at(6000)), []);
  // The language's freshness reads the same start: the words as spoken until it shows.
  const words = foldCaptions(s, [add("mic", "1", "hola", S)], S + 4000);
  assert.equal(captionView(words, "es", S + 3999, 0, 2).translated, false);
  assert.equal(captionView(words, "es", S + 4000, 0, 2).translated, true);
});

test("a long translated line is laid into rows of the same budget; past the window's rows its start rolls off", () => {
  const long = "Hoy hablamos del nuevo puente que abre la próxima primavera después de tres años de obras";
  const s = foldCaptions(NO_CAPTIONS, [line("es", S, S + 6000, long)], S + 6000);
  const v = shown(translatedLines(s, "es", S + 7000, 0, 0));
  assert.ok(v.length === 2 && v.every((r) => r.length <= ROW_BUDGET));
  assert.ok(long.endsWith(v.join(" ")));
  assert.equal(shown(translatedLines(s, "es", S + 7000, 0, 0, { ...DEFAULT_LAYOUT, rows: 4 })).join(" "), long, "four rows hold it whole");
});

test("a language picked but no translation arriving: the words as spoken, never a blank box; a translated line takes over as soon as it is due, until none has been due for two minutes", () => {
  const words = foldCaptions(NO_CAPTIONS, [add("mic", "1", "hello", S), add("mic", "2", "everyone", S + 300)], S + 300);
  // Nothing translated at all (the task not configured, the cap reached, calls failing, the first poll not yet in).
  let v = captionView(words, "es", S + 10_000, 0, 2);
  assert.equal(v.translated, false);
  assert.deepEqual(text(v.lines), ["hello everyone"]);
  // A line in ANOTHER language does not count.
  v = captionView(foldCaptions(words, [line("fr", S, S + 600, "Bonjour à tous.")], S + 600), "es", S + 10_000, 0, 2);
  assert.deepEqual(text(v.lines), ["hello everyone"]);
  // A Spanish line arrives, held for the picture: the words stay until it is due, and the view wakes for it.
  const s = foldCaptions(words, [line("es", S + 5000, S + 5600, "Hola a todos.")], S + 5600);
  v = captionView(s, "es", S + 6000, 0, 2);
  assert.equal(v.translated, false);
  assert.deepEqual(text(v.lines), ["hello everyone"]);
  assert.equal(v.next, S + 7000, "its spoken time plus the delay (it arrived before the picture reached it)");
  v = captionView(s, "es", S + 7000, 0, 2);
  assert.equal(v.translated, true);
  assert.deepEqual(text(v.lines), ["Hola a todos."]);
  // A 60 s pause, English words spoken in it: still translated, the box empty between lines.
  const paused = foldCaptions(s, [{ kind: "clear", src: "mic" }, add("mic", "3", "again", S + 60_000)], S + 60_000);
  v = captionView(paused, "es", S + 7000 + 60_000, 0, 2);
  assert.equal(v.translated, true, "the box stays in the language picked through a pause");
  assert.deepEqual(text(v.lines), [], "empty between lines, never the English");
  // Two minutes after it fell due with nothing newer: back to the words as spoken, and the view wakes for that.
  assert.equal(captionView(s, "es", S + 7000 + 119_999, 0, 2).translated, true);
  v = captionView(s, "es", S + 7000 + 120_000, 0, 2);
  assert.equal(v.translated, false);
  assert.deepEqual(text(v.lines), ["hello everyone"]);
  // English is always the words.
  assert.equal(captionView(s, "en", S + 7000, 0, 2).translated, false);
});

test("translated lines keep their own timing through a snapshot and an off", () => {
  let s = foldCaptions(NO_CAPTIONS, [line("pt", S, S + 500, "Olá.")], S + 500);
  s = foldCaptions(s, [{ kind: "snapshot", sources: [], words: {} }], S + 600);
  assert.equal(s.lines.length, 1);
  s = foldCaptions(s, [{ kind: "off" }], S + 700);
  assert.deepEqual(shown(translatedLines(s, "pt", S + 2500, 0, 2)), ["Olá."]);
  assert.deepEqual(shown(translatedLines(s, "pt", S + 500 + 2000 + 1500 + 500, 0, 2)), []);
});

test("the language asked for: only with subtitles on and a language of the menu other than the spoken one", () => {
  assert.equal(captionLangToAsk("1", "es", "en"), "es");
  assert.equal(captionLangToAsk("0", "es", "en"), null, "subtitles off: nothing is translated for this page");
  assert.equal(captionLangToAsk(null, "de", "en"), null);
  assert.equal(captionLangToAsk("1", "en", "en"), null);
  assert.equal(captionLangToAsk("1", "", "en"), null, "no pick: the words as spoken");
  assert.equal(captionLangToAsk("1", null, "en"), null);
  assert.equal(captionLangToAsk("1", "xx", "en"), null);
  // Spoken Spanish: English is a translation to ask for, Spanish is not.
  assert.equal(captionLangToAsk("1", "en", "es"), "en");
  assert.equal(captionLangToAsk("1", "it", "es"), "it");
  assert.equal(captionLangToAsk("1", "es", "es"), null);
});

test("a sources list that leaves a speaker out ends that speaker's words like a clear, under their label, not at once", () => {
  let s = foldCaptions(NO_CAPTIONS, [
    { kind: "sources", list: [{ src: "mic", label: "" }, { src: "discord", label: "Guest" }] },
    add("discord", "g", "hi", S),
  ], S);
  s = foldCaptions(s, [{ kind: "sources", list: [{ src: "mic", label: "" }] }], S + 1000);
  assert.deepEqual(s.words.discord?.map((x) => [x.w, x.end]), [["hi", S + 1000]], "stamped with the event's time");
  const delay = 5;
  assert.deepEqual(text(captionLines(s, S + 500 + delay * 1000, 0, delay).lines), ["Guest: hi"], "a player behind still shows them, labelled");
  assert.deepEqual(text(captionLines(s, S + 300 + delay * 1000 + 1500 + 500, 0, delay).lines), [], "gone once read and faded, on the picture's clock");
  s = foldCaptions(s, [{ kind: "sources", list: [{ src: "mic", label: "" }] }], S + 200_000);
  assert.equal(s.words.discord, undefined, "pruned in time like any ended word");
  assert.equal(s.labels.discord, undefined, "its label goes with its last word");
});

// ── a chat message read aloud: quotation marks ──
const quote = (q: string, from: string | null, to: string | null, src = "mic"): CaptionEvent => ({ kind: "quote", src, q, from, to });
/** The rows as a viewer reads them, marks drawn (a held closing mark is not seen). */
const marked = (lines: ReturnType<typeof captionLines>["lines"]) =>
  lines.map((l) => l.words.map((x) => `${x.open ? "“" : ""}${x.w}${x.close ? "”" : ""}`).join(" "));
/** "so purple giraffes dance okay", a word every 500 ms from S. */
const READ = ["so", "purple", "giraffes", "dance", "okay"];
const readRun = (upTo = READ.length) => READ.slice(0, upTo).map((w, i) => add("mic", `r${i}`, w, S + i * 500));

test("quotes fold by their id: a moved `to` replaces it, a withdrawal deletes it, and one goes with its first word", () => {
  let s = foldCaptions(NO_CAPTIONS, [...readRun(), quote("q1", "r1", "r2")], S + 3000);
  assert.deepEqual(s.quotes, { q1: { src: "mic", from: "r1", to: "r2" } });
  s = foldCaptions(s, [quote("q1", "r1", "r3")], S + 3100);
  assert.deepEqual(s.quotes, { q1: { src: "mic", from: "r1", to: "r3" } });
  assert.deepEqual(foldCaptions(s, [quote("q1", null, null)], S + 3200).quotes, {});
  const off = foldCaptions(s, [{ kind: "off" }], S + 3200);
  assert.deepEqual(off.quotes, s.quotes, "an off ends the words without deleting them: the marks stay while they show");
  assert.deepEqual(foldCaptions(off, [], S + 3200 + 120_000).quotes, {}, "and go with them");
});

test("the opening mark shows with the first quoted word; the closing one when the next word shows, or 0.7 s after the last", () => {
  const delay = 2;
  const s = foldCaptions(NO_CAPTIONS, [...readRun(4), quote("q1", "r1", "r3")], S + 1600);
  const at = (ms: number) => captionLines(s, S + ms, 0, delay);
  assert.deepEqual(marked(at(2000).lines), ["so"]);
  assert.deepEqual(marked(at(2500).lines), ["so “purple"], "known before the word shows: the mark comes with it");
  assert.deepEqual(marked(at(3500).lines), ["so “purple giraffes dance"], "the last word showed: its mark waits");
  assert.equal(at(3500).lines[0]!.words.at(-1)!.close, false, "its room is held");
  assert.equal(at(3500).next, S + 4200, "wakes when the closing mark is due");
  assert.deepEqual(marked(at(4199).lines), ["so “purple giraffes dance"]);
  assert.deepEqual(marked(at(4200).lines), ["so “purple giraffes dance”"], "0.7 s with no later word");
  // The next word showing lands it at once.
  const more = foldCaptions(s, [add("mic", "r4", "okay", S + 1700)], S + 1700);
  assert.deepEqual(marked(captionLines(more, S + 3700, 0, delay).lines), ["so “purple giraffes dance” okay"]);
  // `to` moving after the mark was drawn moves the mark.
  const moved = foldCaptions(more, [quote("q1", "r1", "r4")], S + 2000);
  assert.deepEqual(marked(captionLines(moved, S + 4200, 0, delay).lines), ["so “purple giraffes dance okay"]);
  assert.deepEqual(marked(captionLines(moved, S + 4400, 0, delay).lines), ["so “purple giraffes dance okay”"]);
});

test("the closing mark landing never moves a word to another row", () => {
  // The quoted word ends exactly at the row's budget once both marks are counted.
  const head = "x".repeat(ROW_BUDGET - "“purple”".length - 1);
  const s = foldCaptions(NO_CAPTIONS, [
    add("mic", "h", head, S), add("mic", "p", "purple", S + 500), quote("q1", "p", "p"), add("mic", "n", "next", S + 5000),
  ], S + 600);
  const rows = (ms: number) => captionLines(s, S + ms, 0, 0).lines.map((l) => l.words.map((x) => x.id));
  assert.deepEqual(rows(600), [["h", "p"]], "held: the room for the mark is already counted");
  assert.deepEqual(rows(1200), [["h", "p"]], "landed: the same row");
  assert.deepEqual(marked(captionLines(s, S + 1200, 0, 0).lines), [`${head} “purple”`]);
  assert.deepEqual(rows(5000), [["h", "p"], ["n"]]);
});

test("translated lines carry no marks", () => {
  const s = foldCaptions(NO_CAPTIONS, [...readRun(), quote("q1", "r1", "r3"), line("es", S, S + 2500, "Hola jirafas moradas.")], S + 2600);
  const v = captionView(s, "es", S + 3000, 0, 0);
  assert.equal(v.translated, true);
  assert.ok(v.lines.every((l) => l.words.every((x) => !x.open && x.close === undefined)));
});

test("the CC menu's rows: live has Language and Delay; a past stream has no Delay, and Language only with two kept languages", () => {
  const text = ["font", "size", "weight", "align"];
  const all = ["subtitles", "language", "delay", ...text, "color", "shadow", "box", "move", "popout", "reset"];
  assert.deepEqual(captionMenuRows({ past: null, delay: true, popped: false }), all);
  assert.deepEqual(captionMenuRows({ past: null, delay: false, popped: false }), all.filter((r) => r !== "delay"), "no player watched: no Delay");
  assert.deepEqual(captionMenuRows({ past: ["en"], delay: true, popped: false }),
    ["subtitles", ...text, "color", "shadow", "box", "move", "popout", "reset"], "one language: no Language row");
  assert.deepEqual(captionMenuRows({ past: ["en", "es"], delay: true, popped: false }),
    ["subtitles", "language", ...text, "color", "shadow", "box", "move", "popout", "reset"]);
  assert.deepEqual(captionMenuRows({ past: ["en"], delay: false, popped: true }),
    ["subtitles", ...text, "color", "shadow", "box", "reset"], "popped out: nothing to move or pop, Size still there");
});

test("the Weight row: a face offers only the weights it has, and shows the one it draws", () => {
  assert.deepEqual(captionWeightsFor(faceWeights("var(--font-fira-sans)")).map((w) => w.label), ["Regular", "Semibold", "Bold"]);
  assert.deepEqual(captionWeightsFor(faceWeights("var(--font-inter)")).map((w) => w.label), ["Regular", "Bold"], "no semibold face: not offered");
  assert.deepEqual(captionWeightsFor(faceWeights("var(--font-anton)")).map((w) => w.label), ["Regular"]);
  assert.deepEqual(captionWeightsFor(faceWeights("inherit")).map((w) => w.value), [400, 600, 700], "a variable face: all three");
  assert.equal(captionWeightShown(600, faceWeights("var(--font-inter)")), 700, "semibold asked of a face without it draws bold (the browser's matching)");
  assert.equal(captionWeightShown(700, faceWeights("var(--font-anton)")), 400);
  assert.equal(captionWeightShown(600, faceWeights("var(--font-fira-sans)")), 600);
});

test("a bold row is given the room bold takes: fewer characters to a row, never more", () => {
  // 1101 px of 20 px text: a hundred semibold characters, bold's allowance one fewer.
  assert.equal(rowLayout(2, 1101, 20, weightWidthFactor(600)).budget, 100);
  assert.equal(rowLayout(2, 1101, 20, weightWidthFactor(700)).budget, 99);
  assert.equal(weightWidthFactor(400), 1, "regular is no wider");
});

test("the shadow: on uses the person's chat shadow, or the overlay's hard shadow where their chat has none; off is off", () => {
  assert.equal(captionShadow(true, true), "var(--chat-shadow)");
  const hard = captionShadow(true, false);
  assert.ok(hard && /^[\d.]+em [\d.]+em 0 #000/.test(hard), `a hard copy first, offset right and down, no blur: ${hard}`);
  assert.ok(!/px/.test(hard!), "scales with the text, as the overlay's does");
  assert.equal(captionShadow(false, true), null);
  assert.equal(captionShadow(false, false), null);
});

test("on the default phone window another speaker's text keeps the floor too, and its rows are budgeted at that size", () => {
  // 390 px phone, floor 15.6 px (the chat's smallest), the streamer's text raised to the floor.
  const s = otherScale(15.6, 15.6);
  assert.equal(s, 1, "another speaker at the floor, not 0.78 under it");
  assert.equal(otherScale(40, 15.6), 0.78, "a large picture keeps the overlay's 0.78");
  assert.equal(otherScale(15.6, null), 0.78, "a person's own size: no floor");
  const floored = rowLayout(2, 330, 15.6, 1, s);
  const plain = rowLayout(2, 330, 15.6);
  assert.ok(floored.otherBudget < plain.otherBudget, "larger text, fewer characters a row");
});
