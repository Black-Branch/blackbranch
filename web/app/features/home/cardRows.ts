// Home's row arithmetic (task 102): how many whole list lines a card of `rows` grid rows shows, and
// how many rows a card needs to show `lines`. No imports, so the saved form (widgetLayout.ts, which
// converts a "1:" list length into rows) and the sizes (cardSizes.ts) share ONE copy.
//
// Every number is a CSS length at the default text size (16px rem, Text › Pages at 100 %), named
// after the token that makes it. The grid's own row is `--home-row` in globals.css ("Home grid"):
// one card frame plus one title line, so a folded card (its title line only) is exactly one row,
// as it is drawn today. A row and the gap after it make one PITCH.
//   ROW   = p-3 top + bottom (0.75rem × 2 = 24) + the frame's border (1px × 2) + text-sm's line
//           (0.875rem × 1.25/0.875 = 20)                                              = 46
//   GAP   = the grid's gap, gap-3 (0.75rem)                                            = 12
//   FRAME = p-3 top + bottom + the border                                              = 26
//   TITLE = the title line (text-sm, 20) + the card's own gap-2 (0.5rem, 8)            = 28
// A list's lines are fixed in height (each text is truncated or clamped, and each line is held at
// the height below — its min-h — since a clamp alone lets a short text take one line), so the count
// that fits is
// exact at this text size; at another size the list's own guard (globals.css: a column that wraps
// and is clipped) still never shows a cut line.

/** @test-only homeGridCss.test.ts holds the stylesheet's --home-row to this number. */
export const ROW_PX = 46;
export const GAP_PX = 12;
export const PITCH_PX = ROW_PX + GAP_PX;
const FRAME_PX = 26;
const TITLE_PX = 28;

/** What changes a line's height: the card's title switch, its details and pictures switches, and
 *  the Leaderboard's board chips (a row of its own over the list). */
export type LineFacts = { title: boolean; details: boolean; pictures: boolean; chips: boolean };

type Kind = { line: (f: LineFacts) => number; gap: number; head: (f: LineFacts) => number };
const titled = (f: LineFacts) => (f.title ? TITLE_PX : 0);
// Line heights (px): a text-sm line is 20, a text-xs line 16 (1rem); a clamped text is two
// text-sm lines (40); a line with two-line text is held at its full height by min-h-10/12/14. The list's own gap after each line is its gap-1.5 (6) or gap-2 (8).
const KINDS: Record<string, Kind> = {
  // ThreadsWidget: the title (one line, truncated) + replies · room · time (one text-xs line), beside
  // a w-16 h-9 picture (36) where the thread has one.
  threads: { line: (f) => Math.max(f.details ? 36 : 20, f.pictures ? 36 : 0), gap: 6, head: titled },
  // HighlightsWidget: the message (two lines, clamped) + who · when.
  highlights: { line: (f) => (f.details ? 56 : 40), gap: 8, head: titled },
  // NewsWidget: the headline (two lines) + source · time, beside a w-16 h-12 picture (48).
  news: { line: (f) => Math.max(f.details ? 56 : 40, f.pictures ? 48 : 0), gap: 8, head: titled },
  // VodsWidget: the title (two lines) + length · when, beside a w-16 h-9 still (36).
  vods: { line: () => 56, gap: 8, head: titled },
  // BoardsWidget draws its own header: the board's name and its pills (20 + gap-2 8), then the
  // chips (py-0.5 text-2xs + the border: 22, + 8); each row is a w-6 (24) line with no gap.
  boards: { line: () => 24, gap: 0, head: (f) => 28 + (f.chips ? 30 : 0) },
};

/** Whole lines a list card of `rows` rows shows (0 when not even one fits; a non-list card: 0). */
export function linesIn(id: string, rows: number, f: LineFacts): number {
  const k = KINDS[id];
  if (!k) return 0;
  const room = rows * PITCH_PX - GAP_PX - FRAME_PX - k.head(f);
  return Math.max(0, Math.floor((room + k.gap) / (k.line(f) + k.gap)));
}

/** The fewest rows a list card needs to show `lines` whole lines. */
export function rowsFor(id: string, lines: number, f: LineFacts): number {
  let r = 1;
  while (r < 40 && linesIn(id, r, f) < lines) r++;
  return r;
}

/** Rows a card of text lines needs (a card without a list: What's going on, Here now): its frame,
 *  its title when on, and `n` text-sm lines with gap-1 (4) between. */
export function rowsForText(n: number, title: boolean): number {
  const h = FRAME_PX + (title ? TITLE_PX : 0) + n * 20 + Math.max(0, n - 1) * 4;
  return Math.max(1, Math.ceil((h + GAP_PX) / PITCH_PX));
}

// ── the own card (task 102) ─────────────────────────────────────────────────────────────────
// Home's signed-in own card: its rows are counted from its parts. Every part has ONE height on
// Home (ProfileCardBody `sections`): the name on one line, the bio and the plugin's read line one
// clamped line each (counted whether or not they exist: the page cannot know at first paint), one
// row of pills, the status choices two by two with one line each, the account rows one line each,
// the status-save error in the label's place. The banner takes what is left (the panel is its
// cell, like every card's).
//
// The page's text size (Text › Pages, 80 – 200 %) scales every text step but no padding, border
// or the banner, so each part is a fixed part + text that scales, f + t × scale — the same kind of
// sum as the row (ROW_FIXED + ROW_TEXT × scale). Measured on the pair at 80, 100 and 200 %
// (2026-11-23, round8/task-102-logs/parts-probe.log; linear to 0.3 px), from the classes that make
// them (cardRows.classes.test.ts pins each class):
//   head     banner min-h-18 (72 on Home: its base, the room it gives up first; the account card's
//            h-20 is 80) + the picture's step h-6 (24) + pt-2 + the name line (held at
//            text-sm × 2.3143 = 32.4 px × scale, its natural height at the default chat size: the name zooms to fit it, whatever the reader's
//            chat text size) + mt-0.5 + the id line (text-2xs)              f 105.9 · t 49
//   bio      mt-1 (4) + one text-xs line                                     f 4     · t 16
//   stats    pt-2.5 + the pills (py-0.5 + text-2xs) + the read line (pt-2 + text-xs leading-snug)
//                                                                             f 22    · t 33
//            without the read line (its pt-2 + its line: f 8 · t 16.5)        f 14    · t 16.5
//            folded: pt-2.5 + its text-2xs name line                         f 10    · t 17
//   status   pt-3 + its text-3xs label + the choices two by two (py-1 + text-xs, gap-1) + the
//            custom status field (py-1.5 + border, mt-2)                      f 58    · t 47
//            + the field's line: text-xs (16 × scale) on a computer, never under 16 px text on a
//            phone (globals.css --field-text-min, the iOS zoom guard: 21.33 px at every size)
//            folded: pt-3 + its text-3xs name line                           f 12    · t 15
//   account  pt-3 + its first row (py-2 + text-xs)                           f 28    · t 16
//            each more row when open (py-2 + text-xs)                         f 16    · t 16
//   foot     pt-1.5 + About · Terms (text-2xs) + pb-0.5 + the card's pb-2     f 16    · t 16.5
// The count takes the rows the WORST page text size needs and keeps at least ME_SLACK px real.

/** @test-only the size the row's fixed and text parts make (globals.css --home-row). */
export const ROW_FIXED = 26;
/** @test-only the row's text part at 100 %. */
export const ROW_TEXT = 20;
/** @test-only Text › Pages' range (settingsRegistry pageSize: pct10(…, 8, 20)); the count holds at each end. */
export const PAGE_SCALES = [0.8, 1, 2] as const;
/** @test-only real slack the own card always keeps. */
export const ME_SLACK = 5;
type Part = { f: number; t: number };
/** @test-only the own card's parts (above). */
export const ME_PARTS = {
  head: { f: 105.9, t: 49 }, bio: { f: 4, t: 16 },
  stats: { f: 22, t: 33 }, statsNoRead: { f: 14, t: 16.5 }, statsFolded: { f: 10, t: 17 },
  status: { f: 58, t: 47 }, statusFolded: { f: 12, t: 15 },
  half: { f: 28, t: 16 }, row: { f: 16, t: 16 }, foot: { f: 16, t: 16.5 },
} as const satisfies Record<string, Part>;
const ME_BASE_ROWS = 8;
const at = (p: Part, s: number) => p.f + p.t * s;
/** @test-only the status field's line on a phone: 16 px text × normal leading, at every page size. */
export const FIELD_PHONE_LINE = 64 / 3;
const fieldLine = (s: number, phone: boolean | null | undefined) => (phone === true ? FIELD_PHONE_LINE : phone === false ? 16 * s : Math.max(16 * s, FIELD_PHONE_LINE));
/** The fewest rows whose cell holds `content(scale)` + `slack` at every page text size. */
function rowsHolding(content: (s: number) => number, slack: number, scales: readonly number[] = PAGE_SCALES): number {
  let n = 1;
  for (const s of scales) n = Math.max(n, Math.ceil((content(s) + GAP_PX + slack) / (ROW_FIXED + ROW_TEXT * s + GAP_PX)));
  return n;
}

/** The own card's shape: which sections are open; the account open, half (its first row, the rest
 *  behind one "more") or not shown. */
/** The own card's account rows beyond the eight everyone has: the Mod panel and the Admin panel,
 *  counted from the same flags ProfileCardBody draws them from on Home. */
export function ownPanelRows(p: { mod: boolean; admin: boolean }): number { return (p.mod ? 1 : 0) + (p.admin ? 1 : 0); }

/** What the own card really draws, as far as the page knows it (task 102, after the lead's look):
 *  whether it has a bio line and a read line, and the page text size it is drawn at. The server
 *  knows them from the layout cookie the client writes (homeLayoutCookie.ts); unknown (a device's
 *  first load), each is assumed — both lines, every page size — so nothing is ever cut. */
export type MeFacts = { bio: boolean; read: boolean; scale: number | null;
  /** The phone's 16 px field text applies (globals.css --field-text-min); null = unknown. */
  phoneField?: boolean | null };
export const ME_ASSUMED: MeFacts = { bio: true, read: true, scale: null };

export type MeShape = { stats: boolean; status: boolean; account: "open" | "half" | "none" };

/** Rows the own card needs for a shape at every page text size. `wide`: it spans the whole line,
 *  stats and status side by side (the taller of the two). `extraRows`: account rows beyond the
 *  eight everyone has (the Mod panel, the Admin panel). */
export function meRows(sh: MeShape, wide = false, extraRows = 0, f: MeFacts = ME_ASSUMED): number {
  const P = ME_PARTS;
  return rowsHolding((s) => {
    const stats = at(sh.stats ? (f.read ? P.stats : P.statsNoRead) : P.statsFolded, s), status = sh.status ? at(P.status, s) + fieldLine(s, f.phoneField) : at(P.statusFolded, s);
    const mid = wide ? Math.max(stats, status) : stats + status;
    const acc = sh.account === "open" ? at(P.half, s) + (ME_BASE_ROWS + extraRows) * at(P.row, s) : sh.account === "half" ? at(P.half, s) : 0;
    return at(P.head, s) + (f.bio ? at(P.bio, s) : 0) + mid + acc + at(P.foot, s);
  }, ME_SLACK, f.scale === null ? PAGE_SCALES : [f.scale]);
}

/** The own card's smallest: its banner, picture, name, the account's first row and the footer. */
export const ME_MIN_ROWS = meRows({ stats: false, status: false, account: "half" });

// ── the sign-in card (second fix round A; at every page text size since the third review) ───
// Its parts, measured on the pair at 80, 100 and 200 % (2026-11-23): fixed — the frame (p-3 twice
// + the border, 26), its button (40; 64 where the column is narrow enough that it wraps: its text
// does not follow the page size), the gap (8), the list's pt-1 (4), gap-1.5 (6), gap-3 (12); text —
// the first list line held at two lines (line-clamp-2, 2 × 20 px × the size), the last one at one
// (truncate: it ends in an ellipsis only at the largest sizes in the narrowest column), About ·
// Privacy (text-xs, 16 × the size). The platforms line, when there is a mark to draw: 6 + its text
// on one line (truncate, 20 × the size) + mt-1 4 + the marks 16. Counted with the button wrapped
// and the first line on two; what a shape does not use sits under About · Privacy, which follows the list.
/** @test-only the sign-in card's parts (above). */
export const SIGN_IN_PARTS = { base: { f: 26 + 64 + 8 + 4 + 6 + 12, t: 40 + 20 + 16 }, marks: { f: 6 + 4 + 16, t: 20 } } as const;

/** The sign-in card's rows at every page text size (it takes no height from the person). */
export function signInRows(marks: boolean): number {
  return rowsHolding((s) => at(SIGN_IN_PARTS.base, s) + (marks ? at(SIGN_IN_PARTS.marks, s) : 0), ME_SLACK);
}
