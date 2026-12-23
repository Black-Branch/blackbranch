"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Room, MatrixEvent, RoomEvent } from "matrix-js-sdk";
import { useMatrixClient } from "@/app/lib/MatrixClientContext";
import { isIgnoredSender } from "@/app/lib/ignoredBots";
import { lsGet, lsRemove } from "@/app/lib/safeLocalStorage";
import { useContainerWidth } from "@/app/lib/useContainerWidth";
import { useDivider } from "@/app/lib/useDivider";
import { useLocalStorageString, useWindowState } from "@/app/lib/useClientState";
import { REPLAY_TAB, tabLabel, type BarKey, type ContentKey } from "@/app/lib/tabLayout";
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
const fitsSplit = (w: number) => w >= SPLIT_AT;

/** The left half's DRAWN width, for the aside's `--live-col-w` (its two readers: the left slot and
 *  the split header's Panes). The stored width (`--live-col-set`) clamped so the right half keeps its
 *  minimum, against the aside's own width: the aside is the size container (`@container`), so a
 *  panel that narrows or widens with no render is clamped by the stylesheet, not by a render. */
export const LIVE_COL_W = `max(${LEFT_COL_MIN}px, min(var(--live-col-set), 100cqw - ${RIGHT_COL_MIN}px))`;

/** A row of the tab's menu (Sections `arrange`); `disabled` is the reason it cannot run. */
type BesideItem = { label: string; run: () => void; disabled?: string };

// Tabs + responsive split layout + per-tab unseen-activity dots for the chat
// sidebar. Owns the split check (does the panel fit the pair), the stored split pair (splitPair.ts)
// and left-half width, the divider drag, and which panes are on screen. The
// component reads the derived flags and wires `dividerHandlers`/`slotStyle`/
// `touchProps` straight into the JSX; the message hook calls `markLiveUnseen()`
// when a live message lands while the live side is off screen.
// `rowKeys` is the bar's row (the tab layout's shown row, in order) and
// `contentTab` the page tab on screen (null = Live or Community, `tab`): the
// tab looked at is `contentTab ?? tab`, and it is the half last touched. The Replay tab takes a half
// like any other; when it leaves the bar (the past stream closed) this hook ends a pair holding it
// (see below), so `setContentTab` is the host's, for showing the half that stays.
export function useChatSplitView(rowKeys: readonly BarKey[], contentTab: ContentKey | null,
  setContentTab: (k: ContentKey | null) => void) {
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
  const active: BarKey = contentTab ?? tab;
  // The tab looked at before this one: the Split button's partner. Render-time adjust.
  const [seen, setSeen] = useState<{ cur: BarKey; prev: BarKey | null }>({ cur: active, prev: null });
  if (seen.cur !== active) setSeen({ cur: active, prev: seen.cur });

  // Does the panel fit the pair? Re-renders only when that answer changes (task 100: the pixel
  // state re-rendered the whole side panel on every move of the page/chat splitter).
  const [asideRef, splitAvailable] = useContainerWidth(fitsSplit);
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
  // The left half's stored width (`liveColWidth`, whatever the pair), committed at a drag's end.
  const [liveColW, setLiveColW] = useState(() => {
    const v = parseInt(lsGet("liveColWidth") ?? "", 10);
    return isNaN(v) ? LIVE_COL_DEFAULT : v;
  });
  // The room the right half leaves the left one, read once at the press: the panel's width cannot
  // change under a drag of the divider inside it.
  const dragMax = useRef(LEFT_COL_MIN);

  // Joined: the stored pair, as the bar shows it now (null when a half is not in the bar).
  const splitPair = splitAvailable ? shownPair(storedPair, rowKeys) : null;
  const split = splitPair !== null;
  const onScreen: BarKey[] = onScreenKeys(splitPair, active);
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
  const besideItem = (k: BarKey, select: (k: BarKey) => void): BesideItem | null => {
    if (!splitAvailable || k === active || (pairOnScreen && onScreen.includes(k))) return null;
    const label = `Open beside ${tabLabel(active)}`;
    const why = splitRefusal(k) ?? splitRefusal(active);
    if (why) return { label, run: () => {}, disabled: why };
    return { label, run: () => { setRawSplit(writeSplit(orderPair(active, k, rowKeys))); select(k); } };
  };
  // The Replay tab leaving the bar (the past stream closed) ends a pair holding it, stored or shown:
  // the next past stream starts with no split, and the half beside it, when the pair was on screen,
  // stays on screen as the one tab. Leaving it while it was looked at alone shows Live. A layout
  // effect, so the panel is right before paint; it reads what was looked at as of the last commit,
  // because the render that drops the tab has already let go of a Replay selection (ChatSidebar).
  // Only when Replay leaves THIS window's bar: the stored pair is shared by every window (another
  // site tab, the pop-out), and one with no past stream already hides the pair (shownPair).
  const replaying = rowKeys.includes(REPLAY_TAB);
  const lastActive = useRef<BarKey | null>(null);
  const hadReplay = useRef(false);
  useLayoutEffect(() => {
    const was = lastActive.current;
    const left = hadReplay.current && !replaying;
    lastActive.current = active;
    hadReplay.current = replaying;
    if (!left) return;
    if (storedPair && (storedPair.left === REPLAY_TAB || storedPair.right === REPLAY_TAB)) {
      setRawSplit(writeSplit(null));
      const other = storedPair.left === REPLAY_TAB ? storedPair.right : storedPair.left;
      if (other === REPLAY_TAB || (was !== REPLAY_TAB && was !== other)) return;
      if (other === "live" || other === "matrix") { setContentTab(null); setTab(other); } else setContentTab(other);
      return;
    }
    if (was === REPLAY_TAB) setTab("live");
  });
  /** Pressing or typing inside a half makes it the one touched (the window layer follows it). */
  const touchProps = (k: BarKey, select: (k: BarKey) => void) => {
    if (!pairOnScreen || !onScreen.includes(k)) return {};
    const touch = () => { if (k !== active) select(k); };
    return { onPointerDownCapture: touch, onKeyDownCapture: touch };
  };
  // The pair tab's click returns to the half last touched: the one looked at before another tab.
  const pairReturn: BarKey | null = splitPair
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

  /** A half's place in the row while the split is on screen: the left one takes the width the
   *  divider sets (the aside's --live-col-w, ChatSidebar), the right one the rest. */
  const slotStyle = (k: BarKey): React.CSSProperties | undefined => {
    if (!pairOnScreen || !splitPair) return undefined;
    if (k === splitPair.left) return { order: 0, width: "var(--live-col-w)", flex: "none" };
    if (k === splitPair.right) return { order: 2 };
    return undefined;
  };

  // Plain-line divider: drag to resize the left half (useDivider: stored once at the end). It starts
  // from the width drawn at the press, so a stored width the panel clamps has no dead travel.
  const dividerHandlers = useDivider({
    axis: "x",
    grow: 1,
    start: () => {
      dragMax.current = Math.max(LEFT_COL_MIN, (asideRef.current?.getBoundingClientRect().width ?? 0) - RIGHT_COL_MIN);
      return Math.max(LEFT_COL_MIN, Math.min(liveColW, dragMax.current));
    },
    min: () => LEFT_COL_MIN,
    max: () => dragMax.current,
    // The left half AND the split header (ChatTabBar's Panes) both read the aside's --live-col-w,
    // which follows this property: written here, not via state — no re-render per pointer move.
    apply: (w) => { asideRef.current?.style.setProperty("--live-col-set", w + "px"); },
    // Escape puts back the STORED width: the drag started from the clamped, drawn one, and the
    // CSS clamp already narrows the stored width for as long as the panel needs it.
    end: (w, how) => {
      if (how === "reverted") asideRef.current?.style.setProperty("--live-col-set", liveColW + "px");
      else setLiveColW(w);
    },
    storeKey: "liveColWidth",
  }).handleProps;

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
