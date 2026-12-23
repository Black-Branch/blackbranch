// The subtitles over a past stream (replayCaptions.ts): what a viewer sees at the position being
// played, from the kept transcript's lines. A line's words come one after another over its own time;
// between lines nothing shows; a seek either way shows the lines of the new position at once; the
// speakers' rows and icons are the live window's; the position carries on between reads while
// playing and holds while paused.
// Run: node --test app/lib/replayCaptions.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { lineWords, nextRead, positionAt, replayCaptionView, seekRead, speakerSource } from "./replayCaptions.ts";
import { DEFAULT_LAYOUT, steadyTime } from "./captions.ts";
import { aheadOf, windowAt } from "./replayChat.ts";
import type { TranscriptLine } from "./pastStreams.ts";

// Made-up lines: the owner, a guest over him, a long gap, then the bot's voice.
const LINES: TranscriptLine[] = [
  { a: 10, b: 14, speaker: null, text: "one two three four" },
  { a: 12, b: 15, speaker: "guest", text: "hello from the call" },
  { a: 16, b: 18, speaker: null, text: "after a pause" },
  { a: 300, b: 302, speaker: "bot voice", text: "thanks for the tip" },
];
const shown = (t: number, lines = LINES) => replayCaptionView(lines, t, DEFAULT_LAYOUT).lines.map((l) => `${l.src}: ${l.words.map((w) => w.w).join(" ")}`);

test("a line's words are spread evenly over its own time, one block ending with the line", () => {
  const w = lineWords({ a: 10, b: 14, speaker: null, text: " one  two three four " });
  assert.deepEqual(w.map((x) => [x.w, x.a, x.b]), [["one", 10_000, 11_000], ["two", 11_000, 12_000], ["three", 12_000, 13_000], ["four", 13_000, 14_000]]);
  assert.ok(w.every((x) => x.end === 14_000));
  assert.deepEqual(lineWords({ a: 1, b: 2, speaker: null, text: "   " }), []);
});

test("a line's kept word starts are used; a set that does not fit the line falls back to the even spread", () => {
  const line = { a: 10, b: 14, speaker: null, text: "one two three four" };
  const kept = lineWords({ ...line, w: [0, 500, 2500, 3000] });
  assert.deepEqual(kept.map((x) => [x.a, x.b]), [[10_000, 10_500], [10_500, 12_500], [12_500, 13_000], [13_000, 14_000]], "each to the next one's start, the last to the line's end");
  const even = lineWords(line).map((x) => [x.a, x.b]);
  for (const w of [[0, 500, 2500], [0, 2500, 500, 3000], [0, 500, 2500, 4001], [-1, 500, 2500, 3000], [0, Number.NaN, 2500, 3000]]) {
    assert.deepEqual(lineWords({ ...line, w }).map((x) => [x.a, x.b]), even, `falls back for ${JSON.stringify(w)}`);
  }
  // Shown at their kept times.
  assert.deepEqual(shown(12.4, [{ ...line, w: [0, 500, 2500, 3000] }]), ["mic: one two"]);
  assert.deepEqual(shown(12.5, [{ ...line, w: [0, 500, 2500, 3000] }]), ["mic: one two three"]);
});

test("inside a line: its words so far, then the next word's time; after it, its reading hold; between lines: nothing", () => {
  assert.deepEqual(shown(9.9), [], "before the first line");
  assert.deepEqual(shown(10), ["mic: one"]);
  assert.deepEqual(shown(11.5), ["mic: one two"]);
  const v = replayCaptionView(LINES, 11.5, DEFAULT_LAYOUT);
  assert.equal(v.next, 12, "wakes when the next word falls due");
  // The guest begins while he shows words: one row, above his.
  assert.deepEqual(shown(13.5), ["discord: hello from the", "mic: one two three four"]);
  // Both lines over: each held for its reading (1.5 s for so few characters), then faded.
  assert.deepEqual(shown(15.4), ["discord: hello from the call", "mic: one two three four"]);
  assert.deepEqual(shown(17), ["mic: after a"], "the next line begun, the earlier gone");
  assert.deepEqual(shown(100), [], "a long stretch with no line: nothing");
});

test("a speaker's lines are one passage while the next starts within 1.5 s: it rolls on as one, and only its end is held and faded", () => {
  const two = (gap: number): TranscriptLine[] => [
    { a: 0, b: 2, speaker: null, text: "one two" },
    { a: 2 + gap, b: 4 + gap, speaker: null, text: "three four" },
  ];
  // Joined at 1.4 s: the second line continues the first's row, and the first is not faded meanwhile.
  assert.deepEqual(shown(3, two(1.4)), ["mic: one two"]);
  assert.equal(replayCaptionView(two(1.4), 3, DEFAULT_LAYOUT).lines[0]?.leaving, false);
  assert.deepEqual(shown(3.4, two(1.4)), ["mic: one two three"]);
  // Split at 1.6 s: the first line is its own block, read and fading as the second begins under it.
  const split = replayCaptionView(two(1.6), 3.6, DEFAULT_LAYOUT).lines;
  assert.deepEqual(split.map((l) => [l.words.map((x) => x.w).join(" "), l.leaving]), [["one two", true], ["three", false]]);
});

test("the last word stays for its reading hold, then fades over 500 ms", () => {
  // 34 characters: two seconds of reading at 17 a second, from the line's end at 2 s.
  const line: TranscriptLine[] = [{ a: 0, b: 2, speaker: null, text: "the quick brown fox jumps over it." }];
  const at = (t: number) => replayCaptionView(line, t, DEFAULT_LAYOUT);
  assert.equal(at(3.99).lines[0]?.leaving, false);
  assert.equal(at(3.99).next, 4);
  assert.equal(at(4).lines[0]?.leaving, true);
  assert.equal(at(4.49).lines.length, 1);
  assert.deepEqual(at(4.5).lines, []);
});

test("a seek either way shows the new position's lines at once, nothing of where it was", () => {
  assert.deepEqual(shown(300.7), ["vm: thanks for"], "forward into the bot's line");
  assert.deepEqual(shown(11.5), ["mic: one two"], "and back");
  // The window held around a position, and the read ahead as it nears that window's end.
  const held = windowAt(301);
  assert.ok(held.from <= 301 && 301 < held.to);
  assert.equal(aheadOf(held, held.to - 61), null);
  assert.deepEqual(aheadOf(held, held.to - 30), { from: held.to, to: held.to + 120 });
});

test("across a window edge: a line that began in the held window and one read ahead show in turn", () => {
  const edge = windowAt(0).to;
  const before = { a: edge - 2, b: edge + 1, speaker: null, text: "across the edge" };
  const after = { a: edge + 2, b: edge + 3, speaker: null, text: "next step" };
  assert.deepEqual(shown(edge + 0.5, [before, after]), ["mic: across the edge"]);
  // One passage; past the minute's mark the next line begins a row, so the rows are laid the same
  // whether or not the held lines reach back to the passage's start.
  assert.deepEqual(shown(edge + 2.6, [before, after]), ["mic: across the edge", "mic: next step"]);
  const long: TranscriptLine[] = Array.from({ length: 200 }, (_, i) => ({ a: i, b: i + 0.9, speaker: null, text: `word${i} more${i}` }));
  const t = 150.5;
  assert.deepEqual(shown(t, long.slice(100)), shown(t, long), "a passage held only from its middle shows the same rows");
});

test("a speaker's label: the install's sources by name in any case, the owner is the microphone, any other its own mark and name", () => {
  assert.equal(speakerSource(null), "mic");
  assert.equal(speakerSource("video"), "browser");
  assert.equal(speakerSource("Guest"), "discord");
  assert.equal(speakerSource("BOT VOICE"), "vm");
  assert.equal(speakerSource("a visitor"), "speaker:a visitor");
  const v = replayCaptionView([{ a: 0, b: 2, speaker: "a visitor", text: "hi there" }], 1.5, DEFAULT_LAYOUT);
  assert.equal(v.lines[0]?.label, "a visitor", "its label is the icon's name");
  assert.equal(v.lines[0]?.icon, true);
  assert.equal(replayCaptionView(LINES, 10.5, DEFAULT_LAYOUT).lines[0]?.icon, false, "the owner's rows carry no icon");
});

test("the position: carried on between reads while playing, held while paused, moved at once by a seek", () => {
  const first = nextRead(null, 100, 0);
  assert.equal(first.playing, false, "one read cannot say");
  const playing = nextRead(first, 100.5, 500);
  assert.equal(playing.playing, true);
  assert.ok(Math.abs(positionAt(playing, 800) - 100.8) < 1e-9);
  assert.equal(positionAt(playing, 60_000), 101.5, "reads that stop: carried no more than a second");
  const paused = nextRead(playing, 100.5, 1000);
  assert.equal(paused.playing, false);
  assert.equal(positionAt(paused, 5000), 100.5);
  const jumped = nextRead(playing, 400, 1000);
  assert.equal(jumped.playing, false, "a jump is a seek: held until the next read says");
  const sought = seekRead(playing, 20, 900);
  assert.equal(positionAt(sought, 900), 20);
  assert.equal(sought.playing, true, "a seek keeps playing as it was");
});

test("stale reads of a playing player (0.2 s behind the last), and two equal reads: no word shown leaves; a seek back is followed", () => {
  const words = (t: number) => replayCaptionView(LINES, t, DEFAULT_LAYOUT).lines.flatMap((l) => l.words.map((x) => `${l.key}|${x.id}`));
  // The player reads every 500 ms; the page draws every 50 ms at the steady position.
  let read = nextRead(null, 10, 0);
  read = nextRead(read, 10.5, 500);
  let last: number | null = null;
  let shown: string[] = [];
  let backed = 0;
  const draw = (now: number) => {
    const raw = positionAt(read, Math.max(now, read.at)) * 1000;
    if (last !== null && raw < last) backed++;
    last = steadyTime(last, raw, read.seek === true);
    const next = words(last / 1000);
    for (const x of shown) assert.ok(next.includes(x), `${x} left at ${now}`);
    shown = next;
  };
  // Reads alternate between fresh and 0.2 s stale; one read repeats the last (taken for a pause).
  const reads = [11.0, 11.3, 12.0, 12.3, 12.3, 13.3, 13.8, 14.1, 14.8];
  reads.forEach((t, i) => {
    const at = 1000 + i * 500;
    for (let now = at - 450; now < at; now += 50) draw(now);
    read = nextRead(read, t, at);
    draw(at);
  });
  assert.ok(backed >= 3, "premise: the raw position stepped back");
  assert.ok(shown.length > 0, "premise: words were showing");
  // A seek back of a second: the subtitles follow at once.
  read = seekRead(read, 12, 6000);
  last = steadyTime(last, positionAt(read, 6000) * 1000, read.seek === true);
  assert.equal(last, 12_000);
});
