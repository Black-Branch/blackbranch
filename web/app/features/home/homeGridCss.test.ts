// Home's grid as the stylesheet draws it (globals.css "Home grid", task 102), read from the real
// file: the column steps are written once, in rem, from the terms the cards are built from
// (17rem tracks, 0.75rem gaps), each step sets the column count the editor reads (--home-cols) and
// the matching place (--pN), and no viewport rule decides anything about the grid — so the count
// the stylesheet picks and the one the editor reads are one number at every text size (Review
// Focus 3). The row is one card frame + one title line, the same terms as cardRows.ts.
// Run: node --test app/features/home/homeGridCss.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ROW_PX } from "./cardRows.ts";
import { MAX_COLS } from "./gridPlace.ts";

const css = readFileSync(new URL("../../globals.css", import.meta.url), "utf8");
const block = css.slice(css.indexOf("/* ─── Home grid (task 102)"), css.indexOf("/* ─── Cards (Colours › Cards"));

test("vacuity: the Home grid block is there", () => {
  assert.ok(block.length > 500 && block.includes("[data-home-grid]"), block.slice(0, 200));
});

test("the column steps are n × 17rem + (n − 1) × 0.75rem, container queries on Home's own width, each setting --home-cols and --pN", () => {
  const steps = [...block.matchAll(/@container \(min-width: ([\d.]+)rem\) \{([^@]*?)\n\}/g)].map((m) => ({ at: Number(m[1]), body: m[2]! }));
  assert.equal(steps.length, MAX_COLS - 1, "a step for 2, 3 and 4 columns");
  steps.forEach((s, i) => {
    const n = i + 2;
    assert.equal(s.at, n * 17 + (n - 1) * 0.75, `the ${n}-column step`);
    assert.match(s.body, new RegExp(`--home-cols: ${n};`));
    assert.match(s.body, new RegExp(`grid-area: var\\(--p${n}\\)`));
  });
  assert.deepEqual(steps.map((s) => s.at), [34.75, 52.5, 70.25]);
  assert.match(block, /\[data-home-grid\] \{\n  --home-cols: 1;/, "one column below the first step");
  assert.match(block, /grid-area: var\(--p1\)/);
});

test("the own card's wide shape: each step makes the card that covers the whole line there lay stats and status side by side (--me-row), and no lower step's answer survives a higher one", () => {
  const steps = [...block.matchAll(/@container \(min-width: ([\d.]+)rem\) \{([^@]*?)\n\}/g)].map((m) => m[2]!);
  steps.forEach((body, i) => {
    const n = i + 2;
    assert.match(body, new RegExp(`\\[data-home-grid\\] > \\[data-widget\\], \\[data-home-grid\\] > \\[data-home-target\\] \\{ grid-area: var\\(--p${n}\\); --me-row: block; \\}`), `${n}: every card back to stacked first`);
    assert.match(body, new RegExp(`\\[data-home-grid\\] > \\[data-whole~="${n}"\\] \\{ --me-row: flex; \\}`), `${n}: the whole-line card side by side`);
  });
  assert.match(block, /\[data-home-grid\] > \[data-widget\], \[data-home-grid\] > \[data-home-target\] \{ grid-area: var\(--p1\); --me-row: block; \}/, "one column: stacked");
  assert.match(block, /\[data-me-row\] \{ display: var\(--me-row, block\);/);
});

test("no viewport rule mentions the grid (only Home's own width decides)", () => {
  for (const m of css.matchAll(/@media[^{]*\{([\s\S]*?)\n\}/g)) {
    assert.doesNotMatch(m[1]!, /data-home-grid|data-home-target|home-lines/, m[0].slice(0, 120));
  }
});

test("the row: p-3 twice (1.5rem) + the border twice (2px) + text-sm's line (1.25rem at the page's size) = cardRows.ts's 46 px", () => {
  assert.match(block, /--home-row: calc\(1\.5rem \+ 2px \+ var\(--text-sm\) \* 1\.25 \/ 0\.875\);/);
  assert.equal(1.5 * 16 + 2 + 0.875 * 16 * 1.25 / 0.875, ROW_PX);
  assert.match(block, /grid-template-columns: repeat\(var\(--home-cols\), minmax\(0, 1fr\)\);/);
  assert.match(block, /grid-auto-rows: var\(--home-row\);/);
  assert.match(block, /gap: 0\.75rem;/);
});

test("a list shows whole lines only: its lines wrap away and are clipped (never hidden-and-scrollable)", () => {
  assert.match(block, /\.home-lines \{[^}]*flex-wrap: wrap;[^}]*overflow: clip;/);
  assert.doesNotMatch(block, /\.home-lines \{[^}]*overflow: (hidden|auto|scroll)/);
});

test("after the review (A): in Edit layout a card is as opaque as outside it — its own fill over the canvas — so the cells show only in the gaps and empty cells; the cells a card will take are ONE outline drawn over the cards", () => {
  // The fill is the Card's (surface-1), on the Card inside the grid item (Widget.tsx).
  assert.match(block, /\[data-home-grid\]\[data-editing\] > \[data-widget\] > \.bb-card \{ background: linear-gradient\(var\(--color-surface-1\), var\(--color-surface-1\)\), var\(--color-canvas\); \}/);
  assert.match(block, /html\.card-custom \[data-home-grid\]\[data-editing\] > \[data-widget\] > \.bb-card \{ background: linear-gradient\(var\(--card-bg\), var\(--card-bg\)\), var\(--color-canvas\); \}/, "a picked card colour likewise");
  const target = block.match(/\[data-home-grid\] > \[data-home-target\] \{[^}]*\}/g)!.join(" ");
  assert.match(target, /z-index: 25;/, "over the cards (under a lifted one, z-30)");
  assert.match(target, /background: none;/, "an outline, never a fill over a card");
});

test("second review 3: a card with its title off pads its first line by the title line's own reserve — 1.75rem (pr-7) for the arrow, 3.5rem (pr-14) for the arrow and the choices button", () => {
  // The body sits inside the Card in the grid item (Widget.tsx): the rule reaches it at any depth.
  assert.match(block, /\[data-widget\]\[data-head-room="caret"\] \[data-card-body\] > :first-child:not\(\.home-lines\),\n\[data-widget\]\[data-head-room="caret"\] \[data-card-body\] > \.home-lines > :first-child \{ padding-right: 1\.75rem; \}/);
  assert.match(block, /\[data-widget\]\[data-head-room="tools"\] \[data-card-body\] > :first-child:not\(\.home-lines\),\n\[data-widget\]\[data-head-room="tools"\] \[data-card-body\] > \.home-lines > :first-child \{ padding-right: 3\.5rem; \}/);
});

test("vacuity anchor: the block was read to its end (its last rule)", () => {
  assert.match(block.trimEnd(), /\.home-lines > \* \{ width: 100%; \}$/);
});
