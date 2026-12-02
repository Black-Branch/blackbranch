"use client";
// The no-drag way to shape a Home card (WCAG 2.2 SC 2.5.7, task 102): a tap on a card's corner in
// Edit layout opens a small grid of cells, as many columns as Home has now; the cell pressed is the
// card's far corner (its width in columns and, for a card with a list, its height in rows). Its
// size now is marked; sizes under the card's smallest are not offered. The arrow keys move between
// cells, Enter or Space picks, Escape or a press outside closes with nothing written. The simple
// version of the look: one button per cell, the block up to the cell under the pointer or focus
// drawn filled.

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useOutsideClick } from "@/app/lib/useOutsideClick";
import { clampIntoSpan, visibleViewport } from "@/app/lib/visibleViewport";
import type { CardWidth } from "./widgetLayout";
import type { Cols } from "./gridPlace";

/** What a size is called aloud: "2 columns, 5 rows", "whole line". */
export function sizeWords(w: CardWidth | number, h: number | null): string {
  const width = w === "f" ? "whole line" : w === 1 ? "1 column" : `${w} columns`;
  return h === null ? width : `${width}, ${h} rows`;
}

/** How many rows the picker offers: a few past the card's size now, never under eight, at most 40.
 *  @test-only exported so cellPicker.render.test.ts holds the rule by its numbers. */
export function pickerRows(h: number | null, minH: number): number {
  return h === null ? 1 : Math.min(40, Math.max(8, h + 3, minH + 3));
}

export function CellPicker({ cols, w, h, minH, name, at, within, onPick, onClose }: {
  cols: Cols;
  /** The card's size as drawn now: its width in columns; its rows (null = shaped in width only). */
  w: number; h: number | null; minH: number;
  name: string;
  /** Where its corner is (the picker opens beside it). */
  at: { x: number; y: number };
  within: { left: number; top: number; width: number; height: number } | null;
  onPick: (w: number, h: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rows = pickerRows(h, minH);
  const [hover, setHover] = useState<{ c: number; r: number } | null>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  useOutsideClick(ref, onClose, { escape: true });

  // Inside the pane and the visible viewport; focus starts on the size it has now.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vv = visibleViewport();
    const box = within ?? vv;
    const r = el.getBoundingClientRect();
    const left = clampIntoSpan(at.x - r.width, r.width, box.left, box.width);
    const top = clampIntoSpan(at.y + 4, r.height, box.top, box.height);
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }));
  }, [within, at.x, at.y]);
  // Focus starts on the size it has now — or, when no cell is that size (wider than the columns
  // now), on the nearest cell — so the arrows always have somewhere to move from.
  useLayoutEffect(() => {
    const el = ref.current;
    const near = `[data-cell="${Math.min(w, cols)},${Math.min(h ?? 1, rows)}"]`;
    (el?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? el?.querySelector<HTMLElement>(near) ?? el?.querySelector<HTMLElement>("button[data-cell]"))?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on opening only: a later size change must not pull focus back
  }, []);

  const shown = hover ?? { c: w, r: h ?? 1 };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    const [c0, r0] = (t.dataset.cell ?? "").split(",").map(Number);
    if (!c0 || !r0) return;
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key as string];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const c = Math.max(1, Math.min(cols, c0 + d[0]!)), r = Math.max(1, Math.min(rows, r0 + d[1]!));
    ref.current?.querySelector<HTMLElement>(`[data-cell="${c},${r}"]`)?.focus();
  };

  const cells = [];
  for (let r = 1; r <= rows; r++) {
    for (let c = 1; c <= cols; c++) {
      const off = h !== null && r < minH;
      const on = c <= shown.c && r <= shown.r;
      cells.push(
        <button
          key={`${c},${r}`}
          type="button"
          data-cell={`${c},${r}`}
          aria-label={sizeWords(c === cols && cols > 1 ? "f" : c, h === null ? null : r)}
          aria-pressed={c === w && r === (h ?? 1)}
          aria-disabled={off || undefined}
          tabIndex={-1}
          className={`size-5 rounded-sm border outline-none focus-visible:ring-1 focus-visible:ring-edge-bright ${off ? "border-edge/40 cursor-default" : on ? "border-edge-bright bg-surface-5" : "border-edge bg-surface-2 hover:bg-surface-3"}`}
          onPointerEnter={() => setHover(off ? null : { c, r })}
          onFocus={() => setHover(off ? null : { c, r })}
          onClick={off ? undefined : () => onPick(c, r)}
        />,
      );
    }
  }
  if (typeof document === "undefined") return null;
  // At the end of the page, as the site's menus are: never cut by the pane's scroller.
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={`Size of ${name}`}
      data-cell-picker
      onKeyDown={onKey}
      onPointerLeave={() => setHover(null)}
      className="fixed z-(--z-menu) glass rounded-lg p-2 overflow-y-auto overscroll-contain"
      style={{ left: pos.left, top: pos.top, maxHeight: within ? within.height - 16 : undefined }}
    >
      <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${cols}, 1.25rem)` }}>{cells}</div>
    </div>,
    document.body,
  );
}
