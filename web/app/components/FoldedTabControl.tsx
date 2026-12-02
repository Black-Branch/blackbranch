"use client";

import { useState, useEffect, useRef, type RefObject } from "react";
import { Columns } from "@phosphor-icons/react/dist/ssr";
import { BarButton, Sections, type TabItem } from "@/app/components/chrome";
import { fullToggleLabel } from "@/app/components/fullToggleLabel";
import { splitToggleLabel } from "@/app/components/splitToggleLabel";
import { isChatPaneKey, tabLabel, type TabKey } from "@/app/lib/tabLayout";
import type { SiteTabKey } from "@/app/lib/tabRegistry";
import type { SplitPair } from "@/app/lib/splitPair";

type FoldedTabControlProps = {
  asideRef: RefObject<HTMLElement | null>;
  tab: "live" | "matrix";
  setTab: (t: "live" | "matrix") => void;
  split: boolean;
  setSplitPref: (v: boolean) => void;
  setMatrixOpened: (v: boolean) => void;
  liveUnseen: boolean;
  matrixUnseen: boolean;
  splitAvailable: boolean;
  /** The pair joined and shown (useChatSplitView), null/absent when apart. */
  splitPair?: SplitPair | null;
  /** The split toggle's names (ChatTabBar's own prop): null = nothing to join, no toggle. */
  splitNames?: readonly [string, string] | null;
  onToggleFull?: () => void;
  isFull?: boolean;
  /** What `onToggleFull` actually does — see ChatTabBar's own doc: desktop's
   *  magnetic full-screen community panel vs. a phone's player fold. Defaults
   *  to the desktop meaning, same as ChatTabBar. */
  fullKind?: "community" | "fold";
  /** Closes any mobile content tab (News/VODs) covering the live/matrix pair. */
  onLeaveContentTab?: () => void;
  /** A computer's side panel holding page tabs too: the pill offers them, in the bar's order. */
  rowKeys?: readonly TabKey[];
  contentTab?: SiteTabKey | null;
  onOpenContentTab?: (k: SiteTabKey) => void;
  /** Compact view (video bars hidden) — mirrors the tab bar's far-left toggle. */
  compact?: boolean;
  onToggleCompact?: () => void;
};

// Floating tab/community control — shown (desktop + mobile) while the tab bar
// is folded away, so the Live/Matrix switch and community-mode toggle stay
// reachable without giving the bar back its full height. Sits top-right over
// the message list, low-opacity until hovered.
export function FoldedTabControl({
  asideRef, tab, setTab, split, setSplitPref, setMatrixOpened,
  liveUnseen, matrixUnseen, splitAvailable, splitPair = null, splitNames, onToggleFull, isFull, fullKind,
  onLeaveContentTab, compact, onToggleCompact, rowKeys, contentTab = null, onOpenContentTab,
}: FoldedTabControlProps) {
  // Folded-tab-bar detection. The fold is driven by the `.chat-tabbar-hidden`
  // class on <html> (applied pre-paint + by the settings effect), so we follow
  // that class rather than re-reading localStorage — it updates the moment the
  // toggle flips.
  const [tabsFolded, setTabsFolded] = useState(false);
  useEffect(() => {
    const html = document.documentElement;
    const readFold = () => setTabsFolded(html.classList.contains("chat-tabbar-hidden"));
    readFold();
    const mo = new MutationObserver(readFold);
    mo.observe(html, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);

  // Publish the floating pill's width as `--folded-ctl-w` on the aside so the
  // panel headers + pinned banner can reserve that much right-padding and keep
  // their own top-right controls clear of it (see globals.css). When the pill is
  // hidden (off-switch → display:none) its width measures 0 → no padding wasted.
  const pillRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const pill = pillRef.current;
    if (!pill) { aside.style.removeProperty("--folded-ctl-w"); return; }
    const apply = () => aside.style.setProperty("--folded-ctl-w", `${pill.offsetWidth}px`);
    const ro = new ResizeObserver(apply);
    ro.observe(pill);
    apply();
    return () => { ro.disconnect(); aside.style.removeProperty("--folded-ctl-w"); };
  }, [tabsFolded, asideRef]);

  if (!tabsFolded) return null;

  const items: TabItem<TabKey>[] = (rowKeys ?? ["live", "matrix"]).map((k) => ({
    key: k, label: tabLabel(k), dot: k === "live" ? liveUnseen : k === "matrix" ? matrixUnseen : undefined,
  }));
  const current: TabKey = contentTab ?? tab;
  const inPair = (k: TabKey) => !!splitPair && (k === splitPair.left || k === splitPair.right);

  return (
    // The pill is the player top bar's mode-rail tray — same radius, padding
    // and gap (chrome.css .chrome-iconrail) — and its buttons are BarButtons,
    // so a phone sees ONE button style above and below the fold. The heavy
    // scrim and border stay: unlike the rail, this floats over chat and needs
    // the contrast.
    <div ref={pillRef} data-folded-ctl className="absolute top-1.5 right-1.5 z-30 flex items-center gap-[2px] rounded-[.5625rem] bg-scrim-heavy border border-edge-strong p-[2px] text-2xs font-medium shadow-lg opacity-70 hover:opacity-100 active:opacity-100 transition-opacity">
      {/* The bar's tabs as Sections in floating density — the same strip as
          the bar, without its band. While the pair is on screen neither half is
          selected (each is a "collapse the split to this half" action), so value
          is null. Picking another tab shows it alone and keeps the pair. Every
          pick of Live or Community also leaves an open content tab. */}
      <Sections
        density="floating"
        items={items}
        value={inPair(current) ? null : current}
        onChange={(k) => {
          if (inPair(k) && inPair(current)) setSplitPref(false);
          if (!isChatPaneKey(k)) { onOpenContentTab?.(k); return; }
          onLeaveContentTab?.();
          setTab(k);
          if (k === "matrix") setMatrixOpened(true);
        }}
        label="Chat sections"
      />
      {splitAvailable && splitNames !== null && (
        <BarButton
          icon={<Columns size={13} weight="bold" />}
          // The bar's own toggle, floated (splitToggleLabel): its name carries the state that
          // `active` only paints (BarButton never sets aria-pressed), and while joined it un-joins.
          label={splitToggleLabel(split, splitNames)}
          active={split}
          onClick={() => setSplitPref(!split)}
        />
      )}
      {/* Compact toggle — an EXIT, not a convenience: fold + compact together
          would otherwise have no way back to the video bars. */}
      {onToggleCompact && (
        <BarButton
          icon={compact ? (
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <rect x="1" y="2.5" width="12" height="9" rx="1.2" />
              <path d="M1 5h12M1 9h12" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1 7h12M3 4h8M3 10h8" />
            </svg>
          )}
          label={compact ? "Show bars" : "Compact view — hide bars"}
          active={compact}
          onClick={onToggleCompact}
        />
      )}
      {/* The floating twin of ChatTabBar's own toggle — same fullKind/isFull
          pair, so it must say the same thing (fullToggleLabel is the one
          place that decides). A hardcoded "Community mode" would be wrong on
          a phone, where the pair is rebound to the player fold, and a `title`
          alone is not announced to assistive tech at all. */}
      {onToggleFull && (() => {
        const { label, Icon } = fullToggleLabel(fullKind, isFull);
        return (
          <BarButton
            icon={<Icon size={13} weight="bold" />}
            label={label}
            active={isFull}
            onClick={onToggleFull}
          />
        );
      })()}
    </div>
  );
}
