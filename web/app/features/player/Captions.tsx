"use client";
// Live subtitles (the `captions` module; app/lib/captions.ts keeps the words, the timing and the
// rows; app/lib/captionWindow.ts the window's place). The parts:
//   useCaptionsFeed   the socket's `captions` frames into the page's one store. Called once, from
//                     StreamView, in the first commit, so the snapshot sent on connect is seen.
//   CaptionsOverlay   the caption window over the picture, for one player: rows filled from the
//                     bottom, in the person's font, colour, shadow and box. On our own player a
//                     pointer over it shows a dashed frame that moves it (inside), sets the width
//                     (side edges), the rows (top edge) and the text size (the corner); over an
//                     embed, and on a touch screen, the frame takes input only while "Move and
//                     resize" is on. Popped out, the rows go into the site's own Window (its CC
//                     mark and no title; named Subtitles), which pops out to a browser window like the site's other windows
//                     (/popout/subtitles, CaptionsPopout); closing it puts them back.
//   PastCaptionsOverlay  the same window over a past stream (PastStreamPlayer), fed by its kept
//                     transcript at the position played (app/lib/replayCaptions.ts); its CC control
//                     is the top bar's (CaptionsBarControl with `past`), drawn only when a transcript is kept.
//   CaptionsButton / CaptionsBarControl / CaptionsMenuItems  the CC control and its menu; below the
//                     phone width the menu is the phone's sheet (CaptionsSheet).
// Nothing is drawn, and no CC control, until a caption frame has reached the page (stream-api
// sends one on connect while its feed is live): an install with no transcriber has no CC control.
// Cost: the rows re-draw when a word falls due (captions.ts `next`), not every frame; opacity is
// the only animation; a drag moves the window by transform and is kept when it ends; with
// subtitles off nothing runs but the store.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { ClosedCaptioning, Minus, Monitor, Plus, Robot, SpeakerSimpleHigh, User } from "@phosphor-icons/react/dist/ssr";
import { useChatSocket, type ChatSocketEvent } from "@/app/lib/useChatSocket";
import {
  CLOSE_MARK, FADE_MS, MAX_ROWS, MIN_ROWS, OPEN_MARK, OTHER_SCALE, ROW_BUDGET, otherScale, captionDelayS, captionLangName, captionMenuRows, menuOrder, captionShadow,
  captionView, captionsNow, captionsSeen, captionsLiveLangs, shownCaptionLang, captionWeightShown, captionWeightsFor, parseCaptionDelays, receiveCaptions, captionsReopened, rowLayout, rowWidth,
  stepCaptionDelay, steadyTime, subscribeCaptions, weightWidthFactor,
  type CaptionLine, type CaptionMenuRow, type CaptionPlayer, type CaptionsState, type CaptionWeight, type RowLayout,
} from "@/app/lib/captions";
import {
  CAPTION_LINE, dragCaptionWindow, geomOf, parseCaptionGeom, placeCaptionWindow, stepCaptionSize, windowHeight,
  type CaptionBox, type CaptionFloor, type CaptionGeom, type CaptionGrip, type Picture,
} from "@/app/lib/captionWindow";
import { positionAt, replayCaptionView } from "@/app/lib/replayCaptions";
import { useReplayRead } from "@/app/lib/replayState";
import { useTranscriptLines } from "@/app/lib/useTranscriptLines";
import { usePlayerDelay } from "@/app/lib/playerDelay";
import { useSetting } from "@/app/lib/useSetting";
import { DEFAULTS, ENTRIES, FONTS, defaultFor, serializeValue, settingSet, type SettingKey } from "@/app/lib/settingsRegistry";
import { faceWeights, fontWidthFactor } from "@/app/lib/settingsFonts";
import { CHAT_FONT_XS } from "@/app/lib/chatFont";
import { scheduleSettingsSave } from "@/app/lib/settingsSave";
import { useOutsideClick } from "@/app/lib/useOutsideClick";
import { useTouchPrimary } from "@/app/lib/useTouchPrimary";
import { useNarrowViewport } from "@/app/lib/useNarrowViewport";
import { lsGet, lsRemove, lsSet } from "@/app/lib/safeLocalStorage";
import { BarButton, Window } from "@/app/components/chrome";
import { useSheetDismiss } from "@/app/components/MessageSheet";
import { ColorInput, FIELD, Row, Slider, Toggle } from "@/app/components/SettingsControls";
import { btn, iconBtn } from "@/app/components/SettingRows";

/** Where the window's place is kept on this device (fractions of the picture). */
const GEOM_KEY = "bb_captions_geom";
/** The hold the page playing the stream uses, for the pop-out document to follow (seconds). */
const HOLD_KEY = "bb_captions_hold";
/** The pop-out document's own stamp: "open:<ms>" when it loads, "closed:<ms>" when it goes. */
const POPOUT_KEY = "bb_captions_popout";
const popoutOpen = () => (lsGet(POPOUT_KEY) ?? "").startsWith("open");
/** A press that moves less than this (px) is a click: it keeps nothing. */
const CLICK_PX = 4;
/** The caption font's own default (the stream overlay's), first in the Font list. */
const CAPTION_FONT = { label: "Fira Sans", value: "var(--font-fira-sans)" };
/** Another speaker's color by source: the person's setting and its menu row's name; any other
 *  source: the caption colour, dimmed. */
const TINT = {
  browser: { key: "captionsTintBrowser", label: "Video" },
  discord: { key: "captionsTintDiscord", label: "Guest" },
  vm: { key: "captionsTintVm", label: "Bot voice" },
} as const;
type TintSrc = keyof typeof TINT;
const TINT_SRCS = Object.keys(TINT) as TintSrc[];
const isTintSrc = (src: string): src is TintSrc => Object.hasOwn(TINT, src);
const ICON: Record<string, typeof Monitor> = { browser: Monitor, discord: User, vm: Robot };

/** The speakers with a color of their own whose words have shown on this page (their menu rows). */
let spoke: readonly TintSrc[] = [];
const spokeListeners = new Set<() => void>();
function noteSpoke(srcs: readonly string[]): void {
  const add = TINT_SRCS.filter((s) => srcs.includes(s) && !spoke.includes(s));
  if (!add.length) return;
  spoke = TINT_SRCS.filter((s) => spoke.includes(s) || add.includes(s));
  for (const l of spokeListeners) l();
}
const subscribeSpoke = (l: () => void) => { spokeListeners.add(l); return () => { spokeListeners.delete(l); }; };
const NONE_SPOKE: readonly TintSrc[] = [];
const useSpoke = () => useSyncExternalStore(subscribeSpoke, () => spoke, () => NONE_SPOKE);

/** The caption feeds mounted in this document. */
let feeds = 0;

/** Feed the socket's subtitle frames into the store. Once per page, in the first commit. When the
 *  last feed goes (a client navigation away from the stream; the socket may stay open for the rest
 *  of the page), the frames from then on are not heard, so the open words end then, as at a reopen. */
export function useCaptionsFeed(): void {
  const onEvent = useCallback((data: ChatSocketEvent) => {
    if (data.type === "captions") receiveCaptions(data);
  }, []);
  useEffect(() => {
    feeds += 1;
    return () => { feeds -= 1; if (!feeds) captionsReopened(); };
  }, []);
  useChatSocket(onEvent, { onConnect: captionsReopened });
}

// ---- the person's settings ----

function writeKey<K extends SettingKey>(key: K, value: (typeof DEFAULTS)[K]): void {
  const ls = ENTRIES[key].ls;
  settingSet(ls, serializeValue(key, value));
  window.dispatchEvent(new CustomEvent("bb:setting", { detail: ls }));
  scheduleSettingsSave();
}
function useKey<K extends SettingKey>(key: K): (typeof DEFAULTS)[K] {
  const v = ENTRIES[key].parse(useSetting(ENTRIES[key].ls));
  return (v === null ? DEFAULTS[key] : v) as (typeof DEFAULTS)[K];
}

/** The look the window draws with. `chatShadow`: the person's chat has a shadow on this device. */
type CaptionLook = { font: string; weight: CaptionWeight; align: "left" | "center"; color: string; shadow: boolean; boxed: boolean; chatShadow: boolean; tints: Record<TintSrc, string> };

function useCaptionPrefs() {
  const on = useKey("captionsOn");
  const delays = parseCaptionDelays(useKey("captionsDelay"));
  // The pick ("" = none: the words as spoken); shownCaptionLang holds it to what is offered.
  const lang = useKey("captionsLang");
  const chatShadow = ENTRIES.shadowOn.parse(useSetting(ENTRIES.shadowOn.ls));
  const look: CaptionLook = {
    font: useKey("captionsFont"), weight: useKey("captionsWeight"), align: useKey("captionsAlign"), color: useKey("captionsColor"), shadow: useKey("captionsShadow"), boxed: useKey("captionsBox"),
    // The chat shadow's default differs by device (a phone's chat starts without one).
    chatShadow: chatShadow === null ? defaultFor("shadowOn") : chatShadow === true,
    tints: { browser: useKey("captionsTintBrowser"), discord: useKey("captionsTintDiscord"), vm: useKey("captionsTintVm") },
  };
  const rows = useKey("captionsRows");
  return { on, delays, lang, look, rows };
}

/** What feeds the window: the live captions held back by `delay` (s), or a past stream's kept
 *  transcript (`langs`, the spoken language first) at the position being played. */
type Feed = { kind: "live"; delay: number } | { kind: "past"; streamId: string; langs: readonly string[] };

// ---- this page's caption UI: move mode, popped out, the player being watched; the window's place ----

/** `popped`: in the site's Window ("window"), or in a browser window of its own ("browser"), where
 *  nothing shows in the picture until that window goes. */
type CaptionUi = { moving: boolean; popped: false | "window" | "browser"; player: { player: CaptionPlayer; playing: boolean } | null };
let ui: CaptionUi = { moving: false, popped: false, player: null };
const uiListeners = new Set<() => void>();
function setUi(patch: Partial<CaptionUi>): void {
  ui = { ...ui, ...patch };
  for (const l of uiListeners) l();
}
const subscribeUi = (l: () => void) => { uiListeners.add(l); return () => { uiListeners.delete(l); }; };
const NO_UI: CaptionUi = { moving: false, popped: false, player: null };
const useCaptionUi = () => useSyncExternalStore(subscribeUi, () => ui, () => NO_UI);
/** Popped out, as a past stream sees it: a browser window of its own runs the live feed, so it
 *  leaves a past stream's subtitles in the picture. */
const pastPopped = (p: CaptionUi["popped"]): false | "window" => (p === "browser" ? false : p);

let geomRaw: string | null | undefined;
const geomListeners = new Set<() => void>();
const readGeom = () => (geomRaw === undefined ? (geomRaw = lsGet(GEOM_KEY)) : geomRaw);
function saveGeom(g: CaptionGeom | null): void {
  if (g) lsSet(GEOM_KEY, JSON.stringify(g)); else lsRemove(GEOM_KEY);
  geomRaw = g ? JSON.stringify(g) : null;
  for (const l of geomListeners) l();
}
const subscribeGeom = (l: () => void) => { geomListeners.add(l); return () => { geomListeners.delete(l); }; };
function useCaptionGeom(): CaptionGeom | null {
  return parseCaptionGeom(useSyncExternalStore(subscribeGeom, readGeom, () => null));
}

// The same read on the server: no frame ever reaches the server's store, so it is false there.
const useSeen = () => useSyncExternalStore(subscribeCaptions, captionsSeen, captionsSeen);
const useLiveLangs = () => useSyncExternalStore(subscribeCaptions, captionsLiveLangs, captionsLiveLangs);

/** The place, size and look back to the defaults (subtitles on/off and the language stay). */
function resetCaptionLook(): void {
  saveGeom(null);
  for (const k of ["captionsDelay", "captionsFont", "captionsWeight", "captionsAlign", "captionsColor", "captionsShadow", "captionsBox", "captionsRows", "captionsBg"] as const) writeKey(k, DEFAULTS[k]);
  for (const s of TINT_SRCS) writeKey(TINT[s].key, DEFAULTS[TINT[s].key]);
}

// ---- the rows ----

/** The time the rows are read at (ms), through captions.ts steadyTime from draw to draw: it never
 *  steps back by a little, so a word once shown stays; `follow`: an explicit seek, followed. */
function useSteadyTime(t: number | null, follow = false): number | null {
  // Kept as state set while rendering (React's pattern for a value carried from the last render).
  const [last, setLast] = useState<number | null>(null);
  if (t === null) return null;
  const read = steadyTime(last, t, follow);
  if (read !== last) setLast(read);
  return read;
}

/** The rows due now, re-read when anything changes and again when the next word falls due. */
function useCaptionRows(on: boolean, lang: string, delay: number, layout: RowLayout): CaptionLine[] {
  const { state, offset } = useSyncExternalStore(subscribeCaptions, captionsNow, captionsNow) as { state: CaptionsState; offset: number };
  const [clock, setClock] = useState<number | null>(null);
  // Read at the picture's time (the local time less the hold), which only moves forward.
  const hold = offset + delay * 1000;
  const read = useSteadyTime(!on || clock === null ? null : clock - hold);
  const view = read === null ? { lines: [], next: null } : captionView(state, lang, read + hold, offset, delay, layout);
  const { rows, budget, otherBudget } = layout;
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setClock(Date.now()), 0);
    return () => clearTimeout(t);
  }, [on, state, offset, delay, lang, rows, budget, otherBudget]);
  useEffect(() => {
    if (view.next === null) return;
    // Rounded up and one over: a due time is fractional (a reading hold is characters ÷ 17 a second)
    // and a timer fires on a whole millisecond, so one that fired just short would re-read the same
    // due time, arm nothing new, and leave an ended line up until the next frame.
    const t = setTimeout(() => setClock(Date.now()), Math.max(16, Math.ceil(view.next - Date.now()) + 1));
    return () => clearTimeout(t);
  }, [view.next]);
  return view.lines;
}

const NO_LINES: CaptionLine[] = [];

/** A past stream's rows at the position being played (replayCaptions.ts): re-read at each read of
 *  the player and, while it plays, again when the next word falls due; paused, they hold. */
function usePastRows(on: boolean, streamId: string, lang: string, layout: RowLayout): CaptionLine[] {
  const read = useReplayRead(on);
  const lines = useTranscriptLines(on && read !== null, streamId, lang, read ? Math.floor(read.t) : 0);
  const [clock, setClock] = useState(0);
  // A read newer than the clock is the freshest position: the clock only carries it on between reads.
  // It only moves forward, but for a seek: a stale read steps it back a little.
  const ms = useSteadyTime(on && read ? positionAt(read, Math.max(clock, read.at)) * 1000 : null, read?.seek === true);
  const t = ms === null ? 0 : ms / 1000;
  const view = !on || !read ? null : replayCaptionView(lines, t, layout);
  const next = view?.next ?? null;
  const playing = read?.playing === true;
  useEffect(() => {
    if (next === null || !playing) return;
    const id = setTimeout(() => setClock(Date.now()), Math.max(16, (next - t) * 1000));
    return () => clearTimeout(id);
  }, [next, t, playing]);
  return view?.lines ?? NO_LINES;
}

/** The rows for a feed (each a hook that does nothing while its feed is not the one). */
function useFeedRows(feed: Feed, on: boolean, lang: string, layout: RowLayout): CaptionLine[] {
  // Live, with no translation: the words as spoken, whatever was picked before.
  const offered = useLiveLangs();
  const live = useCaptionRows(on && feed.kind === "live", shownCaptionLang(offered, lang), feed.kind === "live" ? feed.delay : 0, layout);
  const past = usePastRows(on && feed.kind === "past", feed.kind === "past" ? feed.streamId : "", feed.kind === "past" ? shownCaptionLang(feed.langs, lang) : lang, layout);
  return feed.kind === "live" ? live : past;
}

/** The site's smallest chat text on this device (px): the chat scale's smallest step
 *  (chatFont.ts CHAT_FONT_XS, globals.css --text-chat-xs), read from a probe once and again when a
 *  setting changes; null until read. */
function useChatTextFloor(): [RefObject<HTMLSpanElement | null>, number | null] {
  const ref = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState<number | null>(null);
  useLayoutEffect(() => {
    const read = () => {
      const v = ref.current ? Number.parseFloat(getComputedStyle(ref.current).fontSize) : Number.NaN;
      setPx(Number.isFinite(v) && v > 0 ? v : null);
    };
    read();
    window.addEventListener("bb:setting", read);
    window.addEventListener("bb:settings-hydrated", read);
    return () => {
      window.removeEventListener("bb:setting", read);
      window.removeEventListener("bb:settings-hydrated", read);
    };
  }, []);
  return [ref, px];
}

function SpeakerIcon({ src, label }: { src: string; label: string }) {
  const Icon = ICON[src] ?? SpeakerSimpleHigh;
  return (
    <span role="img" aria-label={label} title={label} className="mr-[0.2em] inline-block w-[0.9em] align-[-0.1em]">
      <Icon size="0.9em" weight="fill" />
    </span>
  );
}

/** The rows, bottom-aligned in their window, in the person's look. */
function CaptionRows({ lines, look, font, scale = OTHER_SCALE }: { lines: CaptionLine[]; look: CaptionLook; font: number; scale?: number }) {
  const shadow = captionShadow(look.shadow, look.chatShadow);
  const style: CSSProperties = {
    fontFamily: look.font, fontWeight: look.weight, color: look.color, fontSize: `${font}px`, lineHeight: CAPTION_LINE,
    ...(shadow ? { textShadow: shadow } : {}),
  };
  const centered = look.align === "center";
  // The speakers seen here earn their color rows in the menu.
  const srcs = lines.map((l) => l.src).join(" ");
  useEffect(() => { if (srcs) noteSpoke(srcs.split(" ")); }, [srcs]);
  return (
    <div className={`flex h-full flex-col justify-end ${centered ? "items-center text-center" : "items-start"}`} style={style}>
      {lines.map((l) => {
        const other = l.src !== "mic";
        // A leaving row fades over the hold-and-fade rule's own time (captions.ts FADE_MS).
        const rowStyle: CSSProperties = {
          transitionDuration: `${FADE_MS}ms`,
          ...(other ? { fontSize: `${scale}em`, color: isTintSrc(l.src) ? look.tints[l.src] : `color-mix(in srgb, ${look.color} 75%, transparent)` } : {}),
        };
        return (
          <div key={l.key} style={rowStyle} className={`max-w-full transition-opacity motion-reduce:transition-none ${l.leaving ? "opacity-0" : ""}`}>
            <span className={`wrap-anywhere box-decoration-clone ${look.boxed ? "rounded bg-scrim-heavy px-[0.4em] py-[0.05em]" : ""}`}>
              {/* A continuation row lines up under the icon's words when left-aligned; centered, it has no indent. */}
              {other && (l.icon ? <SpeakerIcon src={l.src} label={l.label} /> : !centered && <span className="inline-block w-[1.1em]" />)}
              {l.words.map((x, i) => (
                <span key={x.id} className="transition-opacity duration-(--anim-default) ease-out starting:opacity-0 motion-reduce:transition-none">
                  {i ? " " : ""}{x.open && OPEN_MARK}{x.w}
                  {/* A chat message read aloud: the closing mark's room is held from the start, so it lands without moving a word. */}
                  {x.close !== undefined && <span className={x.close ? "" : "opacity-0"}>{CLOSE_MARK}</span>}
                </span>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** An element's size, read when it changes (never as words arrive). */
function useSize<T extends HTMLElement>(on: boolean): [RefObject<T | null>, Picture] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<Picture>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const read = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [on]);
  return [ref, size];
}

/** How wide the look's characters are against Fira Sans semibold: its face, and bold's allowance. */
const widthOf = (look: CaptionLook) => fontWidthFactor(look.font) * weightWidthFactor(captionWeightShown(look.weight, faceWeights(look.font)));

/** The rows of a window `width` wide with text `font` high: the box's padding kept out of the budget. */
const layoutFor = (rows: number, width: number, font: number, look: CaptionLook, scale = OTHER_SCALE) =>
  rowLayout(rows, width - 0.8 * font, font, widthOf(look), scale);

/** The default window's floor on this device: the chat's smallest text (`px`), its column a whole row wide. */
const floorOf = (px: number | null, look: CaptionLook): CaptionFloor | undefined =>
  px === null ? undefined : { font: px, column: (f) => rowWidth(ROW_BUDGET, f, widthOf(look)) + 0.8 * f };

// The picture the window was last placed in, and the floor there: the menu's Size row steps from it
// (popped out too, where no picture is drawn; before any, the popped-out window's own 1000 × 1000).
type Placed = { pic: Picture; floorPx: number | null };
let placed: Placed | null = null;
const placedListeners = new Set<() => void>();
function setPlaced(p: Placed): void {
  if (placed && placed.pic.width === p.pic.width && placed.pic.height === p.pic.height && placed.floorPx === p.floorPx) return;
  placed = p;
  for (const l of placedListeners) l();
}
const subscribePlaced = (l: () => void) => { placedListeners.add(l); return () => { placedListeners.delete(l); }; };
const usePlaced = () => useSyncExternalStore(subscribePlaced, () => placed, () => null);
const FILL_PIC: Picture = { width: 1000, height: 1000 };

// ---- over the picture ----

/**
 * The caption window over the picture, for one player. `playing`: whether this player's picture is
 * moving now (the measured delay counts only then); an embed that cannot say passes true.
 */
export function CaptionsOverlay({ player, playing }: { player: CaptionPlayer; playing: boolean }) {
  const prefs = useCaptionPrefs();
  const seen = useSeen();
  const { popped, moving } = useCaptionUi();
  const measured = usePlayerDelay();
  const delay = captionDelayS(player, measured, playing, prefs.delays);
  const show = prefs.on && seen;
  const { source, mode } = player;
  // The menu's Delay row reads the player being watched from here.
  useEffect(() => {
    setUi({ player: { player: { source, mode }, playing } });
  }, [source, mode, playing]);
  // Only this player going away ends move mode (a pause or a resume does not).
  useEffect(() => () => setUi({ player: null, moving: false }), []);
  // The browser window's own document says when it opens and when it goes (CaptionsPopout).
  useEffect(() => {
    if (!show) return;
    // A pop-out that closed while this overlay was away (a past stream played) said so to nobody.
    if (ui.popped === "browser" && !popoutOpen()) setUi({ popped: false });
    const on = (e: StorageEvent) => {
      if (e.key !== POPOUT_KEY || !e.newValue) return;
      if (e.newValue.startsWith("open")) setUi({ popped: "browser", moving: false });
      else if (ui.popped === "browser") setUi({ popped: false });
    };
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, [show]);
  // The pop-out document follows this page's hold.
  useEffect(() => {
    if (!show) return;
    const v = String(Math.round(delay * 10) / 10);
    if (lsGet(HOLD_KEY) !== v) lsSet(HOLD_KEY, v);
  }, [show, delay]);
  if (!show) return null;
  if (popped === "browser") return null;
  if (popped) return <CaptionsWindow feed={{ kind: "live", delay }} />;
  return <InPicture own={source === "native"} moving={moving} feed={{ kind: "live", delay }} prefs={prefs} />;
}

/**
 * The caption window over a past stream's recording (PastStreamPlayer), fed by its kept transcript
 * (`langs`, the spoken language first, never empty) at the position being played. The same window, look and
 * place as live; it pops out into the site's Window only (a browser window of its own would not
 * know the position).
 */
export function PastCaptionsOverlay({ streamId, langs }: { streamId: string; langs: readonly string[] }) {
  const prefs = useCaptionPrefs();
  const { moving, popped: uiPopped } = useCaptionUi();
  const popped = pastPopped(uiPopped);
  // Only this player going away ends move mode and its own pop-out (the site's Window). A live
  // pop-out in a browser window of its own is the live feed's: it stays open, and the live
  // subtitles stay there when the replay is left (before 2026-12-16 the replay's subtitles were
  // hidden by it, and leaving drew the live ones in the picture as well).
  // Its own Window closing hands back to a live browser pop-out still open.
  useEffect(() => () => setUi({ moving: false, ...(ui.popped === "window" ? { popped: popoutOpen() ? "browser" as const : false as const } : {}) }), []);
  if (!prefs.on) return null;
  const feed: Feed = { kind: "past", streamId, langs };
  if (popped) return <CaptionsWindow feed={feed} />;
  return <InPicture own={false} moving={moving} feed={feed} prefs={prefs} />;
}

function InPicture({ own, moving, feed, prefs }: { own: boolean; moving: boolean; feed: Feed; prefs: ReturnType<typeof useCaptionPrefs> }) {
  const [ref, pic] = useSize<HTMLDivElement>(true);
  const [probe, floorPx] = useChatTextFloor();
  const stored = useCaptionGeom();
  const touch = useTouchPrimary();
  // A side edge, the top edge or the corner re-lays the rows as it goes; a move only translates.
  const [live, setLive] = useState<{ geom: CaptionGeom; rows: number } | null>(null);
  const rows = live?.rows ?? prefs.rows;
  // The default window's text never under the chat's smallest; its column then holds a whole row.
  const floor = floorOf(floorPx, prefs.look);
  const box = placeCaptionWindow(live?.geom ?? stored, pic, rows, floor);
  // Other speakers' smaller text keeps the same floor on the default window (not on a person's own size).
  const scale = otherScale(box.font, live?.geom ?? stored ? null : floorPx);
  const layout = layoutFor(rows, box.width, box.font, prefs.look, scale);
  useEffect(() => { if (pic.width) setPlaced({ pic, floorPx }); }, [pic, floorPx]);
  const lines = useFeedRows(feed, true, prefs.lang, layout);
  const probeEl = <span ref={probe} aria-hidden="true" className="invisible absolute" style={{ fontSize: CHAT_FONT_XS }} />;
  const frame = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ grip: CaptionGrip; x: number; y: number; start: CaptionBox; rows: number } | null>(null);
  // A gesture under way keeps the frame's handlers until it ends, even if every row goes meanwhile.
  const [held, setHeld] = useState(false);
  // Our player with a mouse: the frame takes the pointer only while rows show (else the picture's).
  const interactive = moving || (own && !touch && (lines.length > 0 || held));
  useEffect(() => {
    if (!moving) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") setUi({ moving: false }); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [moving]);
  if (!pic.width) return <div ref={ref} className="pointer-events-none absolute inset-0">{probeEl}</div>;

  const height = windowHeight(rows, box.font);
  type Gesture = NonNullable<typeof gesture.current>;
  const result = (g: Gesture, e: ReactPointerEvent) => dragCaptionWindow(g.start, g.rows, g.grip, e.clientX - g.x, e.clientY - g.y, pic, { min: MIN_ROWS, max: MAX_ROWS });
  // One set of handlers on the frame: a press on a handle (its data-grip) resizes, anywhere else moves.
  const begin = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { return; }
    const grip = ((e.target as HTMLElement).closest("[data-grip]") as HTMLElement | null)?.dataset.grip as CaptionGrip | undefined;
    gesture.current = { grip: grip ?? "move", x: e.clientX, y: e.clientY, start: box, rows };
    setHeld(true);
  };
  const move = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const r = result(g, e);
    if (g.grip === "move") {
      const to = placeCaptionWindow(r.geom, pic, r.rows);
      if (frame.current) frame.current.style.transform = `translate(${to.left - g.start.left}px, ${to.bottom - g.start.bottom}px)`;
    } else setLive(r);
  };
  const end = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setHeld(false);
    const r = result(g, e);
    if (frame.current) frame.current.style.transform = "";
    setLive(null);
    // A plain click (no movement past a few px) keeps nothing.
    if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < CLICK_PX) return;
    saveGeom(r.geom);
    if (r.rows !== prefs.rows) writeKey("captionsRows", r.rows);
  };
  const cancel = () => {
    gesture.current = null;
    setHeld(false);
    if (frame.current) frame.current.style.transform = "";
    setLive(null);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    const g = geomOf(box, pic);
    saveGeom(geomOf(placeCaptionWindow({ ...g, x: g.x + d[0]!, y: g.y + d[1]! }, pic, rows), pic));
  };
  // Handles a finger can hit while moving; slimmer for a mouse on our own player.
  const hit = moving ? "2.75rem" : "0.75rem";
  // A named group: the player has its own `.group`, whose hover must not show this frame.
  const shown = moving ? "border-strong/70" : interactive ? "border-transparent group-hover/caption:border-strong/70 group-focus-visible/caption:border-strong/70" : "border-transparent";
  const handle = `absolute ${interactive ? "pointer-events-auto" : "pointer-events-none"}`;
  // The corner's mark shows with the dashed frame, where the corner is (the frame's top right).
  const markShown = moving ? "" : "opacity-0 group-hover/caption:opacity-100 group-focus-visible/caption:opacity-100";

  return (
    <div ref={ref} className="pointer-events-none absolute inset-0 z-[5]">
      {probeEl}
      <div
        ref={frame}
        role={interactive ? "group" : undefined}
        aria-label={interactive ? "Subtitles" : undefined}
        tabIndex={interactive ? 0 : undefined}
        onKeyDown={interactive ? onKey : undefined}
        className={`group/caption absolute rounded border border-dashed outline-none ${shown} ${interactive ? "pointer-events-auto cursor-move touch-none" : ""}`}
        style={{ left: box.left, top: box.bottom - height, width: box.width, height }}
        onPointerDown={interactive ? begin : undefined}
        onPointerMove={interactive ? move : undefined}
        onPointerUp={interactive ? end : undefined}
        onPointerCancel={interactive ? cancel : undefined}
        onLostPointerCapture={interactive ? cancel : undefined}
      >
        <CaptionRows lines={lines} look={prefs.look} font={box.font} scale={scale} />
        {interactive && (
          <>
            <div aria-hidden="true" data-grip="left" className={`${handle} inset-y-0 cursor-ew-resize`} style={{ left: `calc(${hit} / -2)`, width: hit }} />
            <div aria-hidden="true" data-grip="right" className={`${handle} inset-y-0 cursor-ew-resize`} style={{ right: `calc(${hit} / -2)`, width: hit }} />
            <div aria-hidden="true" data-grip="top" className={`${handle} inset-x-0 cursor-ns-resize`} style={{ top: `calc(${hit} / -2)`, height: hit }} />
            <div aria-hidden="true" data-grip="corner" className={`${handle} cursor-nesw-resize`} style={{ top: `calc(${hit} / -2)`, right: `calc(${hit} / -2)`, width: hit, height: hit }} />
            <div aria-hidden="true" data-corner-mark="" className={`pointer-events-none absolute -right-px -top-px size-2.5 rounded-tr border-t-2 border-r-2 border-strong ${markShown}`} />
          </>
        )}
      </div>
    </div>
  );
}

// ---- popped out ----

/** The box's vertical padding (px): py-1 on each side. */
const FILL_PAD_Y = 8;

/** The text size (px) of the rows filling a `width` × `height` box: the window's proportion of text
 *  size to column width, no taller than lets one row more than `rows` fit (another speaker's row
 *  arriving for a moment, captions.ts), within 12 to 64 (below 12 the top row is cut).
 *  @test-only exported so a test checks the fit with numbers jsdom cannot lay out; CaptionsFill calls it. */
export function fillFont(ratio: number, width: number, height: number, rows: number): number {
  const byHeight = (height - FILL_PAD_Y) / ((rows + 1) * CAPTION_LINE);
  return Math.max(12, Math.min(64, ratio * width, byHeight));
}

/** The rows filling a box (the Window's body, the pop-out document). */
function CaptionsFill({ feed }: { feed: Feed }) {
  const prefs = useCaptionPrefs();
  const geom = useCaptionGeom();
  const [ref, size] = useSize<HTMLDivElement>(true);
  const ratio = placeCaptionWindow(geom, FILL_PIC, prefs.rows);
  const font = fillFont(ratio.font / ratio.width, size.width, size.height, prefs.rows);
  const layout = layoutFor(prefs.rows, size.width, font, prefs.look);
  const lines = useFeedRows(feed, size.width > 0, prefs.lang, layout);
  return (
    <div ref={ref} className="h-full w-full overflow-hidden px-2 py-1">
      {size.width > 0 && <CaptionRows lines={lines} look={prefs.look} font={font} />}
    </div>
  );
}

/** The popped-out subtitles' background: the glass color at the person's own Background opacity. */
function usePoppedFill(): string {
  return `color-mix(in srgb, ${useKey("glassColor")} ${useKey("captionsBg")}%, transparent)`;
}

/** The Subtitles window's smallest box: its band and a row of text at the default size. */
const SUBTITLES_MIN = { w: 160, h: 72 };

/** The captions in the site's own window; closing it puts them back in the picture. */
function CaptionsWindow({ feed }: { feed: Feed }) {
  const fill = usePoppedFill();
  return (
    <Window
      presentation="floating"
      name="Subtitles"
      mark={<ClosedCaptioning size={14} weight="bold" />}
      storageKey="bb_captions_window_geom"
      defaultSize={{ w: 480, h: 220 }}
      minSize={SUBTITLES_MIN}
      surface={fill}
      // The browser window runs the live feed of its own; a past stream's position stays on this page.
      popoutUrl={feed.kind === "live" ? "/popout/subtitles" : undefined}
      onPoppedOut={() => setUi({ popped: "browser" })}
      onClose={() => setUi({ popped: false })}
    >
      <CaptionsFill feed={feed} />
    </Window>
  );
}

/** The pop-out document (/popout/subtitles): its own feed, the opening page's hold; nothing while
 *  Subtitles is off. It tells the opening page when it opens and when it goes (`pagehide`), so the
 *  captions are in one place: here while it is open, back in the picture once it is gone. */
export function CaptionsPopout() {
  useCaptionsFeed();
  const on = useKey("captionsOn");
  const hold = useSyncExternalStore(subscribeHold, () => lsGet(HOLD_KEY), () => null);
  const n = Number.parseFloat(hold ?? "");
  const fill = usePoppedFill();
  useEffect(() => {
    lsSet(POPOUT_KEY, `open:${Date.now()}`);
    const gone = () => lsSet(POPOUT_KEY, `closed:${Date.now()}`);
    window.addEventListener("pagehide", gone);
    // The CC menu is on the page that opened this one: a setting it writes reaches here as the
    // browser's storage event, turned into the re-read a change made on this page gives.
    const settings = new Set(Object.values(ENTRIES).map((x) => x.ls));
    const changed = (e: StorageEvent) => {
      if (e.key && settings.has(e.key)) window.dispatchEvent(new CustomEvent("bb:setting", { detail: e.key }));
    };
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("pagehide", gone);
      window.removeEventListener("storage", changed);
    };
  }, []);
  return (
    <div data-captions-popout="" className="h-dvh w-full" style={{ background: fill }}>
      {/* The page's own background goes: only the Background fill is drawn (a capture of the
          window, an OBS browser source, sees through it where it is see-through). */}
      <style>{"html, body { background: transparent !important; }"}</style>
      {on &&<CaptionsFill feed={{ kind: "live", delay: Number.isFinite(n) && n >= 0 ? n : 0 }} />}
    </div>
  );
}
function subscribeHold(l: () => void): () => void {
  const on = (e: StorageEvent) => { if (e.key === HOLD_KEY) l(); };
  window.addEventListener("storage", on);
  return () => window.removeEventListener("storage", on);
}

// ---- the CC control ----

const SELECT = `${FIELD} max-w-[9rem] px-1 text-xs`;
/** A pressed button: the panel's "selected" (light fill, dark content), at the panel button's size. */
const PRESSED = "h-6 shrink-0 rounded-md border border-edge bg-strong px-2.5 text-xs font-medium text-on-accent outline-none focus-visible:ring-1 focus-visible:ring-edge-bright";

/** The CC menu's rows (captionMenuRows), made of the settings panel's own rows and controls.
 *  `tall`: rows a finger can hit (the phone's sheet). `onDone`: closes the menu that holds these
 *  rows, after a pick that hands the picture over (moving, popping out). `past`: a past stream's
 *  kept languages (its menu: Language only with two or more, no Delay); absent: live, drawn once a
 *  feed is seen. */
export function CaptionsMenuItems({ tall = false, onDone, past }: { tall?: boolean; onDone?: () => void; past?: readonly string[] }) {
  const { on, delays, lang, look, rows } = useCaptionPrefs();
  const geom = useCaptionGeom();
  const where = usePlaced();
  const seen = useSeen();
  const spoken = useSpoke();
  const bg = useKey("captionsBg");
  const { moving, popped: uiPopped, player } = useCaptionUi();
  const popped = past ? pastPopped(uiPopped) : uiPopped;
  const measured = usePlayerDelay();
  const liveLangs = useLiveLangs();
  if (!past && !seen) return null;
  const delay = player ? captionDelayS(player.player, measured, player.playing, delays) : null;
  const kept: readonly string[] = past ? menuOrder(past) : liveLangs;
  const shown = new Set<CaptionMenuRow>(captionMenuRows({ past: past ?? null, delay: delay !== null, popped: !!popped, live: kept }));
  const step = (dir: -1 | 1 | null) => {
    if (!player) return;
    writeKey("captionsDelay", JSON.stringify(stepCaptionDelay(player.player, measured, player.playing, delays, dir)));
  };
  const auto = player ? delays[player.player.source] === undefined : true;
  // Size: the text the corner sets, in steps of the default window's (captionWindow.ts stepCaptionSize).
  const size = stepCaptionSize(geom, where?.pic ?? FILL_PIC, rows, where ? floorOf(where.floorPx, look) : undefined);
  const has = faceWeights(look.font);
  // A phone's row stands 44 px tall around the panel's own row; its buttons take a fingertip's reach.
  const line = (label: string, control: ReactNode) => {
    const row = <Row label={label}>{control}</Row>;
    return tall ? <div key={label} className="flex min-h-11 flex-col justify-center">{row}</div> : <div key={label}>{row}</div>;
  };
  const hit = tall ? "tap-hit-44" : "";
  const action = (label: string, onClick: () => void, pressed?: boolean) => (
    <button type="button" onClick={onClick} aria-pressed={pressed} className={`${pressed ? PRESSED : btn} ${hit}`}>
      {label}
    </button>
  );
  return (
    <div className="space-y-1 px-3 py-2">
      {/* A press anywhere on the row (the label's own activation) presses the switch. */}
      <label className="block cursor-pointer">
        {line("Subtitles", <Toggle label="Subtitles" on={on} onToggle={() => writeKey("captionsOn", !on)} className={hit} />)}
      </label>
      {shown.has("language") && line("Language",
        <select aria-label="Language" value={shownCaptionLang(kept, lang)} onChange={(e) => writeKey("captionsLang", e.target.value)} className={SELECT}>
          {kept.map((code) => <option key={code} value={code}>{captionLangName(code)}</option>)}
        </select>)}
      {shown.has("delay") && delay !== null && line("Delay",
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Less delay" onClick={() => step(-1)} className={`${iconBtn} ${hit}`}><Minus size={12} weight="bold" /></button>
          <span className="w-10 text-center text-xs tabular-nums text-body">{delay.toFixed(1)} s</span>
          <button type="button" aria-label="More delay" onClick={() => step(1)} className={`${iconBtn} ${hit}`}><Plus size={12} weight="bold" /></button>
          {action("Auto", () => step(null), auto)}
        </div>)}
      {line("Font",
        <select aria-label="Font" value={look.font} onChange={(e) => writeKey("captionsFont", e.target.value)} className={SELECT}>
          {[CAPTION_FONT, ...FONTS].map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>)}
      {line("Size",
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Smaller" disabled={!size.less} onClick={() => saveGeom(size.less)} className={`${iconBtn} ${hit} disabled:opacity-40`}><Minus size={12} weight="bold" /></button>
          <span className="w-10 text-center text-xs tabular-nums text-body">{size.percent}%</span>
          <button type="button" aria-label="Larger" disabled={!size.more} onClick={() => saveGeom(size.more)} className={`${iconBtn} ${hit} disabled:opacity-40`}><Plus size={12} weight="bold" /></button>
        </div>)}
      {line("Weight",
        <select aria-label="Weight" value={captionWeightShown(look.weight, has)} onChange={(e) => writeKey("captionsWeight", Number(e.target.value) as CaptionWeight)} className={SELECT}>
          {captionWeightsFor(has).map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
        </select>)}
      {line("Align",
        <select aria-label="Align" value={look.align} onChange={(e) => writeKey("captionsAlign", e.target.value === "center" ? "center" : "left")} className={SELECT}>
          <option value="left">Left</option>
          <option value="center">Center</option>
        </select>)}
      {line("Color", <ColorInput value={look.color} onChange={(c) => writeKey("captionsColor", c)} />)}
      {spoken.map((s) => line(TINT[s].label, <ColorInput value={look.tints[s]} onChange={(c) => writeKey(TINT[s].key, c)} />))}
      {line("Shadow", <Toggle label="Shadow" on={look.shadow} onToggle={() => writeKey("captionsShadow", !look.shadow)} className={hit} />)}
      {line("Box", <Toggle label="Box" on={look.boxed} onToggle={() => writeKey("captionsBox", !look.boxed)} className={hit} />)}
      {popped && (
        <div className={tall ? "flex min-h-11 flex-col justify-center" : ""}>
          <Slider label="Background" min={0} max={100} value={bg} display={`${bg}%`} scale={1} onChange={(v) => writeKey("captionsBg", v)} />
        </div>
      )}
      <div className={`flex flex-wrap ${tall ? "gap-3 pt-3" : "gap-1.5 pt-1"}`}>
        {shown.has("move") && action(moving ? "Done moving" : "Move and resize", () => { setUi({ moving: !moving }); onDone?.(); }, moving)}
        {shown.has("popout") && action("Pop out", () => { setUi({ popped: "window", moving: false }); onDone?.(); })}
        {shown.has("reset") && action("Reset", resetCaptionLook)}
      </div>
    </div>
  );
}

/** The room (px) a menu opening from `el` has, up or down, inside the first box above it that clips
 *  (the player's box over an embed) or the screen: read once, when the menu opens. */
function menuRoom(el: HTMLElement | null, dir: "up" | "down"): number {
  if (!el) return 416;
  const at = el.getBoundingClientRect();
  let lo = 0;
  let hi = window.innerHeight;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowY !== "visible" || s.overflowX !== "visible") {
      const r = p.getBoundingClientRect();
      lo = Math.max(lo, r.top);
      hi = Math.min(hi, r.bottom);
      // The bar under the picture sits in the same panel and paints over a menu that opens down.
      const below = p.querySelector('[data-bar="video-bottom"]')?.getBoundingClientRect();
      if (dir === "down" && below && below.top > at.bottom) hi = Math.min(hi, below.top);
      break;
    }
  }
  return Math.max(120, (dir === "up" ? at.top - lo : hi - at.bottom) - 8);
}

const MENU = "z-40 w-[18rem] max-w-[calc(100vw-1rem)] max-h-[min(26rem,70dvh)] overflow-y-auto rounded-lg glass";

/** The CC menu on a phone: the phone's sheet (the Window's peek panel, presented as the long-press
 *  sheet of a chat message, MessageSheet), every row in reach without a scroll inside it. */
function CaptionsSheet({ onClose, opener, past }: { onClose: () => void; opener: RefObject<HTMLElement | null>; past?: readonly string[] }) {
  // The CC control is inside: its own press closes the sheet (a press counted outside as well
  // would close it on mousedown and the click's toggle would open it again).
  const bodyRef = useSheetDismiss(onClose, opener);
  return (
    <Window presentation="panel" kind="peek" name="Subtitles" title="Subtitles" mark={<ClosedCaptioning size={14} weight="bold" />} onClose={onClose}>
      <div ref={bodyRef} className="pb-2">
        <CaptionsMenuItems tall onDone={onClose} past={past} />
      </div>
    </Window>
  );
}

/** The CC control in the player's top bar (StreamEmbedBar), for an embed: the embed's own bar is the
 *  platform's, and nothing of ours may sit over its frame (an embed reads itself as covered). `past`:
 *  a past stream's kept languages (its menu); absent: live, drawn once a feed is seen. */
export function CaptionsBarControl({ past }: { past?: readonly string[] }) {
  const on = useKey("captionsOn");
  const seen = useSeen();
  const narrow = useNarrowViewport();
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState(416);
  const wrap = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // The phone's sheet closes itself (it is portaled out of this box).
  useOutsideClick(wrap, close, { enabled: open && !narrow, escape: true });
  if (!past && !seen) return null;
  const toggle = () => {
    // It opens downward inside the player's box, which clips it: never taller than the room below the bar.
    setRoom(menuRoom(wrap.current, "down"));
    setOpen((v) => !v);
  };
  return (
    <div ref={wrap} className="relative flex items-center">
      <BarButton
        size="touch"
        icon={<ClosedCaptioning size={15} weight={on ? "fill" : "bold"} />}
        label="Subtitles"
        active={on}
        expanded={open}
        onClick={toggle}
      />
      {open && (narrow ? <CaptionsSheet onClose={close} opener={wrap} past={past} /> : (
        <div aria-label="Subtitles menu" className={`absolute right-0 top-full mt-1 ${MENU}`} style={{ maxHeight: `min(26rem, 70dvh, ${room}px)` }}>
          <CaptionsMenuItems onDone={close} past={past} />
        </div>
      ))}
    </div>
  );
}

/** The CC button and its menu in our own player's bar; the menu opens above it (a phone: its sheet). */
export function CaptionsButton({ className }: { className: string }) {
  const on = useKey("captionsOn");
  const seen = useSeen();
  const narrow = useNarrowViewport();
  const [open, setOpen] = useState(false);
  const [room, setRoom] = useState(416);
  const wrap = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useOutsideClick(wrap, close, { enabled: open && !narrow, escape: true });
  if (!seen) return null;
  const toggle = () => {
    // It opens upward: never taller than the room above the bar.
    setRoom(menuRoom(wrap.current, "up"));
    setOpen((v) => !v);
  };
  return (
    <div ref={wrap} className="relative">
      <button type="button" onClick={toggle} aria-expanded={open} aria-pressed={on} title="Subtitles" className={className}>
        <ClosedCaptioning size={16} weight={on ? "fill" : "bold"} />
      </button>
      {open && (narrow ? <CaptionsSheet onClose={close} opener={wrap} /> : (
        <div aria-label="Subtitles menu" className={`absolute right-0 bottom-full mb-1 ${MENU}`} style={{ maxHeight: `min(26rem, 70dvh, ${room}px)` }}>
          <CaptionsMenuItems onDone={close} />
        </div>
      ))}
    </div>
  );
}
