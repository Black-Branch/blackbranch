"use client";

// Tile — the ONE row in a list inside a card: a moderator, a report, a payment, a link preview.
// Filled (surface-1), no outline (an outline means a group of fields: that is an Inset), 8 px
// corners. Its content sits on one line: `children` take the room, `trailing` (a button or two, a
// time) sits at the end; on a row too narrow for both (the content would keep less than 8rem) the
// trailing part goes under the content: a row with one or two small buttons stays on one line in
// a card at 390 px, a wide pair of buttons drops. Text inside is the content's own.
//
// size "compact": a one-line entry with an icon button at its end (a hidden person, a word): 28 px
// tall, its text 8 px in, the button against the end.
//
// Clickable through `href` (a link; `external` opens it in a new tab) or `onClick` (a <button>):
// hover takes the next fill up, focus is the site's outline, the press is the site's one press
// (.press) with the wide dip shared with a clickable Card (--press-scale-wide). Reduced motion: no
// dip. The gap between tiles belongs to the list that holds them.
import type { MouseEventHandler, ReactElement, ReactNode } from "react";
import Link from "next/link";
import type { BoxHooks } from "./boxHooks";

export type TileProps = BoxHooks & {
  /** "li" inside a <ul>/<ol>; ignored when the tile is clickable. */
  as?: "div" | "li";
  size?: "compact";
  trailing?: ReactNode;
  href?: string;
  /** With `href`: a page of another site, opened in a new tab. */
  external?: boolean;
  onClick?: MouseEventHandler<HTMLElement>;
  children?: ReactNode;
};

export function Tile({ as = "div", size, trailing, href, external = false, onClick, children, ...rest }: TileProps): ReactElement {
  const hooks = { ...rest, "data-size": size };
  const inner = <>
    <div className="chrome-tile-main">{children}</div>
    {trailing !== undefined && <div className="chrome-tile-trailing">{trailing}</div>}
  </>;
  if (href !== undefined) {
    return (
      <Link href={href} className="chrome-tile press" data-click="" onClick={onClick}
        target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined} {...hooks}>{inner}</Link>
    );
  }
  if (onClick !== undefined) return <button type="button" className="chrome-tile press" data-click="" onClick={onClick} {...hooks}>{inner}</button>;
  const Tag = as;
  return <Tag className="chrome-tile" {...hooks}>{inner}</Tag>;
}
