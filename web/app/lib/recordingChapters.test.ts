// A recording's chapters written into its YouTube description: the one function every such write
// goes through. Replaced in place, added at the end, the same list twice changes nothing, each of
// YouTube's chapter rules refused, the owner's own timestamps never touched, and the length limit.
// Run: node --test app/lib/recordingChapters.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyChapters } from "./recordingChapters.ts";

const BLOCK = "0:00 Opening\n0:12:30 The first subject\n1:05:00 Questions from chat";
const NEWER = "0:00 Opening\n0:15:00 The first subject, longer\n1:10:00 Questions";

function written(r: ReturnType<typeof applyChapters>): { description: string; changed: boolean } {
  if (!r.ok) assert.fail(`refused: ${r.reason}`);
  return r;
}

test("no block yet: added at the end after one blank line, under the marker", () => {
  const r = written(applyChapters("Tonight's stream.\nSupport the show at the link.\n\n", BLOCK));
  assert.equal(r.changed, true);
  assert.equal(r.description, `Tonight's stream.\nSupport the show at the link.\n\nChapters:\n${BLOCK}`);
});

test("an empty description gets the block alone", () => {
  const r = written(applyChapters("", BLOCK));
  assert.equal(r.description, `Chapters:\n${BLOCK}`);
});

test("the block it wrote, proved by `replaces`, is replaced in place; the text around it is kept byte for byte", () => {
  const before = `Intro line.  \n\nChapters:\n${BLOCK}\n\nLinks:\t\nhttps://example.test/a\n`;
  const r = written(applyChapters(before, NEWER, BLOCK));
  assert.equal(r.changed, true);
  assert.equal(r.description, `Intro line.  \n\nChapters:\n${NEWER}\n\nLinks:\t\nhttps://example.test/a\n`);
});

test("CRLF description: replaced in place, its line ends kept, the new lines in its own style", () => {
  const crlf = (s: string) => s.replace(/\n/g, "\r\n");
  const before = `Intro\r\n\r\nChapters:\r\n${crlf(BLOCK)}\r\n\r\nLinks \r\nend`;
  const r = written(applyChapters(before, NEWER, BLOCK));
  assert.equal(r.description, `Intro\r\n\r\nChapters:\r\n${crlf(NEWER)}\r\n\r\nLinks \r\nend`);
});

test("a block ending the description is replaced, nothing appended", () => {
  const r = written(applyChapters(`Intro line.\n\nChapters:\n${BLOCK}`, NEWER, BLOCK));
  assert.equal(r.description, `Intro line.\n\nChapters:\n${NEWER}`);
});

test("the same list twice: the second changes nothing, CRLF descriptions too", () => {
  const first = written(applyChapters("A recording.", BLOCK));
  const second = written(applyChapters(first.description, BLOCK));
  assert.equal(second.changed, false);
  assert.equal(second.description, first.description);
  const crlf = first.description.replace(/\n/g, "\r\n");
  const third = written(applyChapters(crlf, BLOCK));
  assert.equal(third.changed, false);
  assert.equal(third.description, crlf);
});

test("a CRLF description with no chapters gets them in its own line ends", () => {
  const r = written(applyChapters("A recording.\r\nSecond line.", BLOCK));
  assert.equal(r.description, `A recording.\r\nSecond line.\r\n\r\nChapters:\r\n${BLOCK.replace(/\n/g, "\r\n")}`);
});

test("the owner's hand edits around the block survive a second write", () => {
  const first = written(applyChapters("A recording.", BLOCK));
  const edited = `Edited by hand above.\n${first.description}\nAnd a line added below.`;
  const r = written(applyChapters(edited, NEWER, BLOCK));
  assert.equal(r.description, `Edited by hand above.\nA recording.\n\nChapters:\n${NEWER}\nAnd a line added below.`);
});

test("a hand-written `Chapters:` block is not the site's: refused without `replaces`", () => {
  const own = "My stream.\n\nChapters:\n0:00 Hello\n5:00 My topic\n10:00 Goodbye";
  const r = applyChapters(own, BLOCK);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /did not write/);
});

test("`replaces` that is not what the description holds: refused", () => {
  const before = `Intro.\n\nChapters:\n${BLOCK}`;
  for (const replaces of [NEWER, "0:00 Opening\n0:12:30 The first subject\n1:05:00 Questions"]) {
    const r = applyChapters(before, NEWER, replaces);
    assert.equal(r.ok, false, replaces);
    if (!r.ok) assert.match(r.reason, /did not write/);
  }
});

test("a stamp line added by hand directly under or above the earlier block: refused", () => {
  for (const before of [`Chapters:\n${BLOCK}\n1:30:00 Added by hand`, `0:00:05 Added by hand\nChapters:\n${BLOCK}`]) {
    const r = applyChapters(before, NEWER, BLOCK);
    assert.equal(r.ok, false, before);
  }
});

test("`replaces` is checked by the same rules as the block", () => {
  const r = applyChapters("Intro.", BLOCK, "0:05 Late\n1:00 A\n2:00 B");
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /0:00/);
});

test("a block with Windows line ends or stray blank lines reads the same", () => {
  const r = written(applyChapters("A recording.", `\r\n${BLOCK.replace(/\n/g, "\r\n")}\r\n\r\n`));
  assert.equal(r.description, `A recording.\n\nChapters:\n${BLOCK}`);
});

test("M:SS stamps are taken as well as H:MM:SS", () => {
  const r = written(applyChapters("", "0:00 Start\n4:30 Next\n12:05 Last"));
  assert.equal(r.description, "Chapters:\n0:00 Start\n4:30 Next\n12:05 Last");
});

test("each of YouTube's chapter rules: refused with its reason, nothing written", () => {
  const cases: [string, string, RegExp][] = [
    ["first not at 0:00", "0:05 Late start\n1:00 Next\n2:00 Last", /0:00/],
    ["fewer than three", "0:00 Start\n1:00 Next", /three/],
    ["not ascending", "0:00 Start\n2:00 Next\n1:00 Back", /after/],
    ["equal stamps", "0:00 Start\n1:00 Next\n1:00 Same", /after/],
    ["under 10 seconds", "0:00 Start\n0:05 Quick\n1:00 Last", /10 seconds/],
    ["an angle bracket", "0:00 Start\n1:00 <b>Bold</b>\n2:00 Last", /</],
    ["a line that is no stamp", "0:00 Start\nfree text\n2:00 Last", /line 2/],
    ["a stamp with no title", "0:00 Start\n1:00\n2:00 Last", /line 2/],
    ["seconds past 59", "0:00 Start\n1:75 Odd\n3:00 Last", /line 2/],
    ["empty", "  \n", /three/],
  ];
  for (const [name, block, why] of cases) {
    const r = applyChapters("A recording.", block);
    assert.equal(r.ok, false, name);
    if (!r.ok) assert.match(r.reason, why, name);
  }
});

test("the owner's own timestamps are never replaced, even beside the site's own block: refused", () => {
  const own = [
    "My notes:\n0:00 Hello\n5:00 Topic\n10:00 End",
    `Chapters:\n${BLOCK}\n\nAlso see 3:00 for a bit\n12:00 my own stamp`,
    `Highlights\n1:00:00 A moment\n\nChapters:\n${BLOCK}`,
  ];
  for (const d of own) {
    for (const r of [applyChapters(d, NEWER), applyChapters(d, NEWER, BLOCK), applyChapters(d, BLOCK)]) {
      assert.equal(r.ok, false, d);
      if (!r.ok) assert.match(r.reason, /did not write/);
    }
  }
});

test("a description that only mentions a time inside a sentence is not a stamp", () => {
  const r = written(applyChapters("We went live at 7:00 tonight.", BLOCK));
  assert.equal(r.changed, true);
});

test("a result past YouTube's 5,000 bytes is refused; exactly 5,000 is written", () => {
  const tail = `\n\nChapters:\n${BLOCK}`;
  const fits = "x".repeat(5000 - tail.length);
  assert.equal(written(applyChapters(fits, BLOCK)).description.length, 5000);
  const r = applyChapters(`${fits}x`, BLOCK);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /5,000/);
  // Counted in bytes as YouTube does: two-byte letters fill it twice as fast.
  const wide = applyChapters("é".repeat(2500), BLOCK);
  assert.equal(wide.ok, false);
});
