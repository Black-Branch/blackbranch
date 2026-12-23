"use client";

// Card — the ONE titled group on the site: a settings group in the Admin or Mod window, a chart on
// the Stream tab, a money page's section. Every card has the same corners (12 px), edge, fill and
// padding, and every card carries `bb-card`, so the Card colour setting reaches all of them. A box
// inside a card is an Inset, a row in a list is a Tile, a status or warning is a Notice.
//
// Props are a closed set, drawn as data attributes and styled in chrome.css ("Card, Tile, Inset,
// Notice"); there is no className and no style. The gap BETWEEN cards belongs to the list that holds
// them; the spacing between a card's own children belongs to their own wrapper.
//   title   — sentence case, small, semibold: the one card title look. With a title the card is
//             named by it (aria-labelledby).
//   state   — beside the title, wrapping with it: a state label or two, a light ("On", "Paused 3m").
//   action  — at the right of the title line (a number, a button or two). The title line wraps:
//             an action that does not fit beside the title and its state drops to its own line
//             under them, at the start.
//   size    — "compact" for a narrow column (the Stream tab, a Home card): 12 px padding instead of
//             16 px; "flush": no padding, the header and body are the caller's own elements (the
//             replay band's boxes, with their bordered header and scrolling list).
//   fill    — the card fills its container's height as a flex column and clips to its corners (a
//             Home card in its grid cell, a replay box in its column). Its children are the column.
//   tone    — "attention": an amber edge (a secret shown once).
//   href / onClick — the card is a real <a> or <button>: hover brightens the edge, focus is the
//             site's outline, and the press is the site's one press (.press) with the wide dip
//             (--press-scale-wide), so a wide card's edge moves 2 to 3 px rather than a button's
//             8 %. Reduced motion: no dip (the .press rule). Its title is a span, as a button
//             holds no heading.
//   as      — section (default), form, details (the title line is its summary) or article.
import { useId, type FormEventHandler, type MouseEventHandler, type ReactElement, type ReactNode } from "react";
import Link from "next/link";
import type { BoxHooks } from "./boxHooks";

export type CardProps = BoxHooks & {
  as?: "section" | "form" | "details" | "article";
  title?: ReactNode;
  state?: ReactNode;
  action?: ReactNode;
  size?: "compact" | "flush";
  fill?: boolean;
  tone?: "attention";
  href?: string;
  onClick?: MouseEventHandler<HTMLElement>;
  /** For `as="form"`. */
  onSubmit?: FormEventHandler<HTMLFormElement>;
  children?: ReactNode;
};

export function Card({ as = "section", title, state, action, size, fill, tone, href, onClick, onSubmit, children, ...hooks }: CardProps): ReactElement {
  const titleId = useId();
  const clickable = href !== undefined || onClick !== undefined;
  const look = { "data-size": size, "data-fill": fill ? "" : undefined, "data-tone": tone, "data-click": clickable ? "" : undefined };
  const hasHead = title !== undefined || state !== undefined || action !== undefined;
  // Inside a button, a link or a summary the title line holds phrasing content only: spans.
  const phrasing = clickable || as === "details";
  const titleEl = title === undefined ? null
    : phrasing
      ? <span id={titleId} className="chrome-card-title">{title}</span>
      : <h2 id={titleId} className="chrome-card-title">{title}</h2>;
  const stateEl = state === undefined ? null : <span className="chrome-card-state">{state}</span>;
  // The title and its state are one item of the title line, so they wrap together and the action
  // is what drops under them.
  const Name = phrasing ? "span" : "div";
  const nameEl = titleEl === null && stateEl === null ? null : <Name className="chrome-card-name">{titleEl}{stateEl}</Name>;
  const actionEl = action === undefined ? null : <span className="chrome-card-action">{action}</span>;

  if (clickable) {
    const inner = <>{hasHead && <span className="chrome-card-head">{nameEl}{actionEl}</span>}{children}</>;
    const cls = "chrome-card bb-card press";
    return href !== undefined
      ? <Link href={href} className={cls} onClick={onClick} {...look} {...hooks}>{inner}</Link>
      : <button type="button" className={cls} onClick={onClick} {...look} {...hooks}>{inner}</button>;
  }
  if (as === "details") {
    return (
      <details className="chrome-card bb-card" {...look} {...hooks}>
        <summary className="chrome-card-head">{nameEl}{actionEl}</summary>
        {children}
      </details>
    );
  }
  const Tag = as;
  const named = title !== undefined && hooks["aria-label"] === undefined ? titleId : undefined;
  return (
    <Tag className="chrome-card bb-card" aria-labelledby={named} onSubmit={as === "form" ? onSubmit : undefined} {...look} {...hooks}>
      {hasHead && <div className="chrome-card-head">{nameEl}{actionEl}</div>}
      {children}
    </Tag>
  );
}
