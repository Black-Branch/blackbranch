import { requireAdminResponse, requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { announceStatus, announceAction } from "@/app/lib/announce/announceServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/announce — the Announcements page: the module's state, the community's rooms to pick
// from, the Doctor's verdict on the account and the room, the everyday settings and the newest posts;
// with ?preview=1 (the Stream tab's Announcement card) also what a go-live post would say now. Never
// the token. ADMIN ONLY.
export async function GET(req: Request) {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const preview = new URL(req.url).searchParams.get("preview") === "1";
  return Response.json(await announceStatus({ preview, adminId: admin }),{ headers: { "Cache-Control": "no-store" } });
}

// POST /api/admin/announce — { action: "test" } (a marked line, never a ping) · { action: "announce",
// text, ping, key } (one post per key) · { action: "join" } · { action: "useMe" } (post as the CALLER's
// own account: the session's account, never one the body names) · { action: "stopMe" } (end it at
// MAS, then forget it). ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> | null;
  const r = await announceAction(body && typeof body === "object" ? body : {}, admin);
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
