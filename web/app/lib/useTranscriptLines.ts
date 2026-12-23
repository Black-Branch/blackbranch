"use client";
// The subtitles' lines of a past stream: a window of its kept transcript held around the position
// (replayChat.ts windowAt / aheadOf, the chat replay's grid), read from /api/streams/<id>/transcript.
// A step ahead is read as the position nears the held window's end; a seek outside it, or another
// language, drops it and reads the window there. Never the whole transcript in memory.
import { useEffect, useState } from "react";
import type { TranscriptLine } from "./pastStreams";
import { aheadOf, windowAt, WINDOW_MAX_S, type Window } from "./replayChat";

// `failedFrom`: where a window that was not answered begins. It is held as read (with no lines) so
// playing goes on, and asked again RETRY_MS later: the held window is cut back to that point.
type Held = { key: string; win: Window; lines: TranscriptLine[]; failedFrom?: number };

/** How long a window that was not answered waits before it is asked again (2026-12-16: the
 *  signed-out limit is 20 a minute, so one more try every 15 s stays well inside it). */
const RETRY_MS = 15_000;

const read = async (streamId: string, lang: string, w: Window): Promise<TranscriptLine[]> => {
  // A public answer the route keeps a minute: the browser may keep it too.
  const r = await fetch(`/api/streams/${encodeURIComponent(streamId)}/transcript?from=${w.from}&to=${w.to}&lang=${encodeURIComponent(lang)}`, { cache: "default" });
  if (!r.ok) throw new Error(String(r.status));
  return ((await r.json()) as { lines: TranscriptLine[] }).lines;
};

/** The held lines of `streamId`'s transcript in `lang` around position `t` (whole seconds are
 *  enough: the windows are minutes long); empty while `on` is false or the window is being read. */
export function useTranscriptLines(on: boolean, streamId: string, lang: string, t: number): TranscriptLine[] {
  const [held, setHeld] = useState<Held | null>(null);
  const key = `${streamId}|${lang}`;
  const current = held && held.key === key ? held : null;
  const inside = current !== null && t >= current.win.from && t < current.win.to;
  const want: { w: Window; reset: boolean } | null = !on ? null : !inside
    ? { w: windowAt(t), reset: true }
    : (() => { const a = aheadOf(current.win, t); return a ? { w: a, reset: false } : null; })();
  const wantKey = want ? `${key}|${want.w.from}|${want.w.to}|${want.reset}` : null;

  useEffect(() => {
    if (!want) return;
    let gone = false;
    // A seek is often one of many (a dragged bar): wait a moment for it to settle.
    const timer = setTimeout(() => {
      const done = (lines: TranscriptLine[] | null) => {
        if (gone) return;
        setHeld((h) => {
          if (want.reset || !h || h.key !== key) {
            return { key, win: want.w, lines: lines ?? [], ...(lines === null ? { failedFrom: want.w.from } : {}) };
          }
          // A step ahead: the lines that start in it follow what is held (one reaching in from the
          // step before is held already); what fell further behind than a window goes.
          const keep = Math.max(h.win.from, want.w.to - WINDOW_MAX_S - 60);
          const added = (lines ?? []).filter((l) => l.a >= h.win.to);
          const failedFrom = lines === null ? (h.failedFrom ?? h.win.to) : h.failedFrom;
          return {
            key, win: { from: keep, to: want.w.to }, lines: [...h.lines, ...added].filter((l) => l.b >= keep),
            ...(failedFrom !== undefined ? { failedFrom } : {}),
          };
        });
      };
      // Not answered (a refusal, the network): the window counts as read with no lines, so playing
      // goes on and the next step is asked for in its turn; the effect below asks it again.
      read(streamId, lang, want.w).then(done, () => done(null));
    }, want.reset ? 250 : 0);
    return () => { gone = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wantKey names the read; the rest is read through it
  }, [wantKey]);

  // A window that was not answered is asked again, once per RETRY_MS: the held window is cut back
  // to where the failed read began, which makes the position fall outside it (a fresh read) or
  // brings the step ahead due again. Before 2026-12-16 it was asked only once the position left
  // the window, so up to two minutes showed nothing.
  useEffect(() => {
    if (!held || held.failedFrom === undefined) return;
    const failed = held;
    const timer = setTimeout(() => {
      setHeld((h) => {
        if (h !== failed || h.failedFrom === undefined) return h;
        if (h.failedFrom <= h.win.from) return null;
        return { key: h.key, win: { from: h.win.from, to: h.failedFrom }, lines: h.lines.filter((l) => l.a < h.failedFrom!) };
      });
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [held]);

  return on && inside ? current.lines : NONE;
}
const NONE: TranscriptLine[] = [];
