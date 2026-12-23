// The caption window's place over the picture (captionWindow.ts): kept as fractions of the picture,
// so it sits in the same place at any size; always placed inside the picture; the four gestures.
// Run: node --test app/lib/captionWindow.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dragCaptionWindow, geomOf, parseCaptionGeom, placeCaptionWindow, stepCaptionSize, windowHeight, type CaptionBox, type Picture } from "./captionWindow.ts";
import { ROW_BUDGET, rowLayout, rowWidth } from "./captions.ts";

const BIG: Picture = { width: 1600, height: 900 };
const ROWS = { min: 1, max: 4 };
const inside = (b: CaptionBox, pic: Picture, rows: number) => {
  assert.ok(b.left >= 0 && b.left + b.width <= pic.width + 1e-9, `within the width: ${JSON.stringify(b)}`);
  assert.ok(b.bottom <= pic.height + 1e-9 && b.bottom - windowHeight(rows, b.font) >= -1e-9, `within the height: ${JSON.stringify(b)}`);
};

test("the default: the stream overlay's look, bottom centre above the player's bar", () => {
  const b = placeCaptionWindow(null, BIG, 2);
  assert.equal(b.width, 800, "half the picture wide");
  assert.equal(b.left, 400, "centred");
  assert.ok(Math.abs(b.font - 0.024 * 1600) < 1e-9, "text 2.4 % of the picture's width");
  assert.ok(BIG.height - b.bottom >= 52, "its bottom above the bar");
});

test("kept as fractions: the same window at another player size sits in the same place", () => {
  const g = { x: 0.1, y: 0.5, w: 0.4, size: 0.03 };
  const a = placeCaptionWindow(g, BIG, 2);
  const half = placeCaptionWindow(g, { width: 800, height: 450 }, 2);
  assert.deepEqual([half.left, half.bottom, half.width, half.font], [a.left / 2, a.bottom / 2, a.width / 2, a.font / 2]);
  assert.deepEqual(geomOf(a, BIG), g, "and placed back to the same fractions");
  assert.deepEqual(parseCaptionGeom(JSON.stringify(g)), g, "stored and read back");
  assert.equal(parseCaptionGeom('{"x":2,"y":0.5,"w":0.4,"size":0.03}'), null, "a fraction out of range is not a place");
  assert.equal(parseCaptionGeom("nope"), null);
});

test("clamped into a smaller picture: inside it, the text within its limits; the stored place is untouched", () => {
  // Dragged to the right edge with big text on a wide picture, then the player shrinks to a phone's.
  const g = { x: 0.7, y: 1, w: 0.3, size: 0.05 };
  for (const pic of [BIG, { width: 362, height: 204 }, { width: 200, height: 60 }]) {
    for (const rows of [1, 2, 4]) {
      const b = placeCaptionWindow(g, pic, rows);
      inside(b, pic, rows);
      assert.ok(b.font >= Math.min(12, pic.height / (rows * 1.28)) - 1e-9 && b.font <= 64, `text within its limits: ${b.font}`);
    }
  }
  const phone = placeCaptionWindow(g, { width: 362, height: 204 }, 2);
  assert.equal(phone.font, 18.1, "5 % of a phone's picture");
  assert.ok(placeCaptionWindow({ x: 0.1, y: 0.9, w: 0.5, size: 0.001 }, BIG, 2).font >= 12, "never too small to read");
});

test("the gestures: inside moves it, a side edge sets the width, the top edge the rows, the corner the text; each stays inside", () => {
  const start = placeCaptionWindow(null, BIG, 2);
  const moved = dragCaptionWindow(start, 2, "move", -100, -200, BIG, ROWS);
  const m = placeCaptionWindow(moved.geom, BIG, moved.rows);
  assert.deepEqual([m.left, m.bottom, m.width, m.font], [start.left - 100, start.bottom - 200, start.width, start.font]);
  const far = placeCaptionWindow(dragCaptionWindow(start, 2, "move", 5000, 5000, BIG, ROWS).geom, BIG, 2);
  inside(far, BIG, 2);
  const wider = placeCaptionWindow(dragCaptionWindow(start, 2, "right", 120, 0, BIG, ROWS).geom, BIG, 2);
  const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} ≠ ${b}`);
  near(wider.left, start.left, "the right edge: the left stays");
  near(wider.width, start.width + 120, "the right edge: wider");
  const left = placeCaptionWindow(dragCaptionWindow(start, 2, "left", 100, 0, BIG, ROWS).geom, BIG, 2);
  near(left.left + left.width, start.left + start.width, "the left edge: the right stays");
  near(left.width, start.width - 100, "the left edge: narrower");
  const line = 1.28 * start.font;
  assert.equal(dragCaptionWindow(start, 2, "top", 0, -line, BIG, ROWS).rows, 3, "the top edge up a row: three rows");
  assert.equal(dragCaptionWindow(start, 2, "top", 0, 10 * line, BIG, ROWS).rows, 1, "down past them all: one, never none");
  assert.equal(dragCaptionWindow(start, 2, "top", 0, -10 * line, BIG, ROWS).rows, 4, "four at most");
  const top = placeCaptionWindow(dragCaptionWindow(start, 2, "top", 0, -line, BIG, ROWS).geom, BIG, 3);
  assert.equal(top.bottom, start.bottom, "the bottom stays: rows fill from it");
  const h = windowHeight(2, start.font);
  const big = placeCaptionWindow(dragCaptionWindow(start, 2, "corner", 0, -h / 2, BIG, ROWS).geom, BIG, 2);
  assert.ok(Math.abs(big.font - start.font * 1.5) < 1e-9, "the corner up by half the height: text half as big again");
});

test("a phone: the default text rises to the chat's smallest and the column widens to hold a whole row, inside the picture; a person's own size stays theirs", () => {
  const PHONE: Picture = { width: 390, height: 219 };
  const chatXs = 15.6; // --text-chat-xs at the default chat text size (21.6 px × 0.72)
  const floor = { font: chatXs, column: (f: number) => rowWidth(ROW_BUDGET, f) + 0.8 * f };
  assert.ok(0.024 * PHONE.width < 9.5, "2.4 % of a 390 px picture: the 9.4 px seen on the preview");
  const b = placeCaptionWindow(null, PHONE, 2, floor);
  assert.equal(b.font, chatXs, "never below the chat's smallest text");
  inside(b, PHONE, 2);
  assert.ok(b.width > PHONE.width / 2, "wider than the default half");
  assert.ok(Math.abs(b.left - (PHONE.width - b.width) / 2) < 1e-9, "still centred");
  assert.ok(rowLayout(2, b.width - 0.8 * b.font, b.font).budget >= ROW_BUDGET, "a row still holds its 38 characters");
  // A picture too narrow for a whole row at the floor: the column is the picture's width.
  const tiny = placeCaptionWindow(null, { width: 300, height: 200 }, 2, floor);
  inside(tiny, { width: 300, height: 200 }, 2);
  assert.equal(tiny.width, 300);
  // Wide enough already: no change.
  assert.deepEqual(placeCaptionWindow(null, BIG, 2, floor), placeCaptionWindow(null, BIG, 2));
  // A corner drag kept smaller is the person's own: the floor does not raise it.
  const own = placeCaptionWindow({ x: 0.25, y: 0.9, w: 0.5, size: 12 / 390 }, PHONE, 2, floor);
  assert.equal(own.font, 12);
});

// ── The CC menu's Size row (stepCaptionSize) ──
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("Size: the default window is 100 %, and a step writes the size the corner reads, in the placed box's place", () => {
  const s = stepCaptionSize(null, BIG, 2);
  assert.equal(s.percent, 100);
  assert.ok(s.less && s.more);
  // The default text is 38.4 px on a 1600 px picture: 75 % and 125 % of it, as the window draws them.
  assert.ok(near(placeCaptionWindow(s.less, BIG, 2).font, 28.8), `less: ${placeCaptionWindow(s.less, BIG, 2).font}`);
  assert.ok(near(placeCaptionWindow(s.more, BIG, 2).font, 48));
  const box = geomOf(placeCaptionWindow(null, BIG, 2), BIG);
  assert.deepEqual({ ...s.more, size: 0 }, { ...box, size: 0 }, "only the text size changes");
  assert.equal(stepCaptionSize(s.more, BIG, 2).percent, 125, "the written size reads back as its step");
});

test("Size: a corner-drawn size shows its nearest step and steps on from there", () => {
  const corner = { x: 0.25, y: 0.9, w: 0.5, size: 45 / 1600 }; // 117 % of the default
  const s = stepCaptionSize(corner, BIG, 2);
  assert.equal(s.percent, 125);
  assert.ok(near(placeCaptionWindow(s.less, BIG, 2).font, 38.4), "one smaller: 100 %");
  assert.ok(near(placeCaptionWindow(s.more, BIG, 2).font, 57.6), "one larger: 150 %");
  assert.deepEqual({ ...s.less!, size: 0 }, { ...corner, size: 0 }, "the corner's place and column stay");
});

test("Size: a step past the window's limits is not offered", () => {
  // 64 px at most: 200 % of 38.4 would be 76.8.
  assert.equal(stepCaptionSize({ x: 0.2, y: 0.9, w: 0.5, size: 57.6 / 1600 }, BIG, 2).more, null);
  // The rows must fit the picture: four rows in 200 px hold 39 px text at most.
  const flat: Picture = { width: 1600, height: 200 };
  const s = stepCaptionSize(null, flat, 4);
  assert.equal(s.percent, 100);
  assert.equal(s.more, null, "125 % would not fit four rows");
  // 12 px at least: 50 % of 19.2 px would be 9.6.
  assert.equal(stepCaptionSize(null, { width: 800, height: 450 }, 2).percent, 100);
  const small = stepCaptionSize({ x: 0.25, y: 0.9, w: 0.5, size: 0.75 * 0.024 }, { width: 800, height: 450 }, 2);
  assert.equal(small.percent, 75);
  assert.equal(small.less, null, "50 % would be under 12 px");
  assert.equal(stepCaptionSize({ x: 0.25, y: 0.9, w: 0.5, size: 0.012 }, BIG, 2).less, null, "the smallest step has none below");
});

test("Size: on a phone the default window's floor is 100 %, and the steps start from the box it places", () => {
  const PHONE: Picture = { width: 390, height: 219 };
  const floor = { font: 13, column: (f: number) => rowWidth(ROW_BUDGET, f) + 0.8 * f };
  const s = stepCaptionSize(null, PHONE, 2, floor);
  assert.equal(s.percent, 100, "the floor's 13 px, not 2.4 % of 390 (9.4 px)");
  assert.equal(s.less, null, "75 % of 13 px is under 12 px");
  const placed = placeCaptionWindow(null, PHONE, 2, floor);
  assert.ok(near(placeCaptionWindow(s.more, PHONE, 2, floor).font, 16.25), "125 % of the floor");
  assert.ok(near(s.more!.w, placed.width / PHONE.width), "the floor's wider column stays");
  assert.equal(stepCaptionSize(s.more, PHONE, 2, floor).percent, 125);
});
