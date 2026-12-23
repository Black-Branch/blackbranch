"use client";

import { useCallback, useEffect, useRef } from "react";
import { lsSet } from "@/app/lib/safeLocalStorage";

// One drag for every divider that sizes a pane along one axis: the page/chat divider
// (usePanelResize), the split pair's (useChatSplitView), Community's three (panelLayout) and the
// video/feed handle (useFeedResize). Before, each hand-wrote it and each ended differently.
//
// - Capture first: the drag starts only once setPointerCapture succeeds. Marked before, a throw left
//   it set with no capture, so no cancel ever came and a hover resized the pane with no button held.
// - One end, run once however the drag ends: pointerup commits (and may snap); pointercancel, a lost
//   capture, the window losing focus and an unmount keep the size reached; Escape puts back the size
//   at the press and stores nothing.
// - The live size comes from the pointer's absolute delta (movementX/Y drift under fractional DPI and
//   WebKit reports them as 0 for touch), clamped by min()/max() read at each move, and goes to
//   `apply`, which writes one element's style. No React state changes per move (task 100: a render
//   per move of the page divider cost 51 frames over 50 ms at 4x CPU).
// - A snap zone is read from the unclamped size; `onZone` hears only a change; only pointerup
//   commits it.

export type DividerEnd = "up" | "cancelled" | "reverted"; // up: pointerup · cancelled: pointercancel, lost capture, blur, unmount · reverted: Escape

export interface DividerOptions<Z extends string = never> {
  axis: "x" | "y";
  /** +1: moving right/down grows the pane. */
  grow: 1 | -1;
  /** The size at the press, from a ref. */
  start: () => number;
  /** Read at every move. */
  min: () => number;
  max: () => number;
  /** The live write: one element's CSS variable or style, no React state. */
  apply: (px: number) => void;
  zoneFor?: (raw: number) => Z | null;
  /** Only when the zone changes; null again when the drag ends in one. */
  onZone?: (zone: Z | null) => void;
  /** localStorage, written once at the end unless reverted. */
  storeKey?: string;
  /** `zone` is non-null only for "up". */
  end?: (px: number, how: DividerEnd, zone: Z | null) => void;
  /** At the press (once captured) and at the end, never per move. */
  onResizing?: (on: boolean) => void;
}

/** Spread on the handle. Its classes stay the call site's own (touch-none and the resize cursor are
 *  already on each). The ending handlers take an optional event: nothing in it decides the ending. */
export type DividerHandleProps = {
  /** Ends a drag whose handle leaves the page. */
  ref: (node: HTMLElement | null) => void | (() => void);
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e?: React.PointerEvent) => void;
  onPointerCancel: (e?: React.PointerEvent) => void;
  onLostPointerCapture: (e?: React.PointerEvent) => void;
};

type Drag<Z> = { el: Element; id: number; from: number; start: number; px: number; zone: Z | null; stop: () => void };

export function useDivider<Z extends string = never>(o: DividerOptions<Z>) {
  const opts = useRef(o);
  useEffect(() => { opts.current = o; });
  const drag = useRef<Drag<Z> | null>(null);

  const finish = (how: DividerEnd) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.stop();
    try { if (d.el.hasPointerCapture?.(d.id)) d.el.releasePointerCapture(d.id); } catch { /* already gone */ }
    const { apply, onZone, storeKey, end, onResizing } = opts.current;
    const px = how === "reverted" ? d.start : d.px;
    if (how === "reverted") apply(px);
    if (d.zone !== null) onZone?.(null);
    if (storeKey && how !== "reverted") lsSet(storeKey, String(Math.round(px)));
    end?.(px, how, how === "up" ? d.zone : null);
    onResizing?.(false);
  };
  const finishRef = useRef(finish);
  useEffect(() => { finishRef.current = finish; });
  useEffect(() => () => finishRef.current("cancelled"), []);

  // A handle that leaves the page mid-drag (StreamView renders the page divider only in normal mode;
  // a closed Community panel takes its divider) ends the drag then, as cancelled: its lost capture
  // never reaches a removed node, and a drag left recorded ignored the next press and wrote its old
  // width on a later blur. Stable, so React calls it only when the node comes and goes.
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    return () => { if (drag.current?.el === node) finishRef.current("cancelled"); };
  }, []);

  const at = (e: React.PointerEvent) => (opts.current.axis === "x" ? e.clientX : e.clientY);
  /** An event from another pointer than the one that started the drag (a second finger). */
  const other = (e?: React.PointerEvent) => e?.pointerId !== undefined && e.pointerId !== drag.current?.id;

  const handleProps: DividerHandleProps = {
    ref,
    onPointerDown: (e: React.PointerEvent) => {
      if (drag.current) return;
      const el = e.currentTarget;
      try { el.setPointerCapture(e.pointerId); } catch { return; }
      const start = opts.current.start();
      const onKey = (k: KeyboardEvent) => { if (k.key === "Escape") finishRef.current("reverted"); };
      const onBlur = () => finishRef.current("cancelled");
      window.addEventListener("keydown", onKey);
      window.addEventListener("blur", onBlur);
      const stop = () => { window.removeEventListener("keydown", onKey); window.removeEventListener("blur", onBlur); };
      drag.current = { el, id: e.pointerId, from: at(e), start, px: start, zone: null, stop };
      opts.current.onResizing?.(true);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d || other(e)) return;
      const { grow, min, max, apply, zoneFor, onZone } = opts.current;
      const raw = d.start + grow * (at(e) - d.from);
      const px = Math.max(min(), Math.min(max(), raw));
      d.px = px;
      apply(px);
      if (!zoneFor) return;
      const zone = zoneFor(raw);
      if (zone !== d.zone) { d.zone = zone; onZone?.(zone); }
    },
    onPointerUp: (e) => { if (!other(e)) finish("up"); },
    onPointerCancel: (e) => { if (!other(e)) finish("cancelled"); },
    onLostPointerCapture: (e) => { if (!other(e)) finish("cancelled"); },
  };
  return { handleProps };
}
