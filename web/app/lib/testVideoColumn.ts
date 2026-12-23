// @test-only test infrastructure — the video column's shape for useVideoHeight, not product code.
// The column (the size container), the video panel, the area between the bars, the box, and the
// handle under the panel with the hook's handlers spread on it, as StreamView and BottomDock lay
// them out. jsdom has no layout, so the sizes the hook reads at a press are set by hand
// (videoColumnParts).
import { React } from "./testDom.ts";
import { useVideoHeight } from "./useVideoHeight.ts";

const e = React.createElement;

export function VideoColumn() {
  const col = React.useRef<HTMLDivElement>(null);
  const { videoHeightHandlers } = useVideoHeight(col);
  return e("div", { ref: col, "data-col": "" },
    e("div", { className: "bb-panel" }, e("div", { className: "player-area" }, e("div", { className: "player-box" }))),
    e("div", { "data-handle": "", ...videoHeightHandlers }));
}

/** The column's parts, with the layout a press reads: the area's height and width, the panel's
 *  height (the area plus 100 px of bars) and the column's height. The handle captures nothing. */
export function videoColumnParts(host: Element, size: { areaH: number; areaW?: number; colH?: number }) {
  const col = host.querySelector<HTMLElement>("[data-col]")!;
  const panel = host.querySelector<HTMLElement>(".bb-panel")!;
  const area = host.querySelector<HTMLElement>(".player-area")!;
  const handle = host.querySelector<HTMLElement>("[data-handle]")!;
  const set = (el: HTMLElement, prop: string, v: () => number) => Object.defineProperty(el, prop, { get: v, configurable: true });
  const s = { areaW: 1600, colH: 800, ...size };
  set(area, "offsetHeight", () => s.areaH);
  set(area, "clientWidth", () => s.areaW);
  set(panel, "offsetHeight", () => s.areaH + 100);
  set(col, "clientHeight", () => s.colH);
  handle.setPointerCapture = () => {};
  handle.hasPointerCapture = () => false;
  handle.releasePointerCapture = () => {};
  return { col, area, handle, size: s };
}
