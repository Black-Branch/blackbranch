"use client";
import { useLayoutEffect, useRef, type CSSProperties, type PointerEventHandler, type ReactNode } from "react";
import { CaretDown } from "@phosphor-icons/react/dist/ssr";
import type { HomeWidgetId } from "../widgetLayout";
import { Card } from "@/app/components/chrome";
import { ENTER_EASE, motionOff, tokenMs } from "../cardMotion";

// The shell every Home card wears: title line and body. Placement is HomeView's business: the card
// is an item of Home's grid of cells (globals.css "Home grid") and `places` is its cell for 1, 2, 3
// and 4 columns (gridPlace.ts), written as --p1 … --p4 so the stylesheet picks one by Home's own
// width — the server draws it exactly, nothing measures. The grid gives the card its height (a
// whole number of rows); the Card fills it and clips (fill), that height being its bound, and a
// list shows the whole lines it holds (cardSizes.ts, the .home-lines guard). A widget whose title is state (the
// Leaderboard's face name) passes `header={null}` and draws its own header row as its first child;
// `title={null}` is a title switched off in the widget's settings. Live and offline wear the same
// shell.
//
// Folding: `fold` is the quiet control on the title line (a caret); a folded card is its title
// line only, one row (the body stays mounted, hidden, so its state survives). A card whose title is
// switched off has no title line to carry the control: it folds from its ⋯ menu in Edit layout,
// and folded it shows its name so it can be opened again.
//
// In edit mode (`edit`): the body is inert (a tap arranges, it never opens a VOD or a thread), and
// `edit` is the card's own controls along the top edge, which name the card — so a card with its
// title off can still be found, and none is named twice. A card being carried wears data-lifted
// (raised, a shadow, a hair larger); its place under the pointer is a `translate` EditLayout sets.

/** A card's cell for 1, 2, 3 and 4 columns, as CSS grid-area values. */
export type CardPlaces = readonly [string, string, string, string];

/** `toggle` gets the caret it was pressed on, so the card it belongs to can fade its body out. */
export type WidgetFold = { folded: boolean; toggle: (from?: HTMLElement) => void; name: string };

/** The fold caret: points down when open, right when folded. ONE element per card in both states
 *  (the Card's first child, placed in its top-right corner), so keyboard focus stays on
 *  it across a fold and an open (review 1: the Leaderboard's caret lived inside the body it hid,
 *  the own card's moved between two wrappers — focus fell to <body>). `still` = motion off. */
function FoldButton({ fold, onContent, still }: { fold: WidgetFold; onContent: boolean; still: boolean }) {
  return (
    <button
      type="button"
      data-fold
      aria-expanded={!fold.folded}
      aria-label={fold.folded ? `Open ${fold.name}` : `Fold ${fold.name}`}
      title={fold.folded ? "Open" : "Fold"}
      onClick={(e) => fold.toggle(e.currentTarget)}
      className={`absolute z-10 ${onContent ? "top-2 right-2 bg-surface-3" : "top-2.5 right-2"} h-6 w-6 inline-flex items-center justify-center rounded text-muted hover:text-strong hover:bg-surface-3 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright`}
    >
      <CaretDown size={12} weight="bold" aria-hidden className={`${still ? "" : "transition-[rotate] duration-(--anim-fast) "}${fold.folded ? "-rotate-90" : ""}`} />
    </button>
  );
}

/** The room a title line leaves for the corner caret (h-6 w-6 at right-2: 8 + 24 − the card's
 *  12px padding = 20px, plus the 8px gap the line's own items keep): pr-7. */
const CARET_ROOM = "pr-7";
/** …and for the choices button beside it (another 24 + a 4 px gap): pr-14. */
const TOOLS_ROOM = "pr-14";

export function Widget({ id, title, narrowTitle, header, tools, places, whole, edit, fold, folded = false, name, bare = false, foldedHead, headLine, still = false, children }: {
  id: HomeWidgetId;
  title: string | null;
  /** The title on one column (Home narrower than its two-column step). */
  narrowTitle?: string;
  header?: ReactNode;
  /** At the end of the title line, beside the fold arrow, open and in normal use — whether the title
   *  is on or off: the card's content choices (CardChoices). */
  tools?: ReactNode;
  places: CardPlaces;
  /** The column counts at which it covers the whole line ("2 3"; HomeView wholeAt): the own card's
   *  wide shape keys on it (globals.css "Home grid"). */
  whole?: string;
  edit?: { controls: ReactNode; name: string; onPointerDown: PointerEventHandler<HTMLElement>; onPointerMove: PointerEventHandler<HTMLElement>; onPointerUp: PointerEventHandler<HTMLElement>; onPointerCancel: PointerEventHandler<HTMLElement> };
  /** The fold control for the title line (absent = no control: a read-only render, or Edit layout). */
  fold?: WidgetFold;
  folded?: boolean;
  /** The card's name, shown on a folded card that has no title line of its own. */
  name: string;
  /** The signed-in own card: open outside Edit layout its content (the profile card) fills the Card
   *  edge to edge (flush), with the fold caret on it in the corner. */
  bare?: boolean;
  /** What a folded card's title line shows instead of its name (the sign-in card keeps its button). */
  foldedHead?: ReactNode;
  /** The title line's own content in place of a title, open or folded (the sign-in card's button:
   *  drawn in Edit layout too, so the page never lacks a way to sign in). */
  headLine?: ReactNode;
  /** Motion is off (reduced motion or Low power): no CSS transitions either (cardMotion.ts). */
  still?: boolean;
  children: ReactNode;
}) {
  const editCls = edit ? " ring-1 ring-edge-bright touch-pan-y select-none" : "";
  const body = useRef<HTMLDivElement>(null);
  // Opened again: the body enters (decelerating), the neighbours below glide (cardMotion.ts).
  const was = useRef(folded);
  useLayoutEffect(() => {
    if (was.current && !folded && body.current && !motionOff() && typeof body.current.animate === "function") {
      body.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMs("--anim-default", 200), easing: ENTER_EASE });
    }
    was.current = folded;
  }, [folded]);
  const titleText = narrowTitle && title
    ? <><span className="@min-[34.75rem]:hidden">{narrowTitle}</span><span className="hidden @min-[34.75rem]:inline">{title}</span></>
    : title;
  // The own card open and in use: its content fills the Card edge to edge (flush), the caret on it.
  const flush = bare && !edit && !folded;
  const caret = fold && !edit ? <FoldButton fold={fold} onContent={flush} still={still} /> : null;
  const toolsHere = tools && caret && !folded ? tools : null;
  const room = toolsHere ? ` ${TOOLS_ROOM}` : caret ? ` ${CARET_ROOM}` : "";
  let head: ReactNode;
  // In Edit layout the controls' strip names the card, so the title is not drawn twice. The
  // sign-in card's button stays usable there (review 7): signed out, a way to sign in is always on
  // the page and always works.
  if (edit) head = headLine ?? null;
  else if (headLine) head = <div className={`min-w-0${room}`}>{headLine}</div>;
  else if (folded && foldedHead) head = <div className={`min-w-0${room}`}>{foldedHead}</div>;
  else if (flush) head = null;
  else if (header !== undefined && !folded) head = header;
  else if (title !== null || folded) {
    head = <h2 className={`text-sm font-semibold text-strong truncate${room}`}>{title !== null ? titleText : name}</h2>;
  } else head = null;
  const style = { "--p1": places[0], "--p2": places[1], "--p3": places[2], "--p4": places[3] } as CSSProperties;
  // The section is the grid item and what is not look: its place, the pointer, the lift and the
  // edit ring (its 12 px corners are the Card's, so ring and shadow follow it). The look is the
  // Card inside it, the same element in every state (only its size changes), so a body never
  // remounts on a fold or in Edit layout. The corner controls sit in the Card's padding box
  // (globals.css "Home grid": the Card is their positioning box).
  return (
    <section
      data-widget={id}
      data-folded={folded || undefined}
      data-whole={whole || undefined}
      // A title switched off: the body's first line keeps the arrow's (and choices') room. Not for a
      // card whose body draws its own title line (header null: the Leaderboard keeps its own pr-7).
      data-head-room={!head && header !== null && !flush && !edit && !folded && caret ? (toolsHere ? "tools" : "caret") : undefined}
      style={style}
      className={`relative min-w-0 min-h-0 flex flex-col rounded-xl data-lifted:z-30 data-lifted:shadow-2xl data-lifted:scale-[1.02]${still ? "" : " transition-[scale] duration-(--anim-fast)"}${editCls}`}
      onPointerDown={edit?.onPointerDown}
      onPointerMove={edit?.onPointerMove}
      onPointerUp={edit?.onPointerUp}
      onPointerCancel={edit?.onPointerCancel}
    >
      <Card fill size={flush ? "flush" : "compact"}>
        {caret}
        {toolsHere && <div className={`absolute z-10 ${flush ? "top-2" : "top-2.5"} right-9`}>{toolsHere}</div>}
        <div className="flex-1 min-h-0 flex flex-col gap-2">
          {edit?.controls}
          {head}
          <div ref={body} data-card-body className={flush ? "flex-1 min-h-0 flex flex-col" : "text-sm text-secondary flex-1 min-h-0 flex flex-col"} inert={edit ? true : undefined} hidden={folded || undefined}>{children}</div>
        </div>
      </Card>
    </section>
  );
}
