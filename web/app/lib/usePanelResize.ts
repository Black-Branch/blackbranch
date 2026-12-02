"use client";

import { useState, useRef, useEffect, type RefObject } from "react";
import { lsGet, lsSet, lsRemove } from "@/app/lib/safeLocalStorage";
import { useClientValue } from "@/app/lib/useClientState";
import { snapZoneFor, type SnapZone } from "@/app/lib/panelSnap";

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
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: () => void;
  /** A touch or pen drag the browser cancels, and a lost capture: the same release as a pointerup
   *  (task 100 review: without them the column kept the dragged pixel width, which then beat
   *  var(--chat-width) — Full did not fill and a window resize in Full did not follow). */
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
  const isResizing = useRef(false);
  // Tracks current width for clamping during drag — never drives React renders
  const chatWidthRef = useRef(CHAT_DEFAULT);
  // Unclamped drag position — runs past the visual clamps into the snap zones
  const rawWidthRef = useRef(CHAT_DEFAULT);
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
      rawWidthRef.current = w;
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
    rawWidthRef.current = chatWidthRef.current;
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
      rawWidthRef.current = w;
      document.documentElement.style.setProperty("--chat-width", w + "px");
      if (panelRef.current) panelRef.current.style.width = CHAT_WIDTH_VAR;
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, [panelMode, narrow, rootRef, panelRef]);

  // ONE release for every way a drag ends: pointerup, pointercancel, lost capture, and the view
  // unmounting mid-drag (the effect below). Idempotent: a cancel is followed by lostpointercapture.
  // Only a pointerup commits a snap; any other ending keeps the width reached.
  const snapZoneRef = useRef<SnapZone | null>(null);
  const release = (commitSnap: boolean) => {
    if (!isResizing.current) return;
    isResizing.current = false;
    // The width reached, written once where the column (and a snap's transition) reads it.
    document.documentElement.style.setProperty("--chat-width", chatWidthRef.current + "px");
    handBack();
    const zone = snapZoneRef.current;
    snapZoneRef.current = null;
    if (commitSnap && zone) {
      applyMode(zone);
    } else {
      lsSet("chatWidth", String(chatWidthRef.current));
      setSnapZone(null);
    }
    rawWidthRef.current = chatWidthRef.current;
  };
  const releaseRef = useRef(release);
  useEffect(() => { releaseRef.current = release; });
  useEffect(() => () => releaseRef.current(false), []);

  // Drag anchor: the pointer's x and the width at the press. The width comes from the absolute
  // delta, as the Matrix and split dividers do: movementX drifts under fractional DPI and WebKit
  // reports it as 0 for touch.
  const anchorRef = useRef({ x: 0, w: CHAT_DEFAULT });

  // Pointer handlers for the resize divider (rendered only in normal mode).
  const resizeHandlers: ResizeHandlers = {
    onPointerDown: (e) => {
      isResizing.current = true;
      rawWidthRef.current = chatWidthRef.current;
      anchorRef.current = { x: e.clientX, w: chatWidthRef.current };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e) => {
      if (!isResizing.current) return;
      const maxW = window.innerWidth - EDGE_GAP;
      // Dragging left grows the chat (it sits on the right).
      const raw = anchorRef.current.w - (e.clientX - anchorRef.current.x);
      rawWidthRef.current = raw;
      const next = Math.max(CHAT_MIN, Math.min(maxW, raw));
      chatWidthRef.current = next;
      if (panelRef.current) { panelRef.current.style.width = next + "px"; heldRef.current = true; }
      else document.documentElement.style.setProperty("--chat-width", next + "px");
      const zone = snapZoneFor(raw, window.innerWidth);
      snapZoneRef.current = zone;
      setSnapZone(zone);
    },
    onPointerUp: () => release(true),
    onPointerCancel: () => release(false),
    onLostPointerCapture: () => release(false),
  };

  return { panelMode, snapZone, snapping, applyMode, resizeHandlers };
}
