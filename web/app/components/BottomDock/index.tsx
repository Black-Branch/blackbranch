"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { subscribeHomeStore, readHomeStore } from "@/app/lib/homeStore";
import { Plus } from "@phosphor-icons/react/dist/ssr";
import FeedPanel from "@/app/components/FeedPanel";
import { HomeTab } from "@/app/features/home";
import { ForumsTab } from "@/app/features/forums";
import { StreamTab } from "@/app/features/stream";
import VodList from "@/app/components/VodList";
import { Bar, Sections } from "@/app/components/chrome";
import { FloatingPicker } from "@/app/components/FloatingPicker";
import { CHROME_TOP_H, readChromePx } from "@/app/lib/chrome/chromeTokens";
import {
  readDockTab, writeDockTab, dockVisible, contentAvail,
} from "@/app/lib/dockState";
import {
  clampOpen, openAfterClose, armFlagKey, isPinnedTab, isSiteTabKey, type SiteTabKey,
} from "@/app/lib/tabRegistry";
import {
  armOnceIn, canPlace, closeIn, isTabKey, nudgeTab, placeTab, shownIn, tabLabel, unarmedIn,
} from "@/app/lib/tabLayout";
import { useTabLayout, tabHostFor, OPEN_NEWS_STORY_EVENT } from "@/app/lib/useTabLayout";
import { OPEN_FORUM_THREAD_EVENT, readThreadDetail, type ThreadRef } from "@/app/lib/forumLinks";
import { OPEN_STREAM_TAB_EVENT } from "@/app/lib/streamTabLink";
import { claimEvent } from "@/app/lib/claimableEvent";
import { viewForHeight, type FeedView } from "@/app/lib/feedMode";
import { useVideoHeight } from "@/app/lib/useVideoHeight";
import { useLocalStorageString } from "@/app/lib/useClientState";
import { type Vod } from "@/app/lib/vods";
import type { HomePayload } from "@/app/lib/homePayload";
import type { RssItem } from "@/app/lib/rssServer";

// The bottom dock — the space under the video, as a tabbed, collapsible strip.
// Its CONTENT sits directly on the site background (no surface of its own);
// its tab row is a band Bar, so the Console shade runs across the row.
// Three states:
// - FADED: a space outcome. No room for the tab row → the WHOLE dock fades;
//   room for the row but not for the open tab's first line → the row shows
//   alone and the content fades. Everything stays mounted at opacity 0 so the
//   transition runs both ways; hidden content gets active=false.
// - COLLAPSED: a user choice. Tab row only — the content is UNMOUNTED (after
//   its pull-up exit animation), so e.g. useRssFeed's poll cannot run. The
//   Sections strip shows nothing selected then (`value` null: no hole, no cap).
// - OPEN: tab row + the tab's content.
//
// The dock consumes leftover space only — the video (chat resize) and the
// sidebar keep priority.
export default function BottomDock({
  videoColRef,
  barsOverlay,
  vods,
  selectedVodId,
  onPickVod,
  homeInitial,
  isSignedIn,
  userId = null,
  live,
  isAdmin = false,
  onWatchCommunity,
}: {
  videoColRef: RefObject<HTMLDivElement | null>;
  /** Desktop compact: the tab row leaves the flow as a hover-revealed
   *  overlay, the content keeps the whole height. */
  barsOverlay: boolean;
  vods: Vod[];
  selectedVodId: string | null;
  onPickVod: (v: Vod) => void;
  /** The Home body from the server render. */
  homeInitial: HomePayload | null;
  /** Home's signed-out column vs the signed-in page. */
  isSignedIn: boolean;
  /** The signed-in account's Matrix id from the server render (Home's own card), or null. */
  userId?: string | null;
  /** Live: Home is a compact row under the player. */
  live: boolean;
  /** The owner's account (site.users.is_admin, from the server render): the Stream tab's readiness. */
  isAdmin?: boolean;
  /** Home's "<name> is live → Watch" switches the player to Community. */
  onWatchCommunity: () => void;
}) {
  // This row is the "under" group of the one tab layout (tabLayout.ts), shared
  // with the side panel's bar: a tab lives in one of the two, and either row
  // can take a tab from the other. Persistence ≠ display: `shownIn` draws only
  // what this host can show right now. The readiness Record is exhaustive over
  // SiteTabKey, so a new registry tab does not compile here until the dock
  // says whether it has anything to show.
  const { layout, hadStored, update } = useTabLayout();
  const armed = layout.under;
  // The one-time arms (tabRegistry armFlagKey): an existing device gets the tab
  // added once on the computer; the flag makes a later close stick.
  const [homeArmFlag, setHomeArmFlag] = useLocalStorageString(armFlagKey("home", "dock"));
  useEffect(() => {
    if (homeArmFlag === "1") return;
    if (armOnceIn(layout, hadStored, homeArmFlag, "desk", "home")) update((l) => armOnceIn(l, true, null, "desk", "home") ?? l);
    setHomeArmFlag("1");
  }, [homeArmFlag, layout, hadStored, update, setHomeArmFlag]);
  // Forums: the same once, on the computer only.
  const [forumsArmFlag, setForumsArmFlag] = useLocalStorageString(armFlagKey("forums", "dock"));
  useEffect(() => {
    if (forumsArmFlag === "1") return;
    if (armOnceIn(layout, hadStored, forumsArmFlag, "desk", "forums")) update((l) => armOnceIn(l, true, null, "desk", "forums") ?? l);
    setForumsArmFlag("1");
  }, [forumsArmFlag, layout, hadStored, update, setForumsArmFlag]);
  // The Stream tab: the same once, for an admin only — a device that is not an admin's spends no
  // flag on it.
  const [streamArmFlag, setStreamArmFlag] = useLocalStorageString(armFlagKey("stream", "dock"));
  useEffect(() => {
    if (!isAdmin || streamArmFlag === "1") return;
    if (armOnceIn(layout, hadStored, streamArmFlag, "desk", "stream")) update((l) => armOnceIn(l, true, null, "desk", "stream") ?? l);
    setStreamArmFlag("1");
  }, [isAdmin, streamArmFlag, layout, hadStored, update, setStreamArmFlag]);
  const newsHasItems = (useSyncExternalStore(subscribeHomeStore, readHomeStore, () => null)?.news?.length ?? 0) > 0;
  const ready = {
    home: true,
    forums: true,
    // Hidden until a feed has items (§0): read from the remembered Home body.
    news: newsHasItems,
    vods: vods.length > 0,
    stream: isAdmin,
  };
  // The chat pair never sits here on a computer (canPlace), so the row is page tabs only.
  const shown = shownIn(layout, "under", ready).filter(isSiteTabKey);
  // The + offers what is armed nowhere, then what the side panel holds — so a
  // row emptied by moving every tab away can always take one back.
  const pickable = [
    ...unarmedIn(layout, "desk", ready).map((t) => ({ key: t.key, label: t.label })),
    ...shownIn(layout, "side", ready).filter(isSiteTabKey).map((k) => ({ key: k, label: `${tabLabel(k)} (from the side panel)` })),
  ];

  // The user's choice, device-local (localStorage). "" is
  // collapsed; unknown keys fall back to the default (dockState.ts says why),
  // then clamp to a tab that is actually shown (x-ing the open tab, or a
  // stored choice for a tab since un-armed, must not render an orphan pane).
  const [rawTab, setRawTab] = useLocalStorageString("dock_tab");
  const openTab = clampOpen(readDockTab(rawTab, shown), shown);
  const setOpenTab = (t: SiteTabKey | null) => setRawTab(writeDockTab(t));

  // Collapse plays a pull-up EXIT (mirroring the open slide-down) before the
  // content unmounts: `closingTab` keeps the old tab rendered with
  // .dock-tab-out until its animationend, then the unmount happens for real.
  // The stored choice flips to collapsed immediately — only the DOM lingers.
  const [closingTab, setClosingTab] = useState<SiteTabKey | null>(null);
  const collapse = () => {
    if (openTab !== null) setClosingTab(openTab);
    setOpenTab(null);
  };

  // Arming opens (you asked for it, show it); closing hands the open slot to
  // the next armed tab, or collapses with the same pull-up exit collapse uses.
  // Taking a tab from the side panel is an arm too, and opens it here.
  const onArm = (k: SiteTabKey) => {
    update((l) => (l.under.includes(k) ? l : placeTab(l, k, "under", null)));
    setOpenTab(k);
  };
  const onCloseTab = (k: SiteTabKey) => {
    update((l) => closeIn(l, k, "desk"));
    // `shown` is already armed ∩ ready in row order, so dropping k from it
    // IS the next shown set — no second readiness pass to keep in step.
    const nextOpen = openAfterClose(openTab, k, shown.filter((s) => s !== k));
    if (nextOpen !== openTab) setOpenTab(nextOpen);
    if (openTab === k && nextOpen === null) setClosingTab(k);
  };
  // The thread deep link: Home's Active-threads widget (or anything else)
  // asks for a thread; this host claims it on desktop, arms/opens the
  // Forums tab and hands the tab the ref. The arm/open closure changes every
  // render, so the listener reads it through a ref written in an effect; the
  // subscription itself is registered once, in a layout effect (a passive
  // listener can miss a mount-time dispatch).
  const [pendingThread, setPendingThread] = useState<ThreadRef | null>(null);
  const openForumsRef = useRef<() => void>(() => {});
  useEffect(() => { openForumsRef.current = () => (armed.includes("forums") ? setOpenTab("forums") : onArm("forums")); });
  useLayoutEffect(() => {
    const onThread = (e: Event) => {
      if (tabHostFor("forums") !== "dock") return;
      const ref = readThreadDetail(e);
      if (!ref) return;
      claimEvent(e);
      setPendingThread(ref);
      openForumsRef.current();
    };
    window.addEventListener(OPEN_FORUM_THREAD_EVENT, onThread);
    return () => window.removeEventListener(OPEN_FORUM_THREAD_EVENT, onThread);
  }, []);
  const consumeThread = useCallback(() => setPendingThread(null), []);
  // "Open the Stream tab" (the Admin Panel's Announcements page): this host claims it on desktop,
  // for an admin only, and arms the tab when it was closed. Same latest-value refs as the thread link.
  const openStreamRef = useRef<() => void>(() => {});
  const isAdminRef = useRef(isAdmin);
  useEffect(() => {
    isAdminRef.current = isAdmin;
    openStreamRef.current = () => (armed.includes("stream") ? setOpenTab("stream") : onArm("stream"));
  });
  useLayoutEffect(() => {
    const onStreamTab = (e: Event) => {
      if (tabHostFor("stream") !== "dock" || !isAdminRef.current) return;
      claimEvent(e);
      openStreamRef.current();
    };
    window.addEventListener(OPEN_STREAM_TAB_EVENT, onStreamTab);
    return () => window.removeEventListener(OPEN_STREAM_TAB_EVENT, onStreamTab);
  }, []);
  // A headline from Home opens the News tab ON that story: the
  // item waits here until FeedPanel mounts and consumes it once — the same
  // handoff as pendingThread, without the window event (Home's callback
  // already reaches this host).
  const [pendingStory, setPendingStory] = useState<RssItem | null>(null);
  const consumeStory = useCallback(() => setPendingStory(null), []);
  // News may live in the side panel: then the story goes to that host.
  const openNewsHereRef = useRef<(item: RssItem) => void>(() => {});
  useEffect(() => {
    openNewsHereRef.current = (item) => {
      setPendingStory(item);
      if (armed.includes("news")) setOpenTab("news"); else onArm("news");
    };
  });
  const openNewsOn = (item: RssItem) => {
    if (tabHostFor("news") === "dock") openNewsHereRef.current(item);
    else window.dispatchEvent(new CustomEvent(OPEN_NEWS_STORY_EVENT, { detail: item }));
  };
  useLayoutEffect(() => {
    const onStory = (e: Event) => {
      if (tabHostFor("news") === "dock" && e instanceof CustomEvent) openNewsHereRef.current(e.detail as RssItem);
    };
    window.addEventListener(OPEN_NEWS_STORY_EVENT, onStory);
    return () => window.removeEventListener(OPEN_NEWS_STORY_EVENT, onStory);
  }, []);
  // Reopening (or switching) during the exit cancels it — the fresh mount
  // wins; without this a re-click inside the 300ms window would render the
  // same tab twice.
  if (openTab !== null && closingTab !== null) setClosingTab(null);

  // The tab whose content is in the DOM right now (null = nothing mounted).
  const shownTab = openTab ?? closingTab;

  // The + picker's own state (it lives beside the trigger, not in the menu).
  const [pickerOpen, setPickerOpen] = useState(false);
  const plusRef = useRef<HTMLSpanElement>(null);

  // The video's bottom edge: the handle at the top of this block sets the video's height
  // (useVideoHeight); this block takes whatever the video leaves.
  const { videoHeightHandlers } = useVideoHeight(videoColRef);

  // Space measurement. `leftover` is this block's own height (flex-1 in the
  // video column, so its size is what the video leaves over — no feedback loop
  // with what the dock renders). The row's height is the TOKEN its Bar is
  // exactly as tall as (--chrome-top-h), read back resolved; it changes only
  // with the Tab-size slider / zoom, and when it does the body — the flex-1
  // box under the bar — resizes, which is what re-runs the read.
  // Only the OUTCOMES are state (does the row fit; News's view): while the video's edge is
  // dragged the leftover changes every frame, and a state per pixel was a React commit per
  // frame. An unchanged outcome sets nothing new, so React renders nothing.
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [rowFits, setRowFits] = useState(false);
  const [view, setView] = useState<FeedView>("hidden");
  useEffect(() => {
    const root = rootRef.current;
    const body = bodyRef.current;
    if (!root || !body) return;
    const measure = () => {
      const leftover = root.clientHeight;
      // A parked row takes no height from the content (Review Focus 3).
      const rowPx = barsOverlay ? 0 : readChromePx(root, CHROME_TOP_H);
      setRowFits(dockVisible(leftover, rowPx));
      setView(viewForHeight(contentAvail(leftover, rowPx)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    ro.observe(body);
    return () => ro.disconnect();
  }, [barsOverlay]);

  // The tab row shows alone whenever it fits; the open tab's content shows only with room for
  // its first line (viewForHeight's 30px floor, which also picks News's ticker or list).
  const visible = rowFits;
  const contentShown = view !== "hidden";
  // The last non-hidden view — kept so the content stays rendered while it
  // fades (mounted across hidden↔shown so opacity animates both directions).
  const [displayView, setDisplayView] = useState<"ticker" | "list">("ticker");
  if (view !== "hidden" && view !== displayView) setDisplayView(view);
  const contentActive = visible && contentShown && openTab !== null;

  return (
    <div ref={rootRef} className="relative flex-1 min-h-0 overflow-hidden">
      {/* Drag handle — an OVERLAY at the top edge (no layout space, revealed
          on hover) so when the dock is faded the MetaBar still lines up with
          the chat panel. z-40, not z-10: a Bar is z-index 10 in flow and 30 as
          an overlay (desktop compact), and comes LATER in the DOM, so at a tie
          the bar would paint over the handle and the split could not be
          dragged. The handle takes the top 12px of the row in both states. */}
      <div
        {...videoHeightHandlers}
        title="Drag to resize"
        className="group/fdrag absolute top-0 inset-x-0 h-3 z-40 flex items-start justify-center pt-0.5 cursor-row-resize touch-none"
      >
        <div className="w-10 h-1 rounded-full bg-transparent group-hover/fdrag:bg-surface-5 transition-colors" />
      </div>

      <div
        className={`h-full flex flex-col transition-opacity duration-(--anim-slow) anim-ease ${
          visible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        {/* The dock's top Bar: the registry's tabs as Sections in a band, with
            the ✕ on the open tab and + for the unarmed ones. Collapsed = the
            Bar alone: `value` null, no hole, no cap. Clicking the open tab
            collapses; an inactive one opens (the one branch the row owns). */}
        <Bar
          slot="top"
          name="dock"
          band
          overlay={barsOverlay}
          background={barsOverlay ? "var(--glass-bg)" : undefined}
          center={
            <Sections
              items={shown.map((k) => ({ key: k, label: tabLabel(k), closable: !isPinnedTab(k) }))}
              value={openTab}
              onChange={(k) => (k === openTab ? collapse() : setOpenTab(k))}
              onClose={onCloseTab}
              label="Dock sections"
              arrange={{
                zone: "under",
                accepts: (k) => isTabKey(k) && canPlace(k, "under"),
                onDrop: (k, from, before) => {
                  if (!isSiteTabKey(k)) return;
                  update((l) => placeTab(l, k, "under", before));
                  if (from !== "under") setOpenTab(k);
                },
                menu: (k) => {
                  const i = shown.indexOf(k);
                  return [
                    ...(i > 0 ? [{ label: "Move left", run: () => update((l) => nudgeTab(l, k, -1, "under", shown)) }] : []),
                    ...(i < shown.length - 1 ? [{ label: "Move right", run: () => update((l) => nudgeTab(l, k, 1, "under", shown)) }] : []),
                    { label: "Move to side panel", run: () => update((l) => placeTab(l, k, "side", null)) },
                    ...(!isPinnedTab(k) ? [{ label: "Close tab", run: () => onCloseTab(k) }] : []),
                  ];
                },
              }}
            />
          }
          trailing={pickable.length > 0 && (
            <span ref={plusRef} className="shrink-0">
              <button
                type="button"
                onClick={() => setPickerOpen((v) => !v)}
                title="Add a tab"
                aria-label="Add a tab"
                aria-expanded={pickerOpen}
                className="px-1.5 py-1 rounded-md text-secondary hover:text-strong transition-colors"
              >
                <Plus size={11} weight="bold" />
              </button>
              {/* A PORTAL, not an absolute child: the strip is overflow-x-auto,
                  which clips an absolutely-positioned menu at the row edge, so
                  the picker would open invisibly. */}
              <FloatingPicker anchorRef={plusRef} open={pickerOpen} onClose={() => setPickerOpen(false)} items={pickable} onPick={onArm} align="left" />
            </span>
          )}
        />

        {/* The body — ALWAYS mounted, and that is load-bearing twice over: it
            is the box whose resize re-reads --chrome-top-h, and it is where
            the content's own guards live.

            Collapsed means UNMOUNTED — the `shownTab === …` guards below
            are the whole point of the collapse feature (they are what stops
            the RSS poll; during the brief pull-up exit the content is still
            mounted but inert via active=false, and animationend unmounts it).
            Do not replace the guards with a `hidden` class; the faded state
            above is the one that hides-but-keeps-mounted.

            The pane carries NO background or border of its own — the content
            still sits directly on the site background; only the row above it
            is shaded now. Tab content renders BARE inside it: the tab already
            names the pane, so per-component headers are chrome for the OTHER
            hosts (player slot, mobile chat), not here. */}
        <div ref={bodyRef} className={`flex-1 min-h-0 flex flex-col transition-opacity duration-(--anim-slow) anim-ease ${
          contentShown ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}>
          {shownTab !== null && (
            <div
              className={`flex-1 min-h-0 overflow-hidden ${
                shownTab === "vods" || shownTab === "home" || shownTab === "forums" || displayView === "list" ? "dock-fade-bottom" : ""
              }`}
              onAnimationEnd={() => { if (openTab === null) setClosingTab(null); }}
            >
              {shownTab === "home" && (
                <div className={`h-full ${closingTab ? "dock-tab-out" : "dock-tab-in"}`}>
                  <HomeTab
                    active={contentActive}
                    initial={homeInitial}
                    signedIn={isSignedIn}
                    signedInAs={userId}
                    variant={live ? "compact" : "grid"}
                    selectedVodId={selectedVodId}
                    onPickVod={onPickVod}
                    onWatchCommunity={onWatchCommunity}
                    onOpenNews={openNewsOn}
                  />
                </div>
              )}
              {shownTab === "forums" && (
                <div className={`h-full ${closingTab ? "dock-tab-out" : "dock-tab-in"}`}>
                  <ForumsTab active={contentActive} signedIn={isSignedIn} openThread={pendingThread} onThreadConsumed={consumeThread} />
                </div>
              )}
              {shownTab === "news" && (
                <div className={`h-full ${closingTab ? "dock-tab-out" : "dock-tab-in"}`}>
                  <FeedPanel view={displayView} active={contentActive} openStory={pendingStory} onStoryConsumed={consumeStory} />
                </div>
              )}
              {shownTab === "vods" && (
                <div className={`relative h-full ${closingTab ? "dock-tab-out" : "dock-tab-in"}`}>
                  <VodList vods={vods} activeId={selectedVodId} onPick={onPickVod} />
                </div>
              )}
              {shownTab === "stream" && isAdmin && (
                <div className={`h-full ${closingTab ? "dock-tab-out" : "dock-tab-in"}`}>
                  <StreamTab active={contentActive} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
