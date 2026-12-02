"use client";
// Home's Edit layout: the mode in which the cards move, resize and change their settings. Nothing
// on Home is draggable outside it, so a scroll on a phone never moves a card by accident (folding
// a card is the one change made outside it: the quiet control on its title line, HomeView).
//
// Every move has three ways in (WCAG 2.2 SC 2.5.7): a drag (the ⠿ grip carries a card at once; on
// a touch screen a long press anywhere on a card lifts it too; its corner resizes it), the keys
// (the grip: arrows move it a step, Home/End to either end; the corner: ←/→ width, ↑/↓ rows) and
// the card's ⋯ menu, which also holds its settings, Fold and Hide. Each move is said aloud
// (aria-live).
//
// A carried card follows the pointer or the finger (a `translate` on the card itself, set per
// move — no render), the others make room for it AS IT TRAVELS (the arrangement it would land in
// is drawn live, and cardMotion.ts glides every card that moved), and letting go settles it into
// its place. Escape, or a touch the system takes (pointercancel / touchcancel), puts everything
// back. Held near the top or bottom of the page, the page scrolls on its own. Where a card would
// land is judged from the cards' LAYOUT boxes, never from where a gliding card happens to be drawn,
// so a neighbour sliding under the finger cannot flip the answer back.
//
// A resize (task 102: the grid of cells) drags the card's corner across the cells: the card takes the
// block from its first cell to the cell under the pointer, snapped cell by cell, never under its
// smallest size, and the others re-flow live through the same placement function the page is drawn
// with (gridPlace.ts); it is written once, at the release. Reaching the last column is the whole
// line. On one column a card has a height only. Cards without a list are shaped in width only. A
// size that does not change the card's width on screen keeps its saved width (a card saved three
// wide on two columns is still three when the room comes back). A tap on the corner opens the cell
// picker (CellPicker.tsx), the no-drag way (opened on the click, see onCornerClick).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { DotsSixVertical, DotsThree, ArrowsOutSimple } from "@phosphor-icons/react/dist/ssr";
import { ContextMenu, MenuItem } from "@/app/components/ContextMenu";
import {
  WIDGETS, widgetDef, flowOf, moveBy, moveTo, moveToEnd, setSize, setOption, setFolded, hideWidget, addWidget,
  positionOf, optionOn, serializeLayout,
  type CardWidth, type HomeLayout, type HomeWidgetId, type Placement,
} from "./widgetLayout";
import { layoutOf, boxOf, exitThen } from "./cardMotion";
import { clampSize } from "./cardSizes";
import { MAX_COLS, type Cell, type Cols } from "./gridPlace";
import { GAP_PX, PITCH_PX } from "./cardRows";
import { CellPicker, sizeWords } from "./CellPicker";

/** What Edit layout needs from the page's layout owner (useHomeLayout). */
export type HomeEditor = {
  editing: boolean;
  setEditing: (on: boolean) => void;
  update: (fn: (l: HomeLayout) => HomeLayout) => void;
  reset: () => void;
  saveForEveryone: () => Promise<boolean>;
  clearSite: () => Promise<boolean>;
  hasOwn: boolean;
  siteSet: boolean;
  /** Offers Use for everyone (the write checks again). */
  isAdmin: boolean;
  signedIn: boolean;
  /** Send the account's copy now (a change made outside Edit layout has no Done to flush it). */
  save?: () => void;
};

/** What the cards' motion (cardMotion.ts useCardMotion) offers Edit layout. */
export type CardMotion = { request: () => void; settle: (id: string, x: number, y: number) => void };

// How long after a keyboard or menu action focus may still be put back: the hide's exit fade
// (--anim-fast, 150 ms) is the longest wait before its commit, plus a margin for a busy frame.
const FOCUS_BACK_MS = 400;
/** Focus in a text field (the chat box, a search, any input): never taken from there. */
const typing = (el: HTMLElement) => el.isContentEditable || el.matches("input, textarea, select");
const DRAG_SLOP_PX = 4;
// The page scrolls while a carried card is held this close to the top or bottom of it, faster the
// deeper in (up to EDGE_SPEED_PX a frame).
const EDGE_SCROLL_PX = 48;
const EDGE_SPEED_PX = 12;
// A long press lifts a card on a touch screen: the same 350 ms and 10 px as every long press on the
// site (useLongPress.ts). Its own timer, not that hook: the press continues into a pointer drag
// with capture, which a touch-event hook cannot hand over.
const LIFT_MS = 350;
const LIFT_SLOP_PX = 10;

/** The words for a card. The own card is "Sign-in card" to someone signed out. */
export function cardName(id: HomeWidgetId, signedIn = true): string {
  return id === "me" && !signedIn ? "Sign-in card" : widgetDef(id).title;
}

type Drop = { id: HomeWidgetId; side: "before" | "after" };
type Resize = { id: HomeWidgetId; w: CardWidth; h: number | null };
/** A new width that is the same on screen as the card has now (`drawnW` columns) keeps the saved
 *  one: a card saved wider than the line, or grown into the line's end, is not rewritten by a
 *  change of its rows (Review Focus 5; the design's "whole line is its own saved value"). */
function keepW(next: CardWidth, drawnW: number, cols: Cols, saved: CardWidth): CardWidth {
  const onScreen = next === "f" ? cols : Math.min(next, cols);
  return onScreen === drawnW ? saved : next;
}
/** Where a card sits on `cols` columns (HomeView: the placement it is drawn with). */
export type CellAt = (id: HomeWidgetId, cols: Cols) => Cell | null;

/** The column count Home's grid has now, as its stylesheet decided it (--home-cols): the editor's
 *  only source, so it can never disagree with what is drawn, at any text size. */
function colsNow(from: Element | null): Cols {
  const grid = from?.closest("[data-home-cards]")?.querySelector<HTMLElement>("[data-home-grid]") ?? from?.querySelector?.<HTMLElement>("[data-home-grid]") ?? null;
  const n = grid ? parseInt(window.getComputedStyle(grid).getPropertyValue("--home-cols"), 10) : NaN;
  return (n >= 1 && n <= MAX_COLS ? n : 1) as Cols;
}

/** The grid's cell pitch now (px): a column and its gap, a row and its gap. */
function pitchOf(grid: HTMLElement, cols: Cols): { left: number; top: number; col: number; row: number } {
  const r = grid.getBoundingClientRect();
  const rowPx = parseFloat(window.getComputedStyle(grid).gridAutoRows);
  return { left: r.left, top: r.top, col: (r.width + GAP_PX) / cols, row: rowPx > 0 ? rowPx + GAP_PX : PITCH_PX };
}

/** Where a carried card lands for a point (root coordinates), judged from the flow cards' layout
 *  boxes: the card the point is over and which half of it (left/right, or top/bottom for a card
 *  alone on its line); below every card = after the last, above every card = before the first;
 *  over the carried card's own place, or anywhere else, null (keep the answer it has). */
function dropFor(
  boxes: ReadonlyArray<{ id: HomeWidgetId; x: number; y: number; w: number; h: number }>,
  px: number, py: number, carried: HomeWidgetId, flowW: number,
): Drop | null {
  const others = boxes.filter((b) => b.id !== carried);
  if (!others.length) return null;
  const over = boxes.find((b) => px >= b.x && px < b.x + b.w && py >= b.y && py < b.y + b.h);
  if (over && over.id !== carried) {
    const alone = over.w >= flowW - 1;
    const before = alone ? py < over.y + over.h / 2 : px < over.x + over.w / 2;
    return { id: over.id, side: before ? "before" : "after" };
  }
  if (over) return null;
  const top = Math.min(...others.map((b) => b.y));
  const bottom = Math.max(...others.map((b) => b.y + b.h));
  if (py >= bottom) return { id: others[others.length - 1]!.id, side: "after" };
  if (py < top) return { id: others[0]!.id, side: "before" };
  return null;
}


/** The box Home's menus stay in: the pane's own scroller (on a phone: under the tab bar, above the
 *  dock), cut to the visible viewport by ContextMenu. */
function paneBox(from: Element | null) {
  const s = from?.closest<HTMLElement>(".overflow-y-auto");
  if (!s) return null;
  const r = s.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
}

type Gesture = {
  kind: "move" | "resize"; id: HomeWidgetId; pointerId: number; x: number; y: number; moved: boolean;
  /** Where in the card the pointer took it (px from its top-left), so the card stays under it. */
  grabX: number; grabY: number;
  /** A resize: the columns now, the card's first cell, the grid's pitch. */
  cols: Cols; cell: Cell | null; pitch: ReturnType<typeof pitchOf> | null; grid: HTMLElement | null; start: Placement;
  scroller: HTMLElement | null; card: HTMLElement | null;
  /** The follow `translate` set on the carried card now (kept here: never read back from style). */
  tx: number; ty: number;
  /** The flow cards' layout boxes (root coordinates) the drop is judged against: read once at the
   *  lift and again only after the arrangement changes (a scroll moves the root with them). */
  boxes: { list: { id: HomeWidgetId; x: number; y: number; w: number; h: number }[]; flowW: number } | null;
};

/** Which control a keyboard or menu change came from, so focus is put back on it (or, when the card
 *  went away, on a neighbor) after the change commits. */
type FocusBack = { id: HomeWidgetId; ctl: "grip" | "menu" | "corner" } | { gone: HomeWidgetId; next: HomeWidgetId | null; prev: HomeWidgetId | null };

export function useArrange(
  layout: HomeLayout, editor: HomeEditor | undefined, shown: (id: HomeWidgetId) => boolean,
  rootRef: RefObject<HTMLElement | null>, motion: CardMotion | null, carriedRef: { current: string | null },
  /** Edit layout is on AND the pane is on screen: when it goes false mid-gesture (Done, Escape out
   *  of the mode, another tab), the gesture ends at once with nothing written. */
  live: boolean,
  /** Where each card sits as saved (HomeView). */
  cellAt: CellAt = () => null,
) {
  const [drag, setDrag] = useState<{ id: HomeWidgetId; drop: Drop | null } | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  const [menu, setMenu] = useState<{ id: HomeWidgetId; x: number; y: number; cols: Cols; within: ReturnType<typeof paneBox> } | null>(null);
  const [said, setSaid] = useState("");
  // The corner was dragged since it was pressed: the click that follows the release is not a tap.
  const dragged = useRef(false);
  const [picker, setPicker] = useState<{ id: HomeWidgetId; cols: Cols; x: number; y: number; within: ReturnType<typeof paneBox> } | null>(null);
  // The gesture's latest answer, read at the drop (state is for drawing it).
  const dropRef = useRef<Drop | null>(null);
  const resizeRef = useRef<Resize | null>(null);
  const pointAt = useRef({ x: 0, y: 0 });
  const gesture = useRef<Gesture | null>(null);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const scrollLoop = useRef<number | null>(null);
  const update = editor?.update;
  const signedIn = editor?.signedIn ?? true;
  const focusBack = useRef<(FocusBack & { at: number }) | null>(null);
  const focusLapse = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disarm = () => {
    focusBack.current = null;
    if (focusLapse.current !== null) clearTimeout(focusLapse.current);
    focusLapse.current = null;
  };
  // After a keyboard or menu change commits (a reorder can re-insert the focused card; the own
  // card moving between the side column and the flow remounts it): focus its same control again.
  // A card that went away (Hide) hands focus to the next card's ⋯ button, else the previous one's,
  // else Add a card (review 3).
  // ONLY right after the action (second review 1: a key that changed nothing left it armed, and the
  // next poll's re-render pulled focus out of the chat box mid-word). So: a change that changes
  // nothing arms nothing; an armed one lapses FOCUS_BACK_MS after the action, by a timer (a Hide
  // whose fade never finishes — a hidden tab — leaves nothing behind) and by its own clock (a
  // throttled timer cannot stretch it); and it never takes focus out of a text field.
  useLayoutEffect(() => {
    const f = focusBack.current, root = rootRef.current;
    if (!f || !root) return;
    const now = document.activeElement;
    if (performance.now() - f.at > FOCUS_BACK_MS || (now instanceof HTMLElement && typing(now))) { disarm(); return; }
    const pick = (id: HomeWidgetId | null, ctl: string) => (id ? root.querySelector<HTMLElement>(`[data-widget="${id}"] [data-ctl="${ctl}"]`) : null);
    let el: HTMLElement | null;
    if ("gone" in f) {
      if (root.querySelector(`[data-widget="${f.gone}"]`)) return; // not gone yet (the fade is still running)
      el = pick(f.next, "menu") ?? pick(f.prev, "menu") ?? root.querySelector<HTMLElement>("[data-ctl='add']");
    } else el = pick(f.id, f.ctl);
    disarm();
    if (el && document.activeElement !== el) el.focus();
  });
  useEffect(() => () => { if (focusLapse.current !== null) clearTimeout(focusLapse.current); }, []);
  /** Put focus back after this change commits. `fn` = the change: when it changes nothing (a key at
   *  the end of the line, a corner at its widest), nothing is armed — nothing will commit. */
  const focusAfter = (f: FocusBack, fn?: (l: HomeLayout) => HomeLayout) => {
    disarm();
    if (fn && serializeLayout(fn(layout)) === serializeLayout(layout)) return;
    focusBack.current = { ...f, at: performance.now() };
    focusLapse.current = setTimeout(disarm, FOCUS_BACK_MS);
  };

  /** Whether a card takes a height from the person here: every list card and the own card — but
   *  never the sign-in card (signed out it has its own fixed height). */
  const sizedFor = (id: HomeWidgetId) => widgetDef(id).sized && !(id === "me" && !signedIn);
  /** Rows a card is drawn taller in Edit layout than its saved height: the signed-in own card wears
   *  a frame and its controls there (cardSizes.ts drawnH). Never part of what is saved. */
  const editRows = (id: HomeWidgetId) => (id === "me" && signedIn ? 1 : 0);

  const say = useCallback((l: HomeLayout, id: HomeWidgetId) => {
    const at = positionOf(l, id, shown);
    if (at.at > 0) setSaid(`${cardName(id, signedIn)}: ${at.at} of ${at.of}`);
  }, [shown, signedIn]);

  const apply = useCallback((fn: (l: HomeLayout) => HomeLayout, id: HomeWidgetId) => {
    if (!update) return;
    motion?.request();
    update(fn);
    say(fn(layout), id);
  }, [update, say, layout, motion]);

  /** The carried card as the page has it now. The own card carried from beside the cards into the
   *  flow (or back) REMOUNTS under another parent (second review 2: the gesture kept the detached
   *  element — the card in the page was not lifted, stayed in its slot, and at the release glided
   *  in from the screen's corner). So the card is found again by its id whenever the one held is
   *  no longer in the page: the lift (attribute, fill) moves onto it and the follow starts over on
   *  it. One `isConnected` check per call; the lookup only after a remount. */
  const adopt = useCallback((g: Gesture) => {
    if (g.card?.isConnected) return;
    const now = rootRef.current?.querySelector<HTMLElement>(`[data-widget="${g.id}"]`) ?? null;
    if (!now) return;
    if (g.card) undress(g.card);
    g.card = now;
    g.tx = 0; g.ty = 0;
    if (g.kind === "move" && g.moved) dress(now);
  }, [rootRef]);

  /** The carried card's place under the pointer: its follow `translate` against its layout box —
   *  ONE card read (its own box, scale-free) and the root's, per move (review 5). `base` is the
   *  root's rect when the caller already has it. */
  const follow = useCallback((base?: DOMRect) => {
    const g = gesture.current, root = rootRef.current;
    if (!g || g.kind !== "move" || !g.moved || !root) return;
    adopt(g);
    if (!g.card) return;
    const b = base ?? root.getBoundingClientRect();
    const box = boxOf(g.card, b, { x: g.tx, y: g.ty });
    g.tx = pointAt.current.x - b.left - g.grabX - box.x;
    g.ty = pointAt.current.y - b.top - g.grabY - box.y;
    g.card.style.translate = `${g.tx}px ${g.ty}px`;
  }, [rootRef, adopt]);

  /** The arrangement a carried card would land in, from the pointer — drawn live. Judged against
   *  the boxes read at the lift or after the last change of the arrangement; no card is read here. */
  const aim = useCallback((base?: DOMRect) => {
    const g = gesture.current, root = rootRef.current;
    if (!g || g.kind !== "move" || !g.moved || !root) return;
    if (!g.boxes) {
      const flow = root.querySelector<HTMLElement>("[data-home-grid]");
      g.boxes = {
        list: [...layoutOf(root)].filter(([, b]) => b.el.closest("[data-home-grid]")).map(([id, b]) => ({ id: id as HomeWidgetId, x: b.x, y: b.y, w: b.w, h: b.h })),
        flowW: flow?.offsetWidth ?? 0,
      };
    }
    const b = base ?? root.getBoundingClientRect();
    const d = dropFor(g.boxes.list, pointAt.current.x - b.left, pointAt.current.y - b.top, g.id, g.boxes.flowW);
    if (!d) return;
    const was = dropRef.current;
    if (was?.id === d.id && was.side === d.side) return;
    dropRef.current = d;
    motion?.request();
    setDrag({ id: g.id, drop: d });
  }, [rootRef, motion]);

  // After a live re-arrangement commits, the carried card is placed under the pointer again (found
  // again first, if that commit remounted it: follow → adopt), and the boxes the drop is judged
  // against are read again (once, at the next move).
  useLayoutEffect(() => {
    if (!drag) return;
    if (gesture.current) gesture.current.boxes = null;
    follow();
  }, [drag, follow]);

  const stopScroll = () => { if (scrollLoop.current !== null) cancelFrame(scrollLoop.current); scrollLoop.current = null; };
  // Held near an edge, the page scrolls on its own (not only while the pointer moves), and the
  // carried card and the arrangement follow the scroll.
  const runScroll = useCallback(() => {
    if (scrollLoop.current !== null) return;
    const tick = () => {
      scrollLoop.current = null;
      const g = gesture.current;
      if (!g || g.kind !== "move" || !g.moved || !g.scroller) return;
      const s = g.scroller.getBoundingClientRect();
      if (s.height <= 0) return;
      const y = pointAt.current.y;
      const depth = y < s.top + EDGE_SCROLL_PX ? -(s.top + EDGE_SCROLL_PX - y) : y > s.bottom - EDGE_SCROLL_PX ? y - (s.bottom - EDGE_SCROLL_PX) : 0;
      if (!depth) return;
      g.scroller.scrollBy(0, Math.sign(depth) * Math.ceil(EDGE_SPEED_PX * Math.min(1, Math.abs(depth) / EDGE_SCROLL_PX)));
      const base = rootRef.current?.getBoundingClientRect();
      follow(base);
      aim(base);
      scrollLoop.current = frame(tick);
    };
    scrollLoop.current = frame(tick);
  }, [follow, aim, rootRef]);

  const unblockTouch = useRef<(() => void) | null>(null);
  // A carried card's element moves in the DOM as the others make room, and a move releases its
  // pointer capture (lostpointercapture): from then on the pointer's events land wherever the
  // finger is — on a phone the release was measured landing on <html>, the drag never ended and
  // the card stayed lifted. So a gesture's moves and its release are heard on the window, for its
  // own pointer only, from the press to the release; the elements' handlers do not handle them.
  const unlisten = useRef<(() => void) | null>(null);
  const handlers = useRef<{ track: (e: { clientX: number; clientY: number; pointerId: number }) => void; finish: () => void } | null>(null);
  /** End a gesture. `landed` false = put everything back (Escape, a stolen touch, no target). */
  const end = useCallback(() => {
    const g = gesture.current;
    if (g) adopt(g);
    if (press.current) { clearTimeout(press.current.timer); press.current = null; }
    stopScroll();
    unblockTouch.current?.();
    unblockTouch.current = null;
    unlisten.current?.();
    unlisten.current = null;
    if (g?.kind === "move" && g.moved && g.card && rootRef.current) {
      // Settle from where it is drawn now (its follow included, its lift's scale not: the scale
      // goes back on its own) into whatever place the next commit gives it.
      const at = boxOf(g.card, rootRef.current.getBoundingClientRect(), { x: 0, y: 0 });
      undress(g.card);
      motion?.settle(g.id, at.x, at.y);
    }
    gesture.current = null;
    carriedRef.current = null;
    dropRef.current = null;
    resizeRef.current = null;
    if (g?.kind === "resize") motion?.request();
    setDrag(null);
    setResize(null);
  }, [rootRef, motion, carriedRef, adopt]);

  // Escape ends a drag or a resize with nothing changed: one listener per gesture (not per drop
  // change or render — review 5).
  const busy = !!drag || !!resize;
  useEffect(() => {
    if (!busy) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") end(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, end]);
  // The drop boxes go stale when the page changes under a carried card without a re-arrangement of
  // ours: the pane resized, or a card appeared or went away (a poll, the account's layout arriving).
  // They are read again at the next move (second review 4: judged against old positions, a drop
  // could land beside a card that had moved or was gone).
  useEffect(() => {
    const root = rootRef.current;
    if (!busy || !root) return;
    const stale = () => { if (gesture.current) gesture.current.boxes = null; };
    const ro = window.ResizeObserver ? new window.ResizeObserver(stale) : null;
    ro?.observe(root);
    const flow = root.querySelector("[data-home-grid]");
    const mo = flow && window.MutationObserver ? new window.MutationObserver(stale) : null;
    if (flow) mo?.observe(flow, { childList: true });
    return () => { ro?.disconnect(); mo?.disconnect(); };
  }, [busy, rootRef]);
  // Edit layout left (or the pane gone) mid-gesture: the gesture ends at once and writes nothing;
  // every listener, timer, frame loop and the touchmove block go with it (review 4).
  useEffect(() => { if (!live && (gesture.current || press.current)) end(); }, [live, end]);
  // A layout that arrives while a card is carried or resized (the account's copy from another
  // device; this page writes only at the release, after the gesture has ended): the gesture ends at
  // once with nothing written, and the arriving layout is what is drawn (Review Focus 4).
  const savedNow = serializeLayout(layout);
  const savedWas = useRef(savedNow);
  useEffect(() => {
    if (savedWas.current === savedNow) return;
    savedWas.current = savedNow;
    if (gesture.current || press.current) end();
    setPicker(null);
  }, [savedNow, end]);
  // A stolen touch (the system took the gesture) ends it too; touchcancel can arrive without a
  // pointercancel on some browsers (project memory: the long-press touchcancel lesson).
  useEffect(() => {
    const onCancel = () => { if (gesture.current || press.current) end(); };
    window.addEventListener("touchcancel", onCancel);
    return () => window.removeEventListener("touchcancel", onCancel);
  }, [end]);
  useEffect(() => () => { stopScroll(); unblockTouch.current?.(); unlisten.current?.(); if (press.current) clearTimeout(press.current.timer); }, []);

  const start = (kind: "move" | "resize", id: HomeWidgetId, el: HTMLElement, e: { clientX: number; clientY: number; pointerId: number }) => {
    const card = el.closest<HTMLElement>("[data-widget]");
    const p = layout.find((x) => x.id === id)!;
    const cols = colsNow(card);
    const grid = card?.closest<HTMLElement>("[data-home-grid]") ?? null;
    const cr = card?.getBoundingClientRect();
    pointAt.current = { x: e.clientX, y: e.clientY };
    dropRef.current = null;
    resizeRef.current = null;
    gesture.current = {
      kind, id, pointerId: e.pointerId, x: e.clientX, y: e.clientY, moved: false,
      grabX: cr ? e.clientX - cr.left : 0, grabY: cr ? e.clientY - cr.top : 0,
      cols, cell: kind === "resize" ? cellAt(id, cols) : null, pitch: kind === "resize" && grid ? pitchOf(grid, cols) : null, grid, start: p,
      scroller: card?.closest<HTMLElement>(".overflow-y-auto") ?? null,
      card: card ?? null,
      tx: 0, ty: 0, boxes: null,
    };
    unlisten.current?.();
    const pid = e.pointerId;
    const mv = (ev: globalThis.PointerEvent) => { if (ev.pointerId === pid) handlers.current?.track(ev); };
    const up = (ev: globalThis.PointerEvent) => { if (ev.pointerId === pid) handlers.current?.finish(); };
    const cancel = (ev: globalThis.PointerEvent) => { if (ev.pointerId === pid) end(); };
    window.addEventListener("pointermove", mv, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    unlisten.current = () => {
      window.removeEventListener("pointermove", mv, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  };

  const begin = (kind: "move" | "resize", id: HomeWidgetId) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // One gesture at a time: a second finger on another grip or corner while one is live is
    // ignored (review 2: it replaced the live one and left that card lifted for good). A long
    // press still waiting on a card gives way to the grip.
    if (gesture.current) return;
    if (press.current) { clearTimeout(press.current.timer); press.current = null; }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragged.current = false;
    start(kind, id, e.currentTarget, e);
  };

  const lift = (g: Gesture) => {
    g.moved = true;
    carriedRef.current = g.id;
    if (g.card) dress(g.card);
    setDrag({ id: g.id, drop: null });
    follow();
  };

  /** A pointer move on an element: only a long press still waiting cares (the finger moved: it is
   *  a scroll). A gesture's own moves are heard on the window (start). */
  const onMove = (e: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (p && !gesture.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LIFT_SLOP_PX) { clearTimeout(p.timer); press.current = null; }
  };

  /** The size a pointer at (x, y) asks for: the block from the card's first cell to the cell under
   *  the pointer, within what the card can take (clampSize). */
  const sizeAt = (g: Gesture, x: number, y: number): Resize | null => {
    if (!g.cell || !g.pitch) return null;
    // Where the grid is NOW: a wheel scroll or a pane resize mid-drag moves it under the pointer
    // (one read per move; the row height is the stylesheet's, read once at the press).
    if (g.grid?.isConnected) {
      const r = g.grid.getBoundingClientRect();
      g.pitch = { ...g.pitch, left: r.left, top: r.top, col: (r.width + GAP_PX) / g.cols };
    }
    const col = Math.max(1, Math.min(g.cols, Math.floor((x - g.pitch.left) / g.pitch.col) + 1));
    const row = Math.max(1, Math.floor((y - g.pitch.top) / g.pitch.row) + 1);
    const c = clampSize(g.id, col - g.cell.col + 1, row - g.cell.row + 1 - editRows(g.id), g.cols, g.start.w);
    return { id: g.id, w: keepW(c.w, g.cell.w, g.cols, g.start.w), h: sizedFor(g.id) ? c.h ?? g.start.h : g.start.h };
  };

  /** Write a size (the release of a drag, a key, the cell picker) and say it. */
  const resizeTo = (r: Resize) => {
    update?.((l) => setSize(l, r.id, r.w, r.h));
    setSaid(`${cardName(r.id, signedIn)}: ${sizeWords(r.w, sizedFor(r.id) ? r.h : null)}`);
  };

  const track = (e: { clientX: number; clientY: number; pointerId: number }) => {
    const g = gesture.current;
    if (!live) return;
    if (!g || e.pointerId !== g.pointerId) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
    pointAt.current = { x: e.clientX, y: e.clientY };
    if (g.kind === "move") {
      if (!g.moved) lift(g);
      follow();
      aim();
      runScroll();
      return;
    }
    g.moved = true;
    dragged.current = true;
    const r = sizeAt(g, e.clientX, e.clientY);
    const was = resizeRef.current;
    if (r && (!was || was.w !== r.w || was.h !== r.h)) { resizeRef.current = r; motion?.request(); setResize(r); }
  };

  /** A release on an element: a press that never lifted ends here; a gesture's own release is heard
   *  on the window (start). */
  const onUp = () => { if (!gesture.current) end(); };

  /** The picker: the card's size as drawn, beside its corner. Nothing to pick (a card without a
   *  list on one column): it does not open. */
  const openPicker = (id: HomeWidgetId, corner: HTMLElement | null) => {
    const cols = colsNow(corner);
    if (cols === 1 && !sizedFor(id)) return;
    const r = corner?.getBoundingClientRect();
    setPicker({ id, cols, x: r ? r.right : 0, y: r ? r.bottom : 0, within: paneBox(corner) });
  };

  const finish = () => {
    const g = gesture.current;
    const d = dropRef.current;
    const r = resizeRef.current;
    end();
    if (!g?.moved || !live) return;
    if (g.kind === "move" && d) apply((l) => moveTo(l, g.id, d.id, d.side), g.id);
    // A release at the size the card had writes nothing (a drag out and back is no change).
    const same = (x: Resize) => x.w === g.start.w && (x.h === g.start.h || (g.start.h === null && g.cell !== null && x.h === g.cell.h - editRows(g.id)));
    if (g.kind === "resize" && r && !same(r)) resizeTo(r);
  };

  useLayoutEffect(() => { handlers.current = { track, finish }; });

  /** A touch screen: a long press anywhere on a card (outside its buttons) lifts it. Until then the
   *  finger scrolls the page as always; once lifted, the page stops scrolling under it. */
  const onCardDown = (id: HomeWidgetId) => (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "touch" || gesture.current) return;
    if ((e.target as HTMLElement).closest("button, a")) return;
    const el = e.currentTarget, pointerId = e.pointerId, touched = e.target;
    const at = { clientX: e.clientX, clientY: e.clientY, pointerId };
    if (press.current) clearTimeout(press.current.timer);
    press.current = {
      x: e.clientX, y: e.clientY,
      timer: setTimeout(() => {
        press.current = null;
        if (gesture.current) return; // another gesture began meanwhile: it keeps the floor
        start("move", id, el, at);
        try { el.setPointerCapture?.(pointerId); } catch { /* the pointer is already gone */ }
        // The page stops scrolling under the lifted card: its touchmoves are blocked on the window
        // AND on the element the finger first touched. A touch keeps its first target for life,
        // and when that element leaves the page (the own card carried out of its column remounts),
        // its touchmoves no longer reach the window: measured on a phone, the browser then took
        // the next move as a scroll and canceled the drag (second review 2).
        const block = (ev: TouchEvent) => { if (ev.cancelable) ev.preventDefault(); };
        window.addEventListener("touchmove", block, { passive: false });
        touched.addEventListener("touchmove", block as EventListener, { passive: false });
        unblockTouch.current = () => {
          window.removeEventListener("touchmove", block);
          touched.removeEventListener("touchmove", block as EventListener);
        };
        lift(gesture.current!);
      }, LIFT_MS),
    };
  };

  const onGripKey = (id: HomeWidgetId) => (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
    if (step) { e.preventDefault(); const fn = (l: HomeLayout) => moveBy(l, id, step, shown); focusAfter({ id, ctl: "grip" }, fn); apply(fn, id); return; }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      focusAfter({ id, ctl: "grip" }, (l) => moveToEnd(l, id, e.key === "Home" ? "first" : "last", shown));
      apply((l) => moveToEnd(l, id, e.key === "Home" ? "first" : "last", shown), id);
    }
  };

  /** The card's size as drawn on `cols` columns: its width there and its rows. */
  const shapeOf = (id: HomeWidgetId, cols: Cols) => {
    const p = layout.find((x) => x.id === id);
    const cell = cellAt(id, cols);
    return p && cell ? { p, cell } : null;
  };

  /** A click on the corner that was not the end of a drag (a tap, a mouse click, a screen reader's
   *  activation): the cell picker, beside it. Opened on the click, never on the release: on a touch
   *  screen the click comes after the release, and a picker already open under the finger took it
   *  as a pick (measured on the pair's phone run). */
  const onCornerClick = (id: HomeWidgetId) => (e: { currentTarget: HTMLElement }) => {
    if (dragged.current) { dragged.current = false; return; }
    openPicker(id, e.currentTarget);
  };

  const onCornerKey = (id: HomeWidgetId) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(id, e.currentTarget); return; }
    const cols = colsNow(e.currentTarget);
    const s0 = shapeOf(id, cols);
    if (!s0) return;
    const { p, cell } = s0;
    let next: Resize | null = null;
    // ←/→ the width in columns (none on one column), ↑/↓ the rows (cards that take a height).
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && cols > 1) {
      const c = clampSize(id, cell.w + (e.key === "ArrowRight" ? 1 : -1), cell.h, cols, p.w);
      next = { id, w: keepW(c.w, cell.w, cols, p.w), h: p.h };
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && sizedFor(id)) {
      const c = clampSize(id, cell.w, cell.h - editRows(id) + (e.key === "ArrowDown" ? 1 : -1), cols, p.w);
      next = { id, w: p.w, h: c.h };
    }
    if (!next) return;
    e.preventDefault();
    const r = next;
    if (r.w === p.w && r.h === p.h) return; // at its widest, narrowest, tallest or smallest: nothing
    focusAfter({ id, ctl: "corner" }, (l) => setSize(l, id, r.w, r.h));
    motion?.request();
    resizeTo(r);
  };

  const openMenu = (id: HomeWidgetId) => (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ id, x: r.left, y: r.bottom, cols: colsNow(e.currentTarget), within: paneBox(e.currentTarget) });
  };

  /** The cell picker of the card it was opened on: what it shows (HomeView draws it in Edit layout,
   *  ArrangePicker), and its two ways out. */
  const pickerCard = picker ? layout.find((x) => x.id === picker.id) : undefined;
  const pickerCell = picker ? cellAt(picker.id, picker.cols) : null;
  const pickerProps = picker && pickerCard && pickerCell ? {
    cols: picker.cols, w: pickerCell.w, h: sizedFor(picker.id) ? pickerCell.h - editRows(picker.id) : null, minH: widgetDef(picker.id).minH,
    name: cardName(picker.id, signedIn), at: { x: picker.x, y: picker.y }, within: picker.within,
  } : null;
  // A picker whose card went away (a poll, a hidden card) closes for good: it never comes back by
  // itself when the card returns. Adjusted during render (React's pattern for state derived from
  // what is drawn), so no frame shows a stale picker.
  if (picker && !pickerProps) setPicker(null);
  const closePicker = () => {
    const id = picker?.id;
    setPicker(null);
    if (id) rootRef.current?.querySelector<HTMLElement>(`[data-widget="${id}"] [data-ctl="corner"]`)?.focus({ preventScroll: true });
  };
  const pickSize = (w: number, h: number) => {
    if (!picker || !pickerCard || !pickerCell) return;
    const c = clampSize(picker.id, w, h, picker.cols, pickerCard.w);
    const r = { id: picker.id, w: keepW(c.w, pickerCell.w, picker.cols, pickerCard.w), h: sizedFor(picker.id) ? c.h : pickerCard.h };
    focusAfter({ id: picker.id, ctl: "corner" }, (l) => setSize(l, r.id, r.w, r.h));
    motion?.request();
    resizeTo(r);
    closePicker();
  };

  /** The layout as drawn right now: a resize in progress shows its snapped size; a carried card
   *  shows the arrangement it would land in. */
  let drawn: HomeLayout = layout;
  if (resize) drawn = drawn.map((p) => (p.id === resize.id ? { ...p, w: resize.w, h: resize.h } : p));
  if (drag?.drop) drawn = moveTo(drawn, drag.id, drag.drop.id, drag.drop.side);
  /** The card whose cells are drawn stronger: the one carried or resized. */
  const target = resize?.id ?? (drag?.drop ? drag.id : null);

  return { drag, resize, menu, said, drawn, target, pickerProps, pickSize, closePicker, begin, onCardDown, onMove, onUp, end, onGripKey, onCornerKey, onCornerClick, cancelDrag: () => { dragged.current = false; }, openMenu, closeMenu: () => setMenu(null), apply, focusAfter };
}

/** A lifted card's look: raised (data-lifted), and — carried over the other cards it must hide
 *  them, while the card surfaces are see-through over the page — its own surface over the solid
 *  canvas (a fill, never animated). */
function dress(el: HTMLElement): void {
  el.setAttribute("data-lifted", "");
  el.style.background = "linear-gradient(var(--color-surface-3), var(--color-surface-3)), var(--color-canvas)";
}
function undress(el: HTMLElement): void {
  el.removeAttribute("data-lifted");
  el.style.background = "";
  el.style.translate = "";
}

// A frame where the page has one (a browser always does; the test DOM may not).
const hasFrames = () => typeof window.requestAnimationFrame === "function";
const frame = (f: () => void): number => (hasFrames() ? window.requestAnimationFrame(f) : window.setTimeout(f, 16));
const cancelFrame = (id: number) => { if (hasFrames()) window.cancelAnimationFrame(id); else window.clearTimeout(id); };

export type Arrange = ReturnType<typeof useArrange>;

/** A card's own controls in Edit layout: the grip, its name, its ⋯ menu, and the resize corner. */
export function CardControls({ id, arrange, name }: { id: HomeWidgetId; arrange: Arrange; name: string }) {
  const btn = "h-6 min-w-6 inline-flex items-center justify-center rounded text-secondary hover:text-strong hover:bg-surface-3 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright";
  // A gesture's own moves and release are heard on the window (useArrange start); a cancel ends it.
  const pointer = { onPointerCancel: () => { arrange.cancelDrag(); arrange.end(); } };
  return (
    <>
      <div className="flex items-center gap-1 -mt-1 -mx-1" data-card-controls>
        <button
          type="button"
          aria-label={`Move ${name}`}
          data-ctl="grip"
          className={`${btn} touch-none cursor-grab active:cursor-grabbing`}
          onPointerDown={arrange.begin("move", id)}
          onKeyDown={arrange.onGripKey(id)}
          {...pointer}
        >
          <DotsSixVertical size={16} weight="bold" aria-hidden />
        </button>
        <span className="text-xs text-muted truncate flex-1">{name}</span>
        <button type="button" data-ctl="menu" aria-label={`${name} settings`} aria-haspopup="menu" className={btn} onClick={arrange.openMenu(id)}>
          <DotsThree size={16} weight="bold" aria-hidden />
        </button>
      </div>
      <button
        type="button"
        aria-label={`Resize ${name}`}
        data-ctl="corner"
        className={`${btn} absolute bottom-0.5 right-0.5 z-10 touch-none cursor-nwse-resize bg-surface-2`}
        onPointerDown={arrange.begin("resize", id)}
        onKeyDown={arrange.onCornerKey(id)}
        onClick={arrange.onCornerClick(id)}
        {...pointer}
      >
        <ArrowsOutSimple size={14} weight="bold" aria-hidden />
      </button>
    </>
  );
}

/** The ⋯ menu of one card: moves (the no-drag way), its look switches, Fold, Hide (never for the
 *  sign-in card: signed out, a way to sign in is always on the page). Its size is its corner's. */
export function CardMenu({ arrange, layout, shown, signedIn }: { arrange: Arrange; layout: HomeLayout; shown: (id: HomeWidgetId) => boolean; signedIn: boolean }) {
  const m = arrange.menu;
  if (!m) return null;
  const p = layout.find((x) => x.id === m.id);
  if (!p) return null;
  const def = widgetDef(p.id);
  const run = (fn: (l: HomeLayout) => HomeLayout) => () => { arrange.closeMenu(); arrange.focusAfter({ id: p.id, ctl: "menu" }, fn); arrange.apply(fn, p.id); };
  const card = () => document.querySelector(`[data-widget="${p.id}"]`);
  const check = (on: boolean, label: ReactNode) => (
    <><span aria-hidden className="w-3 text-center">{on ? "✓" : ""}</span>{label}<span className="sr-only">{on ? " (on)" : " (off)"}</span></>
  );
  const head = "px-4 pt-2 pb-1 text-2xs uppercase tracking-wide text-muted";
  return (
    <ContextMenu x={m.x} y={m.y} onClose={arrange.closeMenu} minWidth={200} within={m.within}>
      <MenuItem onClick={run((l) => moveBy(l, p.id, -1, shown))}>Move earlier</MenuItem>
      <MenuItem onClick={run((l) => moveBy(l, p.id, 1, shown))}>Move later</MenuItem>
      <MenuItem onClick={run((l) => moveToEnd(l, p.id, "first", shown))}>Move to the top</MenuItem>
      <MenuItem onClick={run((l) => moveToEnd(l, p.id, "last", shown))}>Move to the end</MenuItem>
      {def.options.length > 0 && <div className={head} aria-hidden>Show</div>}
      {def.options.map((o) => (
        <MenuItem key={o.key} onClick={run((l) => setOption(l, p.id, o.key, !optionOn(p, o.key)))}>{check(optionOn(p, o.key), o.label)}</MenuItem>
      ))}
      <MenuItem onClick={run((l) => setFolded(l, p.id, !p.folded))} className="border-t border-edge">{p.folded ? "Open card" : "Fold to its title"}</MenuItem>
      {(p.id !== "me" || signedIn) && (
        <MenuItem onClick={() => {
          arrange.closeMenu();
          const seq = flowOf(layout, shown).map((x) => x.id), i = seq.indexOf(p.id);
          arrange.focusAfter({ gone: p.id, next: seq[i + 1] ?? null, prev: i > 0 ? seq[i - 1]! : null });
          exitThen(card(), () => arrange.apply((l) => hideWidget(l, p.id), p.id));
        }}>Hide card</MenuItem>
      )}
    </ContextMenu>
  );
}

/** The bar over the cards while Edit layout is on: Add a card, Reset, Done — and for
 *  an admin, Use for everyone. Frosted (the menus' glass): it stays at the top of the pane while
 *  the cards scroll under it, and see-through it drew their words over its own. */
export function EditBar({ editor, layout, shown, motion, onAdded }: {
  editor: HomeEditor; layout: HomeLayout; shown: (id: HomeWidgetId) => boolean; motion: CardMotion | null;
  /** A card came back from the tray: focus goes to its grip (useArrange focusAfter). */
  onAdded?: (id: HomeWidgetId) => void;
}) {
  const [tray, setTray] = useState<{ x: number; y: number; within: ReturnType<typeof paneBox> } | null>(null);
  const [note, setNote] = useState("");
  const tucked = WIDGETS.filter((w) => shown(w.id) && layout.find((p) => p.id === w.id)?.hidden);
  const btn = "h-7 px-2.5 rounded-md text-xs bg-surface-2 text-body hover:bg-surface-5 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright disabled:opacity-50";
  return (
    <div className="sticky top-0 z-20 rounded-lg glass" role="region" aria-label="Edit layout">
      <div className="flex flex-col gap-2 rounded-lg border border-edge p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className={btn}
            data-ctl="add"
            disabled={tucked.length === 0}
            aria-haspopup="menu"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTray({ x: r.left, y: r.bottom, within: paneBox(e.currentTarget) }); }}
          >
            {tucked.length ? `Add a card (${tucked.length})` : "Every card is on Home"}
          </button>
          <button type="button" className={btn} disabled={!editor.hasOwn} onClick={() => { motion?.request(); editor.reset(); setNote("Back to the site's layout."); }}>
            Reset to the site&apos;s layout
          </button>
          {editor.isAdmin && <AdminButtons editor={editor} btnClass={btn} onNote={setNote} motion={motion} />}
          <span className="flex-1" />
          <button type="button" className={`${btn} bg-strong text-canvas hover:bg-strong`} onClick={() => { motion?.request(); editor.setEditing(false); }}>Done</button>
        </div>
        {note && <p className="text-xs text-muted" role="status">{note}</p>}
      </div>
      {tray && (
        <ContextMenu x={tray.x} y={tray.y} onClose={() => setTray(null)} minWidth={180} within={tray.within}>
          {tucked.map((w) => (
            <MenuItem key={w.id} onClick={() => { setTray(null); motion?.request(); onAdded?.(w.id); editor.update((l) => addWidget(l, w.id, shown)); setNote(`${w.title} added at the end.`); }}>{w.title}</MenuItem>
          ))}
        </ContextMenu>
      )}
    </div>
  );
}

function AdminButtons({ editor, btnClass, onNote, motion }: { editor: HomeEditor; btnClass: string; onNote: (s: string) => void; motion: CardMotion | null }) {
  const [busy, setBusy] = useState(false);
  const go = (fn: () => Promise<boolean>, ok: string) => async () => {
    setBusy(true);
    motion?.request();
    const done = await fn();
    setBusy(false);
    onNote(done ? ok : "Couldn't save that. Try again in a moment.");
  };
  return (
    <>
      <button type="button" className={btnClass} disabled={busy} onClick={go(editor.saveForEveryone, "This is now everyone's starting layout. People who arranged their own keep theirs.")}>
        Use for everyone
      </button>
      {editor.siteSet && (
        <button type="button" className={btnClass} disabled={busy} onClick={go(editor.clearSite, "Everyone starts from the default layout again.")}>
          Site back to the default
        </button>
      )}
    </>
  );
}

/** The cell picker a tapped corner opened (useArrange), drawn while Edit layout is on. */
export function ArrangePicker({ arrange }: { arrange: Arrange }) {
  const p = arrange.pickerProps;
  return p ? <CellPicker {...p} onPick={arrange.pickSize} onClose={arrange.closePicker} /> : null;
}

/** The words a screen reader hears after each move. */
export function ArrangeOverlay({ said }: { said: string }) {
  return <p className="sr-only" aria-live="polite">{said}</p>;
}
