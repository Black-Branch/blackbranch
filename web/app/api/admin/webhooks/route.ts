import { requireAdminResponse, requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { webhooksStatus, createWebhook } from "@/app/lib/webhooks/webhooksAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/webhooks — the Webhooks page: whether the module runs, the events an endpoint can
// take (stream-api's one list) and the endpoints, never a secret. ADMIN ONLY.
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  return Response.json(await webhooksStatus(), { headers: { "Cache-Control": "no-store" } });
}

// POST /api/admin/webhooks — add one { name, url, events }; the answer carries its signing secret,
// shown once. ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown> | null;
  const r = await createWebhook(body && typeof body === "object" ? body : {}, admin);
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
