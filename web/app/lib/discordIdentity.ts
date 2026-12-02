// The Discord leg of Linked accounts › Link Discord (task 70, ADR 0158): who the person is on
// Discord, proved by Discord's own sign-in — and nothing kept. Pure over an injected fetch.
//
// The smallest scope (`identify`: the user's id and names, no email, no servers). The code from the
// callback is exchanged with PKCE and the application's secret (the bridge's own Discord application,
// the one the sign-in provider already uses: no new secret); `/users/@me` names the account; then the
// token is revoked at once, whatever happened — the site posts nothing to Discord as the person, so it
// keeps no Discord token at all. The link it leaves is the same identity-only row a sign-in through
// Discord leaves (signinPrelink.ts).
//
// Every call has a wall-clock deadline and a capped answer (boundedBody.ts); a failure is one of a
// few fixed codes the Linked accounts banner already words — never Discord's own text.
import { OAUTH_REPLY_MAX_BYTES, readJsonCapped } from "./boundedBody.ts";
import { DISCORD_ID } from "./discordPuppets.ts";

export const DISCORD_ENDPOINTS = {
  authorize: "https://discord.com/oauth2/authorize",
  token: "https://discord.com/api/oauth2/token",
  me: "https://discord.com/api/v10/users/@me",
  revoke: "https://discord.com/api/oauth2/token/revoke",
} as const;

/** The one scope a Discord link asks for. */
export const DISCORD_SCOPES = ["identify"] as const;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;
export type DiscordApp = { clientId: string; clientSecret: string };
export type DiscordIdentity =
  | { ok: true; id: string; name: string }
  | { ok: false; code: "token_exchange_failed" | "user_info_failed" | "user_info_parse_failed" };

/** One deadline for the exchange and the read together; the revoke has its own. */
const TOTAL_MS = 15_000;
const REVOKE_MS = 5_000;
/** `/users/@me` is a few hundred bytes. */
const ME_MAX_BYTES = 16 * 1024;

const form = (o: Record<string, string>) => new URLSearchParams(o);

/** Exchange the callback's code, read the account, revoke the token. Never throws. */
export async function discordIdentity(app: DiscordApp, code: string, codeVerifier: string, redirectUri: string, f: Fetch = fetch): Promise<DiscordIdentity> {
  let token: string | null = null;
  const signal = AbortSignal.timeout(TOTAL_MS);
  try {
    let res: Response;
    try {
      res = await f(DISCORD_ENDPOINTS.token, {
        method: "POST", redirect: "manual", signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: form({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: codeVerifier, client_id: app.clientId, client_secret: app.clientSecret }),
      });
    } catch { return { ok: false, code: "token_exchange_failed" }; }
    const t = res.ok ? (await readJsonCapped(res, OAUTH_REPLY_MAX_BYTES).catch(() => null)) as { access_token?: unknown } | null : null;
    if (!res.ok) await res.body?.cancel().catch(() => {});
    if (typeof t?.access_token !== "string" || !t.access_token) return { ok: false, code: "token_exchange_failed" };
    token = t.access_token;

    let me: Response;
    try {
      me = await f(DISCORD_ENDPOINTS.me, {
        method: "GET", redirect: "manual", signal,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
    } catch { return { ok: false, code: "user_info_failed" }; }
    if (!me.ok) { await me.body?.cancel().catch(() => {}); return { ok: false, code: "user_info_failed" }; }
    const u = (await readJsonCapped(me, ME_MAX_BYTES).catch(() => null)) as { id?: unknown; username?: unknown; global_name?: unknown } | null;
    if (typeof u?.id !== "string" || !DISCORD_ID.test(u.id)) return { ok: false, code: "user_info_parse_failed" };
    const name = [u.global_name, u.username].find((v): v is string => typeof v === "string" && v.trim() !== "") ?? "";
    return { ok: true, id: u.id, name: name.trim().slice(0, 100) };
  } finally {
    if (token) await revokeDiscordToken(app, token, f);
  }
}

/** Take the token back at Discord (best effort: a token Discord keeps expires on its own in a week,
 *  and it can do nothing but read the account's names). */
async function revokeDiscordToken(app: DiscordApp, token: string, f: Fetch): Promise<void> {
  try {
    const r = await f(DISCORD_ENDPOINTS.revoke, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(REVOKE_MS),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ token, token_type_hint: "access_token", client_id: app.clientId, client_secret: app.clientSecret }),
    });
    await r.body?.cancel().catch(() => {});
  } catch { /* best effort */ }
}
