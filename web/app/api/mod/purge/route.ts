import { randomUUID } from "node:crypto";
import pool from "@/lib/db";
import { requireMod, refusedAccount, assertCanModerate, assertCanModerateAccount } from "@/app/lib/admin";
import { NextRequest } from "next/server";
import { runPurge } from "@/app/lib/modPurge";
import { purgeDeps } from "@/app/lib/modPurgeServer";
import { siteAccountsOf } from "@/app/lib/canonicalIdentity";
import { parsePurgeRequest } from "@/app/lib/modRequests";
import { namedTarget, reachedText, siteAccountId, unavailableResponse } from "@/app/lib/modNamedTarget";
import { logModRefusal, whyOf } from "@/app/lib/modRefusal";

// Bounded purge: flag a user's recent messages deleted everywhere at once.
// Native rows are flagged here (site.chat_messages is ours to write); the
// stream.chat_log flags + the single {type:'purge'} broadcast happen in
// stream-api via POST /chat/purge; platform-side removal fans out best-effort
// (Twitch 1s timeout, Kick/YouTube per-message deletes).
//
// Caps (modPurge.ts): window ≤ 24h (in minutes — `/purge x 10m` reaches back ten minutes), ≤250 native
// + ≤250 platform rows per purge — one WS frame, one pass. A prolific spammer may need a second purge.

const ROUTE = "/api/mod/purge";

/** Log the refusal (modRefusal.ts) and send it. */
function refused(res: Response, by: string | null, target: string | null, why: string): Response {
  logModRefusal({ action: "purge", route: ROUTE, by, target, status: res.status, why });
  return res;
}

export async function POST(req: NextRequest) {
  const mod = await requireMod();
  if (mod instanceof Response) return refused(mod, refusedAccount(mod), null, whyOf(mod, "not_a_mod"));

  // Target is a matrix id, OR a canonical stream id (12-hex): a platform-only chatter, or a linked
  // person named from one of their platform lines (app/lib/modPurge.ts handles both shapes), OR what
  // a moderator typed (`name`, resolved on the server: modNamedTarget.ts).
  // The body's shape is shared with every client (modRequests.ts).
  const body = await req.json().catch(() => null);
  const named = await namedTarget(body, { action: "purge", route: ROUTE, by: mod });
  if (named instanceof Response) return named;
  let target = named.targetId ?? named.canonicalId;
  if (named.targetId) {
    // A site account named by its id, whatever its capitals; one that does not exist is nobody.
    const member = await siteAccountId(named.targetId).catch(() => undefined);
    if (member === undefined) return refused(unavailableResponse(), mod, named.targetId, "unavailable");
    if (!member) return refused(new Response("That isn't an account on this site.", { status: 404 }), mod, named.targetId, "not_an_account");
    target = member;
  }
  const parsed = parsePurgeRequest({ ...(body ?? {}), ...(target ? { targetId: target, canonicalId: undefined } : {}) });
  if (!parsed) return refused(new Response("Name whose messages to remove.", { status: 400 }), mod, null, "no_target");
  const { targetId, windowMinutes } = parsed;

  // Privilege ceiling: a non-admin mod may not purge the owner's messages,
  // whether named by matrix id or by the owner's linked platform canonical.
  const denied = await assertCanModerate(mod, targetId);
  if (denied) return refused(denied, mod, targetId, whyOf(denied));

  // A canonical is expanded into its site accounts exactly as the ban route does it
  // (canonicalIdentity.ts siteAccountsOf): a linked person's site lines go with their platform lines.
  // A failed read refuses (503) rather than purge less than the mod asked for.
  let accounts: string[];
  try {
    // The "together" choice pressed: each of its accounts.
    accounts = (targetId === named.canonicalId ? named.accountIds : null)
      ?? await siteAccountsOf(targetId, (sql, params) => pool.query<{ matrix_id: string }>(sql, params));
  } catch {
    return refused(unavailableResponse(), mod, targetId, "unavailable");
  }

  // The purge reaches every identity of every one of those accounts (purgeLines): the ceiling covers
  // each account AND every canonical linked to it, so a canonical shared with a moderator's, Staff's or
  // the owner's account is refused (403) before anything is flagged; an undecidable check is 503.
  for (const account of accounts) {
    const denied = await assertCanModerateAccount(mod, account);
    if (denied) return refused(denied, mod, account, whyOf(denied));
  }

  const batchId = randomUUID();
  // The purge itself (modPurge.ts runPurge, shared with the ban route): the lines flagged, ONE
  // {type:'purge'} frame through stream-api, one mod-log row, then the platforms (Twitch 1s timeout,
  // Kick/YouTube per-message deletes, the purged site lines' cross-posted copies).
  const { purged } = await runPurge(purgeDeps(mod, targetId), { targetId, accounts, windowMinutes, batchId });
  return Response.json({ ok: true, target: targetId, who: (await reachedText(accounts, named)) ?? named.who, batchId, purged, accounts: accounts.length });
}
