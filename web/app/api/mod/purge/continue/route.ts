import pool from "@/lib/db";
import { requireMod, refusedAccount, assertCanModerate, assertCanModerateAccount } from "@/app/lib/admin";
import { NextRequest } from "next/server";
import { siteAccountsOf } from "@/app/lib/canonicalIdentity";
import { continuePurge, purgeTargetOf } from "@/app/lib/platformMod/purgeWork";
import { logModRefusal, whyOf } from "@/app/lib/modRefusal";
import { unavailableResponse } from "@/app/lib/modNamedTarget";

// POST { batchId, platform } — Remove the rest (task 112): a purge removed at most its share on Kick
// (50) or YouTube (25, within the day's share for removals) and said how far it got; this sends the
// next ones from that purge's list (purgeWork.ts), never one already removed, and answers once they
// are sent. The answer is the new row in the purge's batch (the result box reads it back). The same
// ceiling as the purge: the person it was for, and every account of theirs.
const ROUTE = "/api/mod/purge/continue";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function refused(res: Response, by: string | null, target: string | null, why: string): Response {
  logModRefusal({ action: "purge", route: ROUTE, by, target, status: res.status, why });
  return res;
}

export async function POST(req: NextRequest) {
  const mod = await requireMod();
  if (mod instanceof Response) return refused(mod, refusedAccount(mod), null, whyOf(mod, "not_a_mod"));
  const body = (await req.json().catch(() => null)) as { batchId?: unknown; platform?: unknown } | null;
  const batchId = typeof body?.batchId === "string" && UUID.test(body.batchId) ? body.batchId : null;
  const platform = body?.platform === "kick" || body?.platform === "youtube" ? body.platform : null;
  if (!batchId || !platform) return refused(new Response("Name the purge to carry on.", { status: 400 }), mod, null, "bad_request");
  const target = await purgeTargetOf(batchId, platform).catch(() => undefined);
  if (target === undefined) return refused(unavailableResponse(), mod, null, "unavailable");
  if (!target) return refused(new Response("Nothing of that purge is left to remove.", { status: 404 }), mod, null, "no_target");
  const denied = await assertCanModerate(mod, target);
  if (denied) return refused(denied, mod, target, whyOf(denied));
  let accounts: string[];
  try {
    accounts = target.startsWith("@") ? [target] : await siteAccountsOf(target, (sql, params) => pool.query<{ matrix_id: string }>(sql, params));
  } catch {
    return refused(unavailableResponse(), mod, target, "unavailable");
  }
  for (const account of accounts) {
    const no = await assertCanModerateAccount(mod, account);
    if (no) return refused(no, mod, account, whyOf(no));
  }
  await continuePurge(mod, batchId, platform);
  return Response.json({ ok: true, batchId });
}
