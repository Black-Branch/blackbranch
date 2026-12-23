import { captionsPostResponse } from "@/app/lib/recordingCaptionsRoute";
import { youtubeChaptersContext } from "@/app/lib/streamInfoServer";
import { recordDelivery } from "@/app/lib/deliveries";
import { instanceString } from "@/app/lib/instanceConfigServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/internal/recording/captions { videoId, language, vtt } — stream-api's after-stream
// subtitles put a WebVTT track on a stream's YouTube recording (recordingCaptionsRoute.ts).
// Internal secret only; 401 otherwise.
export async function POST(req: Request) {
  return captionsPostResponse(req, { secret: process.env.STREAM_API_SECRET, context: youtubeChaptersContext, log: console, record: recordDelivery,
    trackName: () => instanceString("captions.youtubeTrackName") });
}
