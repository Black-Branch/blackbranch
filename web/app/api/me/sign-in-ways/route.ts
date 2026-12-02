import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { sameOriginRequest } from "@/app/lib/instanceAdminView";
import { createSlidingWindowLimiter } from "@/app/lib/rateLimit";
import { readWays, removeWay, startAdd, ADD_COOKIE, ADD_PURPOSE, ADD_MAX_AGE_S } from "@/app/lib/signinWays";
import { waysCtx, removeDeps, startDeps, sessionIsFresh } from "@/app/lib/signinWaysServer";
import { sealState, stateSecrets, hostCookie } from "@/app/lib/signedStateCookie";
import { authMetadataOrNull } from "@/app/lib/matrixAuthMetadata";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Settings › Devices & Security › Ways to sign in (app/lib/signinWays.ts).
// GET                       — the providers this site offers and the signed-in account's links to them
// POST   { providerId }     — start adding one: leg 1's sign-in-service URL (and its sealed state cookie)
// DELETE { linkId }         — remove one of the account's OWN links; never the last way in
// Only ever the session's own account: there is no account parameter. Writes are same-origin only,
// limited per account, and checked again on the server; adding and removing both need a recent
// sign-in, as Delete my account does.
const isLimited = createSlidingWindowLimiter(60 * 60_000, 10);

async function me(): Promise<{ matrixId: string; sessionId: string | null } | Response> {
  const session = await auth().catch(() => null);
  const matrixId = session?.user?.id;
  if (!matrixId) return Response.json({ error: "sign in first" }, { status: 401 });
  return { matrixId, sessionId: (session as { sessionId?: string } | null)?.sessionId ?? null };
}
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const who = await me();
  if (who instanceof Response) return who;
  const [r, fresh, md] = await Promise.all([readWays(waysCtx(), who.matrixId), sessionIsFresh(who.matrixId, who.sessionId).catch(() => false), authMetadataOrNull()]);
  if (!r.ok) {
    if (r.code === "not_this_server") return Response.json({ available: false, reason: "elsewhere" }, { headers: NO_STORE });
    return Response.json({ available: false, reason: "unavailable" }, { headers: NO_STORE });
  }
  return Response.json({ available: true, ways: r.ways, fresh, accountUrl: md?.accountManagementUri ?? null }, { headers: NO_STORE });
}

export async function POST(req: NextRequest) {
  if (!sameOriginRequest(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
  const who = await me();
  if (who instanceof Response) return who;
  if (!who.sessionId) return Response.json({ error: "Sign in again first." }, { status: 401 });
  if (isLimited(`add:${who.matrixId}`)) return Response.json({ error: "Too many tries — wait a while, then try again." }, { status: 429 });
  // A new way in outlives a sign-out and a password change, so it needs the same recent sign-in as a
  // removal (and as Delete my account): someone at an unlocked browser cannot add their own provider.
  if (!(await sessionIsFresh(who.matrixId, who.sessionId).catch(() => false))) {
    return Response.json({ error: "Sign in again first — adding a way to sign in needs a sign-in from the last 15 minutes." }, { status: 403 });
  }
  const body = (await req.json().catch(() => null)) as { providerId?: unknown } | null;
  let deps;
  try { deps = await startDeps(); } catch { return Response.json({ error: "The sign-in service could not be reached. Nothing was changed — try again in a few minutes." }, { status: 503 }); }
  const r = await startAdd(deps, { matrixId: who.matrixId, sessionId: who.sessionId }, body?.providerId);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
  const c = hostCookie(ADD_COOKIE, ADD_MAX_AGE_S);
  (await cookies()).set(c.name, sealState(ADD_PURPOSE, r.state, stateSecrets()), c.options);
  return Response.json({ authorizationUrl: r.url }, { headers: NO_STORE });
}

export async function DELETE(req: NextRequest) {
  if (!sameOriginRequest(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
  const who = await me();
  if (who instanceof Response) return who;
  if (isLimited(`remove:${who.matrixId}`)) return Response.json({ error: "Too many tries — wait a while, then try again." }, { status: 429 });
  if (!(await sessionIsFresh(who.matrixId, who.sessionId).catch(() => false))) {
    return Response.json({ error: "Sign in again first — removing a way to sign in needs a sign-in from the last 15 minutes." }, { status: 403 });
  }
  const body = (await req.json().catch(() => null)) as { linkId?: unknown } | null;
  const r = await removeWay(removeDeps(), who.matrixId, body?.linkId).catch(() => ({ ok: false as const, status: 503, error: "The sign-in service could not be reached. Nothing was changed — try again in a few minutes." }));
  if (!r.ok) return Response.json({ error: r.error }, { status: r.status });
  return Response.json({ ok: true }, { headers: NO_STORE });
}
