// "Link Patreon": the OAuth round trip (task 71). SERVER ONLY; dependency-injected so `node --test`
// can drive it.
//
//   start  — POST /api/billing/patreon/link (signed in): a random state, bound to THIS site session
//            by a sealed `__Host-` cookie (signedStateCookie.ts, its own purpose) that also names the
//            account; and Patreon's authorize URL with scope `identity` only. Patreon documents no PKCE, so the state + session binding is the
//            CSRF guard.
//   finish — GET /api/billing/patreon/callback: the cookie is read and cleared FIRST; its state must
//            equal Patreon's, its account the signed-in one. Then the code → the patron's token →
//            who they are and their membership(s) of this campaign → link (subscriptions/patreon.ts).
//            The patron's token lives only in this function's frame: never stored, never logged.
// What the person is told is one of a few fixed results (redirectFor), never Patreon's text.
import { randomToken } from "./pkce.ts";
import { hostCookie, openState, sealState } from "./signedStateCookie.ts";

const LINK_COOKIE_MAX_AGE = 600;
/** The sealed state cookie: `__Host-patreon_link_state`, path /, Secure, httpOnly, lax. */
export const LINK_COOKIE = hostCookie("patreon_link_state", LINK_COOKIE_MAX_AGE);
/** @test-only exported so patreonLink.test.ts checks the redirect URI; startLink and finishLink (this file) use it. */
export const CALLBACK_PATH = "/api/billing/patreon/callback";

export type FinishResult =
  | "linked" | "cancelled" | "session_expired" | "state_mismatch" | "session_mismatch" | "not_set_up"
  | "patreon_unavailable" | "already_linked_to_another_account" | "another_patreon_is_linked" | "account_being_deleted" | "busy_try_again";

type LinkFn = (a: { matrixId: string; userId: string; memberIds: string[] }) => Promise<{ ok: true; checked: boolean } | { ok: false; reason: "taken" | "other_account" | "deleting" | "busy" }>;
type Api = { exchangeCode: (code: string, redirectUri: string) => Promise<string>; identity: (token: string) => Promise<{ userId: string; memberIds: string[] }> };

const PURPOSE = "patreon-link";

/** `secrets`: the live session secrets, newest first (signedStateCookie.ts stateSecrets()); sealing
 *  throws without one, and the caller refuses to start. */
export function startLink(a: { matrixId: string; clientId: string; origin: string; secrets: string[]; now?: number; authorizeUrl: (clientId: string, redirectUri: string, state: string) => string }): { cookie: string; url: string } {
  const state = randomToken(24);
  return {
    cookie: sealState(PURPOSE, { state, matrixId: a.matrixId }, a.secrets, a.now),
    url: a.authorizeUrl(a.clientId, `${a.origin}${CALLBACK_PATH}`, state),
  };
}

export async function finishLink(a: {
  cookie: string | null;
  query: { code: string | null; state: string | null; error: string | null };
  sessionUser: string | null;
  origin: string;
  configured: boolean;
  /** Every live session secret (signedStateCookie.ts stateSecrets()). */
  secrets: string[];
  api: () => Promise<Api>;
  link: LinkFn;
  log?: Pick<Console, "warn">;
}): Promise<FinishResult> {
  const log = a.log ?? console;
  if (!a.cookie) return "session_expired";
  if (!a.secrets.length) return "not_set_up";
  // Forged, expired, another flow's or out of shape: the one shared reader says none of these apart.
  const st = openState(PURPOSE, a.cookie, a.secrets, LINK_COOKIE_MAX_AGE * 1000) as { state?: unknown; matrixId?: unknown } | null;
  if (!st || typeof st !== "object") return "state_mismatch";
  if (typeof st.state !== "string" || st.state.length < 16 || st.state !== a.query.state) return "state_mismatch";
  if (!a.sessionUser || st.matrixId !== a.sessionUser) return "session_mismatch";
  if (a.query.error) return "cancelled";
  if (!a.query.code || a.query.code.length > 512) return "state_mismatch";
  if (!a.configured) return "not_set_up";
  let who: { userId: string; memberIds: string[] };
  try {
    const api = await a.api();
    const token = await api.exchangeCode(a.query.code, `${a.origin}${CALLBACK_PATH}`);
    who = await api.identity(token);
  } catch (e) {
    log.warn(`[patreon] link: Patreon did not complete the sign-in (${e instanceof Error ? e.name : "error"})`);
    return "patreon_unavailable";
  }
  const out = await a.link({ matrixId: a.sessionUser, userId: who.userId, memberIds: who.memberIds.slice(0, 5) });
  if (out.ok) return "linked";
  if (out.reason === "deleting") return "account_being_deleted";
  if (out.reason === "busy") return "busy_try_again"; // a lock wait ran out (lockWait.ts): nothing was linked
  return out.reason === "taken" ? "already_linked_to_another_account" : "another_patreon_is_linked";
}

/** Where the callback sends the browser: the Linked accounts page opens on either, and shows the
 *  result as its banner (AccountLinkPanel's BannerReader). */
export function redirectFor(origin: string, r: FinishResult): string {
  return r === "linked" ? `${origin}/?linked=patreon` : `${origin}/?error=${r}&platform=patreon`;
}
