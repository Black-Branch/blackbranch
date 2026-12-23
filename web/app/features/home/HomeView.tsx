"use client";
import { useRef, type CSSProperties, type ReactNode } from "react";
import type { HomePayload, HomeNewsItem } from "@/app/lib/homePayload";
import type { Vod } from "@/app/lib/vods";
import { homeHeader } from "./homeLayout";
import { productLayout, flowOf, signInKept, setFolded, setOption, setSize, setChoice, choiceOf, optionOn, widgetDef, type HomeLayout, type HomeWidgetId, type Placement } from "./widgetLayout";
import { place, gridArea, type Cell, type Cols } from "./gridPlace";
import { drawnH, linesFor, meSections, type CardFacts } from "./cardSizes";
import { ownPanelRows, type MeFacts } from "./cardRows";
import { vodPlaylist } from "@/app/lib/vodPlaylist";
import { Widget, type CardPlaces, type WidgetFold } from "./widgets/Widget";
import { CardChoices, type ChoiceGroup } from "./widgets/CardChoices";
import { StatusWidget } from "./widgets/StatusWidget";
import { ThreadsWidget } from "./widgets/ThreadsWidget";
import { NewsWidget } from "./widgets/NewsWidget";
import { VodsWidget } from "./widgets/VodsWidget";
import { BoardsWidget } from "./widgets/BoardsWidget";
import { HighlightsWidget } from "./widgets/HighlightsWidget";
import { HereWidget } from "./widgets/HereWidget";
import { SignInButton, SignInList, signInMarks as marksFor } from "./SignInColumn";
import { useOwnColumn } from "./SignUpSteps";
import type { OwnSections } from "./OwnCard";
import { useArrange, CardControls, CardMenu, EditBar, ArrangeOverlay, ArrangePicker, cardName, type HomeEditor } from "./EditLayout";
import { useCardMotion, useMotionOff, exitThen } from "./cardMotion";

// The Home page, pure over its props (plus Edit layout's own gesture state and the cards' motion).
// `grid` is the offline page: every card in the viewer's layout (widgetLayout.ts), the own card
// among them (sign-in when signed out; the person's card when signed in), in ONE grid of equal
// cells (task 102). Each card's place for 1, 2, 3 and 4 columns comes from one function
// (gridPlace.ts) and is written on the card; the stylesheet picks one by Home's own width
// (globals.css "Home grid"), so the server's first paint is exact and a resize is the browser's.
// `compact` (desktop live, under the player) is the same grid, the own card among them, without the
// page's heading. Every change of the arrangement glides (cardMotion.ts).
/** The body as this page reads it: `platforms` is the sign-in column's marks — the platforms this
 *  install has set up (ids as PlatformIcon names them), listed by the server. A body without it
 *  shows no marks. */
type HomeBody = HomePayload & { platforms?: readonly string[] | null };

export type HomeViewProps = {
  /** The own card's account rows beyond the eight everyone has (Mod panel, Admin panel). */
  /** The own card's Mod panel and Admin panel rows (drawn and counted from these). */
  ownPanels?: { mod: boolean; admin: boolean };
  /** The platforms this install has set up, as the server read them for this page (first paint);
   *  undefined = not given (the body's own list is used). */
  signInPlatforms?: readonly string[] | null;
  /** What the own card draws (bio, read line, page size) as the page knows it; absent = assumed. */
  ownFacts?: MeFacts;
  /** The own card reports what it draws (useOwnFacts). */
  onOwnLines?: (lines: { bio: boolean; read: boolean }) => void;
  data: HomePayload | null;
  loading: boolean;
  error: boolean;
  /** The host's "this pane is on screen" — the signed-in column asks its progress only then. */
  active: boolean;
  signedIn: boolean;
  /** The signed-in account's Matrix id as the server rendered the page — the own card is drawn
   *  from it before the browser has asked who it is, so it is in the first paint. */
  signedInAs?: string | null;
  variant: "grid" | "compact";
  selectedVodId: string | null;
  onPickVod: (v: Vod) => void;
  onWatchCommunity: () => void;
  onOpenNews: (item: HomeNewsItem) => void;
  /** The viewer's layout; absent = the product's. */
  layout?: HomeLayout;
  /** Edit layout's owner (HomeTab); absent = no Edit layout (a test, a read-only host). */
  editor?: HomeEditor;
};

const PRODUCT = productLayout();
const NO_PANELS = { mod: false, admin: false };
const COLS: readonly Cols[] = [1, 2, 3, 4];

/** How many lines What's going on says now: live = one; offline = "Offline", the last stream, the
 *  next stream, and Featured (each when there is one and its switch is on). */
function statusLines(data: HomePayload | null, p: Placement | undefined): number {
  const s = data?.status;
  if (!s || s.live) return 1;
  const on = (k: string) => (p ? optionOn(p, k) : true);
  return 1 + (data?.lastStream ? 1 : 0) + (on("n") && s.nextStart !== undefined ? 1 : 0)
    + ((s.community && on("c")) || s.playlist ? 1 : 0);
}

/** Every card's cell on `cols` columns: the one placement function over each card's rows. The own
 *  card that grows into the whole line (the gap rule) takes its wide shape there, so it is placed
 *  again with the wide shape's rows (a shorter card only frees cells; nothing else moves). The page
 *  and the editor both place through here.
 *  @test-only exported so homeOwnCard.render.test.ts holds the grown own card's rows. */
export function cellsAt(cards: readonly Placement[], facts: CardFacts, cols: Cols): Cell[] {
  const boxes = cards.map((p) => ({ id: p.id, w: p.w, h: drawnH(p, facts, cols) }));
  const cells = place(boxes, cols);
  const i = cards.findIndex((p) => p.id === "me");
  const me = cards[i];
  if (!me || cols === 1 || !facts.signedIn || me.folded || me.h !== null || cells[i]!.w !== cols) return cells;
  const wide = drawnH({ ...me, w: "f" }, facts, cols);
  if (wide === boxes[i]!.h) return cells;
  boxes[i] = { ...boxes[i]!, h: wide };
  return place(boxes, cols);
}

/** Every card's four places (1 … 4 columns), from the one placement function. */
export function placesOf(cards: readonly Placement[], facts: CardFacts): Map<HomeWidgetId, CardPlaces> {
  const per = COLS.map((cols) => cellsAt(cards, facts, cols));
  const out = new Map<HomeWidgetId, CardPlaces>();
  cards.forEach((p, i) => out.set(p.id, [gridArea(per[0]![i]!), gridArea(per[1]![i]!), gridArea(per[2]![i]!), gridArea(per[3]![i]!)]));
  return out;
}

/** The column counts (2–4) at which a card covers the whole line, as its places say ("2 3"): the
 *  stylesheet gives the own card its wide shape there (globals.css "Home grid", data-whole).
 *  @test-only exported so homeOwnCard.render.test.ts holds the rule on its own. */
export function wholeAt(places: CardPlaces): string {
  return [2, 3, 4].filter((n) => new RegExp(`^\\d+ / 1 / span \\d+ / span ${n}$`).test(places[n - 1]!)).join(" ");
}

export function HomeView({
  data, loading, error, active, signedIn, signedInAs = null, variant, selectedVodId, onPickVod, onWatchCommunity, onOpenNews,
  layout = PRODUCT, editor, ownPanels = NO_PANELS, signInPlatforms, ownFacts, onOwnLines,
}: HomeViewProps) {
  // "Now" is the moment the server built the body (at most 60s ago), not
  // Date.now(): a render must be pure (react-hooks/purity), and a label that is
  // a minute stale is invisible next to the poll that refreshes it.
  const now = data ? Date.parse(data.generatedAt) : 0;
  // "Not asked yet" is loading, not failure: the server render and the first
  // client frame have no body and no error, and three "couldn't load" lines
  // there would be the front door's first words. A null KEY
  // inside a body is the only per-widget failure; no body + error is the
  // page-wide one.
  const pending = data === null && !error;
  const compact = variant === "compact";
  const busy = pending || loading;

  // Which widgets this install and this viewer have: VODs only with a VOD playlist; News once a
  // feed has given it items; the Leaderboard while it is switched on; Highlights once something
  // has been pinned; Here now signed in (the counts are a member's). Not shown ≠ removed: the
  // layout keeps its place, and a card not shown takes no cell.
  const hasVods = vodPlaylist() !== null;
  const newsP = layout.find((p) => p.id === "news");
  const newsChosen = !!newsP && choiceOf(newsP, "f") !== "all";
  const shown = (id: HomeWidgetId): boolean => {
    switch (id) {
      case "vods": return hasVods;
      // A person who chose a source keeps the card (its empty state and its choices) even when that
      // source has nothing or its read failed: the card is the only way back (review 1).
      case "news": return (data?.news?.length ?? 0) > 0 || newsChosen;
      case "boards": return data?.leaderboard?.on !== false;
      case "highlights": return (data?.highlights?.length ?? 0) > 0;
      case "here": return signedIn;
      default: return true;
    }
  };

  const editing = !!editor?.editing;
  const ownExtraRows = ownPanelRows(ownPanels);
  // Signed out, the own card is the sign-in card, which the page never goes without.
  const viewLayout = signedIn ? layout : signInKept(layout);
  // The own card signed in (task 102): its sections at its size, each folded by its own control —
  // a fold by hand also lets go of a saved height, so the card follows its sections again.
  const meP = viewLayout.find((p) => p.id === "me");
  const ownShape: OwnSections | undefined = signedIn && meP ? {
    sections: { ...meSections(meP, meP.h === null ? null : drawnH(meP, { signedIn: true, statusLines: 1, extraRows: ownExtraRows, me: ownFacts }, 1), ownExtraRows, ownFacts), ...ownPanels },
    onLines: onOwnLines,
    onFold: (key, folded) => { editor?.update((l) => setSize(setOption(l, "me", key, folded), "me", meP.w, null)); editor?.save?.(); },
  } : undefined;
  const own = useOwnColumn(active && signedIn, signedIn ? signedInAs : null, ownShape);
  // The profile editor and the sign-up steps are not sized by the grid: they open above it at full
  // width, and the own card's cell is left out meanwhile (the grid returns when they close).
  // Under the player (compact) too: the pane scrolls down, so nothing there needs a fixed height
  // (the own card was left out when compact was one sideways row; task 113).
  const above = signedIn && (own.view === "edit" || own.view === "steps");
  const cardShown = (id: HomeWidgetId) => (id === "me" ? !above : shown(id));
  const rootRef = useRef<HTMLDivElement>(null);
  const carriedRef = useRef<string | null>(null);
  const motion = useCardMotion(rootRef, carriedRef);
  // The editor's view of the cells as saved (before any live preview): where a card sits and how
  // many rows it takes on `cols` columns — the same function the page is drawn with.
  const saved = flowOf(viewLayout, cardShown);
  // The sign-in card's platforms: the server's read at first paint when the page had it (so the
  // card never grows when the body lands), else the body's; drawn and counted through one filter.
  const platforms = signInPlatforms !== undefined ? signInPlatforms : (data as HomeBody | null)?.platforms ?? null;
  const signInMarks = marksFor(platforms).length > 0;
  const savedFacts: CardFacts = { signedIn, editing, extraRows: ownExtraRows, signInMarks, me: ownFacts, statusLines: statusLines(data, saved.find((p) => p.id === "status")) };
  const cellAt = (id: HomeWidgetId, cols: Cols): Cell | null => cellsAt(saved, savedFacts, cols).find((c) => c.id === id) ?? null;
  const arrange = useArrange(viewLayout, editor, cardShown, rootRef, editor ? motion : null, carriedRef, editing && active, cellAt);
  const still = useMotionOff();
  const drawn = editing ? arrange.drawn : viewLayout;
  const nameOf = (id: HomeWidgetId) => cardName(id, signedIn);
  const cards = flowOf(drawn, cardShown);
  const facts: CardFacts = { signedIn, editing, extraRows: ownExtraRows, signInMarks, me: ownFacts, statusLines: statusLines(data, cards.find((p) => p.id === "status")) };
  const places = placesOf(cards, facts);

  /** The quiet fold caret on a card's title line, in normal use (a layout owner is needed). */
  const foldOf = (p: Placement): WidgetFold | undefined => {
    if (!editor || editing) return undefined;
    return {
      folded: p.folded,
      name: nameOf(p.id),
      toggle: (from) => {
        // A fold is made in normal use, with no Done to send the account's copy: send it now, or a
        // reload within the save's pause would bring the older copy back from the account.
        const go = () => { motion.request(); editor.update((l) => setFolded(l, p.id, !p.folded)); editor.save?.(); };
        // Folding: the body leaves first (short, accelerating), then the card closes and the cards
        // below glide up. Opening: the card opens and the body enters (Widget.tsx).
        if (p.folded) go();
        else exitThen(from?.closest("[data-widget]")?.querySelector("[data-card-body]"), go);
      },
    };
  };

  const body = (p: Placement) => {
    // The whole lines the card's rows hold (cardSizes.ts). VODs at their own shape draw it by
    // Home's width (null: one big still on one column, three rows on more).
    const lines = linesFor(p, facts, 2);
    const on = (k: string) => optionOn(p, k);
    switch (p.id) {
      case "me":
        return signedIn
          ? <div data-home-left="card" className="min-w-0 flex-1 flex flex-col">{own.view === "card" ? own.node : null}</div>
          : <SignInList platforms={platforms} />;
      case "status":
        return <StatusWidget status={data?.status ?? null} lastStream={data?.lastStream ?? null} loading={busy} onWatchCommunity={onWatchCommunity} nowMs={now} next={on("n")} community={on("c")} />;
      case "threads":
        return <ThreadsWidget threads={data?.threads ?? null} loading={busy} nowMs={now} count={lines} details={on("d")} pictures={on("p")} />;
      case "news":
        return <NewsWidget news={data?.news ?? null} loading={busy} onOpenNews={onOpenNews} nowMs={now} count={lines} pictures={on("p")} details={on("d")} />;
      case "vods":
        return <VodsWidget vods={data?.vods ?? null} loading={busy} selectedVodId={selectedVodId} onPickVod={onPickVod} count={p.h === null ? null : lines} pictures={on("p")} />;
      case "boards":
        return <BoardsWidget boards={data?.boards ?? null} loading={busy} live={data?.status?.live ?? false} signedIn={signedIn} hidden={data?.leaderboard?.hidden} count={lines} chips={on("c")} windows={on("w")} foldRoom={!!editor && !editing} />;
      case "highlights":
        return <HighlightsWidget highlights={data?.highlights ?? null} loading={busy} nowMs={now} count={lines} details={on("d")} />;
      case "here":
        return <HereWidget active={active} community={on("c")} />;
    }
  };

  /** A card's content choices, one control at the end of its title line in normal use (task 102):
   *  Active threads' Sort and — when the install has more than one forum, or one is chosen —
   *  Forum; News' Source when it has more than one feed, or one is chosen (a saved choice can
   *  always be changed). One write each, sent at once (no Done in normal use). */
  const choicesOf = (p: Placement): ReactNode => {
    if (!editor || editing || (p.id !== "threads" && p.id !== "news")) return undefined;
    const all = { v: "all", label: "All" };
    // No list (its read failed: the body says choicesUnknown): a saved forum or source is never
    // shown as All — those choices wait for the list; Sort stays.
    const known = !!data?.choices;
    const forums = data?.choices?.forums ?? [], feeds = data?.choices?.feeds ?? [];
    const groups: ChoiceGroup[] = [];
    if (p.id === "threads") {
      groups.push({ key: "o", label: "Sort", value: choiceOf(p, "o"), options: widgetDef("threads").choices.find((c) => c.key === "o")!.values });
      if (known && (forums.length > 1 || choiceOf(p, "f") !== "all")) groups.push({ key: "f", label: "Forum", value: choiceOf(p, "f"), options: [all, ...forums.map((f) => ({ v: f.id, label: f.name }))] });
    } else if (known && (feeds.length > 1 || choiceOf(p, "f") !== "all")) {
      groups.push({ key: "f", label: "Source", value: choiceOf(p, "f"), options: [all, ...feeds.map((f) => ({ v: f.id, label: f.name }))] });
    }
    if (!groups.length) return undefined;
    return <CardChoices name={nameOf(p.id)} groups={groups} onPick={(key, v) => { editor.update((l) => setChoice(l, p.id, key, v)); editor.save?.(); }} />;
  };

  const card = (p: Placement) => {
    const def = widgetDef(p.id);
    const me = p.id === "me";
    // The Leaderboard draws its own header (its title is the board it shows). VODs at its own
    // shape reads "Last stream" on one column; one chosen row reads it everywhere.
    const one = def.list && p.h !== null && linesFor(p, facts, 2) === 1;
    const title = me || def.ownTitle || !optionOn(p, "t") ? null : one && def.narrowTitle ? def.narrowTitle : def.title;
    const local = signedInAs?.match(/^@([^:]+):/)?.[1] ?? null;
    return (
      <Widget
        key={p.id}
        id={p.id}
        title={title}
        name={nameOf(p.id)}
        narrowTitle={def.ownShape && p.h === null ? def.narrowTitle : undefined}
        header={def.ownTitle ? null : undefined}
        tools={choicesOf(p)}
        places={places.get(p.id)!}
        whole={me && signedIn ? wholeAt(places.get(p.id)!) : undefined}
        still={still}
        folded={p.folded}
        fold={foldOf(p)}
        bare={me && signedIn}
        foldedHead={me && signedIn ? <h2 className="text-sm font-semibold text-strong truncate">{local ?? nameOf("me")}</h2> : undefined}
        headLine={me && !signedIn ? <SignInButton /> : undefined}
        edit={editing ? {
          controls: <CardControls id={p.id} arrange={arrange} name={nameOf(p.id)} />,
          name: nameOf(p.id),
          onPointerDown: arrange.onCardDown(p.id),
          onPointerMove: arrange.onMove,
          onPointerUp: arrange.onUp,
          onPointerCancel: () => arrange.end(),
        } : undefined}
      >
        {body(p)}
      </Widget>
    );
  };

  // The cells a carried or resized card will take, drawn stronger (one element, placed like a card).
  const target = editing && arrange.target ? places.get(arrange.target) : undefined;
  const lists = (
    <div className="flex flex-col gap-3 min-w-0" data-home-lists>
      {editing && editor && <EditBar editor={editor} layout={viewLayout} shown={cardShown} motion={motion} onAdded={(id) => arrange.focusAfter({ id, ctl: "grip" })} />}
      {above && <div data-home-above className="min-w-0">{own.node}</div>}
      <div data-home-grid data-editing={editing || undefined} className="min-w-0">
        {target && <div data-home-target aria-hidden style={{ "--p1": target[0], "--p2": target[1], "--p3": target[2], "--p4": target[3] } as CSSProperties} />}
        {cards.map(card)}
      </div>
      {editor && !editing && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => { motion.request(); editor.setEditing(true); }}
            className="h-6 px-2 rounded text-xs text-muted hover:text-strong hover:bg-surface-2 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright"
          >
            Edit layout
          </button>
        </div>
      )}
      {editing && <CardMenu arrange={arrange} layout={viewLayout} shown={cardShown} signedIn={signedIn} />}
      {editing && <ArrangePicker arrange={arrange} />}
      {editing && <ArrangeOverlay said={arrange.said} />}
    </div>
  );

  // The scroller is Home's size container: the grid's columns follow ITS width (the chat beside
  // Home, the splitter, a folded player), never the window's. A container query cannot match its
  // own container, so the grid is its child. No scroll anchoring on this scroller: every change of
  // the arrangement is one layout and a glide (cardMotion.ts), and the browser's own anchoring
  // would first shift the whole page by the change's height, then the cards would glide back.
  if (compact) {
    return <div className="h-full overflow-y-auto p-3 @container [overflow-anchor:none]"><div ref={rootRef} data-home-cards className={editing ? "select-none" : undefined}>{lists}</div></div>;
  }

  const header = homeHeader();
  return (
    <div className="h-full overflow-y-auto p-3 md:p-4 @container page-text-scope [overflow-anchor:none]">
      {!signedIn && (
        <header className="mb-3">
          <h2 className="text-lg font-semibold text-strong">{header.heading}</h2>
          <p className="text-sm text-secondary">{header.intro}</p>
        </header>
      )}
      {error && data !== null && <p className="text-xs text-muted mb-2">Showing the last answer; a refresh failed.</p>}
      <div ref={rootRef} data-home-cards className={editing ? "select-none" : undefined}>
        {lists}
      </div>
    </div>
  );
}
