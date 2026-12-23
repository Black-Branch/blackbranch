"use client";

import { useState, useRef, useEffect, type RefObject } from "react";
import { lsGet, lsSet, lsRemove } from "@/app/lib/safeLocalStorage";
import { useClientValue } from "@/app/lib/useClientState";
import { snapZoneFor, type SnapZone } from "@/app/lib/panelSnap";
import { useDivider } from "@/app/lib/useDivider";

// Encapsulates the stream/chat panel resize + magnetic-snap state machine, so
// StreamView does not carry it inline.
//
// The drag runs a continuum from a folded chat (chatFolded) to full-screen
// community (video collapsed). Crossing a magnetic zone (see panelSnap.ts)
// arms a snap that commits on pointer release; between zones the drag is
// free. Theatre mode is reached by NO route through this drag — only its
// button / Alt+R arm it.
//
// The chat column's width is `var(--chat-width)` (CHAT_WIDTH_VAR), set on <html> so the prepaint
// script in layout.tsx can restore it before first paint. A drag does NOT write it per move: a
// custom property on <html> is inherited by every element, so each write restyled the whole page
// (task 100, measured on the pair: 3,400 of ~5,000 elements per pointer move, 1.3 s of style work
// in a 1 s drag, 51 frames over 50 ms at 4x CPU). Mid-drag the column's own `width` follows the
// pointer (one element restyled); release writes the variable once and hands the column back to it.

export type PanelMode = "normal" | "theatre" | "full" | "chatFolded";
/** The chat column's width in normal and full mode (StreamView's style). */
export const CHAT_WIDTH_VAR = "var(--chat-width, 320px)";

const CHAT_MIN = 200;
const CHAT_DEFAULT = 320;
// Must match --anim-slow in globals.css
const ANIM_SLOW_MS = 300;
const EDGE_GAP = 60;       // chat never visually exceeds viewport minus this

export type ResizeHandlers = {
  /** Ends a drag whose divider leaves the page (a mode switch by keyboard mid-drag). */
  ref: (node: HTMLElement | null) => void | (() => void);
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: () => void;
  /** A touch or pen drag the browser cancels, and a lost capture: they end the drag like a pointerup
   *  but snap nothing (task 100 review: without them the column kept the dragged pixel width, which
   *  then beat var(--chat-width) — Full did not fill and a window resize in Full did not follow). */
  onPointerCancel: (e: React.PointerEvent) => void;
  onLostPointerCapture: (e: React.PointerEvent) => void;
};

export function usePanelResize({
  rootRef,
  panelRef,
  narrow,
  defaultMode = "normal",
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  /** The chat column: a drag sets its own width per move (see above). */
  panelRef: RefObject<HTMLDivElement | null>;
  narrow: boolean;
  /** The mode when nothing is stored — the server render and a fresh device.
   *  StreamView passes the visit's shape (chatFolded when offline) so the
   *  first paint is already right; nothing here persists it. */
  defaultMode?: PanelMode;
}) {
  // The chat's width: where a drag starts, and what it reached — never drives React renders
  const chatWidthRef = useRef(CHAT_DEFAULT);
  // Persisted mode restores hydration-safely (null during SSR → "normal");
  // after the first applyMode() the local override drives the value and the
  // localStorage writes below keep the persisted copy in sync.
  const [panelModeOverride, setPanelMode] = useState<PanelMode | null>(null);
  const savedMode = useClientValue(() => lsGet("panelMode"), null);
  const panelMode: PanelMode =
    panelModeOverride ??
    (savedMode === "theatre" || savedMode === "full" || savedMode === "chatFolded" ? savedMode : defaultMode);
  const [snapZone, setSnapZone] = useState<SnapZone | null>(null);
  const [snapping, setSnapping] = useState(false);

  // True while the column carries a drag's own pixel width.
  const heldRef = useRef(false);
  /** The column reads var(--chat-width) again (a drag sets its own width only while it lasts).
   *  Only a width a drag left is undone: a folded column's 0 is the page's own, and writing over it
   *  here made the chat appear at full width before its slide began (k, 2026-11-21). */
  const handBack = () => {
    if (!heldRef.current) return;
    heldRef.current = false;
    if (panelRef.current) panelRef.current.style.width = CHAT_WIDTH_VAR;
  };

  function applyMode(mode: PanelMode) {
    setSnapZone(null);
    handBack();
    let widthToWrite: number | null = null;
    if (mode === "normal") {
      lsRemove("panelMode");
      const saved = parseInt(lsGet("chatWidth") ?? "", 10);
      const w = isNaN(saved)
        ? CHAT_DEFAULT
        : Math.min(window.innerWidth - EDGE_GAP, Math.max(CHAT_MIN, saved));
      chatWidthRef.current = w;
      widthToWrite = w;
    } else {
      lsSet("panelMode", mode);
    }
    // Snapping must render BEFORE anything that changes the column's width: the transition class
    // must already be on the DOM, a frame earlier, or the width arrives with nothing to animate.
    // That covers the mode AND the variable (written at the call, leaving Full jumped: k 2026-11-21).
    setSnapping(true);
    requestAnimationFrame(() => {
      if (widthToWrite !== null) document.documentElement.style.setProperty("--chat-width", widthToWrite + "px");
      setPanelMode(mode);
      setTimeout(() => setSnapping(false), ANIM_SLOW_MS + 50);
    });
  }

  // Sync chatWidthRef from localStorage on mount (CSS var already set by blocking script)
  useEffect(() => {
    const saved = parseInt(lsGet("chatWidth") ?? "", 10);
    const maxW = window.innerWidth - EDGE_GAP;
    chatWidthRef.current = isNaN(saved) ? CHAT_DEFAULT : Math.min(maxW, Math.max(CHAT_MIN, saved));
  }, []);

  // Full mode stays width-driven (flex classes never change) so the snap
  // animates --chat-width numerically — switching to flex-1 made flex-basis
  // jump auto→0% and the panel collapsed before the transition played.
  // Covers the mount-restored case and tracks window resizes while full.
  useEffect(() => {
    if (narrow || panelMode !== "full") return;
    const apply = () => {
      const root = rootRef.current;
      if (!root) return;
      const cs = getComputedStyle(root);
      const w = root.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      chatWidthRef.current = w;
      document.documentElement.style.setProperty("--chat-width", w + "px");
      if (panelRef.current) panelRef.current.style.width = CHAT_WIDTH_VAR;
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, [panelMode, narrow, rootRef, panelRef]);

  // The divider (rendered only in normal mode). How a drag ends is useDivider's: only a pointerup
  // commits a snap; a cancel, lost capture or unmount keeps the width reached; Escape puts it back.
  const resizeHandlers: ResizeHandlers = useDivider<SnapZone>({
    axis: "x",
    grow: -1, // the chat sits on the right: dragging left grows it
    start: () => chatWidthRef.current,
    min: () => CHAT_MIN,
    max: () => window.innerWidth - EDGE_GAP,
    apply: (px) => {
      chatWidthRef.current = px;
      if (panelRef.current) { panelRef.current.style.width = px + "px"; heldRef.current = true; }
      else document.documentElement.style.setProperty("--chat-width", px + "px");
    },
    zoneFor: (raw) => snapZoneFor(raw, window.innerWidth),
    onZone: setSnapZone,
    end: (px, how, zone) => {
      // The width ended on, written once where the column (and a snap's transition) reads it.
      document.documentElement.style.setProperty("--chat-width", px + "px");
      handBack();
      if (zone) applyMode(zone);
      else if (how !== "reverted") lsSet("chatWidth", String(px));
    },
  }).handleProps;

  return { panelMode, snapZone, snapping, applyMode, resizeHandlers };
}
