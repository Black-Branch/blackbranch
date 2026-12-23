// Inset — the ONE box inside a card, 6 px corners so a box in a box is always the tighter one.
// Outlined (the default) is a group of fields or a list inside a card; `fill` is a quiet well with
// no outline: an inline confirm, a preview. The outlined box is the same rule as the Fold's
// `framed` box (chrome.css "Card, Tile, Inset, Notice"): one edge, one corner, one padding.
//
// `as`: div (default), fieldset (a group of fields: its <legend> is the caller's first child) or ul.
// A fieldset takes `disabled`, the element's own: every control in it is off while it is set.
// `role`: "dialog" for an inline form or confirm that stands for a dialog, "group" for a named set.
import type { ReactElement, ReactNode } from "react";
import type { BoxHooks } from "./boxHooks";

export type InsetProps = BoxHooks & {
  fill?: boolean;
  role?: "dialog" | "group";
  children?: ReactNode;
} & ({ as?: "div" | "ul"; disabled?: never } | { as: "fieldset"; disabled?: boolean });

export function Inset({ as: Tag = "div", fill = false, role, children, ...rest }: InsetProps): ReactElement {
  return <Tag className="chrome-inset" data-fill={fill ? "" : undefined} role={role} {...rest}>{children}</Tag>;
}
