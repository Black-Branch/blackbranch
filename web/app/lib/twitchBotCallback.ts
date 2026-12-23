// Twitch's answer to the Admin Panel's "Bot account → Connect". SERVER ONLY. It comes back to the
// address viewers' links use (/api/auth/link/twitch/callback), so that route asks here first.
import { NextResponse } from "next/server";
import { requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { authOrigin } from "@/app/lib/authOrigin";
import { hostCookie, stateSecrets } from "@/app/lib/signedStateCookie";
import { readTwitchBotFlow, twitchBot, TWITCH_BOT_COOKIE, type TwitchBotResult } from "@/app/lib/twitchBot";

type Cookies = { get(name: string): { value: string } | undefined; set(name: string, value: string, options: ReturnType<typeof hostCookie>["options"]): unknown };

/** The one redirect address, for the start, the exchange and Twitch's own list. */
export const twitchRedirectUri = () => `${authOrigin()}/api/auth/link/twitch/callback`;

/** The answer when this return belongs to a Connect of the bot's account, else null (a viewer's link).
 *  It belongs when its state is the one in the sealed cookie; nothing else is read or cleared before that. */
export async function twitchBotReturn(platform: string, params: URLSearchParams, cookies: Cookies): Promise<Response | null> {
  if (platform !== "twitch") return null;
  const cookie = hostCookie(TWITCH_BOT_COOKIE, 0);
  const flow = readTwitchBotFlow(cookies.get(cookie.name)?.value, stateSecrets());
  if (!flow || flow.state !== params.get("state")) return null;
  cookies.set(cookie.name, "", cookie.options);

  const back = (result: TwitchBotResult | "cancelled" | "session") =>
    NextResponse.redirect(new URL(`/admin?at=twitch&bot=${result}`, authOrigin()));
  // The admin who pressed Connect, still signed in and still an admin.
  const admin = await requireAdminResponse();
  if (admin instanceof Response || admin !== flow.matrixId) return back("session");
  const code = params.get("code");
  if (params.get("error") || !code) return back("cancelled");
  return back(await (await twitchBot()).finish(code, flow.codeVerifier, twitchRedirectUri()));
}
