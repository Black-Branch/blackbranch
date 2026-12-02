// "Replay the last stream when nobody is live" (task 84, install key community.replayLastVod): which
// video that is, from what the site already knows — no new column, no YouTube call.
//   1. The last ended stream's own YouTube broadcast id (stream.sessions.yt_video_id, written by
//      stream-api when the stream was live on YouTube): after the stream it is the recording.
//   2. Not known for that stream (it was not on YouTube, or the id was not detected): the newest
//      entry of the VOD playlist as the VOD grid last fetched it (vods.ts cachedVods), if any.
// Nothing known: nothing is added and the fallback playlist plays as it is.
import type { LoopVideo } from "./streamView";

type Queryable = { query: <R extends object>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

const LAST_SESSION_SQL = `SELECT yt_video_id FROM stream.sessions WHERE ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`;

export async function lastStreamVodId(db: Queryable, cached: () => { id: string }[] | null): Promise<string | null> {
  const ok = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{6,15}$/.test(v);
  const { rows } = await db.query<{ yt_video_id: string | null }>(LAST_SESSION_SQL).catch(() => ({ rows: [] as { yt_video_id: string | null }[] }));
  const own = rows[0]?.yt_video_id;
  if (ok(own)) return own;
  const newest = cached()?.[0]?.id;
  return ok(newest) ? newest : null;
}

/** The playlist with the last stream first (once: a copy already in the list moves to the front). */
export function withLastVod(list: LoopVideo[], last: string | null): LoopVideo[] {
  if (!last) return list;
  const own = list.find((v) => v.video_id === last);
  return [own ?? { video_id: last, title: null }, ...list.filter((v) => v.video_id !== last)];
}
