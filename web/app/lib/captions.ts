// Live subtitles, as the browser keeps them (stream-api captions.js sends them; the `captions`
// module). Pure, apart from the one store at the bottom: node --test loads it.
//
// TIMING. Every word carries its spoken start `a` on the SERVER's clock (ms). This browser's
// offset to that clock is the smallest `Date.now() - frame.now` of the last minute (transit only
// ever adds). A word shows at a + offset + delay, where delay is how far this player's picture is
// behind real time: the player's measured figure (app/lib/playerDelay.ts) while it plays, else the
// typical figure for the source below, plus the viewer's own nudge. A word whose time has passed
// shows at once.
//
// ONLY SETTLED WORDS ARRIVE. The server sends a word once the transcriber has settled it, so a word
// here is never revised or taken back: the fold only appends. (The server also sends a `settle`
// after each batch, for pages on an older build; it is nothing to do here.)
//
// EVERYTHING ON THE PICTURE'S CLOCK. A `clear` (4 s of silence) or `off` does not delete: it stamps
// the words it ends with its frame's `now` (server ms), and they stop showing at that time plus the
// same hold, so a player well behind still shows every word; a `sources` list that leaves a speaker
// out ends that speaker's words the same way.
//
// A RECONNECT ENDS, IT DOES NOT DELETE. When the socket really opens again (not a subscriber joining
// an open one), the words still open count as ended at that moment (the state's `reopen`), so with
// nothing after it they leave on the picture's clock like any ended block. The `snapshot` the server
// sends after an open reconciles, per source: a last block that is open (or ended only by the reopen)
// and shares a word with the snapshot continues, its words untouched and the snapshot's new ones
// appended; otherwise that block ends and the snapshot's words start a new one. A source the
// snapshot leaves out ends as a `sources` list ends it. Word ids survive, so nothing is drawn again.
//
// THE TIME THE BOX IS READ AT NEVER STEPS BACK BY A LITTLE (steadyTime). The box is worked out afresh
// at each draw from the time, so a time that stepped back would take shown words off and draw them
// again. Live it is the local time less the hold; over a past stream, the position played.
//
// ROWS (the stream overlay's rules). A source's words are laid into rows by a character budget,
// greedily from the first word of their block (the words one `clear` ends): adding a word never moves
// one already placed, so a word keeps its row. The window has a number of rows (1 to 4),
// filled from the bottom. The budget comes from the window's width and text size (rowLayout), never
// from measuring the page.
//
// WHO HAS WHICH ROWS. When a speaker's row starts, that speaker's allotment is every row if nobody
// else shows words; else one row, unless they are the main speaker (the streamer, `mic`, whenever
// he shows words; else whoever was showing first), who has the rows the others leave (at least
// one). The new row rolls that speaker's own oldest rows off down to the allotment. Nothing else
// removes a row before its block leaves: another speaker starting or stopping never takes a row
// away or brings one back. So the box shows at most one row more than its count, for as long as a
// speaker who arrived over a full box waits for the main speaker's next row.
//
// HOLD AND FADE. An ended block leaves at the later of its end and its last word's spoken end plus
// a reading hold (the characters of its rows then showing, at READ_CHARS_PER_S, 1.5 s to 4 s), then
// fades over FADE_MS. Live, the end is the `clear` 4 s after the last word, so it is that. A row
// that rolls one off waits up to ROW_WAIT_MS for the one it replaces to have been read.
//
// ANOTHER LANGUAGE. Until its first translated line falls due the box shows the words as spoken; from
// then on it stays in that language (empty between lines), and the spoken words come back only once
// no translated line has fallen due for two minutes (captionView).

import type { DelayMode, DelaySource, PlayerDelay } from "./playerDelay.ts";
import { STREAM_CLOCK } from "./streamClock.generated.mjs";
import { CAPTION_LANGUAGES } from "./captionLanguages.generated.mjs";

/** `end`: the server time of the `clear` or `off` that ended this word's block; absent while open.
 *  `br`: a row begins at this word (a past stream's layout; replayCaptions.ts). */
export type CaptionWord = { id: string; w: string; a: number; b: number; end?: number; br?: true };
export type CaptionSource = { src: string; label: string };
export type CaptionEvent =
  | { kind: "sources"; list: CaptionSource[] }
  | { kind: "add"; src: string; id: string; w: string; a: number; b: number }
  | { kind: "clear"; src: string }
  | { kind: "snapshot"; sources: CaptionSource[]; words: Record<string, CaptionWord[]> }
  | { kind: "off" }
  | QuoteEvent
  | TranslatedLine;
/** The streamer read a chat message aloud (stream-api read-aloud.js): words `from`..`to` of `src` are
 *  its quotation. Sent again with the same `q` as `to` moves on; from/to null withdraws it. */
export type QuoteEvent = { kind: "quote"; src: string; q: string; from: string | null; to: string | null };
/** A quotation as kept here: the ids of its first and last word. */
export type CaptionQuote = { src: string; from: string; to: string };
/** One finished line translated into `lang`: a = its first word's spoken start, b = its last word's
 *  end (server ms). Sent only while some viewer asks for that language. `at`: when it arrived here
 *  (its frame's server time), set by the fold. */
export type TranslatedLine = { kind: "line"; lang: string; src: string; a: number; b: number; text: string; at?: number };
/** The socket frame (wsFrames.ts `captions`). */
export type CaptionsFrame = { type: "captions"; now: number; events: CaptionEvent[]; translated?: boolean; langs?: unknown };

export type CaptionsState = {
  labels: Record<string, string>; words: Record<string, CaptionWord[]>; lines: TranslatedLine[];
  /** Quotations by their id `q`. */
  quotes: Record<string, CaptionQuote>;
  /** The server time the socket really opened again at, until the next frame: the words still open
   *  count as ended at it. A snapshot in that frame continues the blocks it shares words with; any
   *  other frame ends them all at it first. */
  reopen?: number;
};
/** Nothing showing. @test-only captions.test.ts folds from it and compares a reset against it; the store starts from it here. */
export const NO_CAPTIONS: CaptionsState = { labels: {}, words: {}, lines: [], quotes: {} };

/** A language's name in its own language (config/caption-languages.mjs, the menu stream-api
 *  translates from); the code itself for one not on it. */
export const captionLangName = (code: string): string => CAPTION_LANGUAGES.entry(code)?.own ?? code;

/** A menu's languages as shown: the first (the spoken language) first, the rest in the menu's order
 *  (one not on it last). */
export function menuOrder(langs: readonly string[]): string[] {
  const at = (c: string) => { const i = CAPTION_LANGUAGES.CODES.indexOf(c); return i < 0 ? CAPTION_LANGUAGES.CODES.length : i; };
  const [first, ...rest] = langs;
  return first === undefined ? [] : [first, ...rest.sort((a, b) => at(a) - at(b))];
}

/** The languages offered by default: the default spoken language, then the default translations. */
const DEFAULT_OFFERED: readonly string[] = CAPTION_LANGUAGES.resolve(null, null).offered;

/** The language this page asks the server to translate into, from the two saved settings (on, and
 *  the pick) and the spoken language (the live menu's first): null with subtitles off, the spoken
 *  language picked, or a pick not on the menu, so nothing is translated for it. */
export function captionLangToAsk(on: string | null, lang: string | null, spoken: string | undefined): string | null {
  if (on !== "1" || lang === null || lang === (spoken ?? CAPTION_LANGUAGES.DEFAULT_SPOKEN)) return null;
  return CAPTION_LANGUAGES.CODES.includes(lang) ? lang : null;
}

/** The language shown from the offered ones (the spoken language first): the pick when offered,
 *  else the first (no pick, or one no longer offered: the words as spoken). */
export const shownCaptionLang = (offered: readonly string[], pick: string): string => (offered.includes(pick) ? pick : offered[0] ?? CAPTION_LANGUAGES.DEFAULT_SPOKEN);

/** Translated lines kept here (every language together). */
const KEEP_LINES = 12;

/** Characters a row holds at the default window (half a wide picture), and the budget the store trims
 *  by. @test-only captions.test.ts lays rows against it; used here. */
export const ROW_BUDGET = 38;
/** Words kept per source here; past it, whole leading rows go down to half of it, so a trim (which
 *  may re-lay the rows of a window whose budget is not ROW_BUDGET) comes once in hundreds of words. */
const KEEP = 1000;
/** An ended word is dropped this long after its end: longer than any hold (delay plus nudge). */
const PRUNE_MS = 120_000;
/** How long an ended block takes to fade out once it leaves; the rows' transition (Captions.tsx). */
export const FADE_MS = 500;
/** A reader's pace, in characters a second, for the reading hold. */
const READ_CHARS_PER_S = 17;
/** The reading hold's bounds (ms). */
const HOLD_MIN_MS = 1500;
const HOLD_MAX_MS = 4000;
/** The most a row waits for the row it rolls off to have been read (ms). */
const ROW_WAIT_MS = 300;
/** How long `chars` characters take to read (ms). */
const readMs = (chars: number) => (chars / READ_CHARS_PER_S) * 1000;
/** How long text of `chars` characters stays once its last word is spoken (ms). */
const readingHold = (chars: number) => Math.min(HOLD_MAX_MS, Math.max(HOLD_MIN_MS, readMs(chars)));
/** The closing quotation mark lands this long after its last word showed, if no later word showed first. */
const CLOSE_MS = 700;
/** The quotation marks, as drawn (Captions.tsx) and as counted in a row's width here. */
export const OPEN_MARK = "“";
export const CLOSE_MARK = "”";

/** What a source is called (its icon's accessible name): the microphone is the streamer's and has none. */
const labelOf = (state: Pick<CaptionsState, "labels">, src: string) => (src === "mic" ? "" : (state.labels[src] || src));

/** How the window lays rows: how many, and the characters a row holds for the streamer and for
 *  another speaker (smaller text, less its icon). */
export type RowLayout = { rows: number; budget: number; otherBudget: number };
/** Other speakers' text, as a share of the streamer's (the stream overlay's 0.78). */
export const OTHER_SCALE = 0.78;
/** Characters another speaker's icon takes at the start of a row (continuation rows are indented by
 *  it; Captions.tsx draws both 1.1em wide, ICON_CHARS × GLYPH_EM).
 *  @test-only captions.test.ts checks the other speaker's budget against it; used here. */
export const ICON_CHARS = 2;
/** A character's average width in em (Fira Sans 600 with its spaces, a little over, so a row fits). */
const GLYPH_EM = 0.55;
/** The window's rows: one to four. */
export const MIN_ROWS = 1;
export const MAX_ROWS = 4;

/** The rows a window `widthPx` wide with text `fontPx` high holds: a character budget from the width,
 *  the size and the font's width against Fira Sans (`widthFactor`, settingsFonts fontWidthFactor),
 *  never from measuring the page as words arrive. */
export function rowLayout(rows: number, widthPx: number, fontPx: number, widthFactor = 1, otherScale = OTHER_SCALE): RowLayout {
  const chars = (px: number) => Math.floor(widthPx / (px * GLYPH_EM * widthFactor));
  return {
    rows: Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.round(rows))),
    budget: Math.max(8, chars(fontPx)),
    otherBudget: Math.max(6, chars(fontPx * otherScale) - ICON_CHARS),
  };
}
/** Other speakers' share of the text size: the overlay's 0.78, raised where that would put their
 *  text under the window's floor (px; the default window on a small screen), never above the
 *  streamer's. No floor (a person's own size, the popped-out window): 0.78. */
export function otherScale(fontPx: number, floorPx: number | null): number {
  return floorPx ? Math.min(1, Math.max(OTHER_SCALE, floorPx / fontPx)) : OTHER_SCALE;
}
/** The column width (px, the box's padding not counted) in which a row holds `chars` characters of
 *  text `fontPx` high: rowLayout's budget read backwards. */
export function rowWidth(chars: number, fontPx: number, widthFactor = 1): number {
  return Math.ceil(chars * fontPx * GLYPH_EM * widthFactor) + 1;
}

/** The stream overlay's hard shadow (its captions.css `--hard, --soft` at its default offset of 2 px on
 *  a 1920 px source, where the text is 2.4 % of the width: 0.0434 em), all in em so it scales with the
 *  text: a solid black copy offset right and down with its own edge, drop and halo, then the glyph's
 *  own edge, drop and halo. The caption's Shadow where the person's chat has none. */
const H = "0.0434em";
const CAPTION_HARD_SHADOW = [
  `${H} ${H} 0 #000`, `${H} ${H} 0.035em #000`, `${H} ${H} 0.035em #000`,
  `${H} calc(0.04em + ${H}) 0.08em rgba(0,0,0,0.85)`, `${H} ${H} 0.4em rgba(0,0,0,0.45)`,
  "0 0 0.035em #000", "0 0 0.035em #000", "0 0.04em 0.08em rgba(0,0,0,0.85)", "0 0 0.4em rgba(0,0,0,0.45)",
].join(", ");

/** The rows' text shadow: Shadow off, none; on, the person's own chat shadow when their chat has one,
 *  else the stream overlay's hard shadow (a phone's chat has none by default). */
export function captionShadow(on: boolean, chatShadow: boolean): string | null {
  if (!on) return null;
  return chatShadow ? "var(--chat-shadow)" : CAPTION_HARD_SHADOW;
}

/** The text's weights, as the CC menu names them (Semibold, the stream overlay's, is the default). */
const CAPTION_WEIGHTS = [
  { label: "Regular", value: 400 },
  { label: "Semibold", value: 600 },
  { label: "Bold", value: 700 },
] as const;
export type CaptionWeight = (typeof CAPTION_WEIGHTS)[number]["value"];

/** The weight a face with weights `has` (settingsFonts faceWeights; null: any) draws for `want`: the
 *  browser's own font matching (CSS Fonts 4 §5.2), so the menu shows what the rows show. */
export function captionWeightShown(want: CaptionWeight, has: readonly number[] | null): CaptionWeight {
  if (!has || has.includes(want)) return want;
  const above = has.filter((w) => w > want).sort((a, b) => a - b);
  const below = has.filter((w) => w < want).sort((a, b) => b - a);
  const w = want > 500 ? above[0] ?? below[0] : below[0] ?? above[0];
  return (CAPTION_WEIGHTS.find((o) => o.value === w)?.value ?? want);
}

/** The CC menu's weights for a face: only those it has (null: all three). */
export function captionWeightsFor(has: readonly number[] | null): readonly (typeof CAPTION_WEIGHTS)[number][] {
  const own = CAPTION_WEIGHTS.filter((o) => !has || has.includes(o.value));
  return own.length ? own : CAPTION_WEIGHTS;
}

/** How much wider bold is than the semibold the row budget is measured in (GLYPH_EM): Fira Sans 700
 *  against 600, measured 2026-12-18 from the vendored latin files in Chromium over four English
 *  sentences (one in capitals): 1.0054 to 1.0078, rounded up. Lighter weights are no wider. */
const BOLD_WIDTH = 1.01;
/** A drawn weight's width against semibold, for rowLayout's `widthFactor`. */
export const weightWidthFactor = (w: number): number => (w >= 700 ? BOLD_WIDTH : 1);

/** The CC menu's rows. */
export type CaptionMenuRow = "subtitles" | "language" | "delay" | "font" | "size" | "weight" | "align" | "color" | "shadow" | "box" | "move" | "popout" | "reset";

/**
 * The CC menu's rows, in order. Live (`live`: the languages offered): Language only with two or
 * more (the server translates), Delay while a player is watched. A past stream (`past`: its kept
 * languages): Language only with two or more, never Delay (the transcript is on the recording's own clock). Move and Pop out only while
 * the rows are in the picture.
 */
export function captionMenuRows(o: { past: readonly string[] | null; delay: boolean; popped: boolean; live?: readonly string[] }): CaptionMenuRow[] {
  const rows: CaptionMenuRow[] = ["subtitles"];
  if ((o.past ?? o.live ?? DEFAULT_OFFERED).length >= 2) rows.push("language");
  if (!o.past && o.delay) rows.push("delay");
  rows.push("font", "size", "weight", "align", "color", "shadow", "box");
  if (!o.popped) rows.push("move", "popout");
  rows.push("reset");
  return rows;
}

/** The default window's rows. @test-only captions.test.ts lays rows with it; the view's default here. */
export const DEFAULT_LAYOUT: RowLayout = { rows: 2, budget: ROW_BUDGET, otherBudget: ROW_BUDGET - ICON_CHARS };

/**
 * Words laid into rows of at most `budget` characters, greedily in order: a row is closed when the
 * next word does not fit, and a word longer than the budget has a row of its own. Greedy from the
 * first word, so adding words at the end never changes an earlier word's row.
 * @test-only captions.test.ts checks the rows' stability directly; used here by captionLines and translatedLines.
 */
export function layRows<T extends { w: string; br?: true }>(words: readonly T[], budget: number): T[][] {
  const rows: T[][] = [];
  let row: T[] = [];
  let len = 0;
  for (const x of words) {
    const add = (row.length ? 1 : 0) + x.w.length;
    if (row.length && (len + add > budget || x.br)) { rows.push(row); row = []; len = 0; }
    len += (row.length ? 1 : 0) + x.w.length;
    row.push(x);
  }
  if (row.length) rows.push(row);
  return rows;
}

/** A source's words split into blocks: runs that one `clear` (or none yet) ends. */
function blocks(words: readonly CaptionWord[]): CaptionWord[][] {
  const out: CaptionWord[][] = [];
  for (const x of words) {
    const last = out[out.length - 1];
    if (last && last[0]!.end === x.end) last.push(x); else out.push([x]);
  }
  return out;
}

/** A source's words past KEEP cut to half of it by dropping whole leading rows, so every later row
 *  stays as laid at this budget. */
function trim(words: CaptionWord[], budget: number): CaptionWord[] {
  if (words.length <= KEEP) return words;
  const out: CaptionWord[] = [];
  let over = words.length - KEEP / 2;
  for (const b of blocks(words)) {
    const rows = layRows(b, budget);
    while (over > 0 && rows.length > 1) over -= rows.shift()!.length;
    out.push(...rows.flat());
  }
  return out;
}

/** One frame's events folded into the state, as the server folded them, at `now` (the frame's
 *  server time). Never mutates `state`.
 *  @test-only captions.test.ts folds events directly; production reaches it through receiveCaptions here. */
export function foldCaptions(state: CaptionsState, events: readonly CaptionEvent[], now: number): CaptionsState {
  let labels = state.labels;
  const words = { ...state.words };
  let lines = state.lines;
  let quotes = state.quotes;
  const end = (src: string, at = now) => {
    const l = words[src];
    if (l?.some((x) => x.end === undefined)) words[src] = l.map((x) => (x.end === undefined ? { ...x, end: at } : x));
  };
  const keep = (src: string, l: CaptionWord[]) => { words[src] = trim(l, ROW_BUDGET); };
  // A speaker the list leaves out ends (at `at`) like a `clear`: their words stay, under their label,
  // until the picture passes that time (a player behind still shows them).
  const listOnly = (list: readonly CaptionSource[], at: number) => {
    const listed: Record<string, string> = Object.fromEntries(list.map((x) => [x.src, x.label]));
    for (const k of Object.keys(words)) {
      if (k in listed) continue;
      end(k, at);
      if (k in labels && words[k]!.some((x) => x.end! > now - PRUNE_MS)) listed[k] = labels[k]!;
    }
    labels = listed;
  };
  // After a reopen, a frame with no snapshot ends the words still open at the reopen's time.
  let reopen = state.reopen;
  if (reopen !== undefined && !events.some((e) => e.kind === "snapshot")) {
    for (const src of Object.keys(words)) end(src, reopen);
    reopen = undefined;
  }
  for (const e of events) {
    switch (e.kind) {
      case "off": for (const src of Object.keys(words)) end(src); break;
      case "line": {
        if (typeof e.text !== "string" || typeof e.a !== "number" || typeof e.b !== "number") break;
        const l: TranslatedLine = { kind: "line", lang: e.lang, src: e.src, a: e.a, b: e.b, text: e.text, at: now };
        lines = [...lines, l].slice(-KEEP_LINES);
        break;
      }
      case "quote": {
        if (typeof e.q !== "string" || typeof e.src !== "string") break;
        quotes = { ...quotes };
        if (e.from === null || e.to === null) delete quotes[e.q];
        else quotes[e.q] = { src: e.src, from: String(e.from), to: String(e.to) };
        break;
      }
      case "snapshot": {
        // Reconciled, never replacing (the file's header): an open block (or one ended only by the
        // reopen) that shares a word with the snapshot continues; otherwise it ends, at the reopen's
        // time or this frame's, and the snapshot's words start a new block.
        const at = reopen ?? now;
        for (const src of Object.keys(words)) if (!(src in e.words)) end(src, at);
        for (const [src, l] of Object.entries(e.words)) {
          const held = words[src] ?? [];
          const open = new Set(held.filter((x) => x.end === undefined).map((x) => x.id));
          if (!l.some((x) => open.has(x.id))) end(src, at);
          const ids = new Set(held.map((x) => x.id));
          const fresh = l.filter((x) => !ids.has(x.id)).map(({ id, w, a, b }) => ({ id, w, a, b }));
          if (fresh.length) keep(src, [...(words[src] ?? []), ...fresh]);
        }
        listOnly(e.sources, at);
        reopen = undefined;
        break;
      }
      case "sources": listOnly(e.list, now); break;
      case "clear": end(e.src); break;
      case "add": {
        // Appended; a word already held stays as it is.
        const l = words[e.src] ?? [];
        if (!l.some((x) => x.id === e.id)) keep(e.src, [...l, { id: e.id, w: e.w, a: e.a, b: e.b }]);
        break;
      }
    }
  }
  // Words whose end is long past go, so nothing grows.
  for (const [src, l] of Object.entries(words)) {
    const kept = l.filter((x) => x.end === undefined || x.end > now - PRUNE_MS);
    if (!kept.length) delete words[src]; else if (kept.length !== l.length) words[src] = kept;
  }
  // A quotation goes with its first word (an `off` ends the words without deleting them, so their
  // marks stay while a player behind still shows them).
  for (const [q, x] of Object.entries(quotes)) {
    if (words[x.src]?.some((w) => w.id === x.from)) continue;
    if (quotes === state.quotes) quotes = { ...quotes };
    delete quotes[q];
  }
  return { labels, words, lines, quotes };
}

// ---- the clock ----

const OFFSET_WINDOW_MS = 60_000;
export type OffsetSample = { at: number; offset: number };

/** The samples of the last minute with this frame's added, and the offset they give (their minimum).
 *  @test-only captions.test.ts steps the minute directly; production reaches it through receiveCaptions here. */
export function addOffsetSample(samples: readonly OffsetSample[], localNow: number, serverNow: number): { samples: OffsetSample[]; offset: number } {
  const kept = samples.filter((s) => localNow - s.at <= OFFSET_WINDOW_MS);
  kept.push({ at: localNow, offset: localNow - serverNow });
  return { samples: kept, offset: Math.min(...kept.map((s) => s.offset)) };
}

// ---- the delay ----

/** Seconds a source's picture is typically behind real time, used when the player has no figure of
 *  its own (or is not playing): the stream clock's live delay figures (config/stream-clock.mjs). */
const TYPICAL_DELAY_S: Readonly<Record<DelaySource, number> & { nativeHls: number }> = STREAM_CLOCK.TYPICAL_DELAY_S;

export type CaptionPlayer = { source: DelaySource; mode: DelayMode | null };

/**
 * The site's own figure for this player (the delay row's Auto): the measured figure when it is this
 * player's, the player is playing (a paused HLS player keeps measuring a figure that grows) and it
 * measures the whole delay (`edge` is only the distance from the playlist's live edge); otherwise the
 * typical figure for the source.
 */
function autoDelayS(player: CaptionPlayer, measured: PlayerDelay | null, playing: boolean): number {
  const own = measured && measured.source === player.source && measured.mode === player.mode
    && measured.seconds !== null && measured.method !== "edge" && playing ? measured.seconds : null;
  const typical = player.source === "native" && player.mode === "hls" ? TYPICAL_DELAY_S.nativeHls : TYPICAL_DELAY_S[player.source];
  return own ?? typical;
}

/** The person's own delays, by source (the account setting captionsDelay). Absent = Auto. Our
 *  player (`native`) keeps the difference from its measurement, so the total follows the
 *  measurement; an embed keeps the seconds themselves. */
export type CaptionDelays = Partial<Record<DelaySource, number>>;
const DELAY_SOURCES: readonly DelaySource[] = ["native", "youtube", "twitch", "kick", "streamplace"];
/** A stored own value's bound either way, in seconds. */
const DELAY_MAX_S = 60;
/** The delay row's step. */
const DELAY_STEP_S = 0.5;

/** The stored setting read back: known sources with a finite value in bounds; anything else dropped. */
export function parseCaptionDelays(s: string | null): CaptionDelays {
  let raw: unknown;
  try { raw = JSON.parse(s ?? "{}"); } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: CaptionDelays = {};
  for (const k of DELAY_SOURCES) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= DELAY_MAX_S) out[k] = v;
  }
  return out;
}

/** How many seconds to hold a word back for this player: the site's figure, or the person's own for
 *  this source; never below 0 (0 = each word as it arrives). */
export function captionDelayS(player: CaptionPlayer, measured: PlayerDelay | null, playing: boolean, delays: CaptionDelays): number {
  const own = delays[player.source];
  if (own === undefined) return Math.max(0, autoDelayS(player, measured, playing));
  return Math.max(0, player.source === "native" ? autoDelayS(player, measured, playing) + own : own);
}

/**
 * The person's delays after a press on the delay row for this player: `dir` -1 or +1 moves the
 * shown total half a second (onto the half-second grid, never below 0); `null` is Auto (the own
 * value for this source goes). The others' values stay.
 */
export function stepCaptionDelay(player: CaptionPlayer, measured: PlayerDelay | null, playing: boolean, delays: CaptionDelays, dir: -1 | 1 | null): CaptionDelays {
  const out = { ...delays };
  if (dir === null) { delete out[player.source]; return out; }
  const shown = captionDelayS(player, measured, playing, delays);
  const total = Math.max(0, (Math.round(shown / DELAY_STEP_S) + dir) * DELAY_STEP_S);
  const own = player.source === "native" ? total - autoDelayS(player, measured, playing) : total;
  out[player.source] = Math.max(-DELAY_MAX_S, Math.min(DELAY_MAX_S, Math.round(own * 1000) / 1000));
  return out;
}

// ---- what shows ----

/**
 * A step back in the time the box is read at that is followed rather than held (ms). The small steps
 * back that are noise stay well under it: a past-stream player's cached position is up to about
 * 0.2 s stale and a repeated read holds it for one 0.5 s tick; the measured delay moves by tenths of
 * a second at each 10 s sample; the clock offset by tens of ms; the Delay row by 0.5 s a press. What
 * steps back by more is the picture itself going back (a seek in the player, a move to Compatibility
 * mode, which puts the hold seconds later), and the box follows it.
 */
const STEP_BACK_FOLLOWED_MS = 1500;

/**
 * The time the box is read at, given the one it was last read at (`prev`, null at first): it only
 * moves forward, so a word once shown is never taken off and drawn again; a step back of more than
 * STEP_BACK_FOLLOWED_MS, or any when `follow` (an explicit seek), is followed. Both in ms.
 */
export function steadyTime(prev: number | null, t: number, follow = false): number {
  if (prev === null || follow || t >= prev || prev - t > STEP_BACK_FOLLOWED_MS) return t;
  return prev;
}

/** One row of the box. `leaving`: its block's end has been reached and it is fading out. `icon`:
 *  another speaker's topmost row showing, which begins with that speaker's icon (their other rows are
 *  indented by its width); the streamer's rows have none. `label`: the speaker's name, the icon's.
 *  A word's `open`: a quotation's opening mark goes before it. `close`: it is a quotation's last word
 *  so far; true once the closing mark is drawn after it (false: the mark's room is kept, unseen). */
export type CaptionLine = { key: string; src: string; label: string; words: CaptionLineWord[]; leaving: boolean; icon: boolean };
export type CaptionLineWord = { id: string; w: string; open?: true; close?: boolean };

/**
 * The quotation marks on a source's words at `localNow`: which words open a quotation, and for each
 * last word whether its closing mark has landed (when the source's next word shows, or CLOSE_MS after
 * that last word showed). `wake`: when a mark is next due.
 */
function quoteMarks(state: CaptionsState, src: string, l: readonly CaptionWord[], localNow: number, hold: number, wake: (at: number) => void) {
  const open = new Set<string>();
  const close = new Map<string, boolean>();
  for (const x of Object.values(state.quotes)) {
    if (x.src !== src) continue;
    const i = l.findIndex((w) => w.id === x.to);
    if (i < 0 || !l.some((w) => w.id === x.from)) continue;
    open.add(x.from);
    const shownAt = l[i]!.a + hold;
    const next = l[i + 1];
    const landed = shownAt <= localNow && ((next !== undefined && next.a + hold <= localNow) || shownAt + CLOSE_MS <= localNow);
    if (!landed && shownAt <= localNow) wake(shownAt + CLOSE_MS);
    close.set(x.to, landed || close.get(x.to) === true);
  }
  return { open, close };
}

/** A row's character budget for its speaker. */
const budgetOf = (src: string, layout: RowLayout) => (src === "mic" ? layout.budget : layout.otherBudget);

/** The rows marked: another speaker's topmost row in a run of theirs carries the icon. */
function markIcons(rows: Omit<CaptionLine, "icon">[]): CaptionLine[] {
  return rows.map((r, i) => ({ ...r, icon: r.src !== "mic" && rows[i - 1]?.src !== r.src }));
}

/** A block of one speaker's words on the picture's clock: `end` its end plus the hold (absent while
 *  open), `spoken` its last word's spoken end plus the hold, `leave` when it leaves (known once its
 *  last row has started). */
type Block = { rows: Row[]; end?: number; spoken: number; leave?: number };
/** A row as laid: `at` its first word's time on the picture's clock, `wait` that put off for the
 *  row it rolls off, `start` when it started showing, `dropped` rolled off by its speaker's newer row. */
type Row = { block: Block; words: { word: CaptionLineWord; a: number }[]; chars: number; at: number; wait?: number; start?: number; dropped?: true };
/** A speaker as the rows play: `on` the rows started and still up, `next` the next row to start
 *  (never before `last`, when their row before started), `since` when they last began showing words. */
type Speaker = { src: string; label: string; rows: Row[]; on: Row[]; next: number; last: number; since: number };

/** Whether a row's block has left and faded by `t`. */
const faded = (r: Row, t: number) => r.block.leave !== undefined && r.block.leave + FADE_MS <= t;

/** A speaker's allotment of rows as their row starts: every row alone; beside others one, or the
 *  rows the others leave for the main speaker (at least one). */
function allotment(s: Speaker, others: readonly Speaker[], rows: number): number {
  if (!others.length) return rows;
  const main = s.src === "mic" || (s.on.length > 0 && others.every((o) => o.src !== "mic" && s.since < o.since));
  return main ? Math.max(1, rows - others.reduce((n, o) => n + o.on.length, 0)) : 1;
}

/**
 * What the box shows at local time `localNow`, as rows top to bottom (the rows rule and the hold
 * and fade are in this file's header): the main speaker's rows at the bottom, the others' above.
 * A word shows from its spoken start plus the hold. `next` is when the view next changes (local
 * ms), or null.
 * @test-only captions.test.ts checks the words' timing directly; production reaches it through captionView here.
 */
export function captionLines(state: CaptionsState, localNow: number, offsetMs: number, delayS: number, layout: RowLayout = DEFAULT_LAYOUT): { lines: CaptionLine[]; next: number | null } {
  const hold = offsetMs + delayS * 1000;
  let next: number | null = null;
  const wake = (at: number) => { if (next === null || at < next) next = at; };
  const speakers: Speaker[] = [];
  for (const [src, l] of Object.entries(state.words)) {
    if (!l.length) continue;
    const marks = quoteMarks(state, src, l, localNow, hold, wake);
    const rows: Row[] = [];
    for (const b of blocks(l)) {
      // A block still open when the socket reopened counts as ended then (the state's `reopen`).
      const ended = b[0]!.end ?? state.reopen;
      const block: Block = { rows: [], end: ended === undefined ? undefined : ended + hold, spoken: Math.max(...b.map((x) => x.b)) + hold };
      // Both marks count in the row's width from the moment the quotation is known, so the closing
      // mark landing never moves a word to another row.
      const laid = b.map((x) => {
        const open = marks.open.has(x.id);
        const close = marks.close.get(x.id);
        const word: CaptionLineWord = { id: x.id, w: x.w, ...(open ? { open: true as const } : {}), ...(close !== undefined ? { close } : {}) };
        return { word, a: x.a + hold, w: `${open ? OPEN_MARK : ""}${x.w}${close !== undefined ? CLOSE_MARK : ""}`, ...(x.br ? { br: x.br } : {}) };
      });
      for (const r of layRows(laid, budgetOf(src, layout))) {
        block.rows.push({ block, words: r, chars: r.map((x) => x.w).join(" ").length, at: Math.min(...r.map((x) => x.a)) });
      }
      rows.push(...block.rows);
    }
    speakers.push({ src, label: labelOf(state, src), rows, on: [], next: 0, last: -Infinity, since: 0 });
  }

  // The rows start in time order, each under its speaker's allotment at that moment.
  for (;;) {
    let s: Speaker | undefined;
    let when = Infinity;
    for (const x of speakers) {
      const r = x.rows[x.next];
      const at = r ? Math.max(r.wait ?? r.at, x.last) : Infinity;
      if (at < when) { when = at; s = x; }
    }
    if (!s) break;
    if (when > localNow) { wake(when); break; }
    const r = s.rows[s.next]!;
    for (const x of speakers) x.on = x.on.filter((v) => !faded(v, when));
    const k = allotment(s, speakers.filter((x) => x !== s && x.on.length), layout.rows);
    const drop = s.on.slice(0, Math.max(0, s.on.length + 1 - k));
    if (r.wait === undefined) {
      const owed = Math.max(0, ...drop.map((d) => d.start! + readMs(d.chars) - when));
      if (owed > 0) { r.wait = when + Math.min(ROW_WAIT_MS, owed); continue; }
    }
    for (const d of drop) d.dropped = true;
    if (!s.on.length) s.since = when;
    s.on = [...s.on.filter((v) => !v.dropped), r];
    r.start = when;
    s.last = when;
    s.next++;
    const b = r.block;
    if (b.end !== undefined && r === b.rows[b.rows.length - 1]) {
      const chars = s.on.filter((v) => v.block === b).reduce((n, v) => n + v.chars, 0);
      b.leave = Math.max(b.end, b.spoken + readingHold(chars));
    }
  }

  // What shows now: each speaker's rows still up, the words of them already due.
  const up: { s: Speaker; rows: Omit<CaptionLine, "icon">[] }[] = [];
  for (const s of speakers) {
    const rows: Omit<CaptionLine, "icon">[] = [];
    for (const r of s.on) {
      if (faded(r, localNow)) continue;
      const leave = r.block.leave;
      if (leave !== undefined) wake(leave > localNow ? leave : leave + FADE_MS);
      const words = r.words.filter((x) => { if (x.a > localNow) { wake(x.a); return false; } return true; }).map((x) => x.word);
      rows.push({ key: `${s.src}:${r.words[0]!.word.id}`, src: s.src, label: s.label, leaving: leave !== undefined && leave <= localNow, words });
    }
    if (rows.length) up.push({ s, rows });
  }
  // The others above in the order they began; the main speaker at the bottom (alone in one row).
  up.sort((x, y) => x.s.since - y.s.since);
  const main = up.find((x) => x.s.src === "mic") ?? up[0];
  if (!main) return { lines: [], next };
  const order = layout.rows >= 2 ? [...up.filter((x) => x !== main), main] : [main];
  return { lines: markIcons(order.flatMap((x) => x.rows)), next };
}

/** A translated line keeps the box in its language for this long after it fell due: through any
 *  pause in speech the box stays translated (empty between lines), and the words as spoken come back
 *  only once translation has stopped. */
const TRANSLATION_FRESH_MS = 120_000;

/**
 * What the box shows for the picked language. The spoken language (no line is ever translated into
 * it): the words as they come. Another language:
 * its translated lines (none between lines) while one fell due in the last two minutes; otherwise
 * (translation not configured, stopped at its cap, failing, or not yet started for this viewer) the
 * words as spoken, so the box is never blank for want of a translation. `translated` says which.
 */
export function captionView(state: CaptionsState, lang: string, localNow: number, offsetMs: number, delayS: number, layout: RowLayout = DEFAULT_LAYOUT): { lines: CaptionLine[]; next: number | null; translated: boolean } {
  const words = captionLines(state, localNow, offsetMs, delayS, layout);
  const hold = offsetMs + delayS * 1000;
  let next = words.next;
  const wake = (at: number) => { if (next === null || at < next) next = at; };
  let fresh = false;
  for (const l of state.lines) {
    if (l.lang !== lang) continue;
    const due = lineFrom(l, hold, offsetMs);
    if (due > localNow) wake(due);
    else if (due > localNow - TRANSLATION_FRESH_MS) { fresh = true; wake(due + TRANSLATION_FRESH_MS); }
  }
  if (!fresh) return { lines: words.lines, next, translated: false };
  const t = translatedLines(state, lang, localNow, offsetMs, delayS, layout);
  if (t.next !== null) wake(t.next);
  return { lines: t.lines, next, translated: true };
}

/** When a translated line shows (local ms): its first word's spoken time plus the hold (when the
 *  picture reaches it), or, when it arrived after that, its arrival on this page (the offset only:
 *  a line that came late is not held back again for the player's delay). */
const lineFrom = (l: TranslatedLine, hold: number, offsetMs: number) => Math.max(l.a + hold, (l.at ?? l.a) + offsetMs);

/**
 * What the box shows in a translated language: that language's lines, each whole from lineFrom,
 * kept until the later of its last word's time plus the hold and its showing, plus the reading hold
 * of its text, then faded over FADE_MS; laid into the window's rows (at least two: a translated line
 * comes whole) from the bottom; the oldest rows roll off first. `next` is when the view next changes
 * (a line falls due, leaves or goes), or null.
 * @test-only captions.test.ts checks the lines' timing directly; production reaches it through captionView here.
 */
export function translatedLines(state: CaptionsState, lang: string, localNow: number, offsetMs: number, delayS: number, layout: RowLayout = DEFAULT_LAYOUT): { lines: CaptionLine[]; next: number | null } {
  const hold = offsetMs + delayS * 1000;
  let next: number | null = null;
  const wake = (at: number) => { if (next === null || at < next) next = at; };
  const shown: { l: TranslatedLine; leaving: boolean }[] = [];
  for (const l of state.lines) {
    if (l.lang !== lang) continue;
    const from = lineFrom(l, hold, offsetMs);
    const until = Math.max(l.b + hold, from) + readingHold(l.text.length);
    if (from > localNow) wake(from);
    else if (until + FADE_MS > localNow) { shown.push({ l, leaving: until <= localNow }); wake(until > localNow ? until : until + FADE_MS); }
  }
  shown.sort((x, y) => x.l.a - y.l.a);
  // Laid into rows like the words, in the same column and the same rows.
  const lines = shown.flatMap(({ l, leaving }) => {
    const label = labelOf(state, l.src);
    const words = l.text.split(/\s+/).filter(Boolean).map((w, i) => ({ id: `t${i}`, w }));
    return layRows(words, budgetOf(l.src, layout)).map((r) => ({ key: `${l.src}:${l.a}:${r[0]!.id}`, src: l.src, label, words: r, leaving }));
  }).slice(-Math.max(2, layout.rows));
  return { lines: markIcons(lines), next };
}

// ---- the store (one per page) ----

let state: CaptionsState = NO_CAPTIONS;
let samples: OffsetSample[] = [];
let offset = 0;
const listeners = new Set<() => void>();
let current = { state, offset };
/** Whether any `captions` frame has reached this page: stream-api sends one on connect while its
 *  feed is live, so without one there is no transcriber and no CC control is drawn. */
let seen = false;
/** The languages the live menu offers (liveLangsOf the last frame). */
let liveLangs: readonly string[] = [CAPTION_LANGUAGES.DEFAULT_SPOKEN];

/**
 * The languages the live menu offers, from a frame: its `langs` (the spoken language first, then
 * the translated ones) when the server translates (`translated`), else the spoken one alone. A frame
 * that does not name them (an older server): the defaults.
 */
function liveLangsOf(frame: Pick<CaptionsFrame, "translated" | "langs">): readonly string[] {
  const l = frame.langs;
  const named = Array.isArray(l) && l.length > 0 && l.every((c) => typeof c === "string" && CAPTION_LANGUAGES.CODES.includes(c))
    ? (l as string[]) : DEFAULT_OFFERED;
  return frame.translated === true ? named : named.slice(0, 1);
}

/** A `captions` frame from the socket. */
export function receiveCaptions(frame: CaptionsFrame, localNow = Date.now()): void {
  if (!Array.isArray(frame.events) || typeof frame.now !== "number") return;
  const o = addOffsetSample(samples, localNow, frame.now);
  samples = o.samples;
  offset = o.offset;
  state = foldCaptions(state, frame.events, frame.now);
  current = { state, offset };
  seen = true;
  // The same list keeps its identity, so a page reading it (useSyncExternalStore) is not drawn anew.
  const langs = liveLangsOf(frame);
  if (langs.join() !== liveLangs.join()) liveLangs = langs;
  for (const l of listeners) l();
}

/** Whether a caption feed has been seen on this page (stable once true). */
export function captionsSeen(): boolean {
  return seen;
}

/** The languages the live menu offers, as the last frame said: the spoken language first, then the
 *  translated ones while the server translates. */
export function captionsLiveLangs(): readonly string[] {
  return liveLangs;
}

/** The words still open, counted as ended at server time `now` (the state's `reopen`); the state as
 *  it is when none is open or a reopen is already pending.
 *  @test-only captions.test.ts steps a reopen directly; production reaches it through captionsReopened here. */
export function reopenCaptions(s: CaptionsState, now: number): CaptionsState {
  if (s.reopen !== undefined || !Object.values(s.words).some((l) => l.some((x) => x.end === undefined))) return s;
  return { ...s, reopen: now };
}

/** The socket really opened again (never a subscriber joining an open one): the words open end now,
 *  on the server's clock, unless the snapshot that follows continues them (the file's header). */
export function captionsReopened(localNow = Date.now()): void {
  const next = reopenCaptions(state, localNow - offset);
  if (next === state) return;
  state = next;
  current = { state, offset };
  for (const l of listeners) l();
}

/** The page's store emptied. @test-only the render tests and captions.test.ts empty the one store between cases. */
export function resetCaptions(): void {
  if (state === NO_CAPTIONS) return;
  state = NO_CAPTIONS;
  current = { state, offset };
  for (const l of listeners) l();
}

export function subscribeCaptions(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** The words and this browser's offset to the server's clock, as one value (stable until a frame). */
export function captionsNow(): { state: CaptionsState; offset: number } {
  return current;
}
