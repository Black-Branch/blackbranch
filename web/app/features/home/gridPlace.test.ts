// The one placement function (gridPlace.ts): ordered cards spanning cells, placed by the browser's
// own sparse auto-placement rule, then a card grows into the free cells to its right.
// Run: node --test app/features/home/gridPlace.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { place, gridArea, MAX_COLS, type CardBox, type Cols } from "./gridPlace.ts";
import type { HomeWidgetId } from "./widgetLayout.ts";

const box = (id: string, w: CardBox["w"], h: number): CardBox => ({ id: id as HomeWidgetId, w, h });
const show = (cards: readonly CardBox[], cols: Cols) => place(cards, cols).map((c) => `${c.id}:${c.col},${c.row},${c.w},${c.h}`).join(" ");
const SPEC = [box("me", 1, 4), box("threads", 2, 2), box("news", 1, 4), box("vods", 2, 2)];

test("4 columns: the spec's picture — a short card sits under another beside a tall one", () => {
  assert.equal(show(SPEC, 4), "me:1,1,1,4 threads:2,1,2,2 news:4,1,1,4 vods:2,3,2,2");
});

test("3 columns: placed in order, never before the previous card; then each grows into the free cells to its right", () => {
  assert.equal(show(SPEC, 3), "me:1,1,1,4 threads:2,1,2,2 news:2,3,2,4 vods:1,7,3,2");
});

test("1 column: every card is the whole line, stacked in order", () => {
  assert.equal(show(SPEC, 1), "me:1,1,1,4 threads:1,5,1,2 news:1,7,1,4 vods:1,11,1,2");
});

test("the whole line is the columns on screen; a card wider than the columns takes the whole line", () => {
  assert.equal(show([box("a", "f", 1)], 2), "a:1,1,2,1");
  assert.equal(show([box("a", 3, 1), box("b", 1, 1)], 2), "a:1,1,2,1 b:1,2,2,1");
  assert.equal(show([box("a", "f", 2), box("b", 1, 1)], 4), "a:1,1,4,2 b:1,3,4,1");
  assert.equal(MAX_COLS, 4);
});

test("a lone last card grows to the line's end (no hole beside it)", () => {
  assert.equal(show([box("a", 1, 2), box("b", 1, 2), box("c", 1, 2), box("d", 1, 2), box("e", 1, 2)], 4), "a:1,1,1,2 b:2,1,1,2 c:3,1,1,2 d:4,1,1,2 e:1,3,4,2");
});

test("gridArea: row / column / span rows / span columns", () => {
  assert.equal(gridArea({ id: "me", col: 2, row: 3, w: 2, h: 4 }), "3 / 2 / span 4 / span 2");
});

// A small seeded generator (mulberry32) so the property runs are the same every time.
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WS: CardBox["w"][] = [1, 2, 3, "f"];

test("property, 300 seeded lists × 1–4 columns: no overlap, inside the columns, first cells in order, the same answer twice", () => {
  const r = rng(102);
  let checked = 0;
  for (let n = 0; n < 300; n++) {
    const cards = Array.from({ length: 1 + Math.floor(r() * 8) }, (_, i) => box(`c${i}`, WS[Math.floor(r() * 4)]!, 1 + Math.floor(r() * 8)));
    for (const cols of [1, 2, 3, 4] as const) {
      const cells = place(cards, cols);
      assert.deepEqual(cells.map((c) => c.id), cards.map((c) => c.id), "same order as given");
      const taken = new Set<string>();
      for (const c of cells) {
        assert.ok(c.col >= 1 && c.col + c.w - 1 <= cols, `${c.id} inside 1..${cols}`);
        for (let y = c.row; y < c.row + c.h; y++) for (let x = c.col; x < c.col + c.w; x++) {
          const k = `${x},${y}`;
          assert.ok(!taken.has(k), `overlap at ${k}`);
          taken.add(k);
        }
      }
      for (let i = 1; i < cells.length; i++) {
        const a = cells[i - 1]!, b = cells[i]!;
        assert.ok(b.row > a.row || (b.row === a.row && b.col > a.col), `${b.id} is placed after ${a.id}`);
      }
      assert.deepEqual(place(cards, cols), cells);
      checked++;
    }
  }
  assert.equal(checked, 1200, "vacuity: every list at every column count");
});

test("Review Focus 2: a card that is not drawn takes no cell — removing it leaves no empty row and no reference to it", () => {
  const without = SPEC.filter((c) => c.id !== "threads");
  const cells = place(without, 4);
  assert.ok(!cells.some((c) => c.id === "threads"));
  assert.equal(show(without, 4), "me:1,1,1,4 news:2,1,1,4 vods:3,1,2,2");
  const rows = new Set(cells.flatMap((c) => Array.from({ length: c.h }, (_, i) => c.row + i)));
  assert.deepEqual([...rows].sort((a, b) => a - b), [1, 2, 3, 4], "no row left empty");
});
