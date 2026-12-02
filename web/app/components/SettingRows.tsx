"use client";

// The Admin Panel's setting rows: the row rules k approved on 2026-11-11 (the panels redesign,
// vault briefs/panels-redesign-2026-11-11.md), as the few parts every card is made of, with the
// product's text rule on top (task 101, k 2026-11-20: no explainer text in the product). Here, not
// inside a feature, because the instance cards (KeyCards) and the stream cards the moderation
// feature renders into the Admin Panel (timer, support bar, effects) share them, and a feature may
// not reach into another (check-structure rule 3).
//
//  1. One line for a switch, a choice or a number (`SettingRow` layout "line"). Text to type or
//     paste puts the name above a box sized to what goes in it (layout "stack", `boxWidth`).
//  2. A row is its name and its control: no hint line, no "?", no paragraph. What a person would
//     want explained goes into the wiki (task 101 replaced the old "help behind ?" rule).
//  3. One Save per card, always there, disabled until something changed (`CardSave`). Switches
//     apply at once and sit above the boxes (the caller's order).
//  4. Locked settings (an install value, or one the server's own environment sets): a name-and-value
//     list, each with the same lock mark (`LockedList`), nothing to change.
//  5. State as a small label with a word (`StateLabel`); a sentence only when something is wrong.
//  6. and 7. are the callers': switch first, steps second; a switch named for what On does.

import { type ReactNode } from "react";
import { LockSimple } from "@phosphor-icons/react/dist/ssr";
import { FIELD } from "./SettingsControls";

const BTN_BASE = "h-6 shrink-0 rounded-md border border-edge bg-surface-2 hover:bg-surface-3 text-xs font-medium text-body transition-colors outline-none focus-visible:ring-1 focus-visible:ring-edge-bright disabled:opacity-40";
/** The panel's button: 24px tall (docs/DESIGN-STANDARD.md). */
export const btn = `${BTN_BASE} px-2.5`;
/** A square button holding one icon (an arrow): the button above without its 10px sides. Adding
 *  `px-0` to `btn` does not work — both are utilities of one property, and the stylesheet's order,
 *  not the class order, decides: the 10px won and left a 24px button 2px for its icon (task 85). */
export const iconBtn = `${BTN_BASE} w-6 px-0 inline-flex items-center justify-center`;
/** The one field style, filling what its row gives it. */
export const input = `${FIELD} min-w-0 flex-1 basis-32 px-2 text-xs placeholder:text-muted disabled:opacity-60`;

/** Every secret box's attributes: a password field no browser or password manager fills from a
 *  saved password ("new-password" is the value browsers honour; the data- marks are 1Password's,
 *  LastPass's and Bitwarden's own opt-outs). A password manager once put one value into a client's
 *  secret and its refresh token alike (task 85). Give each box its own `name` too. */
export const SECRET_BOX = { type: "password", autoComplete: "new-password", spellCheck: false, "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "true", "data-form-type": "other" } as const;

/** How wide a box is, from what goes in it (rule 1): a number a few characters, a name about a
 *  line's third, an address, key or list the most a line reads well at. The widths are in `ch` of
 *  the box's own font, so they follow the text size. */
export type BoxWidth = "number" | "short" | "long";
const BOX_WIDTH: Record<BoxWidth, string> = {
  number: "w-[10ch] flex-none",
  short: "w-full max-w-[32ch]",
  long: "w-full max-w-[52ch]",
};
/** A field sized to what goes in it (rule 1), rather than the whole row. */
export function boxClass(width: BoxWidth): string {
  return `${FIELD} min-w-0 px-2 text-xs placeholder:text-muted disabled:opacity-60 ${BOX_WIDTH[width]}`;
}

/** One setting (rules 1 and 2). `line`: name left, control right, on one line (a switch, a choice,
 *  a number); it wraps under the name only where the line is too narrow. `stack`: the name above the
 *  box. Nothing else: no hint, no "?" (task 101). `state`: a state label for the row (rule 5); on a
 *  line it has its own slot after the control, so a label never pushes the switch off its place —
 *  on a phone the label takes the next line, the switch stays at the row's end (task 103 fix 1). */
export function SettingRow({ layout, name, labelFor, control, state, children, title = false }: {
  layout: "line" | "stack";
  name: ReactNode;
  /** The row IS its card (its name is the card's title, rule 7): the name is drawn as the title. It
   *  never hides, even where it repeats the open place's name: a switch always shows its name
   *  (task 103 fix 1). */
  title?: boolean;
  /** The control's id, so the name is its label. */
  labelFor?: string;
  control?: ReactNode;
  /** A state label (or two) beside the control: wraps on its own, never moves the control. */
  state?: ReactNode;
  /** Under the row, always shown: a warning, a value to paste, a list's items. */
  children?: ReactNode;
}) {
  const nameCls = title ? "min-w-0 text-sm font-semibold text-body" : "min-w-0 text-sm text-body";
  const plain = labelFor ? <label htmlFor={labelFor} className={nameCls} data-row-label="">{name}</label> : <span className={nameCls} data-row-label="">{name}</span>;
  const nameEl = title ? <h2 className="min-w-0">{plain}</h2> : plain;
  // On a line the name is a column (14rem) with the control right after it, so the eye does not
  // cross the card; on a phone the name takes the line and the control sits at its end.
  const head = (
    <span className={`flex min-w-0 items-center gap-0.5 ${layout === "line" ? "grow basis-40 sm:w-56 sm:grow-0 sm:basis-auto sm:shrink-0" : ""}`} data-row-name="">
      {nameEl}
    </span>
  );
  if (layout === "line") {
    return (
      <>
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1" data-row-line="">
          {head}
          {control && <span className="flex min-w-0 flex-wrap items-center gap-2" data-row-control="">{control}</span>}
          {state && <span className="flex min-w-0 basis-full flex-wrap items-center gap-2 sm:basis-auto" data-row-state="">{state}</span>}
        </div>
        {children}
      </>
    );
  }
  return (
    <>
      {head}
      {control && <div className="mt-1 flex flex-wrap items-center gap-2" data-row-control="">{control}{state}</div>}
      {!control && state && <div className="mt-1 flex flex-wrap items-center gap-2" data-row-state="">{state}</div>}
      {children}
    </>
  );
}

/** A card's title. */
export function CardTitle({ title, className = "text-sm font-semibold text-body" }: { title: string; className?: string }) {
  return <h2 className={className}>{title}</h2>;
}

/** A card's one Save (rule 3): always there, disabled until a change, saying how many are unsaved.
 *  It submits the card's form, so Enter in any of its boxes saves the same way. */
export function CardSave({ changes, busy, what }: { changes: number; busy: boolean; what: string }) {
  return (
    <div className="mt-3 flex items-center justify-end gap-2.5 border-t border-edge pt-2" data-card-save="">
      <span className="text-xs text-secondary" role="status">{changes === 0 ? "No changes" : `${changes} ${changes === 1 ? "change" : "changes"} not saved`}</span>
      <button type="submit" className={btn} disabled={busy || changes === 0} aria-label={`Save ${what}`}>Save</button>
    </div>
  );
}

/** A small state label with a word (rule 5): never colour alone. */
export function StateLabel({ tone = "plain", children }: { tone?: "plain" | "good" | "warn" | "bad"; children: ReactNode }) {
  const color = tone === "good" ? "text-emerald-400 border-emerald-500/40" : tone === "warn" ? "text-amber-300 border-amber-500/40" : tone === "bad" ? "text-red-300 border-red-500/40" : "text-secondary border-edge";
  return <span className={`inline-flex shrink-0 items-center rounded-full border px-2 text-2xs font-medium leading-5 ${color}`} data-state-label="">{children}</span>;
}

/** Locked settings (rule 4): each one's name, its value and the lock mark — the same for an install
 *  value and for one the server's own environment sets (serverLock.ts). Each item keeps its own
 *  address (`data-key`), so search and links still mark it. */
export function LockedList({ items }: {
  /** `extra`: a state mark or one small control after the value (a server-set row's
   *  "Not the same everywhere", its Clear saved). */
  items: readonly { key: string; name: string; value: string; unset: boolean; extra?: ReactNode }[];
}) {
  return (
    <dl className="mt-3 space-y-0.5 border-t border-edge pt-2 text-xs" data-locked-list="">
      {items.map((it) => (
        <div key={it.key} data-key={it.key} className="flex min-h-7 flex-wrap items-center gap-x-3 rounded">
          <dt className="flex min-w-0 grow basis-40 items-center text-sm text-body sm:w-56 sm:grow-0 sm:basis-auto sm:shrink-0">
            <span data-row-label="">{it.name}</span>
          </dt>
          <dd className={`flex min-w-0 flex-1 basis-40 items-center gap-1.5 break-words ${it.unset ? "text-secondary" : "text-body"}`} data-locked-value="">
            <LockMark />
            <span className="min-w-0 break-words">{it.value}</span>
            {it.extra}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The one mark of a locked value: a lock, named "Locked" for a screen reader and on hover. */
export function LockMark() {
  return (
    <span role="img" aria-label="Locked" title="Locked" data-locked-mark="" className="inline-flex shrink-0 text-muted">
      <LockSimple size={12} weight="bold" aria-hidden="true" />
    </span>
  );
}
