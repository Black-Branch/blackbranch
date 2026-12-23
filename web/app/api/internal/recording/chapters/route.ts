import { chaptersPostResponse } from "@/app/lib/recordingChaptersRoute";
import { youtubeChaptersContext } from "@/app/lib/streamInfoServer";
import { storeChaptersOnSite } from "@/app/lib/streamChaptersServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/internal/recording/chapters { videoId, block } — the owner's tooling
// (ops/recording-chapters.sh) writes a recording's chapters into its YouTube description
// (recordingChaptersRoute.ts), and the site keeps them for the stream's page and its PeerTube
// recordings (streamChapters.ts). Internal secret only; 401 otherwise.
export async function POST(req: Request) {
  return chaptersPostResponse(req, { secret: process.env.STREAM_API_SECRET, context: youtubeChaptersContext, log: console, store: storeChaptersOnSite });
}
