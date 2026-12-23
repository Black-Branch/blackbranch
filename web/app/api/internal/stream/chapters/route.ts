import { streamChaptersPostResponse } from "@/app/lib/streamChaptersRoute";
import { storeChapters } from "@/app/lib/streamChaptersServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/internal/stream/chapters { streamId | platform + recordingId, block } — a stream's
// chapters on the site and its PeerTube recordings, by stream id or by a YouTube, Twitch or PeerTube
// recording id (streamChaptersRoute.ts). Never writes YouTube. Internal secret only; 401 otherwise.
export async function POST(req: Request) {
  return streamChaptersPostResponse(req, { secret: process.env.STREAM_API_SECRET, log: console, store: storeChapters });
}
