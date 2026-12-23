// Past streams from the site's own rows (stream.sessions) and their recordings
// (stream.recording_pieces, stream.stream_chapters; v200): the list the Past streams rows show, and
// one stream as the site's player plays it. The query is handed in (pastStreamsServer.ts gives the pool; the database
// tests a client in a transaction).
//
// A stream is listed once it has ended and has a recording the site can play: a present YouTube
// piece still in the owner's playlist, or a present (public: stream-api's sweep) PeerTube piece
// while PeerTube is on. Its title is the one the site knows:
// YouTube's title of its recording (from the playlist mirror, vods.ts), else the newest title set
// through the site between the previous stream's end and this one's, else its date. The mirror's
// rows for streams the site has no row for (from before the pieces) follow, as they were.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { clock, fmtWhen, playOrder, type PiecePlatform, type TimelinePiece } from "./pastStreamTimeline.ts";
import type { Vod } from "./vods.ts";
import { firstFrame, type Recording } from "./replayClock.ts";

export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** How many rows the list holds, the mirror's included (vods.ts MAX_VODS). */
const MAX_ROWS = 40;

export type PastStream = {
  streamId: string;
  title: string;
  /** ISO time of its start. */
  startedAt: string;
  /** The wall-clock moment (ms) of stream time 0: the clock's zero for this stream. */
  zero: number;
  /** Seconds from start to end; 0 = no end recorded. */
  length: number;
  /** Each platform's recording as the clock reads it (replayClock.ts), in the order of `pieces`. */
  recordings: Recording[];
  pieces: TimelinePiece[];
  /** The platforms' order when they cover the stream alike (pastStreamTimeline.ts playOrder). */
  order?: PiecePlatform[];
  /** Seconds of stream time and a title, in order. */
  chapters: { t: number; title: string }[];
  /** The languages of the transcripts the site keeps for this stream (stream.transcripts, v202),
   *  English first: none = nothing to search and no subtitles. */
  transcriptLangs: string[];
};

/** A line of the transcript as the subtitles read it: from `a` to `b` (seconds of the stream's
 *  clock), who said it (null = the owner), the words; `w`, when the transcriber gave them, each
 *  word's start in ms after `a` (one per whitespace-separated word of `text`). */
export type TranscriptLine = { a: number; b: number; speaker: string | null; text: string; w?: number[] };
/** The most lines one read answers (a ten-minute window holds a few hundred). */
const TRANSCRIPT_CAP = 1000;
/** A line is at most this long (s): a line that began this long before a window cannot reach into it. */
const LINE_MAX_S = 60;

/** A line of the transcript that holds the words searched for: its time into the stream (s), who
 *  said it (null = the owner) and the line. */
export type TranscriptHit = { t: number; speaker: string | null; text: string };

/** The words searched for: at least 2 and at most 80 characters. */
export const SEARCH_WORDS = { min: 2, max: 80 } as const;
/** At most this many lines are answered; `count` says how many hold the words. */
const SEARCH_RESULTS = 100;

/** The day a stream began, in the site's time zone (`site.timeZone`); UTC when it has none or one
 *  this runtime does not know. @test-only exported so its zones are tested without a database */
export function dateTitle(d: Date, timeZone: string | null): string {
  const day = (zone: string) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: zone });
  try { return day(timeZone || "UTC"); } catch { return day("UTC"); }
}

/** The title the site knows for a stream: its recording's on YouTube, the one set through the site, else its date. */
const titleOf = (row: Record<string, unknown>, mirror: ReadonlyMap<string, string>, timeZone: string | null) => {
  const yt = typeof row.yt_video_id === "string" ? mirror.get(row.yt_video_id) : undefined;
  return yt || (typeof row.set_title === "string" && row.set_title) || dateTitle(new Date(row.started_at as string | Date), timeZone);
};

// The newest title set through the site after the previous stream ended and before this one did.
const TITLE_SQL = `(SELECT t.title FROM site.stream_title_sets t
     WHERE t.set_at <= COALESCE(s.ended_at, now())
       AND t.set_at > COALESCE((SELECT max(p.ended_at) FROM stream.sessions p WHERE p.started_at < s.started_at), '-infinity')
     ORDER BY t.set_at DESC, t.id DESC LIMIT 1)`;

// A YouTube recording plays only while it is in the owner's playlist (the mirror: the playlist is the
// curation, vods.ts); a PeerTube one while PeerTube is on ($1). $3 is the mirror's video ids.
// A recording is placed by its platform's reported start (the stream clock): one whose platform has
// not said when it started is not played.
const YOUTUBE_SQL = `(r.platform = 'youtube' AND r.recording_id = ANY($3::text[]))`;
const PLAYABLE_SQL = `r.present AND r.reported_start_at IS NOT NULL AND (${YOUTUBE_SQL} OR (r.platform = 'peertube' AND $1::boolean) OR r.platform = 'twitch')`;
/** THE gate for every public read of a past stream (the list, the stream, its search): the session
 *  `s` has ended and has a recording the site can play. $1 and $3 as PLAYABLE_SQL's. */
const OPEN_SQL = `s.ended_at IS NOT NULL AND EXISTS (SELECT 1 FROM stream.recording_pieces r WHERE r.stream_id = s.stream_id AND ${PLAYABLE_SQL})`;

/** A stream's zero and end on the wall clock (ms): the stream signal, else the session's own row.
 *  The zero the player counts from; streamChapters.ts reads and writes chapter times against it. */
export const span = (row: Record<string, unknown>) => {
  const at = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string | Date).getTime());
  return { start: at(row.signal_started_at) ?? at(row.started_at)!, end: at(row.signal_ended_at) ?? at(row.ended_at) };
};

/** The list's rows, newest first: the site's streams, then the mirror's older ones. Each of the site's
 *  rows carries its platforms (those holding a recording the player plays) in the same query. */
export async function listPastStreams(q: Query, mirror: readonly Vod[], peertube: boolean, timeZone: string | null = null): Promise<Vod[]> {
  const r = await q(
    `SELECT s.stream_id, s.started_at, s.ended_at, s.signal_started_at, s.signal_ended_at, s.yt_video_id, ${TITLE_SQL} AS set_title,
            (SELECT r.recording_id FROM stream.recording_pieces r
               WHERE r.stream_id = s.stream_id AND ${YOUTUBE_SQL} AND r.present ORDER BY r.reported_start_at LIMIT 1) AS youtube_id,
            (SELECT array_agg(DISTINCT r.platform ORDER BY r.platform) FROM stream.recording_pieces r
               WHERE r.stream_id = s.stream_id AND ${PLAYABLE_SQL}) AS platforms
       FROM stream.sessions s
      WHERE ${OPEN_SQL}
      ORDER BY s.started_at DESC
      LIMIT $2`, [peertube, MAX_ROWS, mirror.map((v) => v.id)]);
  const titles = new Map(mirror.map((v) => [v.id, v.title] as const));
  const own: Vod[] = r.rows.map((row) => {
    const { start, end } = span(row);
    return {
      id: `stream:${String(row.stream_id)}`,
      title: titleOf(row, titles, timeZone),
      duration: clock(((end ?? start) - start) / 1000),
      when: fmtWhen(new Date(start).toISOString()),
      streamId: String(row.stream_id),
      youtubeId: typeof row.youtube_id === "string" ? row.youtube_id : null,
      platforms: Array.isArray(row.platforms) ? (row.platforms as PiecePlatform[]) : [],
    };
  });
  const covered = new Set(r.rows.flatMap((row) => [row.yt_video_id, row.youtube_id]).filter((x): x is string => typeof x === "string"));
  return [...own, ...mirror.filter((v) => !covered.has(v.id))].slice(0, MAX_ROWS);
}

/** A recording_pieces row as the clock's Recording. */
function recordingOf(p: Record<string, unknown>): Recording {
  return {
    platform: p.platform as PiecePlatform,
    recordingId: String(p.recording_id),
    reportedStart: new Date(p.reported_start_at as string | Date).getTime(),
    reportedEnd: p.reported_end_at === null || p.reported_end_at === undefined ? null : new Date(p.reported_end_at as string | Date).getTime(),
    length: p.length_s === null || p.length_s === undefined ? null : Number(p.length_s),
    unsure: p.unsure === true,
    firstFrame: p.first_frame_at === null || p.first_frame_at === undefined ? null : new Date(p.first_frame_at as string | Date).getTime(),
  };
}

/** The stream's session row (the columns asked for) when the public may open it (OPEN_SQL), else null. */
async function openSession(q: Query, streamId: string, mirror: readonly Vod[], peertube: boolean, columns: string) {
  const s = await q(`SELECT ${columns} FROM stream.sessions s WHERE s.stream_id = $2 AND ${OPEN_SQL}`,
    [peertube, streamId, mirror.map((v) => v.id)]);
  return s.rows[0] ?? null;
}

/** Whether the public may open this stream: the list's and the player's own gate (OPEN_SQL). */
export async function canOpenPastStream(q: Query, streamId: string, mirror: readonly Vod[], peertube: boolean): Promise<boolean> {
  return (await openSession(q, streamId, mirror, peertube, "s.stream_id")) !== null;
}

/** One stream as the player plays it, or null when there is no such ended stream with a recording to
 *  play. Its transcripts' languages come `spoken` (the install's spoken language) first. */
export async function loadPastStream(q: Query, streamId: string, mirror: readonly Vod[], peertube: boolean, order: PiecePlatform[] = playOrder(null), spoken = "en", timeZone: string | null = null): Promise<PastStream | null> {
  const row = await openSession(q, streamId, mirror, peertube,
    `s.stream_id, s.started_at, s.ended_at, s.signal_started_at, s.signal_ended_at, s.yt_video_id, ${TITLE_SQL} AS set_title`);
  if (!row) return null;
  // The stream's zero is the signal's start; each recording sits at its own first frame.
  const { start, end: knownEnd } = span(row);
  const end = knownEnd ?? start;
  const [pieces, chapters, langs] = await Promise.all([
    q(`SELECT r.platform, r.recording_id, r.reported_start_at, r.reported_end_at, r.length_s, r.unsure, r.first_frame_at FROM stream.recording_pieces r
        WHERE r.stream_id = $2 AND ${PLAYABLE_SQL} ORDER BY r.reported_start_at, r.id`, [peertube, streamId, mirror.map((v) => v.id)]),
    q(`SELECT at, title FROM stream.stream_chapters WHERE stream_id = $1 ORDER BY at`, [streamId]),
    q(`SELECT t.language FROM stream.transcripts t
        WHERE t.stream_id = $1 AND EXISTS (SELECT 1 FROM stream.transcript_lines l WHERE l.stream_id = t.stream_id AND l.language = t.language)
        ORDER BY t.language <> $2, t.language`, [streamId, spoken]),
  ]);
  // By first frame: the reported starts differ by each platform's figure.
  const recordings = pieces.rows.map(recordingOf).sort((a, b) => firstFrame(a) - firstFrame(b));
  return {
    streamId,
    title: titleOf(row, new Map(mirror.map((v) => [v.id, v.title] as const)), timeZone),
    startedAt: new Date(start).toISOString(),
    zero: start,
    length: Math.max(0, (end - start) / 1000),
    recordings,
    pieces: recordings.map((r) => ({
      platform: r.platform,
      recordingId: r.recordingId,
      at: (firstFrame(r) - start) / 1000,
      length: r.length,
    })),
    order,
    chapters: chapters.rows.map((c) => ({ t: Math.max(0, (new Date(c.at as string | Date).getTime() - start) / 1000), title: String(c.title) })),
    transcriptLangs: langs.rows.map((r) => String(r.language)),
  };
}

/**
 * The lines of a stream's kept transcript in `lang` that are said during [from, to) seconds of its
 * clock (zero at `zero`, epoch ms): every line that ends after `from` and starts before `to`, in
 * order, at most TRANSCRIPT_CAP. The stream is already open to the caller (loadPastStream said so).
 */
export async function transcriptWindow(q: Query, streamId: string, zero: number, win: { from: number; to: number }, lang: string): Promise<TranscriptLine[]> {
  const at = (s: number) => new Date(zero + s * 1000);
  const r = await q(
    // The reading text where the line has one (v210; NULL = not edited), its kept words' starts with
    // it; a line with no word kept ('') is left out.
    `SELECT starts_at, ends_at, speaker,
            COALESCE(reading_text, text) AS text,
            CASE WHEN reading_text IS NULL THEN word_starts ELSE reading_starts END AS word_starts
       FROM stream.transcript_lines
      WHERE stream_id = $1 AND language = $2 AND starts_at >= $3 AND starts_at < $4 AND ends_at > $5
        AND reading_text IS DISTINCT FROM ''
      ORDER BY starts_at, id LIMIT $6`,
    [streamId, lang, at(win.from - LINE_MAX_S), at(win.to), at(win.from), TRANSCRIPT_CAP]);
  const s = (v: unknown) => (new Date(v as string | Date).getTime() - zero) / 1000;
  return r.rows.map((l) => {
    const line: TranscriptLine = { a: s(l.starts_at), b: s(l.ends_at), speaker: typeof l.speaker === "string" ? l.speaker : null, text: String(l.text) };
    if (Array.isArray(l.word_starts)) line.w = l.word_starts.map(Number);
    return line;
  });
}

/** `\`, `%` and `_` taken literally by LIKE. */
const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The lines of a past stream's kept transcript that hold `words` (any case, every speaker), in the
 * order they were said, each at its time into the stream (from the stream's zero, as the player
 * seeks); at most SEARCH_RESULTS, and how many there are. Null exactly when loadPastStream is: the
 * same gate (OPEN_SQL), so a stream the player cannot open cannot be searched either.
 * `words` is already bounded by the caller (SEARCH_WORDS).
 */
export async function searchTranscript(
  q: Query, streamId: string, mirror: readonly Vod[], peertube: boolean, words: string, spoken = "en",
): Promise<{ count: number; results: TranscriptHit[] } | null> {
  const row = await openSession(q, streamId, mirror, peertube, "s.started_at, s.signal_started_at");
  if (!row) return null;
  const { start } = span(row);
  // The words are found in what was said or in the reading text (v210), and the reading text is
  // shown; a line with no word kept is not. Only the stream's first transcript is searched (the
  // spoken language first, as loadPastStream lists them), not its translations: one hit per line said.
  const r = await q(
    `SELECT starts_at, speaker, COALESCE(reading_text, text) AS text, count(*) OVER () AS total FROM stream.transcript_lines
      WHERE stream_id = $1 AND reading_text IS DISTINCT FROM ''
        AND (text ILIKE $2 ESCAPE '\\' OR reading_text ILIKE $2 ESCAPE '\\')
        AND language = (SELECT t.language FROM stream.transcripts t WHERE t.stream_id = $1 ORDER BY t.language <> $4, t.language LIMIT 1)
      ORDER BY starts_at, id LIMIT $3`, [streamId, `%${likeLiteral(words)}%`, SEARCH_RESULTS, spoken]);
  return {
    count: Number(r.rows[0]?.total ?? 0),
    results: r.rows.map((l) => ({
      t: Math.max(0, (new Date(l.starts_at as string | Date).getTime() - start) / 1000),
      speaker: typeof l.speaker === "string" ? l.speaker : null,
      text: String(l.text),
    })),
  };
}
