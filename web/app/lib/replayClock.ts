// The one clock a past stream plays on, as web's player reads it: the shared clock
// (config/stream-clock.mjs, generated here as streamClock.generated.mjs) with the player's types and
// its fallback order. The figures and the arithmetic live in the shared file only. Times are epoch
// milliseconds; positions and lengths seconds.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { STREAM_CLOCK } from "./streamClock.generated.mjs";

export type RecordingPlatform = "peertube" | "youtube" | "twitch";

/** One platform's recording of a stream (a row of stream.recording_pieces). */
export type Recording = {
  platform: RecordingPlatform;
  /** PeerTube's video uuid, YouTube's video id, Twitch's video id. */
  recordingId: string;
  /** The platform's own reported start (ms); the stream's start while the platform has not said (then `unsure`). */
  reportedStart: number;
  /** The platform's own reported end (ms); null = it gave none. */
  reportedEnd: number | null;
  /** Seconds; null = unknown. */
  length: number | null;
  /** The first frame (ms) as measured by the recording's sound; null/absent = not measured (the
   *  reported start less the platform's figure stands in). */
  firstFrame?: number | null;
  /** The clock's sweep marked it: its times do not add up, or the platform has not said when it started. */
  unsure: boolean;
};

/** Seconds a platform may lack and still count as holding the stretch (the clock's figure). */
export const NEGLIGIBLE_LACK_S: number = STREAM_CLOCK.NEGLIGIBLE_LACK_S;

/** What of a stream `length` s long a platform's stretches hold, every lack of the clock's
 *  NEGLIGIBLE_LACK_S (120 s) or less closed (at the ends and between recordings): the one rule Watch on, the position bar and the
 *  player's choice of recording read (pastStreamTimeline.ts, watchOn.ts). */
export function heldStretches(stretches: readonly { from: number; to: number }[], length: number): { from: number; to: number }[] {
  return STREAM_CLOCK.heldStretches(stretches, length);
}

/** A recording's first frame (ms): the measured one, else its reported start less that platform's start figure. */
export function firstFrame(r: Recording): number {
  return STREAM_CLOCK.firstFrame(r) ?? r.reportedStart;
}

/** The wall-clock moment (ms) of `position` seconds into a recording. */
export function momentOf(r: Recording, position: number): number {
  return STREAM_CLOCK.momentOf(r, position) ?? firstFrame(r) + position * 1000;
}
