import { useEffect, useRef, type RefObject } from "react";
import { lsGet, lsRemove, lsSet } from "./safeLocalStorage";
import { useDivider } from "./useDivider";

// The video's bottom edge (desktop): dragging it sets the VIDEO's height, a preference the attached
// fit takes as one more cap (--video-pref-h on the column, globals.css). The area under the video
// takes whatever is left. The drag starts from where the edge is on screen, so every pixel of
// pointer travel moves it; dragging it back down to the full fit, or any change of the column's
// width (the side panel's edge, the window's width, a mode that widens or narrows the column),
// drops the preference and the video fits the width again. Otherwise it lasts, through a reload.
// Written as a CSS variable once per pointer move: no React render while dragging.

/** The stored preference: the video's height in px. Absent = none. */
const VIDEO_HEIGHT_KEY = "video_h";
/** The earlier meaning of this edge: a height kept for the area under the video, which capped the
 *  video until the next drag. Dropped on load, so nobody keeps that old ceiling. */
const RETIRED_KEY = "feed_manual_h";
/** A press that moves less than this is a click (on a tab under the handle, say): nothing stored.
 *  @test-only exported for videoHeight.render.test.ts, which presses just under it. */
export const NEAR_CLICK_PX = 6;

export function useVideoHeight(videoColRef: RefObject<HTMLDivElement | null>) {
  const prefRef = useRef<number | null>(null);
  // At the press: the preference before it (put back by Escape or a near-click) and the height the
  // video takes with none (a drag that reaches it drops the preference).
  const pressRef = useRef<{ before: number | null; at: number; fit: number }>({ before: null, at: 0, fit: 0 });
  const apply = (h: number | null) => {
    prefRef.current = h;
    const col = videoColRef.current;
    if (!col) return;
    if (h === null) col.style.removeProperty("--video-pref-h");
    else col.style.setProperty("--video-pref-h", `${h}px`);
  };
  const applyRef = useRef(apply);
  useEffect(() => { applyRef.current = apply; });

  useEffect(() => {
    lsRemove(RETIRED_KEY);
    const saved = parseInt(lsGet(VIDEO_HEIGHT_KEY) ?? "", 10);
    if (saved >= 0) applyRef.current(saved);
    const col = videoColRef.current;
    if (!col) return;
    // The first report is the width the page opened at; any later different width clears.
    let width: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[entries.length - 1]?.contentRect.width ?? col.clientWidth);
      if (width !== null && w !== width && prefRef.current !== null) {
        applyRef.current(null);
        lsRemove(VIDEO_HEIGHT_KEY);
      }
      width = w;
    });
    ro.observe(col);
    return () => ro.disconnect();
  }, [videoColRef]);

  const videoHeightHandlers = useDivider({
    axis: "y",
    grow: 1, // dragging down grows the video
    start: () => {
      const col = videoColRef.current;
      // The edge is the bottom of the area between the bars; with nothing in the way it can grow
      // by the room under the panel (and the room the panel holds at its bottom when the area
      // below has none for its row, globals.css), up to the area's width at 16:9.
      const area = col?.querySelector<HTMLElement>(".player-area") ?? null;
      const panel = area?.closest<HTMLElement>(".bb-panel") ?? null;
      const at = area?.offsetHeight ?? 0;
      const held = panel ? parseFloat(panel.ownerDocument.defaultView?.getComputedStyle(panel).paddingBottom ?? "") || 0 : 0;
      const room = col && panel ? Math.max(0, col.clientHeight - panel.offsetHeight + held) : 0;
      const areaW = area?.clientWidth ?? 0;
      pressRef.current = { before: prefRef.current, at, fit: Math.min(at + room, Math.round((areaW * 9) / 16)) };
      return at;
    },
    min: () => 0,
    max: () => pressRef.current.fit,
    apply,
    end: (px, how) => {
      const { before, at, fit } = pressRef.current;
      if (how === "reverted" || Math.abs(px - at) < NEAR_CLICK_PX) { apply(before); return; }
      if (px >= fit) { apply(null); lsRemove(VIDEO_HEIGHT_KEY); return; }
      lsSet(VIDEO_HEIGHT_KEY, String(Math.round(px)));
    },
  }).handleProps;

  return { videoHeightHandlers };
}
