// A stream's chapters on the site (stream.stream_chapters, v200), from a block in YouTube's
// description form (one line each: a time, then the title; recordingChapters.ts blockChapters). Three
// ways in, one store: the owner's tooling with a YouTube video id (POST /api/internal/recording/chapters,
// which also writes YouTube), any tooling by stream id or by a YouTube, Twitch or PeerTube recording id
// (POST /api/internal/stream/chapters), and the Admin Panel's Past streams → Chapters card.
//
// A time in the block is a position in what it was sent against: by recording, from that recording's
// first frame (config/stream-clock.mjs, a measured one where there is one); by stream id, from the
// stream's zero, the one the site's player counts from (pastStreams.ts span). A second call replaces
// the stream's chapters; an empty block clears them. Each present PeerTube recording of the stream
// then gets them too, timed from its own first frame (stream-api POST /peertube/chapters): chapters
// before the recording are dropped, and one at 0 carries the chapter in progress.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { blockChapters, blockReason } from "./recordingChapters.ts";
import { span, type Query } from "./pastStreams.ts";
import { clock } from "./pastStreamTimeline.ts";
import { STREAM_CLOCK } from "./streamClock.generated.mjs";

export type PieceChapter = { timecode: number; title: string };
/** Writes one PeerTube recording's chapters; true when it was written. */
export type PushChapters = (uuid: string, chapters: PieceChapter[]) => Promise<boolean>;

/** What a block's times count from: a stream (its zero), or one of its recordings (its first frame). */
export type ChapterTarget = { streamId: string } | { platform: "youtube" | "twitch" | "peertube"; recordingId: string };
const PLATFORMS: readonly string[] = ["youtube", "twitch", "peertube"];
const ID = /^[A-Za-z0-9_:.-]{1,100}$/;

/** The target a request body names (`streamId`, or `platform` and `recordingId`), else null. */
export function chapterTarget(body: Record<string, unknown>): ChapterTarget | null {
  const { streamId, platform, recordingId } = body;
  if (typeof streamId === "string" && ID.test(streamId) && platform === undefined && recordingId === undefined) return { streamId };
  if (streamId === undefined && typeof platform === "string" && PLATFORMS.includes(platform) && typeof recordingId === "string" && ID.test(recordingId)) {
    return { platform: platform as "youtube" | "twitch" | "peertube", recordingId };
  }
  return null;
}

/** Why the block is not a chapter list, or null when it is one (an empty block is: none). */
export function chaptersProblem(block: string): string | null {
  return block.trim() === "" ? null : blockReason(block);
}

/** The chapters as one recording sees them: `chapters` at stream moments (ms), the recording's
 *  first frame at `startMs`, `lengthS` long (null = unknown). */
function pieceChapters(chapters: readonly { atMs: number; title: string }[], startMs: number, lengthS: number | null): PieceChapter[] {
  const sorted = [...chapters].sort((a, b) => a.atMs - b.atMs);
  const out: PieceChapter[] = [];
  const inProgress = sorted.filter((c) => c.atMs <= startMs).at(-1);
  if (inProgress) out.push({ timecode: 0, title: inProgress.title });
  for (const c of sorted) {
    const timecode = Math.floor((c.atMs - startMs) / 1000);
    if (c.atMs <= startMs || timecode <= 0 || (lengthS !== null && timecode >= lengthS)) continue;
    if (out.at(-1)?.timecode === timecode) out.pop();
    out.push({ timecode, title: c.title });
  }
  return out;
}

const at = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string | Date).getTime());
const SESSION = "s.stream_id, s.started_at, s.ended_at, s.signal_started_at, s.signal_ended_at";

/** The stream the target names and the moment (ms) the block's times count from; null when none. */
async function locate(q: Query, target: ChapterTarget): Promise<{ streamId: string; from: number } | null> {
  if ("streamId" in target) {
    const row = (await q(`SELECT ${SESSION} FROM stream.sessions s WHERE s.stream_id = $1`, [target.streamId])).rows[0];
    return row ? { streamId: String(row.stream_id), from: span(row).start } : null;
  }
  // A YouTube video is the session's own (sessions.yt_video_id), as the owner's tooling has always
  // found it; a Twitch or PeerTube recording is found among the stream's recordings.
  const row = (await q(
    `SELECT ${SESSION}, r.reported_start_at, r.first_frame_at
       FROM stream.sessions s
       LEFT JOIN stream.recording_pieces r ON r.platform = $1 AND r.recording_id = $2
      WHERE CASE WHEN $1 = 'youtube' THEN s.yt_video_id = $2 ELSE s.stream_id = r.stream_id END
      ORDER BY s.started_at DESC LIMIT 1`, [target.platform, target.recordingId])).rows[0];
  if (!row) return null;
  // Until the platform has said when the recording started, the stream's zero stands in.
  const first = STREAM_CLOCK.firstFrame({ platform: target.platform, reportedStart: at(row.reported_start_at), length: null, firstFrame: at(row.first_frame_at) });
  return { streamId: String(row.stream_id), from: first ?? span(row).start };
}

export type StoreResult = { streamId: string; stored: number; pieces: number; written: number };

/** Store the block's chapters on the stream the target names (an empty block clears them) and write
 *  them to its PeerTube recordings. Null when the block is not a chapter list or no stream is named. */
export async function storeStreamChapters(q: Query, target: ChapterTarget, block: string, push: PushChapters): Promise<StoreResult | null> {
  const list = block.trim() === "" ? [] : blockChapters(block);
  if (!list) return null;
  const found = await locate(q, target);
  if (!found) return null;
  const { streamId, from } = found;
  const chapters = list.map((c) => ({ atMs: from + c.at * 1000, title: c.title }));
  const ats = chapters.map((c) => new Date(c.atMs).toISOString());
  // Upsert, then drop what the new list no longer has: a repeat call leaves exactly this list.
  await q(
    `INSERT INTO stream.stream_chapters (stream_id, at, title)
     SELECT $1, x.at, x.title FROM unnest($2::timestamptz[], $3::text[]) AS x(at, title)
     ON CONFLICT (stream_id, at) DO UPDATE SET title = EXCLUDED.title`, [streamId, ats, chapters.map((c) => c.title)]);
  await q(`DELETE FROM stream.stream_chapters WHERE stream_id = $1 AND NOT (at = ANY($2::timestamptz[]))`, [streamId, ats]);
  const pieces = await q(
    `SELECT recording_id, reported_start_at, length_s, first_frame_at FROM stream.recording_pieces
      WHERE stream_id = $1 AND platform = 'peertube' AND present AND reported_start_at IS NOT NULL ORDER BY reported_start_at`, [streamId]);
  let written = 0;
  for (const p of pieces.rows) {
    const length = p.length_s === null ? null : Number(p.length_s);
    // The first frame as measured by its sound where it has been (v211), else worked out.
    const first = STREAM_CLOCK.firstFrame({ platform: "peertube", reportedStart: at(p.reported_start_at), length, firstFrame: at(p.first_frame_at) });
    const mine = pieceChapters(chapters, first!, length);
    if (await push(String(p.recording_id), mine).catch(() => false)) written += 1;
  }
  return { streamId, stored: chapters.length, pieces: pieces.rows.length, written };
}

/** The stream's chapters as a block, times from its zero (the player's), the form a save by stream id
 *  takes; the first line reads 0:00, as the form requires. Null when there is no such stream. */
export async function streamChaptersBlock(q: Query, streamId: string): Promise<string | null> {
  const row = (await q(`SELECT ${SESSION} FROM stream.sessions s WHERE s.stream_id = $1`, [streamId])).rows[0];
  if (!row) return null;
  const zero = span(row).start;
  const rows = (await q(`SELECT at, title FROM stream.stream_chapters WHERE stream_id = $1 ORDER BY at`, [streamId])).rows;
  return rows.map((c, i) => `${clock(i === 0 ? 0 : (at(c.at)! - zero) / 1000)} ${String(c.title)}`).join("\n");
}
