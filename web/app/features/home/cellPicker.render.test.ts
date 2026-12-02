// The cell picker on its own (CellPicker.tsx, task 102): one button per cell, as many columns as
// Home has, the pressed cell is the card's far corner; sizes under the card's smallest are not
// offered; arrows move between cells; a pick calls back once; Escape closes with nothing picked.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/home/cellPicker.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { CellPicker, pickerRows, sizeWords } = await import("./CellPicker.tsx");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;

async function mount(props: { cols: 1 | 2 | 3 | 4; w: number; h: number | null; minH: number }) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const picks: string[] = [];
  let closed = 0;
  await act(async () => {
    root.render(React.createElement(CellPicker, { ...props, name: "News", at: { x: 400, y: 300 }, within: null, onPick: (w: number, h: number) => { picks.push(`${w},${h}`); }, onClose: () => { closed++; } }));
  });
  const cells = () => [...doc.querySelectorAll<HTMLElement>("[data-cell-picker] button[data-cell]")];
  const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  return { cells, picks, closed: () => closed, unmount };
}
const key = (el: Element, k: string) => act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });

test("words and rows: a size is said in columns and rows; the picker offers a few rows past the size, never under eight, at most 40", () => {
  assert.equal(sizeWords(1, 3), "1 column, 3 rows");
  assert.equal(sizeWords("f", 6), "whole line, 6 rows");
  assert.equal(sizeWords(2, null), "2 columns");
  assert.equal(pickerRows(6, 3), 9);
  assert.equal(pickerRows(2, 2), 8);
  assert.equal(pickerRows(39, 3), 40);
  assert.equal(pickerRows(null, 1), 1, "a card shaped in width only: one row of cells");
});

test("the grid of cells: cols wide, its size marked, under its smallest not offered, the last column called the whole line", async () => {
  const m = await mount({ cols: 3, w: 1, h: 6, minH: 3 });
  assert.equal(m.cells().length, 3 * 9);
  const by = (c: string) => m.cells().find((b) => b.dataset.cell === c)!;
  assert.equal(by("1,6").getAttribute("aria-pressed"), "true");
  assert.equal(m.cells().filter((b) => b.getAttribute("aria-pressed") === "true").length, 1);
  assert.equal(by("2,2").getAttribute("aria-disabled"), "true");
  assert.equal(by("2,3").getAttribute("aria-disabled"), null);
  assert.equal(by("3,4").getAttribute("aria-label"), "whole line, 4 rows");
  assert.equal(by("2,4").getAttribute("aria-label"), "2 columns, 4 rows");
  assert.ok(doc.activeElement === by("1,6"), "focus starts on the size it has now");
  await m.unmount();
});

test("keys move between cells; a press on an offered cell picks once; one under the smallest picks nothing; Escape closes", async () => {
  const m = await mount({ cols: 2, w: 1, h: 4, minH: 3 });
  const by = (c: string) => m.cells().find((b) => b.dataset.cell === c)!;
  await key(by("1,4"), "ArrowRight");
  assert.ok(doc.activeElement === by("2,4"), "→ the next column");
  await key(by("2,4"), "ArrowDown");
  assert.ok(doc.activeElement === by("2,5"), "↓ the next row");
  await key(by("2,5"), "ArrowRight");
  assert.ok(doc.activeElement === by("2,5"), "at the edge: stays");
  await act(async () => { by("1,1").click(); });
  assert.deepEqual(m.picks, [], "under its smallest: nothing");
  await act(async () => { by("2,5").click(); });
  assert.deepEqual(m.picks, ["2,5"]);
  await act(async () => { doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.equal(m.closed(), 1, "Escape closes it");
  await m.unmount();
});

test("a card without a list (h null): one row of cells, every one offered", async () => {
  const m = await mount({ cols: 4, w: 2, h: null, minH: 1 });
  assert.equal(m.cells().length, 4);
  assert.ok(m.cells().every((b) => b.getAttribute("aria-disabled") === null));
  assert.equal(m.cells()[1]!.getAttribute("aria-label"), "2 columns");
  await m.unmount();
});

test("after the review: focus always lands on a cell when the picker opens — the nearest one when no cell is the size it has now — and the arrows move from there", async () => {
  const m = await mount({ cols: 2, w: 5, h: 9, minH: 3 });
  assert.equal(m.cells().filter((b) => b.getAttribute("aria-pressed") === "true").length, 0, "vacuity: no cell is its size now");
  const at = doc.activeElement as HTMLElement | null;
  assert.ok(at !== null && at.dataset.cell === "2,9", `focus on the nearest cell: ${at?.dataset.cell ?? "none"}`);
  await key(at!, "ArrowUp");
  assert.equal((doc.activeElement as HTMLElement).dataset.cell, "2,8");
  await m.unmount();
});
