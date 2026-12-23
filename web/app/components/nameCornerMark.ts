import type { CSSProperties } from "react";

// THE RULE for a small mark in the upper-right corner of a person's name: the pronoun symbol
// (PronounMark) and, in a message row, the Discord mark
// (NameMark `corner`). One place, so the two cannot drift: k sizes the Discord mark "similar to how
// gender icons look in size and spacing" (2026-11-17).
//   size  — the mark's box, of the name's own size
//   lift  — how far its bottom sits above the name's baseline
//   gap   — the space between the name and the mark
//   shadow — the drop shadow that lifts it off any row colour
export const NAME_CORNER = {
  size: "0.6em",
  lift: "0.45em",
  gap: "0.12em",
  shadow: "drop-shadow(0 1px 1px rgba(0,0,0,0.55))",
} as const;

/** The corner mark's own box, in the name's em: inline after the name's text it is lifted by
 *  `vertical-align` (the pronoun's form). */
export const nameCornerInline: CSSProperties = {
  display: "inline-block",
  verticalAlign: NAME_CORNER.lift,
  marginLeft: NAME_CORNER.gap,
  lineHeight: 0,
  filter: NAME_CORNER.shadow,
};
