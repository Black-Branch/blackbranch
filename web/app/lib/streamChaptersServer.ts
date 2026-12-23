// streamChapters.ts over the pool and stream-api's POST /peertube/chapters. SERVER ONLY.
import pool from "@/lib/db";
import { streamApiFetch } from "@/app/lib/streamApi";
import { storeStreamChapters, streamChaptersBlock, type ChapterTarget, type PieceChapter, type StoreResult } from "@/app/lib/streamChapters";

const q = (sql: string, params?: unknown[]) => pool.query(sql, params);

/** PeerTube answers per recording; the module off (404) or stream-api away writes nothing. */
async function pushToPeerTube(uuid: string, chapters: PieceChapter[]): Promise<boolean> {
  const res = await streamApiFetch("/peertube/chapters", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uuid, chapters }),
  });
  return res.ok;
}

/** Store a block on the stream the target names and its PeerTube recordings (the stream route and
 *  the Admin Panel). */
export async function storeChapters(target: ChapterTarget, block: string): Promise<StoreResult | null> {
  return storeStreamChapters(q, target, block, pushToPeerTube);
}

/** The recording route's `store`: one journal word for what happened, never a title. */
export async function storeChaptersOnSite(videoId: string, block: string): Promise<string> {
  const r = await storeChapters({ platform: "youtube", recordingId: videoId }, block);
  return r ? `stored=${r.stored} peertube=${r.written}/${r.pieces}` : "not stored";
}

/** The stream's chapters as the Chapters card shows them; null when there is no such stream. */
export async function chaptersBlockOnSite(streamId: string): Promise<string | null> {
  return streamChaptersBlock(q, streamId);
}
