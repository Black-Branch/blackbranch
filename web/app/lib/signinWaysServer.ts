// Ways to sign in (signinWays.ts) with the real pool, MAS admin API and this site's OAuth client.
// SERVER ONLY.
import pool from "@/lib/db";
import { masAdmin } from "@/app/lib/matrixMasAdmin";
import { matrixOAuthClientId, matrixOAuthIssuer, matrixServerName } from "@/app/lib/matrixConfig";
import { authMetadata } from "@/app/lib/matrixAuthMetadata";
import { readJsonCapped, OAUTH_REPLY_MAX_BYTES } from "@/app/lib/boundedBody";
import { authOrigin } from "@/app/lib/authOrigin";
import { pkcePair, randomToken } from "@/app/lib/pkce";
import { lockTimeoutSql } from "@/app/lib/lockWait";
import { FRESH_MS } from "@/app/lib/accountDeletion";
import type { CallbackDeps, RemoveDeps, StartDeps, WaysCtx } from "@/app/lib/signinWays";

/** Both legs return to the site's one registered sign-in callback, which hands an add's state to
 *  signinWays.ts addCallback (api/auth/mas-callback). */
const REDIRECT_URI = `${authOrigin()}/api/auth/mas-callback`;

export function waysCtx(): WaysCtx {
  return { admin: masAdmin(), serverName: matrixServerName() };
}

export function removeDeps(): RemoveDeps {
  return {
    ...waysCtx(),
    withLock: async (key, fn) => {
      const c = await pool.connect();
      let broken: Error | undefined;
      try {
        await c.query("BEGIN");
        await c.query(lockTimeoutSql());
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
        const out = await fn();
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch((re: unknown) => { broken = re instanceof Error ? re : new Error(String(re)); });
        throw e;
      } finally { c.release(broken); }
    },
    log: (l) => console.info(l),
  };
}

export async function startDeps(): Promise<StartDeps> {
  const md = await authMetadata();
  return {
    ...waysCtx(), authorizationEndpoint: md.authorizationEndpoint, clientId: matrixOAuthClientId(), redirectUri: REDIRECT_URI,
    fresh: () => { const p = pkcePair(); return { state: randomToken(16), verifier: p.codeVerifier, challenge: p.codeChallenge }; },
  };
}

let userinfoAt: { url: string; at: number } | null = null;
/** MAS's userinfo endpoint, from its OpenID discovery: the issuer named byte for byte, the endpoint
 *  on the issuer's own origin. 1 h cache. */
async function userinfoEndpoint(): Promise<string | null> {
  if (userinfoAt && Date.now() - userinfoAt.at < 3_600_000) return userinfoAt.url;
  const issuer = matrixOAuthIssuer();
  const base = issuer.endsWith("/") ? issuer : `${issuer}/`;
  try {
    const r = await fetch(`${base}.well-known/openid-configuration`, { signal: AbortSignal.timeout(8_000), redirect: "error" });
    if (!r.ok) return null;
    const j = (await readJsonCapped(r, OAUTH_REPLY_MAX_BYTES)) as { issuer?: unknown; userinfo_endpoint?: unknown } | null;
    if (typeof j?.issuer !== "string" || j.issuer.replace(/\/+$/, "") !== issuer.replace(/\/+$/, "")) return null;
    if (typeof j.userinfo_endpoint !== "string" || new URL(j.userinfo_endpoint).origin !== new URL(base).origin) return null;
    userinfoAt = { url: j.userinfo_endpoint, at: Date.now() };
    return j.userinfo_endpoint;
  } catch { return null; }
}

/** The token half comes from the sign-in callback, the one place that exchanges a code with this
 *  site's client (matrixAdminScopes.wiring.test.ts pins who may reach the OAuth client). */
export type TokenHalf = Pick<CallbackDeps, "exchange" | "revoke">;

export async function callbackDeps(tokens: TokenHalf): Promise<CallbackDeps> {
  return {
    ...(await startDeps()),
    issuer: matrixOAuthIssuer(),
    ...tokens,
    usernameOf: async (accessToken) => {
      const url = await userinfoEndpoint();
      if (!url) return null;
      try {
        const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8_000), redirect: "error" });
        if (!r.ok) return null;
        const j = (await readJsonCapped(r, OAUTH_REPLY_MAX_BYTES)) as { username?: unknown } | null;
        return typeof j?.username === "string" && j.username ? j.username : null;
      } catch { return null; }
    },
    peek: async (url) => {
      try {
        const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8_000) });
        await r.body?.cancel().catch(() => {});
        return { status: r.status, location: r.headers.get("location") };
      } catch { return null; }
    },
    log: (l) => console.info(l),
  };
}

/** Is this browser session's sign-in recent (the Delete-my-account rule, FRESH_MS)? */
export async function sessionIsFresh(matrixId: string, sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false;
  const { rows } = await pool.query<{ signed_in_at: Date }>(`SELECT signed_in_at FROM site.user_sessions WHERE session_id = $1 AND matrix_id = $2`, [sessionId, matrixId]);
  const at = rows[0]?.signed_in_at ? new Date(rows[0].signed_in_at).getTime() : 0;
  return at > 0 && Date.now() - at <= FRESH_MS;
}
