// How tall a Home card is in grid rows, and what it shows at that size (task 102). List cards
// (Active threads, Highlights, News, Latest VODs, Leaderboard) take a height from the person and
// show whole lines only, never a cut line and never a scroll bar inside a card. The own card takes
// one too: with none chosen it is as tall as its open sections; made shorter, its lowest sections
// give way first (account → half, then status, then stats); made taller, they open again
// (meSections). The others have the height their content needs; a folded card is one row. The arithmetic is cardRows.ts's; this
// file holds only whole numbers of rows.

import { rowsForText, meRows, signInRows, ME_ASSUMED, type MeFacts, type MeShape } from "./cardRows.ts";
import { defaultRows, listLines, optionOn, widgetDef, type CardWidth, type HomeWidgetId, type Placement } from "./widgetLayout.ts";
import type { Cols } from "./gridPlace.ts";

/** What the page knows that changes a card's height: who is looking, and how many lines What's
 *  going on has to say right now (live: one; offline: the last stream, the next, Featured). */
export type CardFacts = { signedIn: boolean; statusLines: number; editing?: boolean;
  /** The own card's account rows beyond the eight everyone has (Mod panel, Admin panel). */
  extraRows?: number;
  /** Signed out: the install shows platform marks on the sign-in card (one more line). */
  signInMarks?: boolean;
  /** What the own card really draws, when known (bio, read line, page size); else all assumed. */
  me?: MeFacts };

/** The sign-in card's own height on an install with no platform marks (it ignores a saved
 *  height; cardRows.ts signInRows counts it).
 *  @test-only exported so cardSizes.test.ts names the number instead of repeating it. */
export const SIGN_IN_ROWS = signInRows(false);
/** Latest VODs' own shape on one column: one still across the card, its title under it.
 *  @test-only exported so cardSizes.test.ts names the number instead of repeating it. */
export const VODS_BIG_ROWS = 6;

/** Rows a list card has with nothing folded: its saved height, else its own default. */
function listRows(p: Placement, cols: Cols): number {
  if (p.h !== null) return p.h;
  if (widgetDef(p.id).ownShape && cols === 1) return VODS_BIG_ROWS;
  return defaultRows(p);
}

/** Whole list lines a list card shows (≥ 1); 0 for a card without a list. VODs at their own shape
 *  on one column show the one big still. */
export function linesFor(p: Placement, _facts: CardFacts, cols: Cols): number {
  const def = widgetDef(p.id);
  if (!def.list) return 0;
  if (def.ownShape && p.h === null && cols === 1) return 1;
  return listLines(p, listRows(p, cols));
}

/** Rows the card takes on screen. */
export function drawnH(p: Placement, facts: CardFacts, cols: Cols): number {
  if (p.folded) return 1;
  const def = widgetDef(p.id);
  if (def.list) return listRows(p, cols);
  switch (p.id) {
    case "status": return rowsForText(Math.max(1, facts.statusLines), optionOn(p, "t"));
    case "here": return rowsForText(1, optionOn(p, "t"));
    // In Edit layout the own card wears a card's frame and its controls (normally it is frameless):
    // one row more, so its sections are not cut while it is arranged.
    default: return facts.signedIn ? ownCardRows(p, cols > 1 && (p.w === "f" || p.w >= cols), facts.extraRows ?? 0, facts.me ?? ME_ASSUMED) + (facts.editing ? 1 : 0) : signInRows(!!facts.signInMarks);
  }
}

/** The own card's sections as the person folded them (switches t stats, s status, a account half). */
function mePreferred(p: Placement): MeShape {
  return { stats: !optionOn(p, "t"), status: !optionOn(p, "s"), account: optionOn(p, "a") ? "half" : "open" };
}
const ALL_OPEN: MeShape = { stats: true, status: true, account: "open" };
/** One step smaller: the lowest section gives way first. null = nothing left to fold. The
 *  account's first row (its "more": Settings, Sign out and the rest behind it) never goes — the card
 *  is a way to them at every size, on a phone too (review). */
function smaller(s: MeShape): MeShape | null {
  if (s.account === "open") return { ...s, account: "half" };
  if (s.status) return { ...s, status: false };
  if (s.stats) return { ...s, stats: false };
  return null;
}
/** One step larger: the highest folded section opens first. */
function larger(s: MeShape): MeShape | null {
  if (!s.stats) return { ...s, stats: true };
  if (!s.status) return { ...s, status: true };
  if (s.account !== "open") return { ...s, account: "open" };
  return null;
}

/** What the own card shows at `rows` rows: the person's folds, then — when the rows are fewer than
 *  those need — sections give way lowest first; when more, folded ones open, highest first. Banner,
 *  picture and name always show. */
export function meSections(p: Placement, rows: number | null, extraRows = 0, me: MeFacts = ME_ASSUMED): MeShape {
  let s = mePreferred(p);
  if (rows === null) return s;
  while (meRows(s, false, extraRows, me) > rows) { const n = smaller(s); if (!n) break; s = n; }
  for (let n = larger(s); n && meRows(n, false, extraRows, me) <= rows; n = larger(s)) s = n;
  return s;
}

/** The signed-in own card's rows: its saved height (between its smallest and all open), else the
 *  rows its folded sections need. `wide`: it spans the whole line (stats and status side by side). */
function ownCardRows(p: Placement, wide: boolean, extraRows: number, me: MeFacts): number {
  const h = p.h === null ? null : Math.min(meRows(ALL_OPEN, false, extraRows, me), Math.max(widgetDef("me").minH, p.h));
  return h ?? meRows(meSections(p, null), wide, extraRows, me);
}

/** A size from a resize: the width within 1..cols (the last column = the whole line), the height
 *  within the card's smallest and 40 rows (a card that takes a height only). On one column a card has a height
 *  only: its width stays `was`, what was saved. */
export function clampSize(id: HomeWidgetId, w: number, h: number, cols: Cols, was?: CardWidth): { w: CardWidth; h: number | null } {
  const def = widgetDef(id);
  // The own card is never taller than all its sections open.
  const max = id === "me" ? meRows(ALL_OPEN) : 40;
  const hh = def.sized ? Math.max(def.minH, Math.min(max, Math.round(h))) : null;
  if (cols === 1) return { w: was ?? def.defW, h: hh };
  const ww = Math.max(1, Math.min(cols, Math.round(w)));
  return { w: ww >= cols ? "f" : (ww as CardWidth), h: hh };
}
