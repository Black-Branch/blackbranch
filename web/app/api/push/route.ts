import { NextRequest } from "next/server";
import { auth } from "@/auth";
import { authRefusal } from "@/app/lib/siteSession";
import { pushStatus, pushAction } from "@/app/lib/push/pushServer";
import { createPushRoute } from "@/app/lib/push/pushRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/push   — Settings → Notifications: whether the site can send, its public key, the kinds,
//                    and the signed-in person's devices (never an endpoint: each carries a short hash
//                    the card matches its own subscription by).
// POST /api/push   — { action: subscribe | renew | kinds | stop | ensure | viewing }. Same-origin only.
//                    The account and the sign-in the device is bound to come from the session, never
//                    from the body. A Matrix session that ended meanwhile answers its 401 (pushRoute.ts).
// Signed-in people only (this slice).
async function who(): Promise<{ matrixId: string; sessionId: string } | Response> {
  const session = await auth().catch(() => null);
  const matrixId = session?.user?.id;
  const sessionId = (session as { sessionId?: string } | null)?.sessionId;
  if (!matrixId || !sessionId) return authRefusal(session) ?? Response.json({ error: "sign in first" }, { status: 401 });
  return { matrixId, sessionId };
}

const handlers = createPushRoute({ who, status: pushStatus, action: pushAction });

export async function GET() {
  return handlers.GET();
}

export async function POST(req: NextRequest) {
  return handlers.POST(req);
}
