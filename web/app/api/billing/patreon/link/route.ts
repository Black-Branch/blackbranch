import { cookies } from "next/headers";
import { requireUser } from "@/app/lib/authGuard";
import { authOrigin } from "@/app/lib/authOrigin";
import { sameOriginRequest } from "@/app/lib/instanceAdminView";
import { instanceString } from "@/app/lib/instanceConfigServer";
import { createSlidingWindowLimiter } from "@/app/lib/rateLimit";
import { patreonAuthorizeUrl } from "@/app/lib/patreonApi";
import { LINK_COOKIE, startLink } from "@/app/lib/patreonLink";
import { patreonConfigured } from "@/app/lib/subscriptions/patreonSettings";
import { stateSecrets } from "@/app/lib/signedStateCookie";

export const runtime = "nodejs";

// Five starts a minute per person, and twenty a minute for the whole site: each start is a round trip
// whose callback spends two Patreon calls (the code, who they are) — on Patreon's 100-a-minute budget
// the drain, the sweep and every patron's Check again share — before it can even answer "taken".
// Many accounts cannot add up to more than the site can spend.
const isLimited = createSlidingWindowLimiter(60_000, 5);
const isSiteLimited = createSlidingWindowLimiter(60_000, 20);

// POST /api/billing/patreon/link → { authorizationUrl } — "Link Patreon" (task 71): a fresh state bound
// to this session by an httpOnly cookie, and Patreon's sign-in asking for `identity` only.
export async function POST(req: Request) {
  if (!sameOriginRequest(req.headers)) return Response.json({ error: "cross-site request refused" }, { status: 403 });
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;
  const clientId = instanceString("patreon.clientId");
  if (!patreonConfigured() || !clientId) return Response.json({ error: "Linking Patreon isn’t set up on this site." }, { status: 404 });
  const secrets = stateSecrets();
  if (!secrets.length) return Response.json({ error: "Linking Patreon isn’t set up on this site." }, { status: 404 });
  if (isLimited(matrixId)) return Response.json({ error: "Too many tries — wait a minute." }, { status: 429 });
  if (isSiteLimited("site")) return Response.json({ error: "Lots of people are linking Patreon right now — try again in a minute." }, { status: 429 });
  const s = startLink({ matrixId, clientId, origin: authOrigin(), secrets, authorizeUrl: patreonAuthorizeUrl });
  (await cookies()).set(LINK_COOKIE.name, s.cookie, LINK_COOKIE.options);
  return Response.json({ authorizationUrl: s.url });
}
