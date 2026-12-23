"use client";
// The band under the video's bottom bar while a past stream plays, unfolded by the bar's caret
// (StreamMetaBar). Its first row is the position across the whole stream (the viewer's moment, the
// gaps the chosen platform's recordings leave, the chapters as ticks; click or drag to seek, across
// recordings; pointing names the chapter there, a click beside a tick takes its start), and at its right end the copy-link at this moment (always there, whatever boxes are
// drawn). Under it the boxes, each as tall as what it shows; the band is as tall as the bar
// and its tallest box, up to the cap (globals.css .replay-band-body), beyond which each box scrolls
// inside itself. The band stays mounted while it can be unfolded, inert when folded, and reports its
// body's height (onHeight) for the fold's transition and the desktop video's fit
// (--replay-band-h, globals.css). Chapters: time and title, the one playing marked and
// kept in view, a click seeks. Transcript: a field, the count, the lines of the kept
// transcript that hold the words (GET /api/streams/<id>/search), each at its time with the words
// marked and a speaker other than the owner named; a click seeks to the line. Source: one row per
// platform that recorded the stream, a strip of what its recording holds and a line at the viewer's
// moment; a pick plays from that platform at the same moment. Desktop: the boxes side by side across
// the band's width (a lone box takes all of it). Phone: one box behind a switch on its own row. A
// box with nothing to show is not drawn (replayBoxes; Source only for 2+ platforms).
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, LinkSimple } from "@phosphor-icons/react/dist/ssr";
import { Card, Segmented } from "@/app/components/chrome";
import { buildTimeline, chapterAt, clock } from "@/app/lib/pastStreamTimeline";
import { SEARCH_WORDS, type PastStream, type TranscriptHit } from "@/app/lib/pastStreams";
import { fieldFont } from "@/app/lib/chatFont";
import { useReplayPlatform, useReplayT, seekReplay } from "@/app/lib/replayState";
import { useReplaySource } from "@/app/lib/replaySettings";
import { watchOnRows } from "@/app/lib/watchOn";
import { platformLabel } from "@/app/lib/platforms";
import type { RecordingPlatform } from "@/app/lib/replayClock";

type Box = "chapters" | "search" | "watch";

/** The boxes this stream has something for: chapters when it has any, search when the site keeps
 *  its transcript, Watch on with more than one platform. */
function replayBoxes(stream: PastStream): Box[] {
  const boxes: Box[] = [];
  if (stream.chapters.length > 0) boxes.push("chapters");
  if (stream.transcriptLangs.length > 0) boxes.push("search");
  if (new Set(stream.pieces.map((p) => p.platform)).size > 1) boxes.push("watch");
  return boxes;
}

const pct = (x: number, length: number) => `${length > 0 ? Math.min(100, Math.max(0, (x / length) * 100)) : 0}%`;

/** How far (px) a press may move and still be a click, and how far beside a tick a click still
 *  takes its chapter's start: the same with a mouse and a finger, at any width. */
const CLICK_SLOP = 4;
const TICK_REACH = 8;

type Pointing = { t: number; title: string | null; left: number; top: number; f: number };

/** The viewer's position across the whole stream, on the timeline the player plays (the platform
 *  chosen in Watch on first): gaps marked, a tick per chapter after the start; a click or a drag
 *  seeks the replay there, loading another recording when the moment lies in one. The native range
 *  takes the keyboard and the drag; around it, the pointer: the chapter under it and the time there
 *  shown above the bar (a mouse while it points, a finger while it is down), and a click on or just
 *  beside a tick goes to that chapter's start exactly, after the range's own seek. */
function Position({ stream }: { stream: PastStream }) {
  const t = useReplayT();
  const [chosen] = useReplaySource();
  const tl = useMemo(() => buildTimeline(stream.pieces, stream.length, chosen ?? undefined, stream.order), [stream, chosen]);
  const gaps = tl.spans.filter((s) => !s.piece);
  const ticks = stream.chapters.filter((c) => c.t > 0 && c.t < tl.length);
  const end = Math.floor(tl.length);
  const [pointing, setPointing] = useState<Pointing | null>(null);
  const press = useRef<{ x: number; moved: boolean } | null>(null);

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!(r.width > 0) || !(tl.length > 0)) return;
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const at = f * tl.length;
    const i = chapterAt(stream.chapters, at);
    setPointing({ t: at, title: i >= 0 ? stream.chapters[i]!.title : null, left: r.left + f * r.width, top: r.top, f });
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    // Only the main button clicks (a right-click opens the menu, never a chapter).
    if (e.button !== 0) return;
    press.current = { x: e.clientX, moved: false };
    point(e);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    // A mouse let go outside the bar leaves no press behind.
    if (e.pointerType !== "touch" && e.buttons === 0) press.current = null;
    const p = press.current;
    if (p && Math.abs(e.clientX - p.x) > CLICK_SLOP) p.moved = true;
    // A finger shows the label only while it is down; a mouse whenever it points.
    if (e.pointerType !== "touch" || p) point(e);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current;
    press.current = null;
    if (e.pointerType === "touch") setPointing(null);
    if (!p || p.moved || Math.abs(e.clientX - p.x) > CLICK_SLOP) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (!(r.width > 0) || !(tl.length > 0)) return;
    const x = e.clientX - r.left;
    let near: { t: number; d: number } | null = null;
    for (const c of ticks) {
      const d = Math.abs((c.t / tl.length) * r.width - x);
      if (d <= TICK_REACH && (!near || d < near.d)) near = { t: c.t, d };
    }
    if (near) seekReplay(near.t);
  };
  const onPointerEnd = () => { press.current = null; setPointing(null); };

  return (
    <div
      className="relative h-5 min-w-0 flex-1"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerEnd}
      onPointerLeave={(e) => { if (e.pointerType !== "touch") setPointing(null); }}
    >
      {pointing && typeof document !== "undefined" && createPortal(
        // A popover as the reply preview's (.glass): above the bar at the pointer, kept inside the bar's ends.
        <div
          data-scrub-label
          aria-hidden
          className="glass pointer-events-none fixed z-(--z-menu) max-w-[min(20rem,calc(100vw-16px))] truncate whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-strong"
          style={{ left: pointing.left, top: pointing.top - 6, transform: `translate(${-pointing.f * 100}%, -100%)` }}
        >
          {pointing.title && <span className="mr-1.5">{pointing.title}</span>}
          <span className="tabular-nums text-muted">{clock(pointing.t)}</span>
        </div>,
        document.body,
      )}
      <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-surface-3">
        <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: pct(t, tl.length) }} />
        {gaps.map((g) => (
          // A stretch no recording holds is cut out of the track: the page shows through.
          <div key={g.from} data-gap className="absolute inset-y-0 bg-canvas" style={{ left: pct(g.from, tl.length), width: pct(g.to - g.from, tl.length) }} />
        ))}
        {ticks.map((c, i) => (
          <div key={`${c.t}-${i}`} data-chapter-tick className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-strong" style={{ left: pct(c.t, tl.length) }} />
        ))}
      </div>
      <input
        type="range"
        aria-label="Position"
        min={0}
        max={Math.max(1, end)}
        step={1}
        value={Math.min(t, end)}
        onChange={(e) => seekReplay(Number(e.target.value))}
        // A thumb of no width: the browser maps the value over the bar's whole width, as the label,
        // the ticks and the fill are (a default thumb's width is taken off the ends).
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-0 [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-0 [&::-webkit-slider-thumb]:appearance-none"
      />
    </div>
  );
}

function CopyLink({ streamId }: { streamId: string }) {
  const t = useReplayT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const url = new URL("/", window.location.origin);
    url.searchParams.set("stream", streamId);
    url.searchParams.set("t", String(t));
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { /* no clipboard here: nothing to say */ }
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label="Copy link"
      title="Copy link"
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums text-body-dim transition-colors hover:bg-surface-2 hover:text-strong"
    >
      {copied ? <Check size={12} weight="bold" /> : <LinkSimple size={12} weight="bold" />}
      {clock(t)}
    </button>
  );
}

function Chapters({ stream }: { stream: PastStream }) {
  const t = useReplayT();
  const current = chapterAt(stream.chapters, t);
  const listRef = useRef<HTMLOListElement>(null);
  // The chapter playing stays in view inside the box (never the page: no scrollIntoView).
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[current] as HTMLElement | undefined;
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [current]);
  return (
    <ol ref={listRef} aria-label="Chapters" className="relative min-h-0 flex-initial overflow-y-auto divide-y divide-edge">
      {stream.chapters.map((c, i) => (
        <li key={`${c.t}-${i}`}>
          <button
            type="button"
            onClick={() => seekReplay(c.t)}
            aria-current={i === current ? "true" : undefined}
            className={`flex w-full items-baseline gap-3 px-3 py-1.5 text-left text-sm transition-colors ${
              i === current ? "bg-surface-2 text-strong" : "text-body-dim hover:bg-surface-1 hover:text-strong"
            }`}
          >
            <span className={`w-16 shrink-0 tabular-nums text-xs ${i === current ? "text-accent" : "text-muted"}`}>{clock(c.t)}</span>
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function WatchOn({ stream }: { stream: PastStream }) {
  const t = useReplayT();
  const playing = useReplayPlatform();
  const [chosen, choose] = useReplaySource();
  const rows = watchOnRows(stream.pieces, stream.length);
  // The chosen platform when the stream has it, else the one playing.
  const picked: RecordingPlatform | null = chosen && rows.some((r) => r.platform === chosen) ? chosen : playing;
  return (
    <div role="radiogroup" aria-label="Source" className="min-h-0 flex-initial overflow-y-auto divide-y divide-edge">
      {rows.map((r) => {
        const on = r.platform === picked;
        return (
          <button
            key={r.platform}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => choose(r.platform)}
            className="block w-full px-3 py-2 text-left transition-colors hover:bg-surface-1"
          >
            <span className="flex items-center gap-2 text-sm">
              <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full border-2 ${on ? "border-accent bg-accent" : "border-muted"}`} />
              <span className={`flex-1 font-semibold ${on ? "text-strong" : "text-body-dim"}`}>{platformLabel(r.platform)}</span>
              <span className="text-xs text-muted">{r.label}</span>
            </span>
            <span aria-hidden className="relative mt-2 block h-1.5 rounded-full bg-surface-3">
              {r.holds.map((h) => (
                <span key={h.from} data-holds className="absolute inset-y-0 rounded-full bg-accent" style={{ left: pct(h.from, stream.length), width: pct(h.to - h.from, stream.length) }} />
              ))}
              <span className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-strong" style={{ left: pct(t, stream.length) }} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

type Found = { streamId: string; words: string; count: number; results: TranscriptHit[] };
type TranscriptSearch = ReturnType<typeof useTranscriptSearch>;

/** The search as the person types: asked a pause after the last key, the answer kept with the stream
 *  and words it is for (an answer for older words is never shown for newer ones). Held by the band,
 *  so the phone's switch keeps it. */
function useTranscriptSearch(streamId: string) {
  const [words, setWords] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const asked = words.trim();
  const long = [...asked].length >= SEARCH_WORDS.min;
  useEffect(() => {
    if (!long) return;
    const ctl = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/streams/${encodeURIComponent(streamId)}/search?q=${encodeURIComponent(asked)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? (r.json() as Promise<Omit<Found, "words">>) : null))
        .then((b) => { if (b) setFound({ streamId, words: asked, count: b.count, results: b.results }); })
        .catch(() => { /* aborted by the next key, or offline: the list stays as it was */ });
    }, 250);
    return () => { ctl.abort(); window.clearTimeout(timer); };
  }, [streamId, asked, long]);
  return { words, setWords, found: long && found?.streamId === streamId && found.words === asked ? found : null };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The line with every place it holds the words marked. */
function Marked({ text, words }: { text: string; words: string }) {
  const parts = text.split(new RegExp(`(${escapeRegExp(words)})`, "giu"));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-accent/30 px-px text-strong">{p}</mark> : p))}</>;
}

const countOf = (found: Found | null) => (found ? `${found.count} ${found.count === 1 ? "result" : "results"}` : null);

function Search({ search, head }: { search: TranscriptSearch; head: boolean }) {
  const { words, setWords, found } = search;
  const count = countOf(found);
  return (
    <Frame title={TITLE.search} head={head} aside={count && <span className="shrink-0 text-xs tabular-nums text-muted">{count}</span>}>
      <div className="flex shrink-0 items-center gap-2 border-b border-edge p-2">
        <input
          type="search"
          value={words}
          onChange={(e) => setWords(e.target.value)}
          maxLength={SEARCH_WORDS.max}
          aria-label={TITLE.search}
          className="min-w-0 flex-1 rounded border border-edge bg-raised px-2 py-1 text-body placeholder:text-muted focus:border-strong focus:outline-none"
          style={{ fontSize: fieldFont("0.875rem") }}
        />
        {!head && count && <span className="shrink-0 text-xs tabular-nums text-muted">{count}</span>}
      </div>
      <ol aria-label="Results" className="min-h-0 flex-initial overflow-y-auto divide-y divide-edge">
        {found && found.results.map((r, i) => (
          <li key={`${r.t}-${i}`}>
            <button
              type="button"
              onClick={() => seekReplay(r.t)}
              className="flex w-full items-baseline gap-3 px-3 py-1.5 text-left text-sm text-body-dim transition-colors hover:bg-surface-1 hover:text-strong"
            >
              <span className="w-16 shrink-0 tabular-nums text-xs text-muted">{clock(r.t)}</span>
              {/* The whole line, wrapped (at most 84 characters): the time and a speaker sit on its first row. */}
              <span className="min-w-0 flex-1 break-words">
                {r.speaker && <span className="text-muted">{r.speaker} · </span>}
                <Marked text={r.text} words={found.words} />
              </span>
            </button>
          </li>
        ))}
      </ol>
    </Frame>
  );
}

const TITLE: Record<Box, string> = { chapters: "Chapters", search: "Transcript", watch: "Source" };
/** The phone's switch: one short word each. */
const SWITCH: Record<Box, string> = { chapters: "Chapters", search: "Transcript", watch: "Source" };

/** A box's share of the band's width beside the others (the search's lines want the most); a lone
 *  box takes the whole width. */
const SHARE: Record<Box, number> = { chapters: 1, search: 1.4, watch: 1 };

/** A box: as tall as what it holds, shrinking to its column when that is shorter (its list scrolls). */
function Frame({ title, head, aside, children }: { title: string; head: boolean; aside?: ReactNode; children: ReactNode }) {
  return (
    // The site's Card, as the Home tab's cards are (so Colours › Cards reaches it): filling a holder
    // that is as tall as the box's content and shrinks to its column; the header and the list are its own.
    <div className="flex min-h-0 min-w-0 flex-initial flex-col">
      <Card fill size="flush" aria-label={title}>
        {head && (
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-edge px-3">
            <h2 className="truncate text-sm font-semibold text-strong">{title}</h2>
            {aside}
          </div>
        )}
        {children}
      </Card>
    </div>
  );
}

function BoxFrame({ box, stream, search, head }: { box: Box; stream: PastStream; search: TranscriptSearch; head: boolean }) {
  if (box === "search") return <Search search={search} head={head} />;
  return (
    <Frame title={TITLE[box]} head={head}>
      {box === "chapters" ? <Chapters stream={stream} /> : <WatchOn stream={stream} />}
    </Frame>
  );
}

export function ReplayBand({ stream, narrow, open, onHeight }: {
  stream: PastStream;
  narrow: boolean;
  /** Unfolded. Folded, the band is drawn at no height and inert (the fold animates both ways). */
  open: boolean;
  /** The body's height in px (bar, boxes, padding; at most the cap), on each change of it. */
  onHeight: (px: number) => void;
}) {
  const boxes = replayBoxes(stream);
  const [shown, setShown] = useState<Box>(boxes[0] ?? "chapters");
  const search = useTranscriptSearch(stream.streamId);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Measured when what it holds changes, never per frame of the fold: the band's own height
  // animates outside the body, which keeps its height.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const ro = new ResizeObserver(([e]) => { onHeight(e?.borderBoxSize?.[0]?.blockSize ?? body.offsetHeight); });
    ro.observe(body);
    return () => ro.disconnect();
  }, [onHeight]);
  const box = boxes.includes(shown) ? shown : boxes[0];
  return (
    // A page's text scope, as the VODs list and the Home tab: its text follows Text › Pages.
    <div data-replay-band inert={!open} className="page-text-scope shrink-0 overflow-hidden" style={{ height: "var(--replay-band-h)" }}>
      <div ref={bodyRef} className="replay-band-body flex flex-col gap-2 p-2">
        {/* The bar, then the link at this moment: one place, whatever boxes are drawn. */}
        <div className="flex shrink-0 items-center gap-2">
          <Position stream={stream} />
          <CopyLink streamId={stream.streamId} />
        </div>
        {!box ? null : narrow && boxes.length > 1 ? (
          <>
            <div className="shrink-0">
              <Segmented items={boxes.map((k) => ({ key: k, label: SWITCH[k] }))} value={box} onChange={setShown} label="Replay" />
            </div>
            <BoxFrame box={box} stream={stream} search={search} head={false} />
          </>
        ) : narrow ? (
          <BoxFrame box={box} stream={stream} search={search} head />
        ) : (
          // Each box in a column as tall as the tallest box: the box itself keeps its own height.
          <div className="flex min-h-0 gap-2">
            {boxes.map((b) => (
              <div
                key={b}
                data-box-column
                className="flex min-h-0 min-w-0 flex-col"
                style={{ flex: `${SHARE[b]} 1 0%` }}
              >
                <BoxFrame box={b} stream={stream} search={search} head />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
