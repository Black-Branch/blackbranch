import { requireAdminMutation, requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { mirrorView, removedByHandResponse, saveMirrorResponse } from "@/app/lib/forumMirror/mirrorAdmin";
import { mirrorAdminDeps } from "@/app/lib/forumMirror/mirrorServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/community/discord/forum — the forum mirror: its pairing, its switch, the forums and
// Discord forum channels it can pair, and what it last mirrored or could not. ADMIN ONLY.
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  return Response.json(await mirrorView(mirrorAdminDeps()), { headers: { "Cache-Control": "no-store" } });
}

// POST {enabled, channelId, roomRowId, tagMap} — pair, map tags, switch on or off; or
// POST {removedByHand: id} — an admin removed a deleted account's copy on Discord by hand (the
// bridge could not): that removal ends, with a mod-log line. ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const body = (await req.clone().json().catch(() => null)) as Record<string, unknown> | null;
  if (body && typeof body === "object" && "removedByHand" in body) return removedByHandResponse(req, mirrorAdminDeps(), admin);
  return saveMirrorResponse(req, mirrorAdminDeps(), admin);
}
