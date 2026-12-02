"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Room, MatrixEvent, RoomEvent } from "matrix-js-sdk";
import { useMatrixClient } from "@/app/lib/MatrixClientContext";
import { isIgnoredSender } from "@/app/lib/ignoredBots";
import { lsGet, lsRemove, lsSet } from "@/app/lib/safeLocalStorage";
import { useLocalStorageString, useWindowState } from "@/app/lib/useClientState";
import type { SiteTabKey } from "@/app/lib/tabRegistry";
import { tabLabel, type TabKey } from "@/app/lib/tabLayout";
import {
  LEGACY_SPLIT_KEY, SPLIT_KEY, onScreenKeys, orderPair, pairNames, readSplit, shownPair, splitPartner,
  splitRefusal, writeSplit,
} from "@/app/lib/splitPair";

// RoomEvent.Timeline's literal, typed through the ERASED enum type. A value
// import of the enum from the SDK barrel puts all of matrix-js-sdk in the
// first-load bundle of every route that mounts the chat sidebar — this hook is
// eager, the SDK must not be (matrixSdkGraph.test.ts walks the graph;
// matrixDisplay.ts documents the type-only pattern).
const ROOM_TIMELINE = "Room.timeline" as RoomEvent.Timeline;

// The split: any two tabs of the side panel's bar side by side (splitPair.ts), once the panel is
// wide enough for both. Default Live + Community; the divider sets the LEFT half's width.
const SPLIT_AT = 640;
const LIVE_COL_DEFAULT = 320;
const LEFT_COL_MIN = 240;
const RIGHT_COL_MIN = 300;

/** A row of the tab's menu (Sections `arrange`); `disabled` is the reason it cannot run. */
type BesideItem = { label: string; run: () => void; disabled?: string };

// Tabs + responsive split layout + per-tab unseen-activity dots for the chat
// sidebar. Owns the panel-width measurement, the stored split pair (splitPair.ts)
// and left-half width, the divider drag, and which panes are on screen. The
// component reads the derived flags and wires `dividerHandlers`/`slotStyle`/
// `touchProps` straight into the JSX; the message hook calls `markLiveUnseen()`
// when a live message lands while the live side is off screen.
// `rowKeys` is the bar's row (the tab layout's shown row, in order) and
// `contentTab` the page tab on screen (null = Live or Community, `tab`): the
// tab looked at is `contentTab ?? tab`, and it is the half last touched.
export function useChatSplitView(rowKeys: readonly TabKey[], contentTab: SiteTabKey | null) {
  // General (live) chat is the default view; the only override is the user's
  // last-active tab. Anything but "matrix" → "live". Renders the SSR default
  // (null → "live") during hydration and the stored value right after — no
  // hydration mismatch and no restore/persist effect dance.
  //
  // WINDOW-SCOPED, not localStorage. localStorage syncs across tabs via the
  // `storage` event, so switching to the Matrix tab in one window would switch
  // it in every other open window. Which tab you are looking at is view state,
  // not a preference that should follow you around. It still survives reload
  // and still seeds a new window; see windowScoped.ts.
  const [savedTab, setSavedTab] = useWindowState("chatActiveTab");
  const tab: "live" | "matrix" = savedTab === "matrix" ? "matrix" : "live";
  const setTab: (t: "live" | "matrix") => void = setSavedTab;
  const [matrixOpened, setMatrixOpened] = useState(false);
  const active: TabKey = contentTab ?? tab;
  // The tab looked at before this one: the Split button's partner. Render-time adjust.
  const [seen, setSeen] = useState<{ cur: TabKey; prev: TabKey | null }>({ cur: active, prev: null });
  if (seen.cur !== active) setSeen({ cur: active, prev: seen.cur });

  const asideRef = useRef<HTMLElement>(null);
  // The panel's width as last RENDERED. A resize writes `panelWRef` always and this state only
  // when a render would show something different: the split starts or stops fitting, or the left
  // half's clamp (liveColW below) is in play. Task 100: the pixel state re-rendered the whole
  // side panel (Community and its timeline) on every move of the page/chat splitter.
  const [panelW, setPanelW] = useState(0);
  const panelWRef = useRef(0);
  const renderedW = useRef(0);
  // ── The stored pair, and the amnesty for the old boolean (splitPair.ts) ──
  const [rawSplit, setRawSplit] = useLocalStorageString(SPLIT_KEY);
  const [legacySplit] = useLocalStorageString(LEGACY_SPLIT_KEY);
  const storedPair = readSplit(rawSplit, legacySplit);
  // Nothing stored in the new shape yet: write what the old key said, and retire the old key.
  useEffect(() => {
    if (lsGet(SPLIT_KEY) !== null) { if (lsGet(LEGACY_SPLIT_KEY) !== null) lsRemove(LEGACY_SPLIT_KEY); return; }
    setRawSplit(writeSplit(readSplit(null, lsGet(LEGACY_SPLIT_KEY))));
    lsRemove(LEGACY_SPLIT_KEY);
  }, [setRawSplit]);
  const [liveColInit] = useState(() => {
    const v = parseInt(lsGet("liveColWidth") ?? "", 10);
    return isNaN(v) ? LIVE_COL_DEFAULT : v;
  });
  const liveColWRef = useRef(liveColInit);
  const dividerDrag = useRef(false);
  // Absolute drag anchor (pointer X + column width at pointerdown), the same
  // pattern the Matrix panel dividers use (panelLayout.tsx): the width comes
  // from the cursor's absolute delta, never accumulated `movementX`, which
  // drifts under fractional DPI and is reported as 0 for WebKit touch — and
  // this divider is `touch-none`, so touch drags reach it.
  const dividerAnchor = useRef({ x: 0, w: 0 });

  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    // Does a render at width `w` differ from one at the width last rendered? Only across the split
    // threshold, or where the left half's clamp bites (on either side of the change).
    const clamps = (w: number) => w - RIGHT_COL_MIN < liveColWRef.current;
    const heard = (w: number) => {
      panelWRef.current = w;
      const prev = renderedW.current;
      // Not set at all when nothing would change (React still runs a component once before
      // bailing out of a same-value update).
      if ((prev >= SPLIT_AT) === (w >= SPLIT_AT) && !clamps(prev) && !clamps(w)) return;
      renderedW.current = w;
      setPanelW(w);
    };
    const ro = new ResizeObserver((es) => {
      const e = es[0];
      if (e) heard(e.contentRect.width);
    });
    ro.observe(el);
    heard(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  const splitAvailable = panelW >= SPLIT_AT;
  // Joined: the stored pair, as the bar shows it now (null when a half is not in the bar).
  const splitPair = splitAvailable ? shownPair(storedPair, rowKeys) : null;
  const split = splitPair !== null;
  const onScreen = onScreenKeys(splitPair, active);
  const pairOnScreen = onScreen.length === 2;
  const matrixVisible = onScreen.includes("matrix");
  const liveVisible = onScreen.includes("live");
  // Apart: the pair a press would make (the tab on screen + the one looked at before it).
  const partner = splitAvailable && !split ? splitPartner(active, seen.prev, rowKeys) : null;
  const splitNames = splitPair ? pairNames(splitPair) : partner ? pairNames(orderPair(active, partner, rowKeys)) : null;
  // Joining keeps the tab on screen where it is; un-joining leaves the half last touched (the tab
  // looked at) on screen alone — both are writes of the pair only.
  const setSplitPref = (v: boolean) => {
    if (!v) { setRawSplit(writeSplit(null)); return; }
    if (partner) setRawSplit(writeSplit(orderPair(active, partner, rowKeys)));
  };
  /** The tab menu's "Open beside <the tab on screen>" for tab `k`, or null where it has no place
   *  (the tab on screen itself, a half already beside it, a panel too narrow to split). */
  const besideItem = (k: TabKey, select: (k: TabKey) => void): BesideItem | null => {
    if (!splitAvailable || k === active || (pairOnScreen && onScreen.includes(k))) return null;
    const label = `Open beside ${tabLabel(active)}`;
    const why = splitRefusal(k) ?? splitRefusal(active);
    if (why) return { label, run: () => {}, disabled: why };
    return { label, run: () => { setRawSplit(writeSplit(orderPair(active, k, rowKeys))); select(k); } };
  };
  /** Pressing or typing inside a half makes it the one touched (the window layer follows it). */
  const touchProps = (k: TabKey, select: (k: TabKey) => void) => {
    if (!pairOnScreen || !onScreen.includes(k)) return {};
    const touch = () => { if (k !== active) select(k); };
    return { onPointerDownCapture: touch, onKeyDownCapture: touch };
  };
  // The pair tab's click returns to the half last touched: the one looked at before another tab.
  const pairReturn: TabKey | null = splitPair
    ? (pairOnScreen ? active : seen.prev === splitPair.right ? splitPair.right : splitPair.left)
    : null;

  // Mount the Matrix side whenever it's on screen — a half, or the active tab
  // (incl. when the saved tab restores to "matrix" on load, which otherwise
  // left it unmounted until you toggled tabs). State adjust during render.
  if (matrixVisible && !matrixOpened) setMatrixOpened(true);

  // ── Unseen-activity dots on the tab titles ──
  // These track what is ON SCREEN: either half of a split, or the one tab.
  const liveShowing = liveVisible;
  const matrixShowing = matrixVisible;
  const { client: mxClient } = useMatrixClient();
  const [liveUnseen, setLiveUnseen] = useState(false);
  const [matrixUnseen, setMatrixUnseen] = useState(false);
  // Coming on screen clears that side's dot (render-time adjust, no effect pass).
  if (liveShowing && liveUnseen) setLiveUnseen(false);
  if (matrixShowing && matrixUnseen) setMatrixUnseen(false);
  // On-screen mirrors for the stable timeline/message handlers below.
  const liveVisibleRef = useRef(liveShowing);
  const matrixVisibleRef = useRef(matrixShowing);
  useEffect(() => {
    liveVisibleRef.current = liveShowing;
    matrixVisibleRef.current = matrixShowing;
  }, [liveShowing, matrixShowing]);
  useEffect(() => {
    if (!mxClient) return;
    const onTimeline = (ev: MatrixEvent, _room: Room | undefined, toStartOfTimeline?: boolean) => {
      if (toStartOfTimeline) return;
      if (ev.getType() !== "m.room.message") return;
      if (ev.getSender() === mxClient.getUserId()) return;
      // ⑤ Behavior: someone on the ignore list (a hidden person, a bridged bot)
      // never lights the dot — Community already hides their messages.
      if (isIgnoredSender({ client: mxClient }, ev)) return;
      if (!matrixVisibleRef.current) setMatrixUnseen(true);
    };
    mxClient.on(ROOM_TIMELINE, onTimeline);
    return () => { mxClient.off(ROOM_TIMELINE, onTimeline); };
  }, [mxClient]);

  // Flag live activity as unseen unless the live side is currently showing —
  // called by the message hook on each incoming live message.
  const markLiveUnseen = useCallback(() => {
    if (!liveVisibleRef.current) setLiveUnseen(true);
  }, []);

  // Width of the LEFT half while split (one stored value, `liveColWidth`, whatever the pair) —
  // clamped so the right half keeps its minimum. Recomputed from the ref each render (the divider
  // writes the ref + the aside's --live-col-w directly mid-drag; this is the committed value).
  // The clamp reads the NEWEST measured width (panelWRef), never the width of the last render: the
  // panel can widen with no render (the page splitter), and the divider can then widen the left
  // half against that width — a later unrelated render clamping against the old one snapped it
  // back (task 100 review). `panelW` only decides WHEN a render is needed.
  // eslint-disable-next-line react-hooks/refs -- deliberate: the drag writes ref+DOM without re-rendering; renders triggered by anything else must read the committed drag width and the newest panel width, or the column snaps back
  const liveColW = Math.max(LEFT_COL_MIN, Math.min(liveColWRef.current, Math.max(LEFT_COL_MIN, panelWRef.current - RIGHT_COL_MIN)));
  /** A half's place in the row while the split is on screen: the left one takes the width the
   *  divider sets (the aside's --live-col-w, ChatSidebar), the right one the rest. */
  const slotStyle = (k: TabKey): React.CSSProperties | undefined => {
    if (!pairOnScreen || !splitPair) return undefined;
    if (k === splitPair.left) return { order: 0, width: "var(--live-col-w)", flex: "none" };
    if (k === splitPair.right) return { order: 2 };
    return undefined;
  };

  // Plain-line divider: drag to resize the live column. Writes straight to the
  // ref + element style mid-drag (no re-render per pointer move), persisting the
  // committed width on release.
  const dividerHandlers = {
    onPointerDown: (e: React.PointerEvent) => {
      dividerDrag.current = true;
      dividerAnchor.current = { x: e.clientX, w: liveColWRef.current };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!dividerDrag.current) return;
      const max = Math.max(LEFT_COL_MIN, panelWRef.current - RIGHT_COL_MIN);
      // Dragging right grows the left half.
      const anchor = dividerAnchor.current;
      const w = Math.max(LEFT_COL_MIN, Math.min(max, anchor.w + (e.clientX - anchor.x)));
      liveColWRef.current = w;
      // The left half AND the split header (ChatTabBar's Panes) both read this custom property on
      // the aside; written here, not via state — no re-render per pointer move. The committed value
      // is re-seeded by ChatSidebar's render.
      asideRef.current?.style.setProperty("--live-col-w", w + "px");
    },
    onPointerUp: () => {
      dividerDrag.current = false;
      lsSet("liveColWidth", String(Math.round(liveColWRef.current)));
    },
    onPointerCancel: () => {
      dividerDrag.current = false;
      lsSet("liveColWidth", String(Math.round(liveColWRef.current)));
    },
  };

  return {
    asideRef,
    tab, setTab,
    split, splitPair, splitAvailable, setSplitPref, splitNames, pairReturn,
    onScreen, pairOnScreen, besideItem, touchProps, slotStyle,
    matrixVisible, liveVisible, matrixOpened, setMatrixOpened,
    liveUnseen, matrixUnseen, markLiveUnseen,
    liveColW, dividerHandlers,
  };
}
