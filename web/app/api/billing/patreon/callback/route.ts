import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { authOrigin } from "@/app/lib/authOrigin";
import { patreonApi } from "@/app/lib/patreonApi";
import { finishLink, redirectFor, LINK_COOKIE } from "@/app/lib/patreonLink";
import { linkPatreon } from "@/app/lib/subscriptions/patreon";
import { patreonConfigured } from "@/app/lib/subscriptions/patreonSettings";
import { stateSecrets } from "@/app/lib/signedStateCookie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/billing/patreon/callback — Patreon sends the browser back here (task 71). The state cookie
// is read and cleared first; patreonLink.ts finishLink checks it against Patreon's state and the
// signed-in account before anything is asked of Patreon. The browser lands on the Linked accounts
// page with a fixed result.
export async function GET(req: NextRequest) {
  const origin = authOrigin();
  const jar = await cookies();
  const cookie = jar.get(LINK_COOKIE.name)?.value ?? null;
  jar.set(LINK_COOKIE.name, "", { ...LINK_COOKIE.options, maxAge: 0 });
  const session = await auth().catch(() => null);
  const q = req.nextUrl.searchParams;
  const result = await finishLink({
    cookie,
    query: { code: q.get("code"), state: q.get("state"), error: q.get("error") },
    sessionUser: session?.user?.id ?? null,
    origin,
    configured: patreonConfigured(),
    secrets: stateSecrets(),
    api: patreonApi,
    link: linkPatreon,
  });
  return NextResponse.redirect(redirectFor(origin, result));
}
