import { peertubeOrigin } from "@/app/lib/pastStreamsServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/streams/frame — { origin }: the PeerTube the site's player frames for a past stream
// (null while the module is off), for the proxy's frame policy (proxy.ts), which cannot read the
// setting itself. Public: the same address is in every past stream's player.
export function GET() {
  return Response.json({ origin: peertubeOrigin() }, { headers: { "Cache-Control": "no-store" } });
}
