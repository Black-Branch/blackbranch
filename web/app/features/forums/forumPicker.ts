// The Forums tab's forum selector: one pill per forum while they all fit the toolbar row, else one
// compact control that names the chosen forum and opens the list. Decided by the ROW's own width
// (the pane can be narrow on a wide window), never the window's. Pure, so it is node-testable.

/** One of the row's other children, as measured: its width, and whether it is the part that
 *  stretches (the search field, or the spacer before the search icon). A stretching part counts at
 *  its own minimum width, so the pills never squeeze the search box to nothing. */
export type RowKid = { width: number; fill: boolean; minWidth: number };

/** Room left for the pills: the row's content width minus every other child (a stretching one at
 *  its minimum) and the gaps between all of them.
 *  @test-only exported for forumPicker.test.ts (the 2 / 6 / 20 forum widths); measurePills below is
 *  its runtime reader. */
export function pillRoom(row: number, kids: readonly RowKid[], gap: number): number {
  const others = kids.reduce((sum, k) => sum + (k.fill ? k.minWidth : k.width), 0);
  return row - others - gap * kids.length;
}

/** Whether the pills, at their natural width, fit the room the row leaves them.
 *  @test-only exported for forumPicker.test.ts; measurePills below is its runtime reader. */
export function pillsFit(pills: number, room: number): boolean {
  return pills <= room;
}

const px = (v: string | null | undefined): number => {
  const n = parseFloat(v ?? "");
  return Number.isFinite(n) ? n : 0;
};

/** Reads the row in the browser: `row` is the toolbar, `holder` the pills' own box inside it,
 *  `pills` the hidden copy of every pill at its natural width. */
export function measurePills(row: HTMLElement, holder: HTMLElement, pills: HTMLElement): boolean {
  const style = (el: Element) => (row.ownerDocument.defaultView ?? window).getComputedStyle(el);
  const cs = style(row);
  const content = row.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
  const kids: RowKid[] = [];
  for (const el of Array.from(row.children) as HTMLElement[]) {
    if (el === holder) continue;
    const fill = el.hasAttribute("data-toolbar-fill");
    kids.push({ width: el.offsetWidth, fill, minWidth: fill ? px(style(el).minWidth) : 0 });
  }
  return pillsFit(pills.offsetWidth, pillRoom(content, kids, px(cs.columnGap)));
}
