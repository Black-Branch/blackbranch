// Settings › Devices & Security › Ways to sign in: the sign-in services (MAS's upstream providers)
// that are a way INTO this account, adding one, removing one. Not Linked accounts: that links a
// platform for CHAT, and is no way in (tickets #261, #267 — people could not tell the two apart).
//
// THE ACCOUNT is always the signed-in session's own, on this server — its localpart, looked up at
// the sign-in service by name. No account, user id or link id from a browser is believed: a link id
// a person asks to remove is looked for among the account's own links as MAS lists them at that
// moment, and nothing else is ever deleted.
//
// ADD is MAS's own linking, in two legs (measured on a private MAS 1.26.0, task 90):
//   leg 1 — an ordinary authorization of this site's client (scope `openid` only: no device, no
//           Matrix access), with the person's name filled in and ADD_SIGN_IN_MARKER, which the
//           bundle's sign-in page template reads to offer a password only (never "Continue with" a
//           provider that is not linked yet — the way into a second account). MAS shows its consent
//           page if its own browser session is alive, its sign-in page if not. Back here, the
//           account MAS names must be THIS session's account, or nothing changes.
//   leg 2 — only then: the browser goes to MAS's upstream authorize for the provider, continuing a
//           grant this server opened (so MAS sends the person back here after). MAS's browser
//           session exists (leg 1 made or used it), so after the provider MAS shows "Link to your
//           existing account"; Link joins it to that session's account. Back here the account is
//           checked again and the links re-read: the provider is listed, or it was not added.
// The tokens either leg brings back are revoked at once: they only told us who signed in.
//
// REMOVE: the link must be the account's own, and never the last way in. MAS 1.26's admin API does
// not say whether an account has a password (only its GraphQL does, with a scope this site does
// not hold), so a link is removed only while another way in stays: another provider of the ones
// MAS offers. The page says the password is managed on the account page.

import { masUserByName, masUpstreamLinks, masUpstreamProviders, masDeleteUpstreamLink, type MasAdmin, type MasUpstreamLink, type MasUpstreamProvider } from "./matrixMasAdmin.ts";

/** The query parameter leg 1 and leg 2 carry, read by the bundle's MAS sign-in page template
 *  (install/matrix/mas-templates/pages/login.html `bb_adding`).
 *  @test-only exported so signinWays.test.ts and install/mas-templates.test.mjs pin it against the
 *  template; addAuthorizeUrl (this file) is its reader. */
export const ADD_SIGN_IN_MARKER = { bb_purpose: "add_sign_in" } as const;
/** The sealed state cookie of an add (signedStateCookie.ts), and how long one may take. */
export const ADD_COOKIE = "bb_addsignin";
export const ADD_PURPOSE = "add a way to sign in";
export const ADD_MAX_AGE_S = 600;

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export type WayLink = { linkId: string; accountName: string | null };
export type Way = { providerId: string; name: string; links: WayLink[] };

export type WaysCtx = { admin: MasAdmin; serverName: string };

/** The account's local name when it lives on this server, else null. Pure.
 *  @test-only exported so signinWays.test.ts checks a look-alike server; this file is its caller. */
export function ownLocalpart(matrixId: string, serverName: string): string | null {
  const m = /^@([^:]+):(.+)$/.exec(matrixId);
  return m && m[2] === serverName ? m[1]! : null;
}

type Account = { token: string; userId: string; links: MasUpstreamLink[]; providers: MasUpstreamProvider[] };

/** One read of the signed-in account at the sign-in service: its own links and the offered providers. */
async function readAccount(ctx: WaysCtx, matrixId: string): Promise<{ ok: true; account: Account } | { ok: false; code: string }> {
  const lp = ownLocalpart(matrixId, ctx.serverName);
  if (!lp) return { ok: false, code: "not_this_server" };
  const t = await ctx.admin.token(AbortSignal.timeout(8_000));
  if (!t.ok) return t;
  const u = await masUserByName(ctx.admin, t.token, lp);
  if (!u.ok) return u;
  if (!u.user || u.user.deactivated) return { ok: false, code: "no_account" };
  const [links, providers] = await Promise.all([masUpstreamLinks(ctx.admin, t.token, u.user.id), masUpstreamProviders(ctx.admin, t.token)]);
  if (!links.ok) return links;
  if (!providers.ok) return providers;
  // Only the account's own: MAS was asked for this user's links, and a row naming anyone else is dropped.
  return { ok: true, account: { token: t.token, userId: u.user.id, links: links.links.filter((l) => l.userId === u.user!.id), providers: providers.providers } };
}

/** The list the page shows: every provider MAS offers, with this account's links to it. Pure.
 *  @test-only exported so signinWays.test.ts checks the shape; readWays (this file) is its caller. */
export function waysOf(a: Pick<Account, "links" | "providers">): Way[] {
  return a.providers.map((p) => ({
    providerId: p.id, name: p.name,
    links: a.links.filter((l) => l.providerId === p.id).map((l) => ({ linkId: l.id, accountName: l.accountName ? l.accountName.slice(0, 80) : null })),
  }));
}

export async function readWays(ctx: WaysCtx, matrixId: string): Promise<{ ok: true; ways: Way[] } | { ok: false; code: string }> {
  const r = await readAccount(ctx, matrixId);
  return r.ok ? { ok: true, ways: waysOf(r.account) } : r;
}

export type RemovalVerdict = { ok: true; link: MasUpstreamLink } | { ok: false; status: 404 | 409; reason: "not_yours" | "last" };

/** May this account's link `linkId` go? Only one of ITS links (else 404, as if it did not exist),
 *  and never the last way in: a link to a provider MAS offers goes only while another such link
 *  stays (the password cannot be seen — see the header). A link to a provider MAS no longer offers
 *  is no way in, so removing it is always allowed. Pure.
 *  @test-only exported so signinWays.test.ts runs every guard; removeWay (this file) is its caller. */
export function removalVerdict(a: Pick<Account, "links" | "providers">, linkId: unknown): RemovalVerdict {
  const link = typeof linkId === "string" && ULID.test(linkId) ? a.links.find((l) => l.id === linkId) : undefined;
  if (!link) return { ok: false, status: 404, reason: "not_yours" };
  const offered = new Set(a.providers.map((p) => p.id));
  if (!offered.has(link.providerId)) return { ok: true, link };
  const waysIn = a.links.filter((l) => offered.has(l.providerId));
  return waysIn.length > 1 ? { ok: true, link } : { ok: false, status: 409, reason: "last" };
}

export type RemoveDeps = WaysCtx & {
  /** Runs `fn` holding this account's ways-to-sign-in lock: two removals at once cannot both pass
   *  the last-way check and leave none. */
  withLock: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  log: (line: string) => void;
};

export type RemoveResult = { ok: true } | { ok: false; status: number; error: string };

/** The fixed sentences a person may see (never MAS's own text).
 *  @test-only exported so signinWays.test.ts asserts the exact refusal; removeWay/startAdd use them. */
export const REMOVE_WORDS = {
  not_yours: "That sign-in link isn't on your account.",
  last: "This is the only sign-in service linked to your account. The site can't see whether your account has a password, so it keeps this one — you could lock yourself out. Add another way to sign in first.",
  unavailable: "The sign-in service could not be reached. Nothing was changed — try again in a few minutes.",
} as const;

/** Remove one of the signed-in account's own sign-in links, under the account's lock, read fresh. */
export async function removeWay(deps: RemoveDeps, matrixId: string, linkId: unknown): Promise<RemoveResult> {
  return deps.withLock(`signin-ways:${matrixId}`, async () => {
    const r = await readAccount(deps, matrixId);
    if (!r.ok) return { ok: false, status: r.code === "not_this_server" || r.code === "no_account" ? 404 : 503, error: r.code === "not_this_server" || r.code === "no_account" ? REMOVE_WORDS.not_yours : REMOVE_WORDS.unavailable };
    const v = removalVerdict(r.account, linkId);
    if (!v.ok) return { ok: false, status: v.status, error: REMOVE_WORDS[v.reason] };
    const d = await masDeleteUpstreamLink(deps.admin, r.account.token, v.link.id);
    if (!d.ok) return { ok: false, status: 503, error: REMOVE_WORDS.unavailable };
    // The audit line: who, and which provider. Never the provider's id for the person (the subject).
    deps.log(`[sign-in-ways] removed account=${matrixId} provider=${v.link.providerId}`);
    return { ok: true };
  });
}

// ── Add ─────────────────────────────────────────────────────────────────────────────────────────

/** An add in flight, sealed in its cookie. Bound to the site session that started it. */
export type AddState = { v: 1; leg: 1 | 2; state: string; verifier: string; matrixId: string; sessionId: string; providerId: string };

export function isAddState(x: unknown): x is AddState {
  const s = x as AddState | null;
  return !!s && s.v === 1 && (s.leg === 1 || s.leg === 2) && typeof s.state === "string" && s.state.length >= 16
    && typeof s.verifier === "string" && s.verifier.length >= 43 && typeof s.matrixId === "string"
    && typeof s.sessionId === "string" && s.sessionId.length > 0 && typeof s.providerId === "string" && ULID.test(s.providerId);
}

/** Both legs' authorization request: this site's client, scope `openid` only, PKCE, the person's
 *  name filled in, and the marker. Pure.
 *  @test-only exported so signinWays.test.ts reads the parameters; startAdd/addCallback build with it. */
export function addAuthorizeUrl(authorizationEndpoint: string, p: { clientId: string; redirectUri: string; state: string; challenge: string; matrixId: string }): string {
  const url = new URL(authorizationEndpoint);
  url.searchParams.set("client_id", p.clientId);
  url.searchParams.set("redirect_uri", p.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid");
  url.searchParams.set("state", p.state);
  url.searchParams.set("code_challenge", p.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("login_hint", `mxid:${p.matrixId}`);
  for (const [k, v] of Object.entries(ADD_SIGN_IN_MARKER)) url.searchParams.set(k, v);
  return url.toString();
}

/** The grant MAS opened for a cookie-less authorization: its answer is a redirect to its own sign-in
 *  page, `<issuer>login?kind=continue_authorization_grant&id=<grant>`. Anything else → null. Pure.
 *  @test-only exported so signinWays.test.ts feeds it forged redirects; addCallback is its caller. */
export function grantFromLoginRedirect(location: string | null, authorizationEndpoint: string, issuer: string): string | null {
  if (!location) return null;
  let u: URL, iss: URL;
  try { u = new URL(location, authorizationEndpoint); iss = new URL(issuer); } catch { return null; }
  const base = iss.pathname.endsWith("/") ? iss.pathname : `${iss.pathname}/`;
  if (u.origin !== iss.origin || u.pathname !== `${base}login` || u.searchParams.get("kind") !== "continue_authorization_grant") return null;
  const id = u.searchParams.get("id") ?? "";
  return ULID.test(id) ? id : null;
}

/** Leg 2: MAS's upstream authorize for the provider, continuing grant `grantId`. Pure.
 *  @test-only exported so signinWays.test.ts checks an issuer with a path; addCallback is its caller. */
export function upstreamAuthorizeUrl(issuer: string, providerId: string, grantId: string): string {
  const base = issuer.endsWith("/") ? issuer : `${issuer}/`;
  const u = new URL(`${base}upstream/authorize/${providerId}`);
  u.searchParams.set("kind", "continue_authorization_grant");
  u.searchParams.set("id", grantId);
  return u.toString();
}

export type AddOutcome = "added" | "already" | "other_account" | "other_account_linked" | "cancelled" | "expired" | "not_added" | "unavailable";

/** Where an add ends: the home page with the outcome, which opens Devices & Security
 *  (UserMenu) where the list is read again. The outcome is only words; the list is the truth. */
export function addReturnPath(outcome: AddOutcome, providerId: string | null): string {
  const q = new URLSearchParams({ signin_way: outcome });
  if (providerId && ULID.test(providerId)) q.set("provider", providerId);
  return `/?${q}`;
}

export type StartDeps = WaysCtx & {
  authorizationEndpoint: string; clientId: string; redirectUri: string;
  fresh: () => { state: string; verifier: string; challenge: string };
};

/** Start an add for the signed-in account: the provider must be one MAS offers and not already this
 *  account's. Returns leg 1's URL and the state to seal. */
export async function startAdd(deps: StartDeps, who: { matrixId: string; sessionId: string }, providerId: unknown):
  Promise<{ ok: true; url: string; state: AddState } | { ok: false; status: number; error: string }> {
  if (typeof providerId !== "string" || !ULID.test(providerId)) return { ok: false, status: 400, error: "Pick a sign-in service from the list." };
  const r = await readAccount(deps, who.matrixId);
  if (!r.ok) return r.code === "not_this_server"
    ? { ok: false, status: 409, error: "Your account belongs to another server — add ways to sign in there." }
    : { ok: false, status: 503, error: REMOVE_WORDS.unavailable };
  if (!r.account.providers.some((p) => p.id === providerId)) return { ok: false, status: 404, error: "This site doesn't offer that sign-in service." };
  if (r.account.links.some((l) => l.providerId === providerId)) return { ok: false, status: 409, error: "That is already a way to sign in to your account." };
  const f = deps.fresh();
  const state: AddState = { v: 1, leg: 1, state: f.state, verifier: f.verifier, matrixId: who.matrixId, sessionId: who.sessionId, providerId };
  return { ok: true, state, url: addAuthorizeUrl(deps.authorizationEndpoint, { clientId: deps.clientId, redirectUri: deps.redirectUri, state: f.state, challenge: f.challenge, matrixId: who.matrixId }) };
}

export type CallbackDeps = WaysCtx & StartDeps & {
  issuer: string;
  /** The code for an access token (this site's client, PKCE). null = refused or unreachable. */
  exchange: (code: string, verifier: string) => Promise<{ accessToken: string; refreshToken: string | null } | null>;
  /** The local name of the account the token is for (MAS's userinfo), null = could not be asked. */
  usernameOf: (accessToken: string) => Promise<string | null>;
  revoke: (tokens: { accessToken: string; refreshToken: string | null }) => Promise<void>;
  /** A cookie-less GET of a URL, its status and Location (no redirect followed). */
  peek: (url: string) => Promise<{ status: number; location: string | null } | null>;
  log: (line: string) => void;
};

export type CallbackResult = { redirect: string; next: AddState | null };

/** One leg's return. `current` is the site session now; the add is that session's or nothing. */
export async function addCallback(deps: CallbackDeps, st: AddState, query: { code: string | null; error: string | null }, current: { matrixId: string; sessionId: string | null } | null): Promise<CallbackResult> {
  const end = (o: AddOutcome): CallbackResult => ({ redirect: addReturnPath(o, st.providerId), next: null });
  if (!current || current.matrixId !== st.matrixId || current.sessionId !== st.sessionId) return end("expired");
  if (query.error || !query.code) return end("cancelled");
  const tokens = await deps.exchange(query.code, st.verifier);
  if (!tokens) return end("unavailable");
  const username = await deps.usernameOf(tokens.accessToken);
  await deps.revoke(tokens).catch(() => {});
  if (!username) return end("unavailable");
  const mine = ownLocalpart(st.matrixId, deps.serverName);
  if (!mine || username !== mine) {
    deps.log(`[sign-in-ways] add refused: the sign-in page was signed in to another account (leg ${st.leg}) account=${st.matrixId}`);
    return end(st.leg === 1 ? "other_account" : "other_account_linked");
  }
  if (st.leg === 1) {
    const r = await readAccount(deps, st.matrixId);
    if (!r.ok) return end("unavailable");
    if (r.account.links.some((l) => l.providerId === st.providerId)) return end("already");
    if (!r.account.providers.some((p) => p.id === st.providerId)) return end("not_added");
    // Leg 2's grant, opened without any browser's cookies: MAS answers with its sign-in page for it.
    const f = deps.fresh();
    const authorize = addAuthorizeUrl(deps.authorizationEndpoint, { clientId: deps.clientId, redirectUri: deps.redirectUri, state: f.state, challenge: f.challenge, matrixId: st.matrixId });
    const peek = await deps.peek(authorize);
    const grant = peek && peek.status >= 300 && peek.status < 400 ? grantFromLoginRedirect(peek.location, deps.authorizationEndpoint, deps.issuer) : null;
    if (!grant) { deps.log("[sign-in-ways] add: the sign-in service did not open a grant for leg 2"); return end("unavailable"); }
    return { redirect: upstreamAuthorizeUrl(deps.issuer, st.providerId, grant), next: { ...st, leg: 2, state: f.state, verifier: f.verifier } };
  }
  const r = await readAccount(deps, st.matrixId);
  if (!r.ok) return end("unavailable");
  const linked = r.account.links.some((l) => l.providerId === st.providerId);
  if (linked) deps.log(`[sign-in-ways] added account=${st.matrixId} provider=${st.providerId}`);
  return end(linked ? "added" : "not_added");
}
