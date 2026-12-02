// Where a chat line's hover bar goes (ChatMessage). It overhangs the line above by 75% of its
// height; a line within that reach of its scroller's top has nothing above it to overhang, so the
// bar was cut off there — the moderator's ⋯ on the top line could not be pressed (task 111).

/** How far the bar reaches above its line, in px, from its own terms: a chat button (one line of
 *  1.5 × the font size plus py-0.5 twice, 4px), inside the bar's own py-0.5 twice (4px) and its 1px
 *  border each side.
 *  @test-only barHangsBelow reads it; the test pins its terms. */
export function barReach(fontPx: number): number {
  return 0.75 * (1.5 * fontPx + 4 + 4 + 2);
}

/** Whether the bar hangs below its line: the line's top is within the bar's reach of the scroller's. */
export function barHangsBelow(rowTop: number, scrollerTop: number, fontPx: number): boolean {
  return rowTop - scrollerTop < barReach(fontPx);
}
