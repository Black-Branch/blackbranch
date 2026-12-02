// How Settings shows a size: in px or as a percent of the usual, never "rem", "em" or "×". Kept out
// of settingsRegistry.ts so it loads on its own (the registry's own imports do not resolve under
// node --test).

// The site never sets the root size, so a rem is the browser's 16 px.
const PX_PER_REM = 16;

/** A rem size read in whole px. */
export function remToPx(rem: number): number {
  return Math.round(rem * PX_PER_REM);
}

/** A typed px size as rem, clamped to [min, max] rem. */
export function pxToRem(px: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, px / PX_PER_REM));
}

/** A size or strength stored as a factor (1 = the usual), shown as a percent of the usual. The
 *  slider holds tenths, so each step is 10 %; `scale` tells the typed readout so, also at 0. */
export const pct10 = (label: string, min: number, max: number) => ({
  kind: "slider" as const, label, min, max, scale: 10,
  toSlider: (v: number) => Math.round(v * 10), fromSlider: (n: number) => n / 10,
  display: (v: number) => Math.round(v * 100) + "%",
});
