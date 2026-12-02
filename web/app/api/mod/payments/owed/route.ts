import { requireAdmin } from "@/app/lib/admin";
import { NextRequest } from "next/server";
import { ledgerCredits } from "@/app/lib/ledgerCredits";

// POST /api/mod/payments/owed { spendId, action: "resend" | "settle" } — admin-only, the two ways out
// of the Payment history's owed box for a credit stream-api REFUSED (ledgerCredits.ts, task 108):
//   resend  "Send again": the stored payload, sent again with the same spendId, as the sweep sends it
//   settle  "Settled by hand": dealt with outside the site; marked who and when (v194), never sent again
// → 200 { ok: true, outcome? } · 409 { ok: false, now } when the credit is not refused (any more):
// a second click, a second admin, or a row that was never refused — `now` is where it stands.
// Admin-only: this route is the real gate — the panel being admin-only is defense-in-depth.
export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return new Response("Forbidden — admin only", { status: 403 });

  const body = (await req.json().catch(() => null)) as { spendId?: unknown; action?: unknown } | null;
  const spendId = typeof body?.spendId === "string" ? body.spendId : "";
  const action = body?.action;
  if (!spendId || spendId.length > 200 || (action !== "resend" && action !== "settle")) {
    return new Response("Bad Request", { status: 400 });
  }

  const r = action === "resend" ? await ledgerCredits.resend(spendId) : await ledgerCredits.settleByHand(spendId, admin);
  return Response.json(r, { status: r.ok ? 200 : 409 });
}
