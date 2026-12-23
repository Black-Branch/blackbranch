"use client";

import { useState, useRef, type RefObject } from "react";
import { lsGet } from "@/app/lib/safeLocalStorage";
import { useDivider } from "@/app/lib/useDivider";

// ─── width-driven capacity model ──────────────────────────────────────────────
//
// The open room (timeline) is the anchor; the directory (left) and the right slot
// (members / thread) are slide-in toggles. The panel's own width — not the
// viewport — sets how many panels may coexist:
//   mode 1 (< 680px):  exactly one view at a time (mobile-Discord style)
//   mode 2 (≥ 680px):  timeline + at most one side panel (they push each other out)
//   mode 3 (≥ 1140px): directory open by default, members as an extra toggle

const MODE2_AT = 680;
const MODE3_AT = 1140;

export { useContainerWidth } from "@/app/lib/useContainerWidth";

/** The panel's shape for its own width — what MatrixView keeps in state (useContainerWidth's
 *  `pick`), so a resize inside one shape renders nothing. */
export function panelModeFor(width: number): 1 | 2 | 3 {
  return width >= MODE3_AT ? 3 : width >= MODE2_AT ? 2 : 1;
}

function readPx(key: string, fallback: number): number {
  const v = parseInt(lsGet(key) ?? "", 10);
  return isNaN(v) ? fallback : v;
}

type PanelSide = "dir" | "mem" | "thread";

type Side = {
  min: number;
  max: number;
  key: string;
  /** dir grows when dragged right; the right-hand panels when dragged left. */
  grow: 1 | -1;
};
type PanelRef = RefObject<HTMLDivElement | null>;

/** One side panel's divider (useDivider): the drag writes both of the panel's widths, no render. */
function useSideDivider(wRef: RefObject<number>, outerRef: PanelRef, innerRef: PanelRef, s: Side, onResizing: (on: boolean) => void) {
  return useDivider({
    axis: "x",
    grow: s.grow,
    start: () => wRef.current,
    min: () => s.min,
    max: () => s.max,
    apply: (px) => {
      wRef.current = px;
      if (outerRef.current) outerRef.current.style.width = px + "px";
      if (innerRef.current) innerRef.current.style.width = px + "px";
    },
    storeKey: s.key,
    onResizing,
  }).handleProps;
}

// Adjustable side-panel widths (persisted) + the drag-to-resize divider. Widths
// live in refs and the drag mutates the DOM directly — re-rendering the timeline
// per pointermove would jank. React re-reads the refs on its next render. The
// component reads `panelResizing` (to disable the slide transition mid-drag), the
// per-side width/outer/inner refs (for the panel `style.width`), and renders
// `panelDivider(side)` between panels.
export function usePanelLayout() {
  const [dirWInit] = useState(() => readPx("mxDirWidth", 240));
  const [memWInit] = useState(() => readPx("mxMemWidth", 208));
  const [threadWInit] = useState(() => readPx("mxThreadWidth", 360));
  const dirWRef = useRef(dirWInit);
  const memWRef = useRef(memWInit);
  const threadWRef = useRef(threadWInit);
  const dirOuterRef = useRef<HTMLDivElement>(null);
  const dirInnerRef = useRef<HTMLDivElement>(null);
  const memOuterRef = useRef<HTMLDivElement>(null);
  const memInnerRef = useRef<HTMLDivElement>(null);
  const threadOuterRef = useRef<HTMLDivElement>(null);
  const threadInnerRef = useRef<HTMLDivElement>(null);
  // Disables the slide transition while dragging so the drag stays 1:1
  const [panelResizing, setPanelResizing] = useState<null | PanelSide>(null);
  const resizing = (side: PanelSide) => (on: boolean) => setPanelResizing(on ? side : null);
  const handles: Record<PanelSide, ReturnType<typeof useSideDivider>> = {
    dir: useSideDivider(dirWRef, dirOuterRef, dirInnerRef, { min: 180, max: 420, key: "mxDirWidth", grow: 1 }, resizing("dir")),
    mem: useSideDivider(memWRef, memOuterRef, memInnerRef, { min: 160, max: 360, key: "mxMemWidth", grow: -1 }, resizing("mem")),
    thread: useSideDivider(threadWRef, threadOuterRef, threadInnerRef, { min: 260, max: 560, key: "mxThreadWidth", grow: -1 }, resizing("thread")),
  };

  const panelDivider = (side: PanelSide) => (
    <div
      className="w-1 shrink-0 cursor-col-resize flex justify-center group/divider touch-none"
      {...handles[side]}
    >
      <div className="w-px h-full bg-raised group-hover/divider:bg-surface-5 transition-colors" />
    </div>
  );

  return {
    panelResizing,
    panelDivider,
    dirWRef, dirOuterRef, dirInnerRef,
    memWRef, memOuterRef, memInnerRef,
    threadWRef, threadOuterRef, threadInnerRef,
  };
}
