// web/app/components/chrome/Chips.tsx
"use client";

// Chips — the "filters" tier: narrow a list without leaving it. Scrolls under a
// fade, never wraps. `onItemMouseDown` exists for ONE reason: the emote picker
// keeps its search box focused across a category change (keepFocus), and
// that is a mousedown concern the skin cannot know about.

import { useEffect, useRef, type MouseEvent, type RefObject } from "react";
import { useTabList, type TabItem } from "@/app/lib/chrome/useTabList";

export type ChipsProps<K extends string> = {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  label: string;
  onItemMouseDown?: (e: MouseEvent<HTMLButtonElement>) => void;
};

// A mouse wheel is vertical and the row scrolls sideways with its scrollbar hidden, so without this
// a mouse could never reach the chips past the edge (the emote picker's "Mine", ticket 2026-12-09).
// A notch moves the row; at either end, and for a sideways swipe, shift or ctrl, the browser keeps it.
function useWheelSideways(ref: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const max = el.scrollWidth - el.clientWidth;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientWidth : e.deltaY;
      const next = Math.max(0, Math.min(max, el.scrollLeft + dy));
      if (max <= 0 || next === el.scrollLeft) return;
      e.preventDefault();
      el.scrollLeft = next;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [ref]);
}

export function Chips<K extends string>({ items, value, onChange, label, onItemMouseDown }: ChipsProps<K>) {
  const { listProps, tabProps } = useTabList({ items, value, onChange, label });
  const rowRef = useRef<HTMLDivElement>(null);
  useWheelSideways(rowRef);
  return (
    <div {...listProps} ref={rowRef} className="chrome-chips">
      {items.map((t, i) => (
        <button key={t.key} {...tabProps(i)} onMouseDown={onItemMouseDown} className="chrome-tab">
          <span className="chrome-tab-label" data-l={t.label}><span>{t.label}</span></span>
        </button>
      ))}
    </div>
  );
}
