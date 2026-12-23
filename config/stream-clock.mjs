// The stream clock: every past-stream time is a moment on the wall clock, and a recording's position
// is looked up from the moment, never from another thing (vault briefs/replay-in-the-player-design-
// 2026-12-11.md, "The clock").
//
//   • the live delay figures: how far a source's picture is typically behind real time (web
//     captions.ts holds a word back by them while a player has no figure of its own);
//   • a recording's first frame: where it was MEASURED (stream.recording_pieces.first_frame_at, v211:
//     the recording heard against the stream's sound print), that; otherwise worked out here, where
//     it is read, from the platform's reported start and this install's fallback figure for that
//     platform (RECORDING_START), so a new figure re-times every recording not yet measured.
//   • the lookups: the first frame, the recording and the position that hold a moment, the moment of
//     a position, and the check that marks a recording unsure;
//   • what a platform holds of a stream, a lack of NEGLIGIBLE_LACK_S or less not counted (heldStretches).
//
// A recording here is { platform, reportedStart, reportedEnd?, length, firstFrame? }: reportedStart,
// reportedEnd and firstFrame ms since the epoch (null = not said; firstFrame null/absent = not
// measured), length seconds (null = not known).
//
// Do not import this file from a package: each package carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; the package's `check:instance-schema` fails when it drifts):
//   stream-api/streamClock.generated.js (CommonJS)
//   web/app/lib/streamClock.generated.mjs (ESM)
// So this file imports NOTHING and exports ONE name.

/** @typedef {'peertube'|'youtube'|'twitch'|'kick'} RecordingPlatform */
/**
 * @typedef {object} Recording
 * @property {string} platform
 * @property {number|null} reportedStart  ms epoch: the platform's reported start
 * @property {number|null} [reportedEnd]  ms epoch: the platform's reported end; null/absent = not said
 * @property {number|null} length         seconds; null = not known
 * @property {number|null} [firstFrame]   ms epoch: the first frame as measured; null/absent = not measured
 */

export const STREAM_CLOCK = (() => {
  /** Seconds a source's picture is typically behind real time, used when the player has no figure of
   *  its own (or is not playing). Our player: WebRTC about 2 s, HLS about 8 s; the embeds as their
   *  low-latency modes usually run. */
  const TYPICAL_DELAY_S = Object.freeze({ native: 2, nativeHls: 8, streamplace: 8, twitch: 5, youtube: 10, kick: 6 });

  /** This install's fallback: seconds a platform's recording begins BEFORE its reported start, used
   *  only for a recording that has not been placed by its sound (no measured first frame). They were
   *  measured on the owner's install and are not facts about a platform: another install's encoder,
   *  network and settings may differ. YouTube: measured 2026-12-08
   *  and -09 against YouTube's own timed captions, the same in the first and the last third of a
   *  7-hour recording; measured again by sound on 2026-12-18 at a mean of 5.43 (4.71 to 6.19 over
   *  four streams), kept at 5.8 because a change re-times every YouTube track at 450 to 500 units of
   *  the daily allowance each (the owner's call). PeerTube and Twitch: measured by sound on 2026-12-18,
   *  one-minute clips of each recording laid over the stream recorder's own files. PeerTube's first
   *  frame comes 1.22 to 1.31 s before its reported start (the live session's startDate; two streams,
   *  eight positions over 8 h); Twitch's 1.47 to 2.21 s (five streams, mean 1.83; Twitch reports
   *  whole seconds). Kick is not measured: 0. */
  const RECORDING_START = Object.freeze({
    youtube: Object.freeze({ seconds: 5.8, measured: true }),
    peertube: Object.freeze({ seconds: 1.25, measured: true }),
    twitch: Object.freeze({ seconds: 1.8, measured: true }),
    kick: Object.freeze({ seconds: 0, measured: false }),
  });

  /** A recording whose first frame plus its length misses its own reported end by more than this,
   *  and is not vouched for by the stream's end as something else tells it, is unsure (unsure). */
  const UNSURE_AFTER_S = 10;

  /** Seconds of the stream a platform may lack in one stretch and still be taken as holding it: a
   *  recording that began a little after the stream, ended a little before it, or a short hole
   *  between two of its recordings is not a difference (the owner, 2026-12-11: "too aggressive would
   *  show slivers of difference though, so be reasonable about this"). One rule for what Watch on
   *  draws and says, the position bar's gap marks, and which recording plays (heldStretches). */
  const NEGLIGIBLE_LACK_S = 120;

  const finite = (n) => typeof n === 'number' && Number.isFinite(n);
  const figure = (platform) => (RECORDING_START[platform] ? RECORDING_START[platform].seconds : 0);

  /** The recording's first frame, ms epoch: the measured one when it has one, else its reported start
   *  less the platform's fallback figure; null when neither is known.
   *  @param {Recording} recording */
  function firstFrame(recording) {
    if (!recording) return null;
    if (finite(recording.firstFrame)) return recording.firstFrame;
    if (!finite(recording.reportedStart)) return null;
    return recording.reportedStart - figure(recording.platform) * 1000;
  }

  /** Where the recording ends, ms epoch; Infinity when its length is not known.
   *  @param {Recording} recording */
  function lastFrame(recording) {
    const first = firstFrame(recording);
    if (first === null) return null;
    return finite(recording.length) ? first + recording.length * 1000 : Infinity;
  }

  /**
   * The recording that holds `moment` (ms epoch), and how far into it, in seconds. `prefer` names a
   * platform: its recording when one holds the moment, else another that does. Among several, the
   * one that began first. Null when none holds it.
   * @template {Recording} R
   * @param {readonly R[]} recordings
   * @param {number} moment
   * @param {string} [prefer]
   * @returns {{ recording: R, position: number } | null}
   */
  function recordingAt(recordings, moment, prefer) {
    if (!finite(moment)) return null;
    const holding = (recordings || []).filter((r) => {
      const first = firstFrame(r);
      return first !== null && first <= moment && moment < lastFrame(r);
    });
    if (!holding.length) return null;
    holding.sort((a, b) => Number(b.platform === prefer) - Number(a.platform === prefer) || firstFrame(a) - firstFrame(b));
    const recording = holding[0];
    return { recording, position: (moment - firstFrame(recording)) / 1000 };
  }

  /** The moment (ms epoch) at `position` seconds into the recording; null when its start is not known.
   *  @param {Recording} recording
   *  @param {number} position */
  function momentOf(recording, position) {
    const first = firstFrame(recording);
    return first === null || !finite(position) ? null : first + position * 1000;
  }

  /** True when the recording does not add up: it has its own reported end, its first frame plus its
   *  length misses that end by more than UNSURE_AFTER_S, and `independentEnd` does not vouch for it.
   *  `independentEnd` is the stream's end as told by something other than this recording (the
   *  encoder's stop, another platform's recording; ms epoch, null/absent = none): landing within
   *  UNSURE_AFTER_S of it proves the recording complete even when its platform reported its end late
   *  (YouTube closes the broadcast later by itself). It only ever VOUCHES, never condemns: a recording
   *  that does not reach the stream's end may simply be a part (a platform that recorded the stream in
   *  two pieces, one that stopped early), which only its own reported end can judge. A recording with
   *  no reported end (or no start, or no length) cannot be checked, and is not unsure.
   *  @param {Recording} recording
   *  @param {number|null} [independentEnd] */
  function unsure(recording, independentEnd) {
    const first = firstFrame(recording);
    if (first === null || !finite(recording.length) || !finite(recording.reportedEnd)) return false;
    const misses = (end) => Math.abs(first + recording.length * 1000 - end) > UNSURE_AFTER_S * 1000;
    return misses(recording.reportedEnd) && (!finite(independentEnd) || misses(independentEnd));
  }

  /**
   * What of a stream `length` seconds long one platform holds, in stream seconds: its recordings'
   * stretches (`from`/`to`, any order, may overlap or run past either end) clipped to the stream,
   * merged, and every stretch it lacks of NEGLIGIBLE_LACK_S or less closed, at either end of the
   * stream or between two recordings. What is left between the stretches returned is a real lack.
   * @param {readonly {from: number, to: number}[]} stretches
   * @param {number} length
   * @returns {{from: number, to: number}[]}
   */
  function heldStretches(stretches, length) {
    const held = [];
    const clipped = (stretches || [])
      .map((s) => ({ from: Math.max(0, s.from), to: Math.min(length, s.to) }))
      .filter((s) => s.to > s.from)
      .sort((a, b) => a.from - b.from);
    for (const s of clipped) {
      const last = held[held.length - 1];
      if (last && s.from - last.to <= NEGLIGIBLE_LACK_S) last.to = Math.max(last.to, s.to);
      else held.push({ from: held.length || s.from > NEGLIGIBLE_LACK_S ? s.from : 0, to: s.to });
    }
    const last = held[held.length - 1];
    if (last && length - last.to <= NEGLIGIBLE_LACK_S) last.to = Math.max(last.to, length);
    return held;
  }

  return Object.freeze({ TYPICAL_DELAY_S, RECORDING_START, UNSURE_AFTER_S, NEGLIGIBLE_LACK_S, firstFrame, recordingAt, momentOf, unsure, heldStretches });
})();
