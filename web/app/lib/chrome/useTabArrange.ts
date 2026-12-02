"use client";

// The press side of arranging tabs (Sections `arrange`): which gesture opens a
// tab's menu and which one drags it, for mouse, touch and keyboard.
//
// - Mouse: press and move 5 px → drag. Right-click → the tab's menu.
// - Touch: hold still LONG_PRESS_MS → the tab lifts; move → drag; release
//   without moving → the menu. Moving before the hold is a scroll and cancels.
//   Once lifted, a non-passive touchmove keeps the strip (and the page) from
//   scrolling under the finger. `touchcancel` / `pointercancel` — the OS or
//   the browser claiming the gesture — abort everything, including the armed
//   timer: a stolen gesture sends nothing after it (useLongPress's D-1 lesson).
// - Keyboard: Shift+F10 or the Menu key on a focused tab → the menu (WAI-ARIA
//   APG Tabs: "Shift + F10: If the tab has an associated popup menu, opens the
//   menu"); the menu's Move left / Move right are the keyboard's re-order.
//
// A press that became a drag or a menu swallows the release's click AND its
// compatibility mousedown (window capture, one-shot each), so the release
// neither selects the tab nor reads as a tap outside the menu it just opened
// (useOutsideClick closes on mousedown).

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { registerDropZone, startTabDrag, type TabDragSession } from "./tabDrag.ts";

export const LONG_PRESS_MS = 450;
const MOUSE_SLOP_PX = 5;
const TOUCH_SLOP_PX = 10;

export type TabMenuAt<K extends string> = { key: K; x: number; y: number };

export type ArrangeZone = {
  name: string;
  accepts: (key: string, from: string) => boolean;
  drop: (key: string, from: string, index: number) => void;
};

export function useTabArrange<K extends string>({ zone, wrapRef, listRef, markerRef, keySig }: {
  zone: ArrangeZone | null;
  wrapRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
  markerRef: RefObject<HTMLElement | null>;
  /** Re-register when the row's keys change (the zone reads them at drop time either way). */
  keySig: string;
}) {
  const [menu, setMenu] = useState<TabMenuAt<K> | null>(null);
  // The zone's callbacks change every render; the registration reads the latest through a ref.
  const zoneRef = useRef(zone);
  useEffect(() => { zoneRef.current = zone; });
  const name = zone?.name ?? null;
  useEffect(() => {
    const wrap = wrapRef.current;
    const list = listRef.current;
    const marker = markerRef.current;
    if (!name || !wrap || !list || !marker) return;
    return registerDropZone(name, {
      wrap, list, marker,
      accepts: (k, from) => zoneRef.current?.accepts(k, from) ?? false,
      drop: (k, from, i) => zoneRef.current?.drop(k, from, i),
    });
  }, [name, wrapRef, listRef, markerRef, keySig]);

  const teardown = useRef<(() => void) | null>(null);
  useEffect(() => () => teardown.current?.(), []);

  const onPointerDown = (e: PointerEvent<HTMLElement>, key: K, label: string) => {
    if (!name || e.button !== 0) return;
    teardown.current?.();
    const el = e.currentTarget;
    const touch = e.pointerType !== "mouse";
    const sx = e.clientX;
    const sy = e.clientY;
    const id = e.pointerId;
    let lifted = false;
    let drag: TabDragSession | null = null;
    const timer = touch ? setTimeout(() => { lifted = true; el.dataset.lifted = ""; }, LONG_PRESS_MS) : null;

    const done = () => {
      if (timer) clearTimeout(timer);
      if (!drag) delete el.dataset.lifted;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchcancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      teardown.current = null;
    };
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (drag) { drag.move(ev.clientX, ev.clientY); return; }
      const dist = Math.hypot(ev.clientX - sx, ev.clientY - sy);
      if (touch && !lifted) {
        if (dist > TOUCH_SLOP_PX) done(); // a scroll, not a hold
        return;
      }
      if (dist > (touch ? TOUCH_SLOP_PX : MOUSE_SLOP_PX)) {
        drag = startTabDrag(key, name, label, el, ev.clientX, ev.clientY);
      }
    };
    const onUp = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (drag) {
        drag.end(ev.clientX, ev.clientY);
        drag = null;
        swallowRelease();
      } else if (lifted) {
        swallowRelease();
        const r = el.getBoundingClientRect();
        setMenu({ key, x: r.left, y: r.bottom });
      }
      done();
    };
    const onCancel = () => { drag?.cancel(); drag = null; done(); };
    // Lifted: the finger now moves a tab, not the strip or the page.
    const onTouchMove = (ev: TouchEvent) => { if (lifted && ev.cancelable) ev.preventDefault(); };
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape" || !drag) return;
      ev.preventDefault();
      ev.stopPropagation();
      onCancel();
      swallowRelease();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchcancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    teardown.current = () => { drag?.cancel(); drag = null; done(); };
  };

  // Right-click opens the menu. A touch hold also fires `contextmenu` on
  // Android; the hold above already owns that, so it is only suppressed.
  const onContextMenu = (e: MouseEvent, key: K) => {
    if (!name) return;
    e.preventDefault();
    if (teardown.current) return;
    setMenu({ key, x: e.clientX, y: e.clientY });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, key: K) => {
    if (!name) return;
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ key, x: r.left, y: r.bottom });
    }
  };

  return { menu, closeMenu: () => setMenu(null), onPointerDown, onContextMenu, onKeyDown };
}

/** How long a release's own mousedown / click may take to arrive (they follow it at once). */
const RELEASE_SWALLOW_MS = 400;

/** Swallow the NEXT mousedown and the NEXT click, once each, if they come within RELEASE_SWALLOW_MS. */
function swallowRelease(): void {
  for (const type of ["mousedown", "click"] as const) {
    const eat = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); off(); };
    const off = () => { window.removeEventListener(type, eat, true); clearTimeout(t); };
    const t = setTimeout(off, RELEASE_SWALLOW_MS);
    window.addEventListener(type, eat, true);
  }
}
