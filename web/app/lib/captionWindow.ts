// The caption window's place and size over the picture (features/player/Captions.tsx draws it).
// Pure: node --test loads it.
//
// Kept on the device as fractions of the picture, so it sits in the same place at any player size:
// x = the column's left edge / the picture's width, y = its bottom edge / the picture's height,
// w = its width / the picture's width, size = the text's height / the picture's width. Placed
// (placeCaptionWindow) it is clamped inside the picture every time, the way the site's windows are
// clamped on restore; the stored fractions are not rewritten, so a picture that grows back gets the
// window back. A gesture (dragCaptionWindow) works in pixels from the placed box and gives fractions.

/** The stream overlay's look: the column half the picture wide, the text 2.4 % of its width. */
const DEFAULT_W = 0.5;
const DEFAULT_SIZE = 0.024;
/** The line height of a row (the stream overlay's). */
export const CAPTION_LINE = 1.28;
/** The text's sensible limits in px, whatever the picture. */
const MIN_FONT = 12;
const MAX_FONT = 64;
/** The column's narrowest, in px: a few words. */
const MIN_W = 120;
/** The default window stands above the player's bar: 6 % of the picture or 52 px, the larger. */
const BAR_PX = 52;
const BAR_FRAC = 0.06;

export type CaptionGeom = { x: number; y: number; w: number; size: number };
/** The window placed in a picture, in px: left, bottom (from the picture's top), width, text size. */
export type CaptionBox = { left: number; bottom: number; width: number; font: number };
export type Picture = { width: number; height: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const frac = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

/** A stored geometry read back, or null (absent or not four fractions). */
export function parseCaptionGeom(s: string | null): CaptionGeom | null {
  let raw: unknown;
  try { raw = JSON.parse(s ?? ""); } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  return frac(g.x) && frac(g.y) && frac(g.w) && frac(g.size) && (g.w as number) > 0 && (g.size as number) > 0
    ? { x: g.x as number, y: g.y as number, w: g.w as number, size: g.size as number }
    : null;
}

/** The window's height in px for its rows at a text size. */
export const windowHeight = (rows: number, font: number) => rows * CAPTION_LINE * font;

/** The default window's floor on this device: the text never smaller than `font` (px, the site's
 *  smallest chat text), the column then as wide as `column(font)` says a row needs. */
export type CaptionFloor = { font: number; column: (font: number) => number };

/**
 * The window in a picture: the stored geometry (or, with none, the default: bottom centre above the
 * bar) clamped inside the picture: the text within its limits and short enough for the rows to fit,
 * the column within the width, the rows within the height. The default window's text is never
 * below `floor.font` where the rows fit; where the floor raises it, the column widens (centred) so a
 * row still holds as much, inside the picture. A stored geometry is the person's own size: no floor.
 */
export function placeCaptionWindow(g: CaptionGeom | null, pic: Picture, rows: number, floor?: CaptionFloor): CaptionBox {
  const W = Math.max(1, pic.width);
  const H = Math.max(1, pic.height);
  let geom = g ?? { x: (1 - DEFAULT_W) / 2, y: 1 - Math.max(BAR_FRAC, BAR_PX / H), w: DEFAULT_W, size: DEFAULT_SIZE };
  if (!g && floor && geom.size * W < floor.font) {
    const w = Math.min(1, Math.max(geom.w, floor.column(floor.font) / W));
    geom = { ...geom, size: floor.font / W, w, x: (1 - w) / 2 };
  }
  const font = Math.min(clamp(geom.size * W, MIN_FONT, MAX_FONT), H / (rows * CAPTION_LINE));
  const width = clamp(geom.w * W, Math.min(MIN_W, W), W);
  const height = windowHeight(rows, font);
  return {
    left: clamp(geom.x * W, 0, W - width),
    bottom: clamp(geom.y * H, Math.min(height, H), H),
    width,
    font,
  };
}

/** A placed box back to fractions of its picture. */
export function geomOf(box: CaptionBox, pic: Picture): CaptionGeom {
  const W = Math.max(1, pic.width);
  const H = Math.max(1, pic.height);
  return { x: box.left / W, y: box.bottom / H, w: box.width / W, size: box.font / W };
}

/** The CC menu's Size steps: percent of the default window's text on this device (its floor too). */
const CAPTION_SIZE_STEPS = [50, 75, 100, 125, 150, 200] as const;

/**
 * The CC menu's Size row for the window as placed: the step nearest the text shown (a corner drag
 * lands between steps), and the geometry one step smaller and one step larger, each null where that
 * step's text would pass the window's limits (12 to 64 px, the rows fitting the picture). A step
 * keeps the placed box's place and column and writes only the text size, as the corner does.
 */
export function stepCaptionSize(g: CaptionGeom | null, pic: Picture, rows: number, floor?: CaptionFloor): { percent: number; less: CaptionGeom | null; more: CaptionGeom | null } {
  const W = Math.max(1, pic.width);
  const H = Math.max(1, pic.height);
  const box = placeCaptionWindow(g, pic, rows, floor);
  const base = floor ? Math.max(DEFAULT_SIZE * W, floor.font) : DEFAULT_SIZE * W;
  const shown = (box.font / base) * 100;
  const i = CAPTION_SIZE_STEPS.reduce((best, s, k) => (Math.abs(s - shown) < Math.abs(CAPTION_SIZE_STEPS[best]! - shown) ? k : best), 0);
  const top = Math.min(MAX_FONT, H / (rows * CAPTION_LINE));
  const at = (k: number): CaptionGeom | null => {
    const s = CAPTION_SIZE_STEPS[k];
    if (s === undefined) return null;
    const font = (base * s) / 100;
    // A hair over a limit is the limit itself (the floor's own px, a rounding): still a step.
    return font < MIN_FONT - 0.01 || font > top + 0.01 ? null : { ...geomOf(box, pic), size: font / W };
  };
  return { percent: CAPTION_SIZE_STEPS[i]!, less: at(i - 1), more: at(i + 1) };
}

/** What a gesture takes: the whole window, a side edge (the width), the top edge (the rows), the corner (the text size). */
export type CaptionGrip = "move" | "left" | "right" | "top" | "corner";

/**
 * A gesture's result: the window `start` (placed, px) after the pointer moved dx, dy (px), as the
 * geometry to keep and the rows. Moving keeps the size; a side edge moves only that side; the top
 * edge sets the rows (the bottom stays); the corner scales the text with the window's height.
 * Clamped as placed, so what is kept is what shows.
 */
export function dragCaptionWindow(start: CaptionBox, rows: number, grip: CaptionGrip, dx: number, dy: number, pic: Picture, rowRange: { min: number; max: number }): { geom: CaptionGeom; rows: number } {
  let box = { ...start };
  let r = rows;
  if (grip === "move") box = { ...box, left: box.left + dx, bottom: box.bottom + dy };
  else if (grip === "right") box.width = Math.max(MIN_W, start.width + dx);
  else if (grip === "left") {
    const width = Math.max(MIN_W, start.width - dx);
    box = { ...box, width, left: start.left + start.width - width };
  } else if (grip === "top") {
    r = clamp(Math.round((windowHeight(rows, start.font) - dy) / (CAPTION_LINE * start.font)), rowRange.min, rowRange.max);
  } else {
    const h = windowHeight(rows, start.font);
    box.font = start.font * Math.max(0.1, (h - dy) / h);
  }
  const placed = placeCaptionWindow(geomOf(box, pic), pic, r);
  return { geom: geomOf(placed, pic), rows: r };
}
