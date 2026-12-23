"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

// Look-ahead for picker tiles past the eager first screens: one scroller-height above,
// two below (a picker opens at the top and is scrolled DOWN) — an image starts
// loading two screens before it can be seen.
const LOOKAHEAD = "100% 0px 200% 0px";

/**
 * A ref callback for picker tiles: when a tile comes within LOOKAHEAD of the scroller's viewport its
 * <img> gets its src (from data-src) and stays loaded while the picker is open. Observes the BUTTON,
 * not the img — the button always has a laid-out box.
 */
export function useLookahead(rootRef: RefObject<HTMLDivElement | null>): (el: HTMLButtonElement | null) => void {
  const ioRef = useRef<IntersectionObserver | null>(null);
  const pending = useRef(new Set<HTMLButtonElement>());
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const img = (e.target as HTMLElement).querySelector("img");
        if (img && !img.getAttribute("src") && img.dataset.src) img.src = img.dataset.src;
        io.unobserve(e.target);
      }
    }, { root: rootRef.current, rootMargin: LOOKAHEAD });
    ioRef.current = io;
    for (const el of pending.current) io.observe(el);
    pending.current.clear();
    return () => { io.disconnect(); ioRef.current = null; };
  }, [rootRef]);
  return useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    if (ioRef.current) ioRef.current.observe(el); else pending.current.add(el);
  }, []);
}
