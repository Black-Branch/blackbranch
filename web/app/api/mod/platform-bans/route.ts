import pool from "@/lib/db";
import { requireMod, refusedAccount, assertCanModerate } from "@/app/lib/admin";
import { NextRequest } from "next/server";
import { dismissOffers } from "@/app/lib/platformEvents";
import { logModRefusal, whyOf } from "@/app/lib/modRefusal";

// POST { canonicalId } — Dismiss: a moderator answers "no" to the hold bar's offer of a ban made ON a
// platform (platformEvents.ts, task 112). Every open offer about that person is closed and ONE Mod
// history row says who dismissed it (platform_ban_dismissed); the platforms' own records stay. The
// offers themselves ride the hold bar's poll (GET /api/mod/automod). Ban everywhere is the ordinary
// ban (POST /api/mod/ban with the canonical id): any site ban, timeout or unban answers the offer.
const ROUTE = "/api/mod/platform-bans";

export async function POST(req: NextRequest) {
  const mod = await requireMod();
  if (mod instanceof Response) {
    logModRefusal({ action: "dismiss", route: ROUTE, by: refusedAccount(mod), target: null, status: mod.status, why: whyOf(mod, "not_a_mod") });
    return mod;
  }
  const body = (await req.json().catch(() => null)) as { canonicalId?: unknown } | null;
  const canonicalId = typeof body?.canonicalId === "string" && /^[0-9a-f]{12}$/.test(body.canonicalId) ? body.canonicalId : null;
  if (!canonicalId) return new Response("Name whose offer to dismiss.", { status: 400 });
  // The same ceiling as every action on a person (nobody above it is ever offered; this holds it).
  const denied = await assertCanModerate(mod, canonicalId);
  if (denied) {
    logModRefusal({ action: "dismiss", route: ROUTE, by: mod, target: canonicalId, status: denied.status, why: whyOf(denied) });
    return denied;
  }
  const n = await dismissOffers((sql, p) => pool.query(sql, p), canonicalId, mod);
  if (n === 0) return new Response("Already answered.", { status: 409 });
  return Response.json({ ok: true, dismissed: n });
}
