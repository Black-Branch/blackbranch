// The subtitles over a past stream: its kept transcript (GET /api/streams/<id>/transcript, the
// lines of a window of the stream's clock) shown at the position being played, in the live
// caption window's look and rows (captions.ts). Pure: node --test loads it.
//
// THE LINES. The transcript keeps lines, not words: a line's words take their kept start times
// (`w`) when the line has a sound set of them, else times spread evenly over the line's own time.
// A speaker's lines are one passage while each starts within 1.5 s of the passage's end so far (the
// one rule, config/passage.mjs, which the after-stream reading text edits by too), and a passage is one block that ends at its last line's end: its rows roll up through it
// as live, and only its end starts the reading hold and the fade. A stretch with no line shows
// nothing. The rows, the speakers' rows rule and the timing are the live window's own
// (captionLines), read at the position instead of at the wall clock.
//
// THE POSITION. The past-stream player reads where its recording is twice a second
// (PastStreamPlayer, replayState.ts noteReplayRead). Between reads, while it plays, the position
// is the last read plus the time since; paused, it holds. Whether it plays is read from the reads
// themselves (the players do not all say): the position moved forward by about the time between.
// The rows are read at the position through captions.ts steadyTime: a read staler than the last
// (a player's cached position), or two equal reads taken for a pause, steps the position back by
// at most about half a second, which is held, so no word leaves; new words wait for that tick. A
// seek (seekRead) is followed.
//
// THE WINDOWS. Read as the chat replay reads its windows (replayChat.ts windowAt, aheadOf), on the
// same grid, so nearby viewers ask for the same addresses.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { captionLines, type CaptionLine, type CaptionWord, type CaptionsState, type RowLayout } from "./captions.ts";
import type { TranscriptLine } from "./pastStreams.ts";
import { PASSAGE } from "./passage.generated.mjs";

/** A transcript's speaker label to the install's caption source it is (the labels the transcriber
 *  sends for those sources), matched in any case; the owner's line (null) is the microphone's. Any
 *  other label is a source of its own: the plain speaker mark, the label its name. */
const SPEAKER_SOURCE: Record<string, string> = { video: "browser", guest: "discord", "bot voice": "vm" };

/** The caption source a transcript line's speaker is.
 *  @test-only replayCaptions.test.ts checks the label match directly; production reaches it through replayCaptionView here. */
export function speakerSource(speaker: string | null): string {
  if (speaker === null) return "mic";
  return SPEAKER_SOURCE[speaker.trim().toLowerCase()] ?? `speaker:${speaker}`;
}

/** Inside a passage a row begins at the first line past each mark of this grid (s), so its rows are
 *  laid the same however far back the held lines reach (useTranscriptLines holds minutes behind). */
const ROW_GRID_S = 60;

/** A line's words (ms of the stream's clock): each from its kept start (`w`, ms after the line's
 *  start, one per word, in order, inside the line) to the next one's, the last to the line's end;
 *  without a sound `w`, spread evenly over the line. One block ending at `end` (s; the passage's end);
 *  `br`: a row begins at its first word.
 *  @test-only replayCaptions.test.ts checks the word times directly; production reaches it through replayCaptionView here. */
export function lineWords(line: TranscriptLine, end = line.b, br = false): CaptionWord[] {
  const words = line.text.split(/\s+/).filter(Boolean);
  const start = line.a * 1000;
  const span = (line.b - line.a) * 1000;
  const w = line.w;
  const kept = Array.isArray(w) && w.length === words.length
    && w.every((x, i) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= span && (i === 0 || x >= w[i - 1]!));
  const at = (i: number) => start + (kept ? w[i]! : (i * span) / words.length);
  return words.map((x, i) => ({
    id: `${line.a}:${i}`, w: x, a: at(i), b: i + 1 < words.length ? at(i + 1) : line.b * 1000, end: end * 1000,
    ...(br && i === 0 ? { br: true as const } : {}),
  }));
}

/** How far ahead of the position lines are laid, so the next word's time is known (s). */
const AHEAD_S = 30;
/** A passage ended this long ago is gone: past its longest hold and fade, and far enough back that
 *  the speakers' rows at the position are those of playing through to it (s). */
const GONE_S = 30;

/** The captions' state at position `t` (s): the passages being said or about to be, as their words. */
function stateAt(lines: readonly TranscriptLine[], t: number): CaptionsState {
  const labels: Record<string, string> = {};
  for (const l of lines) if (l.speaker !== null) labels[speakerSource(l.speaker)] = l.speaker;
  const words: Record<string, CaptionWord[]> = {};
  for (const p of PASSAGE.passagesOf(lines, (l) => speakerSource(l.speaker))) {
    if (p.end <= t - GONE_S || p.lines[0]!.a > t + AHEAD_S) continue;
    const out = (words[p.key] ??= []);
    p.lines.forEach((l, i) => {
      const br = i > 0 && Math.floor(l.a / ROW_GRID_S) !== Math.floor(p.lines[i - 1]!.a / ROW_GRID_S);
      out.push(...lineWords(l, p.end, br));
    });
  }
  return { labels, words, lines: [], quotes: {} };
}

/**
 * What the caption window shows at position `t` (seconds of the stream's clock), as the live
 * window's rows; `next` is the position (s) at which it next changes, or null.
 */
export function replayCaptionView(lines: readonly TranscriptLine[], t: number, layout: RowLayout): { lines: CaptionLine[]; next: number | null } {
  const v = captionLines(stateAt(lines, t), t * 1000, 0, 0, layout);
  return { lines: v.lines, next: v.next === null ? null : v.next / 1000 };
}

// ---- the position ----

/** The player's last read: the position (s), when it was read (local ms), and whether it plays.
 *  `seek`: an explicit seek, which the subtitles follow even backward (captions.ts steadyTime). */
export type ReplayRead = { t: number; at: number; playing: boolean; seek?: true };
/** The most a position is carried past its read (s): reads that stop (a hidden tab) hold it. */
const CARRY_MAX_S = 1;

/** A read of the player: it plays when the position moved forward since the read before, by about
 *  the time between (a jump is a seek, and holds until the next read says). */
export function nextRead(prev: ReplayRead | null, t: number, at: number): ReplayRead {
  const moved = prev ? t - prev.t : 0;
  const elapsed = prev ? (at - prev.at) / 1000 : 0;
  return { t, at, playing: prev !== null && moved > 0 && moved <= elapsed * 2 + 0.25 };
}

/** A seek to `t`: the position moves there at once; playing or paused stays as it was. */
export function seekRead(prev: ReplayRead | null, t: number, at: number): ReplayRead {
  return { t, at, playing: prev?.playing ?? false, seek: true };
}

/** The position at local time `now`: carried on from the read while it plays, held while paused. */
export function positionAt(read: ReplayRead, now: number): number {
  return read.playing ? read.t + Math.min(CARRY_MAX_S, Math.max(0, (now - read.at) / 1000)) : read.t;
}
