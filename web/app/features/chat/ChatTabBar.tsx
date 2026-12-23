"use client";

import { useRef, useState } from "react";
import { CaretDoubleRight, Columns, Plus } from "@phosphor-icons/react/dist/ssr";
import { useKeyboardOpenDetection } from "@/app/lib/useKeyboardOpenDetection";
import { useSetting } from "@/app/lib/useSetting";
import { CHAT_CONSOLE } from "@/app/lib/plugins/chat";
import { isSiteTabKey, type SiteTabKey } from "@/app/lib/tabRegistry";
import { isChatPaneKey, isFixedTab, tabLabel, type BarKey, type ContentKey } from "@/app/lib/tabLayout";
import type { SplitPair } from "@/app/lib/splitPair";
import { FloatingPicker } from "@/app/components/FloatingPicker";
import { fullToggleLabel } from "@/app/components/fullToggleLabel";
import { splitToggleLabel } from "@/app/components/splitToggleLabel";
import { Bar, BarButton, Panes, Sections, type SectionsArrange, type TabItem } from "@/app/components/chrome";

type ChatTabBarProps = {
  compactOverlay: boolean;
  onToggleCompact?: () => void;
  compact?: boolean;
  split: boolean;
  setSplitPref: (v: boolean) => void;
  tab: "live" | "matrix";
  setTab: (t: "live" | "matrix") => void;
  liveUnseen: boolean;
  matrixUnseen: boolean;
  setMatrixOpened: (v: boolean) => void;
  /** The bar's tabs in the person's order (the tab layout's "phone" row, or
   *  the computer's "side" group): Live, Matrix and any page tabs. */
  rowKeys: readonly ChatTabKey[];
  /** Drag / menu moves for this bar's tabs (ChatSidebar builds them from the layout); none in the pop-out. */
  arrange?: SectionsArrange<ChatTabKey>;
  contentTab: ContentKey | null;
  setContentTab: (k: ContentKey | null) => void;
  /** What the + offers: page tabs armed nowhere (and, on a computer, those under the video). */
  unarmedTabs: readonly { key: SiteTabKey; label: string }[];
  onArmTab: (k: SiteTabKey) => void;
  onCloseContentTab: (k: SiteTabKey) => void;
  splitAvailable: boolean;
  /** The pair joined and shown (useChatSplitView), null/absent when apart. */
  splitPair?: SplitPair | null;
  /** The pair's names for the split toggle (joined), or the pair a press would make (apart); null =
   *  nothing to join, so no toggle. Absent = Live and Community. */
  splitNames?: readonly [string, string] | null;
  /** The half the pair tab's click returns to (the one last touched). */
  pairReturn?: ChatTabKey | null;
  onToggleFull?: () => void;
  isFull?: boolean;
  /** What `onToggleFull` actually does here, because the host rebinds it: on
   *  desktop it is the magnetic full-screen community panel, but on a phone
   *  StreamView hands it `toggleFold` — the player fold.
   *  The button therefore has to say which; "Community mode" over a control
   *  that folds the player would be wrong. Defaults to the desktop meaning. */
  fullKind?: "community" | "fold";
  /** Desktop: folds the chat sidebar (otherwise it folds only by dragging its
   *  edge shut). Undefined on a phone — there is no sidebar to fold. */
  onFoldChat?: () => void;
  /** The host's ONE "open this pane" function — the same one a pager settle
   *  commits through. Passed down rather than re-spelled here so a click and a
   *  swipe cannot open a pane two different ways. */
  selectPane: (k: ChatTabKey) => void;
  /** Pager: fractional pane index while a swipe/smooth scroll
   *  is hot, `undefined` at rest. Handed straight to `Sections`, which lets the
   *  cap and the band's hole follow a finger instead of the committed tab. */
  progress?: number;
  /** Pager: present only while the pager owns motion (narrow, unsplit).
   *  When it is, a tab CLICK becomes a smooth scroll and the settle commits —
   *  so click and swipe are one motion system rather than two. */
  requestPane?: (k: ChatTabKey) => void;
  /** The reveal-swipe: ChatSidebar's
   *  `!!compact && !!narrow && !barRevealHold` — true when mobile compact
   *  should hide this bar for real. Reaches Bar's own `hidden` unchanged. */
  mobileHidden: boolean;
  /** A window is open over the pane: the compact overlay's pointer reveal stands down, so
   *  reaching for the window's own top-right buttons does not slide this bar over them. */
  standDown?: boolean;
};

/** Live and Matrix share the strip with the registry's content tabs and, while a replay plays, the
 *  Replay tab; the key sets are disjoint. */
export type ChatTabKey = BarKey;

// The chat panel's top Bar: compact toggle · Sections
// (Live · Matrix · armed content tabs on mobile, with the ✕ on the active
// one) · split / + / community. In split view the Sections give way to
// `Panes`: one pane header per open side, each with the band's hole cut over
// it and the header's split line on the real live/matrix divider. Neither
// side is "selected" — both are open — and clicking a header EXPANDS that
// pane back to the whole panel.
//
// Desktop compact parks the bar past the top edge and reveals it on
// proximity / focus (Bar `overlay`); the mobile keyboard folds it via
// `occluded` (inert + invisible, no geometry change). Mobile COMPACT hides it
// for real (Bar `hidden`, an animated distance): mobile has no hover to bring
// a hidden bar back with, so the pager supplies a swipe to reveal it WITH —
// ChatSidebar computes the hold (`barRevealHold`: hot, a settle-out linger, or
// a compact toggle flip) and hands the result down as `mobileHidden`. The
// far-left toggle stays the way back once revealed. The "Fold tab bar"
// setting display:none's it through `[data-bar="chat-top"]` (globals.css) on
// top of all of this.
export function ChatTabBar({
  compactOverlay, onToggleCompact, compact, split, setSplitPref, tab, setTab, onFoldChat,
  liveUnseen, matrixUnseen, setMatrixOpened,
  rowKeys, arrange, contentTab, setContentTab, unarmedTabs, onArmTab, onCloseContentTab,
  splitAvailable, splitPair = null, splitNames, pairReturn = null, onToggleFull, isFull, fullKind = "community", selectPane, progress, requestPane, mobileHidden,
  standDown = false,
}: ChatTabBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const plusRef = useRef<HTMLButtonElement>(null);
  // While typing, the whole chat panel rises by K and this bar
  // slides BEHIND the video column — occlusion hides it, so it keeps its
  // geometry (no fold: a margin pull inside the moving panel would shift the
  // list mid-lift, two motions where the model wants one). `occluded` makes the
  // covered controls inert — a tap can't reach them (the column is opaque and
  // in front) but Tab and a screen reader could.
  // Never in the desktop compact-overlay form (the keyboard truth only fires
  // on touch-primary devices).
  const keyboardOpen = useKeyboardOpenDetection();
  const foldForKeyboard = keyboardOpen && !compactOverlay;
  // The install's console button, on the top bar of the side panel next to the fold button, when
  // it has a console (app/lib/plugins/chat.ts). On unless Settings › Behavior › Terminal ›
  // Terminal button is off; an unset setting is on. One tap opens it, another closes it.
  const termSetting = useSetting("chatStyle_termButton");
  const termButton = !!CHAT_CONSOLE && termSetting !== "0";

  // Bar renders no trailing lane for a slot handed nothing — but a FRAGMENT is
  // something, however empty it renders. All three controls below are
  // conditional and the popout has none of them, so the fragment alone would
  // leave an empty `.chrome-bar-trail` plus the bar's own .5rem gap sitting at
  // the right edge. The conditions have to be summed HERE, where the slot is
  // decided, not inside it.
  const hasTrailing = splitAvailable || !!onToggleFull || !!onFoldChat || termButton;

  // The items ARE `rowKeys`, in order — the same list ChatSidebar builds the
  // pager's panes from, so pane index and tab index agree.
  const dotOf = (k: ChatTabKey) => (k === "live" ? liveUnseen : k === "matrix" ? matrixUnseen : undefined);
  const items: TabItem<ChatTabKey>[] = rowKeys.map((k) => ({ key: k, label: tabLabel(k), dot: dotOf(k), closable: !isFixedTab(k) }));
  // Split view with other tabs in the side panel (a computer, a panel ≥ 640 px):
  // the two pane headers cannot share the bar with other tabs, so the pair is
  // ONE tab, "<A> · <B>" (task 84's "Live · Community", any pair since task 95),
  // keyed by its left half; selecting it shows the pair.
  const hasPageTabs = rowKeys.some((k) => !isChatPaneKey(k));
  const splitItems: TabItem<ChatTabKey>[] = splitPair ? items
    .filter((t) => t.key !== splitPair.right)
    .map((t) => (t.key === splitPair.left
      ? { key: t.key, label: `${tabLabel(splitPair.left)} · ${tabLabel(splitPair.right)}`, dot: dotOf(splitPair.left) || dotOf(splitPair.right) || undefined, closable: false }
      : t)) : items;
  const paneOf = (k: ChatTabKey) => ({ key: k, label: tabLabel(k), dot: dotOf(k), expandTitle: k === "live" ? "Expand live chat" : `Expand ${tabLabel(k)}` });
  const current: ChatTabKey = contentTab ?? tab;
  const onPair = !!splitPair && (current === splitPair.left || current === splitPair.right);
  const value: ChatTabKey = onPair && splitPair ? splitPair.left : current;
  const select = (picked: ChatTabKey) => {
    // The pair tab: already on screen, nothing changes (the half last touched stays the active
    // one); from another tab, it returns to the half last touched.
    if (onPair && picked === splitPair?.left) return;
    const k = splitPair && picked === splitPair.left ? (pairReturn ?? picked) : picked;
    // While the pager owns motion, a click is a SCROLL: the row slides to the
    // pane and its settle commits through `selectPane` — the same function the
    // fall-through below calls directly. One commit body, in ChatSidebar.
    // The Matrix latch is the one thing that cannot wait for that settle — the
    // pane has to be real while it slides in — so a CLICK latches here, up
    // front. (`selectPane` latches too, but only when it eventually runs; the
    // approach happens first.) A swipe that merely APPROACHES Matrix must not:
    // the row renders `matrixOpened ? … : null`, and only a commit or a click
    // ever sets it.
    if (requestPane) {
      if (k === "matrix") setMatrixOpened(true);
      requestPane(k);
      return;
    }
    selectPane(k);
  };

  const compactIcon = compact ? (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <rect x="1" y="2.5" width="12" height="9" rx="1.2" />
      <path d="M1 5h12M1 9h12" />
    </svg>
  ) : (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 7h12M3 4h8M3 10h8" />
    </svg>
  );

  return (
    <Bar
      slot="top"
      name="chat-top"
      band
      overlay={compactOverlay}
      occluded={foldForKeyboard}
      // Mobile compact's real hide. `hidden`
      // and `occluded` CAN both be true at once — typing in mobile compact
      // folds the bar for the keyboard while it is also pager-hidden — and
      // that is fine: both are inert/invisible mechanics (Bar.tsx's own
      // `inert={hidden || occluded}` / `aria-hidden={hidden || occluded}`),
      // so they compose rather than conflict. `hidden` wins the VISUAL
      // distance (it pulls the bar's own height out of flow; `occluded` alone
      // has no geometry) — there is nothing left to occlude once hidden has
      // already removed it from flow.
      hidden={mobileHidden}
      standDown={standDown}
      // The chat panel's TOP bar. In flow it paints --panel-tint-bar (the panel
      // tint at bar strength); floating/compact it uses the glass fill.
      background={compactOverlay ? "var(--glass-bg)" : "var(--panel-tint-bar)"}
      leading={
        // Compact view toggle — BOTH platforms, and on mobile the only way
        // back. Hides the video bars; on desktop this bar goes with them as a
        // hover-revealed overlay, on mobile it stays put.
        onToggleCompact && (
          <BarButton size="touch"
            icon={compactIcon}
            label={compact ? "Show bars" : "Compact view — hide bars"}
            active={compact}
            onClick={onToggleCompact}
          />
        )
      }
      center={
        split && !hasPageTabs ? (
          <Panes
            // Only Live and Community share a bar with nothing else, so these are the pair, in the bar's order.
            panes={[paneOf(rowKeys[0] ?? "live"), paneOf(rowKeys[1] ?? "matrix")]}
            firstWidth="var(--live-col-w, 50%)"
            label="Split panes"
            onExpand={(k) => {
              if (!isChatPaneKey(k)) return;
              setContentTab(null);
              setSplitPref(false);
              setTab(k);
              if (k === "matrix") setMatrixOpened(true);
            }}
          />
        ) : (
          <Sections
            items={split ? splitItems : items}
            value={value}
            onChange={select}
            progress={progress}
            label="Chat sections"
            arrange={arrange}
            onClose={(k) => { if (isSiteTabKey(k)) onCloseContentTab(k); }}
            // The + scrolls WITH the tabs as their last item (a browser's tab
            // strip), not as a fixed button: on a 390px phone the strip then
            // has 274px, and Home, Live and Matrix (198px) sit whole before the
            // "›" box (the derivation: stripOverflow.test.ts). Its own 40×36
            // touch box; its old borrowed 44px area reached over the "›".
            trail={unarmedTabs.length > 0 ? (
              <>
                <BarButton size="touch"
                  ref={plusRef}
                  icon={<Plus size={12} weight="bold" />}
                  label="Add a tab"
                  expanded={pickerOpen}
                  onClick={() => setPickerOpen((v) => !v)}
                />
                {/* A PORTAL (FloatingPicker), not an absolute child — the bar's
                    clipping/stacking context would swallow an inline menu, so
                    the + would read as dead (same fix as the dock). */}
                <FloatingPicker
                  anchorRef={plusRef}
                  open={pickerOpen}
                  onClose={() => setPickerOpen(false)}
                  items={unarmedTabs}
                  onPick={onArmTab}
                  align="right"
                />
              </>
            ) : undefined}
          />
        )
      }
      trailing={
        hasTrailing && (
          <>
            {/* The split toggle: apart, it puts the tab on screen beside the one looked at before it
                (named in its label); joined, it stays (pressed) and un-joins them — reachable by
                keyboard and touch like every BarButton, and remembered as the pair is (localStorage
                `chat_split`, splitPair.ts). Un-joining shows the half last touched on its own; a pane
                header still expands its own side. */}
            {splitAvailable && splitNames !== null && (
              <BarButton size="touch"
                icon={<Columns size={13} weight="bold" />}
                label={splitToggleLabel(split, splitNames)}
                active={split}
                onClick={() => setSplitPref(!split)}
              />
            )}
            {/* The host's one "give this panel the screen" toggle. Desktop: the
                magnetic full-screen community state. Phone: the player fold —
                same button, different verb, so it names the one it is bound to
                (fullKind) and says it to assistive tech as well as on hover.
                fullToggleLabel is the one place that decides label + icon —
                FoldedTabControl renders the same control in its floating pill
                and must never spell this out separately. */}
            {termButton && CHAT_CONSOLE && (
              <BarButton size="touch" icon={<CHAT_CONSOLE.button.Icon size={13} weight="bold" />} label={CHAT_CONSOLE.button.label} onClick={CHAT_CONSOLE.toggle} />
            )}
            {onFoldChat && (
              <BarButton size="touch" icon={<CaretDoubleRight size={13} weight="bold" />} label="Fold chat" onClick={onFoldChat} />
            )}
            {onToggleFull && (() => {
              const { label, Icon } = fullToggleLabel(fullKind, isFull);
              return (
                <BarButton size="touch"
                  icon={<Icon size={13} weight="bold" />}
                  label={label}
                  active={isFull}
                  onClick={onToggleFull}
                />
              );
            })()}
          </>
        )
      }
    />
  );
}
