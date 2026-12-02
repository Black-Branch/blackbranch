"use client";

// The DM tabs (ticket #235): small tabs hanging from the top edge of the live chat, one per open
// conversation — the person's picture, a dot when something from them is unseen, a ✕ that closes the
// conversation. A tap opens that conversation in the DM window; a tap on the open one puts the
// window away and the tab stays. One tab tall; past the width it scrolls sideways, never widening
// the pane. Buttons, not a tablist: a tab opens a window, it does not switch a panel.
// The model is dmTabs.ts; DmHost holds the list and portals this into DmTabSlot.

import { useEffect, useRef, useState } from "react";
import { CaretLeft, X } from "@phosphor-icons/react/dist/ssr";
import { LetterCircle } from "@/app/components/Avatar";
import { avatarStyle } from "@/app/lib/avatarSize";
import { useImgFallback } from "@/app/lib/useImgFallback";
import { useLongPress } from "@/app/lib/useLongPress";
import type { DmTab } from "./dmTabs";

/** Their picture on the avatar scale's md step (32 px — the DM list's and member lists' size; k,
 *  2026-11-08: "match the tab to the pfp size"): the site's per-viewer avatar route, so a reload
 *  draws it before the Matrix client runs; their letter when they have none. */
function TabPicture({ tab }: { tab: DmTab }) {
  const src = `/api/avatar/user/${encodeURIComponent(tab.partner)}`;
  const { ok, ref, onError } = useImgFallback(src);
  const style = avatarStyle("md");
  return ok
    ? <img src={src} alt="" aria-hidden="true" ref={ref} onError={onError} className="avatar" style={style} />
    : <LetterCircle name={tab.username} className="avatar text-strong font-semibold" style={{ ...style, fontSize: "calc(var(--avatar-box) * 0.44)" }} />;
}

/** The tabs float over the live chat like its other overlays (the pinned line, the compact bar): the
 *  same fill, Settings › Overlays' --glass-bg (k, 2026-11-17: "the same background color as the other
 *  overlays"). Translucent — the chat stays see-through behind them. The open tab is told by its
 *  brighter edge. */
const OVERLAY_FILL = { background: "var(--glass-bg)" } as const;

function Tab({ tab, open, dot, armed, onOpen, onClose, onArm }: {
  tab: DmTab; open: boolean; dot: boolean; armed: boolean;
  onOpen: () => void; onClose: () => void; onArm: () => void;
}) {
  const longPress = useLongPress(onArm);
  const name = tab.username;
  const what = tab.invite ? `${name}'s message request` : `your conversation with ${name}`;
  // The ✕ is always there on the open tab and after a long press; on a computer it shows on hover.
  const showX = open || armed;
  return (
    <div data-dm-tab-wrap="" className={`group relative flex h-9 shrink-0 items-center gap-0.5 rounded-b-lg border border-t-0 px-1 ${open ? "border-edge-bright" : "border-edge"}`}
      style={OVERLAY_FILL}>
      <button type="button" data-dm-tab={tab.partner} data-active={open ? "true" : undefined} onClick={onOpen} {...longPress}
        aria-pressed={open}
        aria-label={`${open ? "Back to live chat — keep" : "Open"} ${what}${dot ? " (new)" : ""}`}
        title={name}
        className="relative flex h-8 w-8 items-center justify-center rounded-full focus-visible:outline focus-visible:outline-edge-bright">
        <TabPicture tab={tab} />
        {dot && <span data-dm-tab-dot="" className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-body-end,#111827)] bg-accent" />}
      </button>
      <button type="button" data-dm-tab-close="" onClick={onClose}
        aria-label={`Close ${what}`}
        className={`${showX ? "flex" : "hidden group-hover:flex group-has-[:focus-visible]:flex"} h-5 w-5 items-center justify-center rounded-full text-muted hover:bg-surface-3 hover:text-strong focus-visible:outline focus-visible:outline-edge-bright`}>
        <X size={11} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}

export function DmTabs({ tabs, folded, collapsible, open, dot, onOpen, onClose, onExpand }: {
  /** The tabs shown, in order (foldTabs). */
  tabs: DmTab[];
  /** How many fold into the "+N" tab. */
  folded: number;
  /** Unfolded past the max: offer to fold them again. */
  collapsible: boolean;
  /** The partner whose window is showing. */
  open: string | null;
  dot: (t: DmTab) => boolean;
  onOpen: (t: DmTab) => void;
  onClose: (t: DmTab) => void;
  onExpand: (on: boolean) => void;
}) {
  const [armed, setArmed] = useState<string | null>(null);
  // The strip is as wide as its tabs (it scrolls sideways past the column's width, or past half of it
  // while a line is pinned — globals.css [data-live-col]:has(.pin-card)). Its width is published on
  // the live column as --dm-tabs-w, and the pinned line starts past it: side by side, neither covers
  // the other (k, 2026-11-17: "pinned chat messages should adjust to the side to make room for the
  // tabbed dms"). A width, not a measured glyph: the strip's own box, which only its tabs decide.
  const stripRef = useRef<HTMLDivElement>(null);
  const shown = tabs.length > 0;
  useEffect(() => {
    const el = stripRef.current;
    const col = el?.closest<HTMLElement>("[data-live-col]");
    if (!el || !col) return;
    const apply = () => col.style.setProperty("--dm-tabs-w", `${el.offsetWidth}px`);
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    apply();
    return () => { ro.disconnect(); col.style.removeProperty("--dm-tabs-w"); };
  }, [shown]);
  if (!shown) return null;
  const btn = "flex h-9 shrink-0 items-center rounded-b-lg border border-t-0 border-edge px-2 text-2xs font-semibold text-secondary hover:text-strong focus-visible:outline focus-visible:outline-edge-bright";
  return (
    <div ref={stripRef} data-dm-tabs="" role="toolbar" aria-label="Direct messages"
      className="pointer-events-none absolute left-0 top-0 flex h-9 w-max max-w-full min-w-0 items-start gap-1 overflow-x-auto overflow-y-hidden px-2 no-scrollbar [&>*]:pointer-events-auto">
      {tabs.map((t) => (
        <Tab key={t.partner} tab={t} open={open === t.partner} dot={dot(t)} armed={armed === t.partner}
          onOpen={() => { setArmed(null); onOpen(t); }}
          onClose={() => { setArmed(null); onClose(t); }}
          onArm={() => setArmed(t.partner)} />
      ))}
      {folded > 0 && (
        <button type="button" data-dm-tab-more="" onClick={() => onExpand(true)} aria-label={`Show ${folded} more conversation${folded === 1 ? "" : "s"}`} className={btn} style={OVERLAY_FILL}>
          +{folded}
        </button>
      )}
      {collapsible && (
        <button type="button" data-dm-tab-fewer="" onClick={() => onExpand(false)} aria-label="Show fewer conversations" className={btn} style={OVERLAY_FILL}>
          <CaretLeft size={11} weight="bold" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
