// Muted or not belongs to the visit (one page load), not to each player. The first player of a
// visit starts as the "start muted" setting and the phone rule say (StreamView.tsx); every player
// that goes away tells how the viewer left it, and the next one starts that way.
//
// IN MEMORY ONLY, never stored: after a reload the browser has given the page no permission to
// play sound, so a stored "unmuted" would start a refused, dead player.
//
// Read only in the browser: the server never writes it, so a server render always sees null.

let left: boolean | null = null;

/** How the viewer left the last player of this visit, or null when none has gone yet. */
export function visitMuted(): boolean | null {
  return left;
}

/** A player is going away, muted or not. */
export function leaveMuted(muted: boolean): void {
  left = muted;
}

/** @test-only each test file is one visit; a test starts a new one
 *  Forget the visit. */
export function newVisit(): void {
  left = null;
}
