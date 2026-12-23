import { cookies } from "next/headers";
import { requireAdminResponse, requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { hostCookie, sealState, stateSecrets } from "@/app/lib/signedStateCookie";
import { twitchBot, TWITCH_BOT_COOKIE, TWITCH_BOT_PURPOSE, TWITCH_BOT_TTL_S } from "@/app/lib/twitchBot";
import { twitchRedirectUri } from "@/app/lib/twitchBotCallback";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/admin/twitch-bot — the "Bot account" row: whether the Twitch app is saved, the account's
// state and its name. Never a token. ADMIN ONLY.
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  return Response.json(await (await twitchBot()).status(), { headers: NO_STORE });
}

// POST /api/admin/twitch-bot — start a Connect: Twitch's address, and the sealed state its return is
// held to (twitchBotCallback.ts). ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const secrets = stateSecrets();
  const started = secrets.length ? (await twitchBot()).begin(admin, twitchRedirectUri()) : null;
  if (!started) return Response.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  const cookie = hostCookie(TWITCH_BOT_COOKIE, TWITCH_BOT_TTL_S);
  (await cookies()).set(cookie.name, sealState(TWITCH_BOT_PURPOSE, started.flow, secrets), cookie.options);
  return Response.json({ authorizationUrl: started.authorizationUrl }, { headers: NO_STORE });
}

// DELETE /api/admin/twitch-bot — forget the account and revoke it at Twitch. ADMIN ONLY, same-origin.
export async function DELETE(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  await (await twitchBot()).disconnect();
  return Response.json({ ok: true }, { headers: NO_STORE });
}
