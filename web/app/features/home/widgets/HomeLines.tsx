"use client";
// A Home list card's lines (globals.css .home-lines: whole lines only; a line that does not fit
// wraps into a clipped-off column). Such a line stays in the page but must not take keyboard focus
// (task 102, after the review): the lines the list's box does not fully show are marked inert, by
// an IntersectionObserver rooted at the list — the browser's answer, no layout read of ours.

import { Children, useEffect, useRef, type ReactNode } from "react";

export function HomeLines({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  // The rows as they are now: a refresh with the same number of different rows is new rows to
  // watch (second review), so the key is the rows' own keys, not their count.
  const rowsKey = Children.toArray(children).map((c) => (typeof c === "object" && c !== null && "key" in c ? String(c.key) : "")).join("|");
  useEffect(() => {
    const list = ref.current;
    if (!list || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) e.target.toggleAttribute("inert", e.intersectionRatio < 0.99);
    }, { root: list, threshold: [0, 0.99] });
    for (const li of Array.from(list.children)) io.observe(li);
    return () => io.disconnect();
  }, [rowsKey]);
  return <ul ref={ref} className={`home-lines ${className}`}>{children}</ul>;
}
