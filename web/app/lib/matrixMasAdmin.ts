// The homeserver account server's (MAS) admin API, as this site's own confidential client with the
// `urn:mas:admin` scope (client_credentials). SERVER ONLY. Its callers, each for ONE account the
// site already knows (never an id from a browser): "Delete my account" (matrixAccountErase.ts:
// deactivate, then remove the account's sign-in links), the setup pages' first step (creates the
// first admin), a refused refresh's device check (masDeviceStatus), the sign-in pre-link
// (signinPrelink.ts: read the account's links), and Settings › Ways to sign in (signinWays.ts: read
// the providers and the signed-in person's own links, remove one of their own links).
//
// The operator has to allow the scope: the client listed in MAS's `policy.data.admin_clients` and
// the `adminapi` resource on a listener (the bundle renders both — the resource on an internal
// listener only, reached through MAS_ADMIN_URL). The token itself still comes from the issuer's
// public token endpoint. Codes only leave this module,
// never the server's own text — except a password refusal's reason, which the person needs.

import { oauthTokenRequest } from "./matrixOAuthClient.ts";
import { matrixOAuthIssuer } from "./matrixConfig.ts";

const ADMIN_SCOPE = "urn:mas:admin";

export type MasAdminToken = { ok: true; token: string } | { ok: false; code: string };
export type MasAdmin = {
  /** `<issuer>/api/admin/v1`, no trailing slash. */
  base: string;
  token: (signal?: AbortSignal) => Promise<MasAdminToken>;
  fetch: typeof fetch;
};

export async function masAdminToken(signal?: AbortSignal): Promise<MasAdminToken> {
  let res: Response;
  try {
    res = await oauthTokenRequest(new URLSearchParams({ grant_type: "client_credentials", scope: ADMIN_SCOPE }), signal);
  } catch { return { ok: false, code: "unreachable" }; }
  if (!res.ok) return { ok: false, code: res.status === 400 || res.status === 401 || res.status === 403 ? "not_allowed" : `http_${res.status}` };
  const j = (await res.json().catch(() => null)) as { access_token?: unknown } | null;
  return typeof j?.access_token === "string" ? { ok: true, token: j.access_token } : { ok: false, code: "bad_response" };
}

/** This install's admin API, as production reaches it. MAS_ADMIN_URL names it when the admin API
 *  is NOT under the issuer: the bundle serves it only on MAS's internal listener, which the router
 *  never routes, so that the site client's secret alone cannot reach it from the internet (anyone
 *  holding a token from it could set any account's password). Unset = the issuer's own path — a
 *  homeserver the bundle did not render, served the old way. */
export function masAdmin(env: Record<string, string | undefined> = process.env): MasAdmin {
  const explicit = (env.MAS_ADMIN_URL ?? "").trim();
  const base = explicit || `${matrixOAuthIssuer().replace(/\/+$/, "")}/api/admin/v1`;
  return { base: base.replace(/\/+$/, ""), token: masAdminToken, fetch };
}

type MasUser = { id: string; deactivated: boolean };

/** The account with this username, null when the name is free, or a code. */
export async function masUserByName(admin: MasAdmin, token: string, username: string): Promise<{ ok: true; user: MasUser | null } | { ok: false; code: string }> {
  try {
    const r = await admin.fetch(`${admin.base}/users/by-username/${encodeURIComponent(username)}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000),
    });
    if (r.status === 404) return { ok: true, user: null };
    if (!r.ok) return { ok: false, code: `lookup_http_${r.status}` };
    const j = (await r.json().catch(() => null)) as { data?: { id?: unknown; attributes?: { deactivated_at?: unknown } } } | null;
    const id = j?.data?.id;
    return typeof id === "string" ? { ok: true, user: { id, deactivated: !!j?.data?.attributes?.deactivated_at } } : { ok: false, code: "bad_response" };
  } catch { return { ok: false, code: "unreachable" }; }
}

const DEVICE_SCOPE = "urn:matrix:org.matrix.msc2967.client:device:";

/**
 * Is this account's device still signed in at the account server? Asked after a refused refresh,
 * the one question that decides whether the browser may wipe its crypto store:
 *   gone    — the account is gone or deactivated, or no ACTIVE session holds the device scope;
 *   alive   — an active session still holds it (the refusal was something else — our own client
 *             misconfiguration, a lost rotation race);
 *   unknown — the admin API could not be asked (no `urn:mas:admin` grant, unreachable, garbage).
 */
export async function masDeviceStatus(admin: MasAdmin, username: string, deviceId: string): Promise<"gone" | "alive" | "unknown"> {
  const t = await admin.token(AbortSignal.timeout(8_000));
  if (!t.ok) return "unknown";
  const found = await masUserByName(admin, t.token, username);
  if (!found.ok) return "unknown";
  if (!found.user || found.user.deactivated) return "gone";
  try {
    const q = new URLSearchParams({
      "filter[user]": found.user.id, "filter[status]": "active", "filter[scope]": `${DEVICE_SCOPE}${deviceId}`, "page[first]": "1",
    });
    const r = await admin.fetch(`${admin.base}/oauth2-sessions?${q}`, {
      headers: { Authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return "unknown";
    const j = (await r.json().catch(() => null)) as { data?: unknown } | null;
    if (!Array.isArray(j?.data)) return "unknown";
    return j.data.length > 0 ? "alive" : "gone";
  } catch { return "unknown"; }
}

/** MAS's own words for a refusal (its JSON:API `errors`), one line, bounded. */
async function reasonOf(r: Response): Promise<string> {
  const j = (await r.json().catch(() => null)) as { errors?: { title?: unknown }[] } | null;
  const t = j?.errors?.map((e) => (typeof e.title === "string" ? e.title : "")).filter(Boolean).join("; ") ?? "";
  return t.replace(/[\r\n]+/g, " ").slice(0, 300);
}

export type CreateAccountResult =
  | { ok: true; id: string }
  | { ok: false; code: "taken" | "name_refused" | "weak_password" | string; reason?: string; id?: string };

/**
 * Create a password account, or — when `resumeId` names an account this caller made earlier and
 * whose password was refused — set the password on that one. Any other existing name is "taken":
 * this never takes over an account someone else registered.
 * A refused password leaves the account made and returns its `id`, so the caller can record it
 * and resume with a better password.
 */
export async function createPasswordAccount(admin: MasAdmin, username: string, password: string, resumeId: string | null): Promise<CreateAccountResult> {
  const t = await admin.token(AbortSignal.timeout(8_000));
  if (!t.ok) return t;
  const headers = { Authorization: `Bearer ${t.token}`, "Content-Type": "application/json" };
  const found = await masUserByName(admin, t.token, username);
  if (!found.ok) return found;
  let id: string;
  if (found.user) {
    if (found.user.id !== resumeId || found.user.deactivated) return { ok: false, code: "taken" };
    id = found.user.id;
  } else {
    try {
      const c = await admin.fetch(`${admin.base}/users`, {
        method: "POST", headers, body: JSON.stringify({ username }), signal: AbortSignal.timeout(15_000),
      });
      if (c.status === 400 || c.status === 409 || c.status === 422) return { ok: false, code: "name_refused", reason: await reasonOf(c) };
      if (!c.ok) return { ok: false, code: `create_http_${c.status}` };
      const j = (await c.json().catch(() => null)) as { data?: { id?: unknown } } | null;
      if (typeof j?.data?.id !== "string") return { ok: false, code: "bad_response" };
      id = j.data.id;
    } catch { return { ok: false, code: "unreachable" }; }
  }
  try {
    const p = await admin.fetch(`${admin.base}/users/${encodeURIComponent(id)}/set-password`, {
      method: "POST", headers, body: JSON.stringify({ password, skip_password_check: false }), signal: AbortSignal.timeout(15_000),
    });
    if (p.status === 400 || p.status === 422) return { ok: false, code: "weak_password", reason: await reasonOf(p), id };
    if (!p.ok) return { ok: false, code: `password_http_${p.status}`, id };
  } catch { return { ok: false, code: "unreachable", id }; }
  return { ok: true, id };
}

/** One link between an account here and an account at an upstream sign-in provider, as MAS keeps
 *  it: MAS made it only after that provider's own sign-in, and `subject` is the provider's id for
 *  the person (its `sub`). Shape verified against MAS 1.26's admin API. */
export type MasUpstreamLink = { id: string; providerId: string; subject: string; userId: string; accountName: string | null };

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Every upstream link of the account with this MAS user id (at most 50), or a code. */
export async function masUpstreamLinks(admin: MasAdmin, token: string, userId: string): Promise<{ ok: true; links: MasUpstreamLink[] } | { ok: false; code: string }> {
  try {
    const q = new URLSearchParams({ "filter[user]": userId, "page[first]": "50" });
    const r = await admin.fetch(`${admin.base}/upstream-oauth-links?${q}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return { ok: false, code: `links_http_${r.status}` };
    const j = (await r.json().catch(() => null)) as { data?: unknown } | null;
    if (!Array.isArray(j?.data)) return { ok: false, code: "bad_response" };
    const links: MasUpstreamLink[] = [];
    for (const d of j.data as { type?: unknown; id?: unknown; attributes?: Record<string, unknown> }[]) {
      const a = d?.attributes;
      if (d?.type !== "upstream-oauth-link" || !a || typeof d.id !== "string" || !ULID.test(d.id)) continue;
      const { provider_id: providerId, subject, user_id: owner, human_account_name: name } = a;
      if (typeof providerId !== "string" || !ULID.test(providerId) || typeof subject !== "string" || typeof owner !== "string") continue;
      links.push({ id: d.id, providerId, subject, userId: owner, accountName: typeof name === "string" ? name : null });
    }
    return { ok: true, links };
  } catch { return { ok: false, code: "unreachable" }; }
}

/** The issuer MAS has for this upstream provider id, or a code. */
export async function masUpstreamIssuer(admin: MasAdmin, token: string, providerId: string): Promise<{ ok: true; issuer: string | null } | { ok: false; code: string }> {
  if (!ULID.test(providerId)) return { ok: false, code: "bad_id" };
  try {
    const r = await admin.fetch(`${admin.base}/upstream-oauth-providers/${providerId}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return { ok: false, code: `provider_http_${r.status}` };
    const j = (await r.json().catch(() => null)) as { data?: { id?: unknown; attributes?: { issuer?: unknown } } } | null;
    if (j?.data?.id !== providerId) return { ok: false, code: "bad_response" };
    const issuer = j.data.attributes?.issuer;
    return { ok: true, issuer: typeof issuer === "string" ? issuer : null };
  } catch { return { ok: false, code: "unreachable" }; }
}

/** A sign-in provider MAS offers on its sign-in page (enabled), as its admin API lists it. */
export type MasUpstreamProvider = { id: string; name: string; brand: string | null };

/** Every ENABLED upstream provider (at most 50), or a code. The name is the owner's `human_name`
 *  (a provider without one is named by its issuer's host). */
export async function masUpstreamProviders(admin: MasAdmin, token: string): Promise<{ ok: true; providers: MasUpstreamProvider[] } | { ok: false; code: string }> {
  try {
    const q = new URLSearchParams({ "filter[enabled]": "true", "page[first]": "50" });
    const r = await admin.fetch(`${admin.base}/upstream-oauth-providers?${q}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return { ok: false, code: `providers_http_${r.status}` };
    const j = (await r.json().catch(() => null)) as { data?: unknown } | null;
    if (!Array.isArray(j?.data)) return { ok: false, code: "bad_response" };
    const providers: MasUpstreamProvider[] = [];
    for (const d of j.data as { type?: unknown; id?: unknown; attributes?: Record<string, unknown> }[]) {
      const a = d?.attributes;
      if (d?.type !== "upstream-oauth-provider" || !a || typeof d.id !== "string" || !ULID.test(d.id) || a.disabled_at) continue;
      let host = "";
      try { host = typeof a.issuer === "string" ? new URL(a.issuer).host : ""; } catch { /* no usable issuer: the id names it */ }
      const name = typeof a.human_name === "string" && a.human_name.trim() ? a.human_name.trim() : host || d.id;
      providers.push({ id: d.id, name: name.slice(0, 60), brand: typeof a.brand_name === "string" ? a.brand_name : null });
    }
    return { ok: true, providers };
  } catch { return { ok: false, code: "unreachable" }; }
}

/** Remove ONE upstream link by its id. MAS answers 204; a link already gone (404) counts as removed.
 *  The caller has proved the link is the account's own (signinWays.ts removeWay). */
export async function masDeleteUpstreamLink(admin: MasAdmin, token: string, linkId: string): Promise<{ ok: true } | { ok: false; code: string }> {
  if (!ULID.test(linkId)) return { ok: false, code: "bad_id" };
  try {
    const r = await admin.fetch(`${admin.base}/upstream-oauth-links/${linkId}`, {
      method: "DELETE", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000),
    });
    return r.ok || r.status === 404 ? { ok: true } : { ok: false, code: `unlink_http_${r.status}` };
  } catch { return { ok: false, code: "unreachable" }; }
}
