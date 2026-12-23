import { requireAdminResponse, requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { peertubeStatus, peertubeConnect, peertubeDisconnect } from "@/app/lib/peertubeAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/admin/peertube — the PeerTube card: reachable, signed in as whom, the channel found, embeds
// restricted to this site (stream-api peertube.js). `on: false` while the module is off. ADMIN ONLY.
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  return Response.json(await peertubeStatus(), { headers: NO_STORE });
}

// POST /api/admin/peertube { username, password } — sign the site in to PeerTube once; the password is
// passed on and never kept. ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> | null;
  const r = await peertubeConnect(body && typeof body === "object" ? body : {});
  return Response.json(r.body, { status: r.status, headers: NO_STORE });
}

// DELETE /api/admin/peertube — forget the sign-in (the recordings found are kept). ADMIN ONLY, same-origin.
export async function DELETE(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const r = await peertubeDisconnect();
  return Response.json(r.body, { status: r.status, headers: NO_STORE });
}
