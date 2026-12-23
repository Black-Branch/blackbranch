"use client";

import type { ReactNode } from "react";

// The pay surfaces' two controls (Account › Support, /donate, the Store's tip form), so the
// Supporter, tip and gift cards speak one visual language (redesign 2026-12-09):
//
// - PrimaryButton: the one primary action of a card. The site's primary style (the design
//   standard's "selected" pair, bg-strong + text-on-accent, as on the sign-in page), full width,
//   44px tall on a phone. `split` squares its right edge for a ▾ beside it (TipPayButton).
// - ChoiceChip: one pick among a few values (a tip amount, a gift's months). Chosen = the same
//   light fill; aria-pressed says which one is chosen. An unpicked chip is `.choice-chip`, drawn
//   by globals.css for the surface it sits on (the raised fill on a dark one, a tint of the ink on
//   a light one), as the fields beside it are `.form-field`.

/** A checkbox row (tip anonymously, hide styling, gift anonymously): 44px tall on a phone, where
 *  the whole row is the tap target; compact on desktop. */
export const CHECK_ROW = "flex min-h-11 sm:min-h-0 sm:mt-3 items-center gap-2 text-xs text-secondary select-none cursor-pointer";
export const CHECK_BOX = "size-4 shrink-0 accent-strong disabled:opacity-50";

/** The primary fill, for a control drawn as part of a PrimaryButton (TipPayButton's ▾). */
export const PRIMARY_FILL = "bg-strong text-on-accent hover:bg-body";

/** The gift action's fill: the viewer's Gift color (settingsRegistry giftColor), its ink picked
 *  for it (inkOn), as the player's Support button wears their Donate color. */
export const GIFT_FILL = "bg-[var(--gift-color)] text-[color:var(--gift-ink,var(--color-on-accent))] hover:brightness-110";

export function PrimaryButton({ children, onClick, disabled, split, fill }: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  split?: boolean;
  /** Another fill than the primary one (GIFT_FILL). */
  fill?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`h-11 sm:h-10 w-full min-w-0 px-4 text-sm font-semibold ${fill ?? `${PRIMARY_FILL} disabled:hover:bg-strong`} disabled:opacity-50 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-edge-bright ${
        split ? "rounded-l-lg" : "rounded-lg"
      }`}
    >
      {children}
    </button>
  );
}

export function ChoiceChip({ children, selected, onClick, disabled }: {
  children: ReactNode;
  selected: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      disabled={disabled}
      className={`h-11 sm:h-9 min-w-12 px-3 sm:px-4 rounded-lg text-sm font-semibold tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-edge-bright disabled:opacity-50 ${
        selected ? "bg-strong text-on-accent" : "choice-chip"
      }`}
    >
      {children}
    </button>
  );
}
