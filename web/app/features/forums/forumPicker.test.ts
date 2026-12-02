// The Forums selector's fit rule (forumPicker.ts) with 2, 6 and 20 forums, on the toolbar row a
// 390 px phone and a desktop pane give it. The widths are what the pair measured: a pill is its
// name in 12 px text plus 10 px a side; the row's other controls at their own size.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pillRoom, pillsFit, type RowKid } from "./forumPicker.ts";

const GAP_PILLS = 6; // gap-1.5 between pills
const GAP_ROW = 8; // gap-2 in the toolbar row
const NAMES = ["Content", "Memes", "Clips", "Art", "Questions", "Suggestions", "Off topic", "Games", "Music", "News",
  "Politics", "Science", "Sports", "Movies", "Books", "Food", "Travel", "Tech", "Pets", "Help"];
/** The pills' natural width: "All" plus one per forum, 7 px a letter at 12 px, 20 px of sides. */
const pillsWidth = (n: number) => {
  const labels = ["All", ...NAMES.slice(0, n)];
  return labels.reduce((s, l) => s + l.length * 7 + 20, 0) + GAP_PILLS * (labels.length - 1);
};

// Phone (pane < 560 px: the toolbar is icons): 390 wide, 12 px padding a side.
const phone = { row: 390 - 24, kids: [
  { width: 46, fill: false, minWidth: 0 }, // sort icon + caret
  { width: 0, fill: true, minWidth: 0 }, // the spacer before the search icon
  { width: 34, fill: false, minWidth: 0 }, // search icon
  { width: 34, fill: false, minWidth: 0 }, // New Post icon
] satisfies RowKid[] };
// Desktop: the Forums pane at 1000 px, labels shown, the search field at its 128 px minimum.
const desktop = { row: 1000 - 24, kids: [
  { width: 172, fill: false, minWidth: 0 }, // "Recently Active ▾"
  { width: 300, fill: true, minWidth: 128 }, // search field (its width now does not count, its minimum does)
  { width: 108, fill: false, minWidth: 0 }, // "+ New Post"
] satisfies RowKid[] };

const fits = (where: typeof phone, n: number) => pillsFit(pillsWidth(n), pillRoom(where.row, where.kids, GAP_ROW));

test("2 forums: pills on a phone and on a desktop", () => {
  assert.equal(fits(phone, 2), true);
  assert.equal(fits(desktop, 2), true);
});

test("6 forums: one control on a phone, pills on a desktop", () => {
  assert.equal(fits(phone, 6), false);
  assert.equal(fits(desktop, 6), true);
});

test("20 forums: one control on both", () => {
  assert.equal(fits(phone, 20), false);
  assert.equal(fits(desktop, 20), false);
});

test("a stretching part counts at its minimum, never at its current width", () => {
  // The search field filling 300 px today must not decide: the pills may take its spare room.
  const room = pillRoom(976, desktop.kids, GAP_ROW);
  assert.equal(room, 976 - 172 - 128 - 108 - 3 * GAP_ROW);
});

test("the edge: pills exactly as wide as the room fit; one pixel more does not", () => {
  assert.equal(pillsFit(200, 200), true);
  assert.equal(pillsFit(201, 200), false);
});

test("the row decides, not the window: the same desktop window with a narrow pane collapses", () => {
  const narrowPane = { row: 600 - 24, kids: desktop.kids };
  assert.equal(fits(narrowPane, 6), false);
  assert.equal(fits(desktop, 6), true);
});
