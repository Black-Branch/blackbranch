// The one placement function for Home's grid of cells (task 102). Cards keep an order; each covers
// a block of cells (a width in columns, a height in rows); they are placed in that order exactly as
// the browser's own grid auto-placement places them ("sparse": a card is put in the first place it
// fits at or after the previous card, never before it), so a short card can sit under another
// beside a tall one. Then, in order, a card whose cells to its right are free in all of its rows
// grows to the line's end: no hole is left at the end of a line, and nothing saved changes, so the
// arrangement returns when the columns do.
//
// The server writes the answer for 1, 2, 3 and 4 columns on every card (HomeView), the stylesheet
// picks one by Home's own width (globals.css "Home grid"), and Edit layout's live preview asks the
// same function: the first paint is exact, nothing shifts, and no script measures anything to lay
// Home out. A headless check against a real browser's placement: round8/home-grid/place-vs-browser.log.

import type { CardWidth, HomeWidgetId } from "./widgetLayout";

export const MAX_COLS = 4;
export type Cols = 1 | 2 | 3 | 4;
/** A card as drawn: its saved width and the rows it takes now (a folded card is 1). */
export type CardBox = { id: HomeWidgetId; w: CardWidth; h: number };
/** Where a card sits: 1-based column and row, and its spans. */
export type Cell = { id: HomeWidgetId; col: number; row: number; w: number; h: number };

/** Every card's cell on `cols` columns, in the order given. `grow` false = the browser's placement
 *  alone (the headless cross-check compares that). */
export function place(cards: readonly CardBox[], cols: Cols, grow = true): Cell[] {
  const grid: boolean[][] = [];
  const free = (r: number, c: number) => !grid[r]?.[c];
  const fits = (r: number, c: number, w: number, h: number) => {
    if (c + w > cols) return false;
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (!free(y, x)) return false;
    return true;
  };
  const take = (r: number, c: number, w: number, h: number) => {
    for (let y = r; y < r + h; y++) {
      const line = (grid[y] ??= []);
      for (let x = c; x < c + w; x++) line[x] = true;
    }
  };
  const out: Cell[] = [];
  // The auto-placement cursor (0-based): the previous card's row, and the column after it.
  let row = 0, col = 0;
  for (const card of cards) {
    const w = card.w === "f" ? cols : Math.min(card.w, cols);
    const h = Math.max(1, card.h);
    while (!fits(row, col, w, h)) {
      col++;
      if (col + w > cols) { row++; col = 0; }
    }
    take(row, col, w, h);
    out.push({ id: card.id, col: col + 1, row: row + 1, w, h });
    col += w;
  }
  // A card whose cells to its right are free in all of its rows, up to the line's end, grows to the
  // end — in order, so a grown card is taken before the next one looks.
  for (const c of grow ? out : []) {
    let ok = true;
    for (let y = c.row - 1; y < c.row - 1 + c.h && ok; y++) for (let x = c.col - 1 + c.w; x < cols; x++) if (!free(y, x)) { ok = false; break; }
    if (!ok) continue;
    take(c.row - 1, c.col - 1, cols - (c.col - 1), c.h);
    c.w = cols - (c.col - 1);
  }
  return out;
}

/** A cell as CSS `grid-area`: row-start / column-start / span rows / span columns. */
export function gridArea(c: Cell): string {
  return `${c.row} / ${c.col} / span ${c.h} / span ${c.w}`;
}
