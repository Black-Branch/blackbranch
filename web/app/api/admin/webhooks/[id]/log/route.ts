import { requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { webhookLog } from "@/app/lib/webhooks/webhooksAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/webhooks/<id>/log — the endpoint's newest 50 deliveries: time, event, state, tries,
// the last answer. ADMIN ONLY.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const { id } = await params;
  const r = await webhookLog(id);
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
