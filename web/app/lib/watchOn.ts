// The Watch on box's rows: one per platform that recorded the stream, what of the stream its
// recordings hold, and its word for that. What a platform holds is the clock's rule
// (heldStretches): a stretch it lacks of two minutes or less is not a difference, so the strip draws
// it as held and the word agrees with the strip. The first stretch it still lacks names it: missing
// from the start = "from h:mm:ss", else "gap at h:mm:ss"; none = "all of it". Pure.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { clock, type PiecePlatform, type TimelinePiece } from "./pastStreamTimeline.ts";
import { heldStretches } from "./replayClock.ts";

const ORDER: readonly PiecePlatform[] = ["peertube", "youtube", "twitch"];

export type WatchOnRow = {
  platform: PiecePlatform;
  /** Stretches of stream time (s) its recordings hold, in order, merged, short lacks closed. */
  holds: { from: number; to: number }[];
  label: string;
};

export function watchOnRows(pieces: readonly TimelinePiece[], length: number): WatchOnRow[] {
  return ORDER.flatMap((platform) => {
    const mine = pieces.filter((p) => p.platform === platform);
    if (mine.length === 0) return [];
    const holds = heldStretches(mine.map((p) => ({ from: p.at, to: p.length === null ? length : p.at + p.length })), length);
    const first = holds[0];
    const label = !first ? `from ${clock(length)}`
      : first.from > 0 ? `from ${clock(first.from)}`
      : holds.length > 1 || first.to < length ? `gap at ${clock(first.to)}`
      : "all of it";
    return [{ platform, holds, label }];
  });
}
