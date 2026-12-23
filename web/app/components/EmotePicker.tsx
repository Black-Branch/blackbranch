"use client";

import React, { useState, useEffect, useRef, useMemo, type RefObject } from "react";
import type { EmoteInfo, EmoteMap } from "@/app/lib/useEmotes";
import { useOutsideClick } from "@/app/lib/useOutsideClick";
import { getRecentEmotes, saveRecentEmote } from "@/app/lib/recentEmotes";
import { mergeForInput } from "@/app/lib/personalEmotes";
import { useEmoteChannelName } from "@/app/lib/useEmoteMeta";
import { buildPickerData } from "@/app/lib/emotePickerSections";
import { ComposerPopover } from "./ComposerPopover";
import { Segmented } from "@/app/components/chrome";
import { useSetting } from "@/app/lib/useSetting";
import { PICKER_EAGER, pickerTileSrc } from "@/app/lib/emotePickerWarm";
import { emoteCrossOrigin } from "@/app/lib/emoteRes";
import { useLookahead } from "@/app/lib/useLookahead";
import { EMOJI_GROUPS } from "@/app/lib/emojiGroups";
import { Twemoji } from "@/app/lib/twemoji";
import GifTab, { type GifSource } from "./GifTab";

// The site's ONE picker: the composers' emote button, the sticker spend, and the reaction picker
// on Community messages. One design everywhere; what differs is only which tabs a caller offers
// (Emote always; Emoji where an emoji can be used; Gif where the composer may send one).
type PickerTab = "emote" | "emoji" | "gif";
const TAB_LABELS: Record<PickerTab, string> = { emote: "Emote", emoji: "Emoji", gif: "Gif" };

// Frecency store shared with the completion ranking — see lib/recentEmotes.
const getRecent = getRecentEmotes;
const saveRecent = saveRecentEmote;

// Stable default so a signed-out / no-personal-emotes render doesn't churn the
// buildPickerData memo's dep array with a fresh {} every render.
const NO_PERSONAL: EmoteMap = {};

const TILE = "emote-cv shrink-0 p-0.5 rounded hover:bg-surface-3 transition-colors flex items-center justify-center";

export default function EmotePicker({
  emotes,
  personal = NO_PERSONAL,
  personalNeedsRelink = false,
  onSelect,
  onClose,
  anchorRef,
  emoji = false,
  gif = null,
  focusSearch = true,
}: {
  /** The site catalog — NOT the merged input map (see emotePickerSections). */
  emotes: EmoteMap;
  /** The signed-in user's own Twitch emotes, unmerged. */
  personal?: EmoteMap;
  /** Twitch is linked but predates the emote-read scope — shows the re-link nudge. */
  personalNeedsRelink?: boolean;
  /** An emote's name, or an emoji. */
  onSelect: (name: string) => void;
  onClose: () => void;
  /** The control it hangs off. Portalled, so no ancestor can clip it — see
   *  ComposerPopover for why measuring-and-shrinking was not enough. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Offer the Emoji tab. */
  emoji?: boolean;
  /** Offer the Gif tab: the composer's GIPHY search and send (absent: no tab). */
  gif?: GifSource | null;
  /** Focus the search box on open. A reaction opened from a message leaves the keyboard alone. */
  focusSearch?: boolean;
}) {
  const tabs: PickerTab[] = ["emote", ...(emoji ? ["emoji" as const] : []), ...(gif ? ["gif" as const] : [])];
  const [tab, setTab] = useState<PickerTab>("emote");
  const [search, setSearch] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The Gif tab mounts on its first visit (nothing is asked before) and then stays mounted, hidden
  // while another tab shows: its search, its answers and a call on its way all survive the visit.
  const [gifOpened, setGifOpened] = useState(false);
  const chooseTab = (t: PickerTab) => { setTab(t); if (t === "gif") setGifOpened(true); };

  // Microtask defer keeps the localStorage-derived setState out of the effect pass.
  // Existence-checked against BOTH maps: a personal-only name can enter the
  // shared frecency store via typed autocomplete (useEmoteAutocomplete checks
  // its MERGED map before recording a use), so checking the catalog alone would
  // silently drop it back out of "Frequent" here.
  useEffect(() => {
    Promise.resolve().then(() => setRecent(getRecent(mergeForInput(emotes, personal))));
  }, [emotes, personal]);

  // Focus the search box as soon as the picker opens (a paste is the common
  // way in, so landing on <body> would cost an extra click every time).
  // Depends on ComposerPopover mounting its children in the FIRST commit and
  // hiding an unplaced popover with `opacity` rather than `visibility`; either
  // change silently breaks this. Read the note there first.
  useEffect(() => {
    if (focusSearch) searchRef.current?.focus();
  }, [focusSearch]);

  // Close on outside click / Escape. The ANCHOR counts as inside: a press on
  // the toggle button is a mousedown (which would close the picker here)
  // followed by a click (which the button's own toggle would then re-open), so
  // the button could never close it. Listing the anchor lets the button's click
  // be the only thing that decides.
  useOutsideClick([ref, anchorRef], onClose, { escape: true, touch: false });

  // Sections, headless and unit-tested — see emotePickerSections.ts.
  // `emotes` here MUST stay the raw site catalog (never merged with
  // `personal`): buildPickerData's personal-section detection is a
  // set-difference against it, and a pre-merged map would make every personal
  // name look already-present and permanently hide those sections.
  const channelLabel = useEmoteChannelName();
  const sections = useMemo(
    () => buildPickerData({ emotes, personal, recent, search, channelLabel }),
    [emotes, personal, recent, search, channelLabel],
  );

  // Grid thumbnails draw 32 CSS px. pickerTileSrc sizes for THIS screen's device
  // pixels (never below — upscaled 28-32px natives are blurry on hi-DPI) and
  // takes the chat's rung when that is bigger, so at default settings a
  // tile is the very file the warmer already cached for chat. Animated emotes off →
  // the still frame here too (the switch says "don't animate").
  const still = useSetting("chatStyle_animEmotes") === "0";
  const scrollerRef = useRef<HTMLDivElement>(null);
  const lookahead = useLookahead(scrollerRef);

  const isEmpty = sections.length === 0;
  // Running tile index across sections: the first PICKER_EAGER render with their
  // image at once (the intent preload already decoded them); the rest look ahead.
  let tileIndex = 0;

  function handleSelect(name: string) {
    // Record frecency but DON'T re-rank the open grid — reshuffling here would
    // pull the just-clicked emote into the "Frequent" section and out from under
    // the cursor. The picker re-mounts fresh each open, so Frequent is current
    // next time; the list stays stable while open.
    saveRecent(name);
    onSelect(name);
  }

  const heading = (label: string) => (
    <div className="px-1 pb-1 text-3xs font-semibold uppercase tracking-wide text-muted">{label}</div>
  );

  // Portalled to <body>: the composer sits in an `overflow: hidden` column, so
  // an in-place `absolute bottom-full` popover taller than the space above the
  // field would be cut off from the top, search box included.
  // ComposerPopover owns the position/height maths against `visualViewport`.
  // `track`: the composer settles after keyboard open/close on the lifted
  // panel's OWN transform transition (`useKeyboardLift`), which finishes with
  // NO viewport event — without per-frame tracking the picker would stay
  // wherever the last event left it, detached from the composer.
  return (
    <ComposerPopover anchorRef={anchorRef} width={280} maxHeight={320} track>
    <div ref={ref} className="flex flex-col min-h-0 flex-1" data-picker-tab={tab}>
      {tabs.length > 1 && (
        <div className="px-2 pt-2 shrink-0">
          <Segmented items={tabs.map((t) => ({ key: t, label: TAB_LABELS[t] }))} value={tab} onChange={chooseTab} label="Picker" />
        </div>
      )}

      {gif && gifOpened && (
        <div className={tab === "gif" ? "contents" : "hidden"}>
          <GifTab source={gif} onClose={onClose} />
        </div>
      )}
      {tab === "emoji" ? (
        <div className="overflow-y-auto thin-scrollbar p-1 flex-1">
          {EMOJI_GROUPS.map((g, gi) => (
            <div key={g.key} className={gi > 0 ? "mt-1 pt-1 border-t border-edge" : ""}>
              {heading(g.key)}
              <div className="flex flex-wrap gap-0.5 content-start">
                {g.emoji.map((e) => (
                  <button key={e} type="button" title={e} data-emoji={e}
                    onMouseDown={(ev) => { ev.preventDefault(); onSelect(e); }}
                    className={TILE} style={{ height: "2.25rem", width: "2.25rem" }}>
                    <Twemoji emoji={e} size="1.75rem" />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {/* The Emote tab stays mounted under the others: its look-ahead observer is rooted at its
          scroller, and its search and scroll survive a visit to another tab. */}
        <div className={tab === "emote" ? "contents" : "hidden"}>
          <div className="px-2 pt-2 pb-1 shrink-0 border-b border-edge">
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search emotes…"
              aria-label="Search emotes"
              className="w-full bg-surface-2 border border-edge text-strong placeholder-muted text-xs rounded px-2 py-1 outline-none focus:ring-1 focus:ring-edge-strong"
            />
          </div>

          {/* Sections — each a flex-wrap of fixed-HEIGHT / natural-WIDTH emotes (7TV
              style), so wide emotes keep their real aspect ratio and there are no shared
              column tracks for off-screen content-visibility cells to inflate (a fixed
              repeat(N,1fr) grid clipped its last column). Sections after the first get a
              divider so "Frequent" reads as its own group above the main list. */}
          <div ref={scrollerRef} className="overflow-y-auto thin-scrollbar p-1 flex-1">
            {isEmpty ? (
              <p className="text-muted text-xs text-center py-4">No results</p>
            ) : (
              sections.map((sec, si) => (
                <div key={sec.key} data-section={sec.key} className={si > 0 ? "mt-1 pt-1 border-t border-edge" : ""}>
                  {sec.label && heading(sec.label)}
                  <div className="flex flex-wrap gap-0.5 content-start">
                    {sec.items.map(([name, url]) => {
                      const info: Partial<EmoteInfo> & { url: string } = emotes[name] ?? personal[name] ?? { url };
                      const src = pickerTileSrc(info, still);
                      // The box the image will occupy, reserved before it loads: 32 px
                      // tall, as wide as its aspect ratio says (capped at 6rem, where
                      // object-contain letterboxes the widest), so no tile changes
                      // width when its image lands and nothing in the grid shifts.
                      const w = info.ar ? Math.min(32 * info.ar, 96) : 32;
                      const eager = tileIndex++ < PICKER_EAGER;
                      return (
                        <button
                          key={name}
                          type="button"
                          title={name}
                          ref={eager ? undefined : lookahead}
                          onMouseDown={e => { e.preventDefault(); handleSelect(name); }}
                          className={TILE}
                          // The off-screen (content-visibility) placeholder must be the
                          // tile's REAL size too, or wide tiles jump as they scroll in.
                          style={{ height: "2.25rem", containIntrinsicSize: `auto ${w + 4}px auto 36px` }}
                        >
                          <img
                            src={eager ? src : undefined}
                            crossOrigin={emoteCrossOrigin(src)}
                            fetchPriority={eager ? "high" : "auto"}
                            data-src={src}
                            alt={name}
                            decoding="async"
                            onLoad={(e) => { e.currentTarget.dataset.loaded = "1"; }}
                            className="emote-tile object-contain"
                            // color:transparent: an <img> waiting for its src would
                            // otherwise paint its alt text in the reserved box.
                            style={{ width: `${w}px`, height: "32px", maxWidth: "6rem", color: "transparent" }}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
            {personalNeedsRelink && (
              <p className="px-1.5 pt-1 pb-0.5 text-3xs text-muted">
                Re-link Twitch (Profile → Accounts) to use your own Twitch emotes here.
              </p>
            )}
          </div>
        </div>
    </div>
    </ComposerPopover>
  );
}
