// POST /api/internal/recording/chapters { videoId, block, replaces? }: the owner's tooling
// (ops/recording-chapters.sh) writes a recording's chapters into its YouTube description; `replaces`
// is the block it wrote there before, the only chapters it may replace (recordingChapters.ts). Internal
// secret only, like the community reconciler's routes. The YouTube calls are
// streamInfoPlatforms.ts's writeVideoChapters, over the Stream info card's own wiring
// (streamInfoServer.ts youtubeChaptersContext). One journal line per call: the video id, the outcome
// and the units, never the description. After YouTube's answer the same block is kept on the site and
// written to the stream's PeerTube recordings (`store`, streamChapters.ts): one more line.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { internalBearerOk } from "./internalSecret.ts";
import { writeVideoChapters, type ChaptersAnswer, type InfoDeps } from "./streamInfoPlatforms.ts";
import type { InfoLinks } from "./streamInfo.ts";

/** What the write needs from the install: null when no streamer is set up here. */
export type ChaptersContext = { d: InfoDeps; channelId: string | null; links: InfoLinks; spentUntil: number | null } | null;
type RouteDeps = {
  secret: string | undefined; context: () => Promise<ChaptersContext>; log: Pick<Console, "info" | "error">;
  /** Also keeps the chapters on the site and on the stream's PeerTube recordings (streamChapters.ts).
   *  Its outcome never changes the answer: that stays YouTube's. */
  store?: (videoId: string, block: string) => Promise<string>;
};

const MAX_BODY = 64 * 1024;
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;
const STATUS: Record<ChaptersAnswer["outcome"], number> = { written: 200, unchanged: 200, refused: 422, failed: 503 };

async function answer(videoId: string, chapters: { block: string; replaces?: string }, deps: RouteDeps): Promise<ChaptersAnswer> {
  const ctx = await deps.context();
  if (!ctx) return { outcome: "failed", words: "This site has no streamer set up.", units: 0 };
  if (!ctx.channelId) return { outcome: "failed", words: "This site has no YouTube channel set up.", units: 0 };
  return writeVideoChapters(ctx.d, ctx.channelId, ctx.links, videoId, chapters, ctx.spentUntil);
}

export async function chaptersPostResponse(req: Request, deps: RouteDeps): Promise<Response> {
  if (!internalBearerOk(req.headers.get("authorization"), deps.secret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const text = await req.text();
  if (text.length > MAX_BODY) return Response.json({ error: "too large" }, { status: 413 });
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* answered below */ }
  const body = parsed && typeof parsed === "object" ? (parsed as { videoId?: unknown; block?: unknown; replaces?: unknown }) : null;
  const videoId = body?.videoId;
  const block = body?.block;
  const replaces = body?.replaces;
  if (typeof videoId !== "string" || !VIDEO_ID.test(videoId) || typeof block !== "string" || (replaces !== undefined && typeof replaces !== "string")) {
    return Response.json({ error: "the body must be JSON: { videoId, block, replaces? }" }, { status: 400 });
  }
  let a: ChaptersAnswer;
  try {
    a = await answer(videoId, { block, ...(replaces !== undefined ? { replaces } : {}) }, deps);
  } catch (e) {
    deps.log.error(`[recording-chapters] ${videoId} failed: ${e instanceof Error ? e.message : "unknown"}`);
    return Response.json({ outcome: "failed", words: "Something went wrong on the site — try again.", units: 0 }, { status: 503 });
  }
  deps.log.info(`[recording-chapters] ${videoId} ${a.outcome} units=${a.units}`);
  // An empty block is not kept: YouTube refuses it, and this route never cleared the site's chapters
  // (the stream route and the Admin Panel do).
  if (deps.store && block.trim()) {
    try {
      deps.log.info(`[recording-chapters] ${videoId} site: ${await deps.store(videoId, block)}`);
    } catch (e) {
      deps.log.error(`[recording-chapters] ${videoId} site store failed: ${e instanceof Error ? e.message : "unknown"}`);
    }
  }
  return Response.json(a, { status: STATUS[a.outcome], headers: { "Cache-Control": "no-store" } });
}
