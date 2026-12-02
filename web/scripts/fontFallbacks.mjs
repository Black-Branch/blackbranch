// The fallback face each vendored Google family draws with until its own file has loaded.
//
// next/font's fallback is `local("Arial")` (`local("Times New Roman")` for serif) with metric
// overrides computed against that font. A device without Arial — Android, Linux — fails the face
// ("X Fallback: error" in document.fonts), the text drops to the generic family (cursive,
// monospace, …), and the row re-wraps when the real font lands: on prod a styled username went
// 86 → 60 px wide at the swap and moved the whole live chat (task 65 follow-up 3).
//
// The overrides stay next/font's own. The face now lists, after that font, the system fonts that
// share its metrics, so the overrides fit on every platform:
//   sans:  Arial (Windows, macOS, iOS) · Arimo and Liberation Sans (metric-compatible clones,
//          Linux and ChromeOS) · Roboto (Android: 0.4448 em average glyph against Arial's 0.4458,
//          and the overrides set the line metrics outright).
//   serif: Times New Roman · Tinos and Liberation Serif (metric-compatible clones).
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { getFallbackFontOverrideMetrics } = require("next/dist/compiled/@next/font/dist/google/get-fallback-font-override-metrics.js");

/** For each base font next/font computes against, the installed fonts with the same metrics. */
export const SAME_METRICS = {
  Arial: ["Arial", "ArialMT", "Arimo", "Liberation Sans", "Roboto"],
  "Times New Roman": ["Times New Roman", "TimesNewRomanPSMT", "Tinos", "Liberation Serif"],
};

/** next/font's override metrics for `family` (null when it has none), plus the local() fonts. */
export function fallbackMetrics(family) {
  const m = getFallbackFontOverrideMetrics(family);
  if (!m) return null;
  const locals = SAME_METRICS[m.fallbackFont] ?? [m.fallbackFont];
  return { ...m, locals };
}

/** The `@font-face` block (lines) for `<family> Fallback`, or null when next/font has no metrics. */
export function fallbackFace(family, metrics = fallbackMetrics(family)) {
  if (!metrics) return null;
  const locals = metrics.locals ?? SAME_METRICS[metrics.fallbackFont] ?? [metrics.fallbackFont];
  return [
    "@font-face {",
    `  font-family: '${family} Fallback';`,
    `  src: ${locals.map((l) => `local("${l}")`).join(", ")};`,
    `  ascent-override: ${metrics.ascentOverride};`,
    `  descent-override: ${metrics.descentOverride};`,
    `  line-gap-override: ${metrics.lineGapOverride};`,
    `  size-adjust: ${metrics.sizeAdjust};`,
    "}",
  ];
}
