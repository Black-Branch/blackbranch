import { requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { webhookAction } from "@/app/lib/webhooks/webhooksAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/admin/webhooks/<id> — { action: "update", name?, url?, enabled?, events? } · "rotate"
// (a new signing secret, shown once) · "test" (one signed test event) · "remove". ADMIN ONLY, same-origin.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> | null;
  const r = await webhookAction(id, body && typeof body === "object" ? body : {});
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
