// A past stream's chat beside its replay: the windows the chat panel's Replay tab reads, on the
// stream's clock (seconds from the stream's zero, PastStream.zero). One read is at most WINDOW_MAX_S
// of the stream and at most LINE_CAP lines (the newest, when the window holds more); the reads sit on
// a STEP_S grid, so viewers at nearby moments ask for the same addresses (a short public cache).
// The route is app/api/streams/[streamId]/chat; the hook useReplayChat.ts.
//
// `.ts` extensions on imports: exercised under `node --test`.
import type { ChatMsg } from "./chatMsg.ts";

/** The longest window one read covers, in seconds. */
export const WINDOW_MAX_S = 600;
/** The most lines one read answers. */
export const LINE_CAP = 300;
/** The grid the reads sit on, in seconds: a read ahead is one step. */
const STEP_S = 120;
/** How far back the tab keeps lines behind the moment, in seconds. */
const BEHIND_S = WINDOW_MAX_S - STEP_S;

export type Window = { from: number; to: number };

/** The route's window from its query, clipped to [0, length] (length 0 = no end known) and to
 *  WINDOW_MAX_S from its start; null when it is not a window. */
export function clipWindow(fromRaw: string | null, toRaw: string | null, length: number): Window | null {
  const from = Number(fromRaw);
  const to = Number(toRaw);
  if (fromRaw === null || toRaw === null || !Number.isFinite(from) || !Number.isFinite(to)) return null;
  const f = Math.max(0, from);
  let t = Math.min(to, f + WINDOW_MAX_S);
  if (length > 0) t = Math.min(t, length);
  return t > f ? { from: f, to: t } : null;
}

/** The window read when the tab starts at moment `t` or the viewer seeks outside what it holds:
 *  BEHIND_S of chat before the step `t` falls in, through that step. */
export function windowAt(t: number): Window {
  const step = Math.floor(Math.max(0, t) / STEP_S) * STEP_S;
  return { from: Math.max(0, step - BEHIND_S), to: step + STEP_S };
}

/** The read ahead once the moment is within one minute of the held window's end, else null. */
export function aheadOf(held: Window, t: number): Window | null {
  return t >= held.to - 60 ? { from: held.to, to: held.to + STEP_S } : null;
}

/** A line's moment: seconds from the stream's zero. */
export function momentOf(m: Pick<ChatMsg, "ts">, zero: number): number {
  return (Number(m.ts) - zero) / 1000;
}

/** The lines shown at moment `t`: those whose moment is at or before it, in order. */
export function shownAt<M extends Pick<ChatMsg, "ts">>(lines: readonly M[], zero: number, t: number): M[] {
  return lines.filter((m) => momentOf(m, zero) <= t);
}
