import { requireUser } from "@/app/lib/authGuard";
import { sameOriginRequest } from "@/app/lib/instanceAdminView";
import { checkPatreon, patreonStatusFor } from "@/app/lib/subscriptions/patreon";

export const runtime = "nodejs";

const WORDS = {
  not_linked: "Link your Patreon account first.",
  unavailable: "Patreon didn’t answer just now — nothing changed. Try again in a few minutes.",
} as const;

// POST /api/billing/patreon/check — "Check again" (task 71): re-reads what Patreon says of the
// person's membership now, with the creator's token, and answers the new status. Once a minute per
// person (subscriptions/patreon.ts). Same-origin only.
export async function POST(req: Request) {
  if (!sameOriginRequest(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;
  const r = await checkPatreon(matrixId);
  if (!r.ok) {
    if (r.reason === "too_soon") {
      return Response.json({ error: `Checked a moment ago — try again in ${r.retryInSeconds} seconds.` }, { status: 429, headers: { "Retry-After": String(r.retryInSeconds) } });
    }
    return Response.json({ error: WORDS[r.reason] }, { status: r.reason === "not_linked" ? 409 : 503 });
  }
  return Response.json(await patreonStatusFor(matrixId), { headers: { "Cache-Control": "no-store" } });
}
