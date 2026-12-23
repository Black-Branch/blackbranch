// A past stream as one timeline (stream.recording_pieces, v201): stream time t is seconds since the
// stream signal's start (else the session's); each recording is a piece placed on it by its first
// frame (config/stream-clock.mjs: its platform's reported start minus that platform's figure). Pure,
// so the joins and the gaps are tested alone (pastStreamTimeline.test.ts).
//
// The timeline is cut into spans. Each span is played by one piece of the first platform that holds
// it, a lack of two minutes or less not counted (the clock's heldStretches). Platforms go in this
// order: the one chosen; then by how much of the stream their pieces cover, the most first (covers
// within the clock's NEGLIGIBLE_LACK_S of the most count as equal); a tie goes by the install's
// `pastStreams.playOrder` (playOrder; by default PeerTube, YouTube, Twitch). So a whole recording outranks one broken into fragments. A piece whose length is not known yet is taken to run to the
// stream's end. A stretch no platform holds is a gap: shown as a mark, and playback skips to the
// next span.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { heldStretches, NEGLIGIBLE_LACK_S } from "./replayClock.ts";

export type PiecePlatform = "peertube" | "youtube" | "twitch";

export type TimelinePiece = {
  platform: PiecePlatform;
  /** PeerTube's video uuid or YouTube's video id. */
  recordingId: string;
  /** Where its first frame falls, in seconds of stream time (may be negative: it began early). */
  at: number;
  /** Its length in seconds; null = not known yet: runs to the stream's end. */
  length: number | null;
};

export type Span = { from: number; to: number; piece: TimelinePiece | null };

export type Timeline = { length: number; spans: Span[] };

/** The tie-break when no setting says otherwise (`pastStreams.playOrder`'s default). */
const DEFAULT_ORDER: readonly PiecePlatform[] = ["peertube", "youtube", "twitch"];

/** The tie-break order from the `pastStreams.playOrder` setting: its known platforms in its order,
 *  each once, then any it leaves out in the default order. */
export function playOrder(value: unknown): PiecePlatform[] {
  const named = (Array.isArray(value) ? value : [])
    .map((v) => (typeof v === "string" ? v.trim().toLowerCase() : ""))
    .filter((v): v is PiecePlatform => (DEFAULT_ORDER as readonly string[]).includes(v));
  return [...new Set([...named, ...DEFAULT_ORDER])];
}

const pieceEnd = (p: TimelinePiece, streamLength: number) => (p.length === null ? Math.max(streamLength, p.at) : p.at + p.length);

/** Seconds of [0, length) that `pieces` (sorted by `at`) cover, overlaps counted once, no tolerance. */
function coverOf(pieces: readonly TimelinePiece[], length: number): number {
  let sum = 0;
  let reach = 0;
  for (const p of pieces) {
    const from = Math.max(reach, p.at, 0);
    const to = Math.min(pieceEnd(p, length), length);
    if (to > from) { sum += to - from; reach = to; }
  }
  return sum;
}

/** The timeline of a stream `streamLength` seconds long (0 or less = unknown: the pieces say).
 *  `prefer`: the platform the viewer chose plays every stretch it holds. A platform holds what the
 *  clock's heldStretches says: a lack of two minutes or less (a recording that began a little late
 *  or ended a little early, a short hole between two) is no reason to play another platform. Such a
 *  stretch is played by that platform's next recording from its start (the hole is jumped), or near
 *  the stream's end by its last one (which ends: that is the stream's end). */
export function buildTimeline(pieces: readonly TimelinePiece[], streamLength: number, prefer?: PiecePlatform, order: readonly PiecePlatform[] = DEFAULT_ORDER): Timeline {
  const rank = (pl: PiecePlatform) => { const i = order.indexOf(pl); return i < 0 ? order.length : i; };
  const known = pieces.filter((p) => p.length !== null);
  const lastKnown = known.reduce((m, p) => Math.max(m, p.at + (p.length ?? 0)), 0);
  const length = Math.max(streamLength > 0 ? streamLength : 0, lastKnown);
  const usable = pieces.filter((p) => pieceEnd(p, length) > Math.max(0, p.at) && p.at < length);
  const mine = (pl: PiecePlatform) => usable.filter((p) => p.platform === pl).sort((a, b) => a.at - b.at);
  const cover = new Map([...new Set(usable.map((p) => p.platform))].map((pl) => [pl, coverOf(mine(pl), length)]));
  const most = Math.max(0, ...cover.values());
  // The most first; a cover within the clock's negligible lack of the most counts as equal.
  const weight = (pl: PiecePlatform) => (pl === prefer ? Infinity : most - cover.get(pl)! <= NEGLIGIBLE_LACK_S ? most : cover.get(pl)!);
  const platforms = [...cover.keys()].sort((a, b) => weight(b) - weight(a) || rank(a) - rank(b));
  const held = new Map(platforms.map((pl) => [pl, heldStretches(mine(pl).map((p) => ({ from: p.at, to: pieceEnd(p, length) })), length)]));
  /** The piece of `pl` that plays [from, to): one that covers it, else the next, else the last. */
  const pieceOf = (pl: PiecePlatform, from: number, to: number) => {
    const all = mine(pl);
    return all.find((p) => p.at <= from && pieceEnd(p, length) >= to) ?? all.find((p) => p.at >= to) ?? all[all.length - 1]!;
  };
  const cuts = [...new Set([0, length, ...usable.flatMap((p) => [p.at, pieceEnd(p, length)])])]
    .filter((x) => x >= 0 && x <= length)
    .sort((a, b) => a - b);
  const spans: Span[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!;
    const to = cuts[i + 1]!;
    const platform = platforms.find((pl) => held.get(pl)!.some((h) => h.from <= from && h.to >= to));
    const best = platform ? pieceOf(platform, from, to) : null;
    const prev = spans[spans.length - 1];
    if (prev && prev.piece === best) prev.to = to;
    else spans.push({ from, to, piece: best });
  }
  return { length, spans };
}

export type Place =
  /** t is played by `piece`, `offset` seconds into its recording. */
  | { kind: "piece"; span: Span; piece: TimelinePiece; offset: number }
  /** t falls in a gap; `next` is where playback carries on (null: nothing after it). */
  | { kind: "gap"; span: Span; next: number | null }
  /** t is at or past the end. */
  | { kind: "end" };

/** Where stream time `t` is played. */
export function locate(tl: Timeline, t: number): Place {
  const x = Math.max(0, t);
  const span = tl.spans.find((s) => x >= s.from && x < s.to);
  if (!span) return { kind: "end" };
  // Inside the recording; a stretch it is taken to hold but lacks plays from its nearest frame.
  if (span.piece) return { kind: "piece", span, piece: span.piece, offset: Math.min(Math.max(0, x - span.piece.at), span.piece.length ?? Infinity) };
  const next = tl.spans.find((s) => s.from >= span.to && s.piece);
  return { kind: "gap", span, next: next ? next.from : null };
}

/** `?t=` as given: plain seconds ("3723") or "1h2m3s" (any part may be absent). Null = not a time. */
export function parseStreamTime(v: string | null | undefined): number | null {
  const s = (v ?? "").trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if (!s || !m || (!m[1] && !m[2] && !m[3])) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** Relative recency in the YouTube playlist's own style ("22h ago", "4 days ago", "2 weeks ago",
 *  "1 month ago"): the Past streams rows, the site's and the mirror's alike. */
export function fmtWhen(iso: string): string | null {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const h = ms / 3_600_000;
  const d = h / 24;
  if (h < 1) return `${Math.max(1, Math.floor(ms / 60_000))}m ago`;
  if (d < 1) return `${Math.floor(h)}h ago`;
  if (d < 14) return `${Math.floor(d)} day${Math.floor(d) === 1 ? "" : "s"} ago`;
  if (d < 30) return `${Math.floor(d / 7)} weeks ago`;
  if (d < 365) return `${Math.floor(d / 30)} month${Math.floor(d / 30) === 1 ? "" : "s"} ago`;
  return `${Math.floor(d / 365)} year${Math.floor(d / 365) === 1 ? "" : "s"} ago`;
}

/** The chapter a moment lies in: the index of the last chapter starting at or before `t` (chapters
 *  in time order), -1 before the first. */
export function chapterAt(chapters: readonly { t: number }[], t: number): number {
  return chapters.reduce<number>((at, c, i) => (c.t <= t ? i : at), -1);
}

/** "1:02:03" / "2:03". */
export function clock(t: number): string {
  const s = Math.max(0, Math.floor(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
