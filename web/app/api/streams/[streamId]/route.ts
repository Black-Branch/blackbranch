import { pastStream, peertubeOrigin } from "@/app/lib/pastStreamsServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/streams/<id> — { stream, peertube }: one past stream as the site's player plays it (its
// recordings on the clock, its chapters) and the PeerTube it frames; 404 when there is no such
// ended stream with a recording to play. Public: a pick from the VODs list or Home, anyone's.
export async function GET(_req: Request, { params }: { params: Promise<{ streamId: string }> }) {
  const { streamId } = await params;
  const stream = await pastStream(streamId).catch(() => null);
  if (!stream) return Response.json({ error: "no such stream" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  return Response.json({ stream, peertube: peertubeOrigin() }, { headers: { "Cache-Control": "no-store" } });
}
