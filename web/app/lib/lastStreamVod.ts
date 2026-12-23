// "Replay the last stream when nobody is live" (task 84, install key community.replayLastVod): which
// stream that is, from what the site already knows — no new column, no YouTube call.
//   1. The last ended stream, when it is one of the site's own past streams the public can open: it
//      plays as a Replay, through the same player as a pick from the VODs (its chapters, its band,
//      the chat's Replay tab), not as a playlist item.
//   2. Otherwise its own YouTube broadcast id (stream.sessions.yt_video_id, written by stream-api when
//      the stream was live on YouTube): after the stream it is the recording, and it leads the playlist.
//   3. Not known for that stream either: the newest entry of the VOD playlist as the VOD grid last
//      fetched it (vods.ts cachedVods), if any, leads the playlist.
// Nothing known: nothing is added and the fallback playlist plays as it is.
import type { LoopVideo } from "./streamView";

type Queryable = { query: <R extends object>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

const LAST_SESSION_SQL = `SELECT stream_id, yt_video_id FROM stream.sessions WHERE ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`;

export async function lastStream(
  db: Queryable,
  cached: () => { id: string }[] | null,
  canOpen: (streamId: string) => Promise<boolean>,
): Promise<{ streamId: string } | { videoId: string } | null> {
  const ok = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{6,15}$/.test(v);
  type Row = { stream_id: string | number | null; yt_video_id: string | null };
  const { rows } = await db.query<Row>(LAST_SESSION_SQL).catch(() => ({ rows: [] as Row[] }));
  const last = rows[0];
  if (last?.stream_id != null) {
    const streamId = String(last.stream_id);
    if (await canOpen(streamId).catch(() => false)) return { streamId };
  }
  if (ok(last?.yt_video_id)) return { videoId: last.yt_video_id };
  const newest = cached()?.[0]?.id;
  return ok(newest) ? { videoId: newest } : null;
}

/** The playlist with the last stream first (once: a copy already in the list moves to the front). */
export function withLastVod(list: LoopVideo[], last: string | null): LoopVideo[] {
  if (!last) return list;
  const own = list.find((v) => v.video_id === last);
  return [own ?? { video_id: last, title: null }, ...list.filter((v) => v.video_id !== last)];
}
