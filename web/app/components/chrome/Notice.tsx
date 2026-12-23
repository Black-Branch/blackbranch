// Notice — the ONE status, warning or error box: a line ("Saved.") or a block with a button
// ("We couldn't load the secure payment form … Try again"). 8 px corners; one edge and fill pair
// per tone, the same mix for every tint (edge 30 %, fill 5 % of the tone's 500 shade: the amber
// pair most places already used), and the neutral one on the card surfaces:
//   plain — a status line on surface-1 with the edge;  warn — amber;  bad — red;  good — emerald.
// The text inside is the caller's content; the box sets none.
//
// For assistive tech: a bad notice is an alert (read at once), the others a status (read when the
// reader is free). The live region is the notice itself, so a notice that appears is announced.
import type { ReactElement, ReactNode } from "react";
import type { BoxHooks } from "./boxHooks";

export type NoticeProps = BoxHooks & {
  tone?: "plain" | "warn" | "bad" | "good";
  children?: ReactNode;
};

export function Notice({ tone = "plain", children, ...hooks }: NoticeProps): ReactElement {
  return <div className="chrome-notice" data-tone={tone} role={tone === "bad" ? "alert" : "status"} {...hooks}>{children}</div>;
}
