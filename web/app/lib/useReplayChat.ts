"use client";
// The Replay tab's lines: a window of the past stream's chat held around the replay's moment
// (replayChat.ts), read from /api/streams/<id>/chat. A step ahead is read as the moment nears the
// held window's end; a seek outside it drops it and reads the window there. Only the lines at or
// before the moment are returned. Never the whole stream in memory.
import { useEffect, useMemo, useState } from "react";
import type { ChatMsg } from "./chatMsg";
import { aheadOf, momentOf, shownAt, windowAt, WINDOW_MAX_S, type Window } from "./replayChat";

type Held = { streamId: string; win: Window; lines: ChatMsg[] };

const read = async (streamId: string, w: Window): Promise<ChatMsg[]> => {
  // A public answer the route keeps a minute: the browser may keep it too.
  const r = await fetch(`/api/streams/${encodeURIComponent(streamId)}/chat?from=${w.from}&to=${w.to}`, { cache: "default" });
  if (!r.ok) throw new Error(String(r.status));
  return ((await r.json()) as { messages: ChatMsg[] }).messages;
};

const keyOf = (m: ChatMsg) => `${m.platform}:${m.id}`;

/** The lines of `streamId`'s chat at or before moment `t` (seconds on its clock, zero at `zero`). */
export function useReplayChat(streamId: string, zero: number, t: number): ChatMsg[] {
  const [held, setHeld] = useState<Held | null>(null);
  const current = held && held.streamId === streamId ? held : null;
  const inside = current !== null && t >= current.win.from && t < current.win.to;
  // The read the moment needs now: the window there (none held, or a seek outside), or a step ahead.
  const want: { w: Window; reset: boolean } | null = !inside
    ? { w: windowAt(t), reset: true }
    : (() => { const a = aheadOf(current.win, t); return a ? { w: a, reset: false } : null; })();
  const wantKey = want ? `${streamId}|${want.w.from}|${want.w.to}|${want.reset}` : null;

  useEffect(() => {
    if (!want) return;
    let gone = false;
    // A seek is often one of many (a dragged bar): wait a moment for it to settle.
    const timer = setTimeout(() => {
      read(streamId, want.w).then((lines) => {
        if (gone) return;
        setHeld((h) => {
          if (want.reset || !h || h.streamId !== streamId) return { streamId, win: want.w, lines };
          // A step ahead: added after what is held; what fell further behind than a window goes.
          const keep = Math.max(h.win.from, want.w.to - WINDOW_MAX_S - 60);
          const seen = new Set(h.lines.map(keyOf));
          const all = [...h.lines, ...lines.filter((m) => !seen.has(keyOf(m)))].filter((m) => momentOf(m, zero) >= keep);
          return { streamId, win: { from: keep, to: want.w.to }, lines: all };
        });
      }).catch(() => {
        // Not answered (a refusal, the network): the window counts as read with no lines, so the
        // replay goes on and the next step is asked for in its turn.
        if (gone) return;
        setHeld((h) => (want.reset || !h || h.streamId !== streamId
          ? { streamId, win: want.w, lines: [] }
          : { ...h, win: { from: h.win.from, to: want.w.to } }));
      });
    }, want.reset ? 250 : 0);
    return () => { gone = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wantKey names the read; the rest is read through it
  }, [wantKey]);

  // Outside the held window (a seek, waiting for its read) nothing is shown rather than old lines.
  const lines = inside ? current.lines : undefined;
  return useMemo(() => (lines ? shownAt(lines, zero, t) : []), [lines, zero, t]);
}
