import { requireUser } from "@/app/lib/authGuard";
import { sameOriginRequest } from "@/app/lib/instanceAdminView";
import { patreonStatusFor, unlinkPatreon } from "@/app/lib/subscriptions/patreon";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/billing/patreon — the signed-in person's Patreon link: whether linking is offered here,
// whether a Patreon tier gives anything, when they linked, what their membership gives now and until
// when, and whether they also pay for Supporter through a subscription the site bills (task 71).
// Their own data only; nothing of Patreon's beyond the state the site already holds.
export async function GET() {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;
  return Response.json(await patreonStatusFor(matrixId), { headers: { "Cache-Control": "no-store" } });
}

// DELETE /api/billing/patreon — Unlink: the link and their Patreon records go (only ever removes
// access). Refused while a site ban runs (platformUnlink.ts), and with nothing changed when the
// stream side cannot be reached (503, try again). Same-origin only.
export async function DELETE(req: Request) {
  if (!sameOriginRequest(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;
  const r = await unlinkPatreon(matrixId);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status, headers: { "Retry-After": "5" } });
  return Response.json({ ok: true });
}
