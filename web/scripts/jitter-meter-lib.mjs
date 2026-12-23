// The judging half of the jitter meter (measure-jitter.mjs drives the browser).
// Pure functions over what the browser recorded, so a test can run them on
// made-up frames.
//
// A frame is an array of boxes, one per element listed when the run started,
// in the same order: [x, y, width, height], or null for an element that has
// left the page. An element "moved" when any frame differs from the first
// frame by more than EPS on any of the four numbers.

export const EPS = 0.05;

/** Properties whose animation changes layout: each frame re-lays out the page. */
const LAYOUT_PROPS = new Set([
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "inline-size", "block-size", "min-inline-size", "min-block-size", "max-inline-size", "max-block-size",
  "top", "right", "bottom", "left", "inset", "inset-block", "inset-inline",
  "flex", "flex-basis", "flex-grow", "flex-shrink",
  "grid-template-rows", "grid-template-columns", "grid-template", "gap", "row-gap", "column-gap",
  "font-size", "line-height", "letter-spacing", "border-width",
]);
const LAYOUT_PREFIXES = ["padding", "margin", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width"];

/**
 * What an animated property is: "layout" (re-lays out the page every frame),
 * "variable" (a custom property: it re-lays out only if a size reads it), or
 * null (paint or compositor only: transform, scale, opacity, colours, filter).
 * @param {string} prop
 * @returns {"layout" | "variable" | null}
 */
export function propKind(prop) {
  if (prop.startsWith("--")) return "variable";
  if (LAYOUT_PROPS.has(prop)) return "layout";
  return LAYOUT_PREFIXES.some((p) => prop === p || prop.startsWith(`${p}-`)) ? "layout" : null;
}

/**
 * The elements whose box changed during a run.
 * @param {Array<Array<number[] | null>>} frames
 * @param {Set<number>} skip indexes not to report (the acted-on element and what it holds)
 * @returns {Map<number, { frames: number, maxDelta: number }>}
 */
export function movedElements(frames, skip) {
  const moved = new Map();
  if (frames.length < 2) return moved;
  const first = frames[0];
  for (let i = 0; i < first.length; i++) {
    if (skip.has(i) || !first[i]) continue;
    let count = 0;
    let maxDelta = 0;
    for (let f = 1; f < frames.length; f++) {
      const box = frames[f][i];
      if (!box) continue;
      const d = Math.max(...box.map((v, k) => Math.abs(v - first[i][k])));
      if (d > EPS) count++;
      if (d > maxDelta) maxDelta = d;
    }
    if (count > 0) moved.set(i, { frames: count, maxDelta: Math.round(maxDelta * 100) / 100 });
  }
  return moved;
}

/**
 * The moved elements worth naming: those whose parent did not move. A grown
 * row moves every child in it; the row is the one to report.
 * @param {Map<number, unknown>} moved
 * @param {number[]} parents parent index per element, -1 for none listed
 * @returns {number[]}
 */
export function movedRoots(moved, parents) {
  return [...moved.keys()].filter((i) => !moved.has(parents[i]));
}

/**
 * The press depth a run reached: the smallest width ratio of the pressed
 * element against its rest width, over the frames.
 * @param {number[]} widths the pressed element's width per frame, rest first
 * @returns {number}
 */
export function pressDepth(widths) {
  if (widths.length === 0 || !(widths[0] > 0)) return 1;
  return Math.round((Math.min(...widths) / widths[0]) * 1000) / 1000;
}
