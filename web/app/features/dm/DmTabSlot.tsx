"use client";

// Where the DM tabs hang: the top of the live chat column, above the message area and so outside
// the window layer (a DM window never covers its own tab). The chat column places the slot; DmHost
// portals the strip into it. The slot itself has NO height: the strip floats over the first chat
// lines (k, 2026-11-08: "no bar behind the tabs, let them float over the chat"), so the chat never
// moves down when a tab appears, and the slot's background is the chat's own.

import { useCallback, useSyncExternalStore } from "react";

let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function DmTabSlot() {
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (el) slot = el;
    else if (slot && !slot.isConnected) slot = null;
    for (const l of listeners) l();
  }, []);
  return <div ref={ref} data-dm-tab-slot="" className="relative z-20 h-0 shrink-0 overflow-visible" />;
}

/** The slot's element, or null while the chat column has none mounted. */
export function useDmTabSlot(): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => slot, () => null);
}
