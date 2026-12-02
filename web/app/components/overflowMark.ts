"use client";
import { useCallback, useRef } from "react";

/** Marks an element `data-over` while its content is wider than it (Home's own card: the name and
 *  the pill row fade out at their end ONLY then — a name or a row that fits is drawn whole). */
export function useOverflowMark(): (el: HTMLElement | null) => void {
  const stop = useRef<(() => void) | null>(null);
  return useCallback((el: HTMLElement | null) => {
    stop.current?.();
    stop.current = null;
    if (!el || typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return;
    const check = () => { el.toggleAttribute("data-over", el.scrollWidth > el.clientWidth + 1); };
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    const mo = new MutationObserver(() => { for (const c of el.children) ro.observe(c); check(); });
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
    check();
    stop.current = () => { ro.disconnect(); mo.disconnect(); };
  }, []);
}
