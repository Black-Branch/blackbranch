"use client";

// Fold — the ONE thing that opens and closes in place: a heading button with a caret, and the
// region under it. Every card section, guide, list and "show more" that unfolds uses it, so they
// all look and move alike. FoldRegion is the same region for a host whose trigger is its own
// (a Discord-shaped list heading, a message line a moderator taps): the same motion, the host's
// button carries aria-expanded and aria-controls.
//
// How it moves: the region is a one-row grid whose row goes 0fr ⇄ 1fr (the player fold's
// mechanism, chrome.css "Fold"): no height is measured, so nothing jumps when the content changes
// while it is open. Opening takes the house default duration, closing the shorter one (exit
// shorter than enter); reduced motion and an open phone keyboard get no transition at all.
// The inner box clips while it moves and stops clipping once open (data-settled), so a focus ring
// or a shadow at the content's edge is not cut off.
//
// A11y: a real <button> with aria-expanded and aria-controls; the region is labelled by it. While
// closed the content is `inert` — out of the tab order and the accessibility tree.
// State: uncontrolled (defaultOpen), controlled (open + onOpenChange), or remembered — `remember`
// keeps the open ones by id in a list under one storage key, as the Admin rows' Details did.
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import { CaretRight } from "@phosphor-icons/react/dist/ssr";
import { lsGetJSON, lsSetJSON } from "@/app/lib/safeLocalStorage";

export type FoldProps = {
  /** The heading: what is inside, in words ("Conversation (4)", "Show the 3 steps"). */
  summary: ReactNode;
  children: ReactNode;
  /** Uncontrolled start state (default closed). */
  defaultOpen?: boolean;
  /** Controlled: the host owns the state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Remember the open state per id, in a list under `key` (localStorage). */
  remember?: { key: string; id: string };
  /** Mount the content only once first opened (it fetches, or is long); kept mounted after. */
  lazy?: boolean;
  /** The heading's size: "sm" for a section's own heading, "xs" for a fold inside a card;
   *  unset = the surrounding text's size (a fold inside a line of small print). */
  size?: "xs" | "sm";
  /** A bordered box around heading and content (a step inside a guide). */
  framed?: boolean;
};

export type FoldRegionProps = {
  open: boolean;
  /** The id the host's trigger names in aria-controls. */
  id: string;
  /** The region's name: the trigger's id (aria-labelledby) or words (aria-label). */
  labelledBy?: string;
  label?: string;
  lazy?: boolean;
  children: ReactNode;
};

/** The moving region on its own: the grid row, the clip and the settle. */
export function FoldRegion({ open, id, labelledBy, label, lazy = false, children }: FoldRegionProps): ReactElement {
  // Settled = not moving. Only a change of state starts a move.
  const [settled, setSettled] = useState(true);
  const [mounted, setMounted] = useState(open || !lazy);
  const [seen, setSeen] = useState(open);
  const ref = useRef<HTMLDivElement>(null);
  // A change of state unsettles the box; it settles at the end of the row's transition — or at
  // once when there is none (reduced motion, keyboard open, a test without a stylesheet).
  if (seen !== open) {
    setSeen(open);
    setSettled(false);
    if (open && !mounted) setMounted(true);
  }
  useEffect(() => {
    if (settled) return;
    const el = ref.current;
    const view = el?.ownerDocument.defaultView;
    const dur = el && view ? parseFloat(view.getComputedStyle(el).transitionDuration || "0") : 0;
    if (!el || !(dur > 0)) setSettled(true);
  }, [settled, open]);
  return (
    <div ref={ref} id={id} role="region" aria-labelledby={label ? undefined : labelledBy} aria-label={label}
      className="chrome-fold-region" data-fold-open={open ? "" : undefined} data-settled={settled ? "" : undefined} inert={!open}
      onTransitionEnd={(e) => { if (e.target === e.currentTarget) setSettled(true); }}>
      <div className="chrome-fold-inner">
        <div className="chrome-fold-body">{mounted ? children : null}</div>
      </div>
    </div>
  );
}

function readRemembered(r: FoldProps["remember"]): boolean | null {
  if (!r) return null;
  return lsGetJSON<string[]>(r.key, []).includes(r.id);
}

export function Fold({ summary, children, defaultOpen = false, open: openProp, onOpenChange, remember, lazy = false, size, framed = false }: FoldProps): ReactElement {
  const [own, setOwn] = useState(() => readRemembered(remember) ?? defaultOpen);
  const open = openProp ?? own;
  const id = useId();
  const btnId = `${id}-fold`, regionId = `${id}-region`;

  function toggle() {
    const next = !open;
    if (openProp === undefined) setOwn(next);
    if (remember) {
      const ids = lsGetJSON<string[]>(remember.key, []).filter((x) => x !== remember.id);
      lsSetJSON(remember.key, next ? [...ids, remember.id] : ids);
    }
    onOpenChange?.(next);
  }

  return (
    <div className="chrome-fold" data-size={size} data-framed={framed ? "" : undefined}>
      <button type="button" id={btnId} className="chrome-fold-summary" aria-expanded={open} aria-controls={regionId} onClick={toggle}>
        <CaretRight className="chrome-fold-caret" size="0.85em" weight="bold" aria-hidden="true" />
        <span className="chrome-fold-title">{summary}</span>
      </button>
      <FoldRegion open={open} id={regionId} labelledBy={btnId} lazy={lazy}>{children}</FoldRegion>
    </div>
  );
}
