// POST /api/internal/recording/captions { videoId, language, vtt }: stream-api's after-stream
// subtitles (stream-api/recording-subtitles.js) hand a stream's YouTube recording its WebVTT track
// here, where the streamer's YouTube link lives. Internal secret only, like the chapters route
// (recordingChaptersRoute.ts), over the same wiring (streamInfoServer.ts youtubeChaptersContext).
// The YouTube calls are streamInfoPlatforms.ts's writeVideoCaptions. One journal line per call: the
// video id, the outcome and the units, never the subtitles.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { internalBearerOk } from "./internalSecret.ts";
import { SITE_TRACK_NAME, writeVideoCaptions, type CaptionsAnswer } from "./streamInfoPlatforms.ts";
import type { ChaptersContext } from "./recordingChaptersRoute.ts";

type RouteDeps = {
  secret: string | undefined; context: () => Promise<ChaptersContext>; log: Pick<Console, "info" | "error">;
  /** The upload's result on `caption-upload/youtube` (deliveries.ts). Nobody is shown a refused track and
   *  stream-api tries it again only hours later (recording-subtitles.js retime()), so anything but
   *  written is unexplained and one alarms. */
  record?: (path: string, outcome: "ok" | "unexplained", d: { code?: string; ref?: string; noRetry?: boolean }) => unknown;
  /** The track's name (`captions.youtubeTrackName`); blank or absent: streamInfoPlatforms.ts SITE_TRACK_NAME. */
  trackName?: () => string | null;
};

/** stream-api's own body limit for the whole transcript; one recording's track is smaller. */
const MAX_BODY = 8 * 1024 * 1024;
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const STATUS: Record<CaptionsAnswer["outcome"], number> = { written: 200, refused: 422, failed: 503 };

export async function captionsPostResponse(req: Request, deps: RouteDeps): Promise<Response> {
  if (!internalBearerOk(req.headers.get("authorization"), deps.secret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const text = await req.text();
  if (text.length > MAX_BODY) return Response.json({ error: "too large" }, { status: 413 });
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* answered below */ }
  const body = parsed && typeof parsed === "object" ? (parsed as { videoId?: unknown; language?: unknown; vtt?: unknown }) : null;
  const { videoId, language, vtt } = body ?? {};
  if (typeof videoId !== "string" || !VIDEO_ID.test(videoId) || typeof language !== "string" || !LANGUAGE.test(language)
    || typeof vtt !== "string" || !vtt.startsWith("WEBVTT")) {
    return Response.json({ error: "the body must be JSON: { videoId, language, vtt }" }, { status: 400 });
  }
  let a: CaptionsAnswer;
  try {
    const ctx = await deps.context();
    if (!ctx) a = { outcome: "failed", words: "This site has no streamer set up.", units: 0 };
    else if (!ctx.channelId) a = { outcome: "failed", words: "This site has no YouTube channel set up.", units: 0 };
    else a = await writeVideoCaptions(ctx.d, ctx.channelId, ctx.links, videoId, language, vtt, ctx.spentUntil, deps.trackName?.()?.trim() || SITE_TRACK_NAME);
  } catch (e) {
    deps.log.error(`[recording-captions] ${videoId} failed: ${e instanceof Error ? e.message : "unknown"}`);
    void deps.record?.("caption-upload/youtube", "unexplained", { code: "threw", ref: videoId, noRetry: true });
    return Response.json({ outcome: "failed", words: "Something went wrong on the site — try again.", units: 0 }, { status: 503 });
  }
  deps.log.info(`[recording-captions] ${videoId} ${language} ${a.outcome} units=${a.units}`);
  void deps.record?.("caption-upload/youtube", a.outcome === "written" ? "ok" : "unexplained",
    a.outcome === "written" ? { ref: videoId } : { code: a.outcome, ref: videoId, noRetry: true });
  return Response.json(a, { status: STATUS[a.outcome], headers: { "Cache-Control": "no-store" } });
}
