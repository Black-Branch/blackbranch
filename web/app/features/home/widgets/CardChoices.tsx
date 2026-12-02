"use client";
// A card's content choices (task 102, after the review): ONE quiet icon button at the end of the
// card's title line, beside its fold arrow — there whether the title is on or off, at every width,
// so the title always shows in full and a saved choice can always be changed. It opens the site's
// menu (ContextMenu) with the choices grouped under their names (Sort, Forum / Source) as
// menuitemradio rows, the chosen one of each checked; opened from the keyboard it takes focus on
// the checked row; a pick or Escape puts focus back on the button. Its accessible name is the
// card's name and "choices"; nothing else is drawn.

import { useRef, useState } from "react";
import { FunnelSimple } from "@phosphor-icons/react/dist/ssr";
import { ContextMenu } from "@/app/components/ContextMenu";

export type ChoiceGroup = { key: string; label: string; value: string; options: readonly { v: string; label: string }[] };
type Open = { x: number; y: number; keys: boolean; within: { left: number; top: number; width: number; height: number } | null };

export function CardChoices({ name, groups, onPick }: { name: string; groups: readonly ChoiceGroup[]; onPick: (key: string, v: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<Open | null>(null);
  // A press on the button while the menu is open closes it (the menu's outside press): the click
  // that follows must not open it again.
  const closing = useRef(false);
  const show = (keys: boolean) => {
    const b = btn.current;
    if (!b) return;
    const r = b.getBoundingClientRect();
    const pane = b.closest<HTMLElement>(".overflow-y-auto")?.getBoundingClientRect();
    setOpen({ x: r.right - 180, y: r.bottom, keys, within: pane && pane.width > 0 ? { left: pane.left, top: pane.top, width: pane.width, height: pane.height } : null });
  };
  const close = (refocus: boolean) => { setOpen(null); if (refocus) btn.current?.focus({ preventScroll: true }); };
  return (
    <>
      <button
        ref={btn}
        type="button"
        data-ctl="choices"
        aria-label={`${name} choices`}
        aria-haspopup="menu"
        aria-expanded={!!open}
        onPointerDown={() => { closing.current = !!open; }}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); show(true); } }}
        onClick={(e) => {
          // Only the pointer's own click after that press is swallowed; a keyboard activation
          // (detail 0) always opens, even after a press that was dragged off and never clicked.
          const pointerClick = e.detail !== 0;
          if (closing.current && pointerClick) { closing.current = false; return; }
          closing.current = false;
          show(!pointerClick);
        }}
        className="h-6 w-6 inline-flex items-center justify-center rounded text-muted hover:text-strong hover:bg-surface-3 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright"
      >
        <FunnelSimple size={13} weight="bold" aria-hidden />
      </button>
      {open && (
        <ContextMenu x={open.x} y={open.y} onClose={() => close(open.keys)} focusOnOpen={open.keys} minWidth={180} within={open.within} className="py-1">
          {groups.map((g) => {
            const chosen = g.options.some((o) => o.v === g.value) ? g.value : g.options[0]?.v;
            return (
              <div key={g.key} role="group" aria-label={g.label}>
                <div data-choice-head aria-hidden className="px-3 pt-2 pb-1 text-2xs uppercase tracking-wide text-muted">{g.label}</div>
                {g.options.map((o) => (
                  <button key={o.v} type="button" role="menuitemradio" aria-checked={o.v === chosen} tabIndex={-1}
                    onClick={() => { close(true); onPick(g.key, o.v); }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 outline-none">
                    <span aria-hidden="true" className="w-3 shrink-0 text-accent">{o.v === chosen ? "✓" : ""}</span>
                    <span className="min-w-0 truncate text-xs text-body">{o.label}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </ContextMenu>
      )}
    </>
  );
}
