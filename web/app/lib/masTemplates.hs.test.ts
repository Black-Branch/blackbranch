// The bundle's MAS page templates (install/matrix/mas-templates) rendered by the REAL sign-in service:
// the throwaway pair's MAS, which `throwaway.sh services` gives the same folder the bundle's render
// copies (CI job `matrix`). Every sign-in page these templates touch must render — MAS treats an
// undefined template value as an error, and one bad lookup on the sign-in page is a 500 on EVERY
// sign-in. Case by case, no browser, made-up state only:
//   (a) MAS's sign-in page opened directly (no `next`)
//   (b) the site's ordinary sign-in (its own client, no marker)
//   (c) the site's "add a way to sign in" leg 1 (the marker): a password only, the add line
//   (f) another client's sign-in, registered the way Element registers (RFC 7591), with its own grant
//   (g) MAS's own register page
// The provider pages (the upstream register page, link mode) need an upstream provider, which the CI
// pair has none of: they were rendered on a private MAS 1.26.0 with a stand-in provider (task 90,
// round7/task-90-mas/render-cases.log). A MAS image bump that changes the context fails HERE.
//
// Without HS_TEST_BASE every test is skipped; CI job `matrix` sets HS_TEST_REQUIRED=1.
import test from "node:test";
import assert from "node:assert/strict";
import { hsEnv, endpoints, adminToken, registeredRedirect, viaLogin, type HsEnv } from "./testMasOAuth.ts";

const env = hsEnv();
const skip = env ? false : "no homeserver (HS_TEST_LOGIN_BASE / HS_TEST_CLIENT_ID unset)";
if (skip && process.env.HS_TEST_REQUIRED === "1") throw new Error(`HS_TEST_REQUIRED=1 but ${skip}`);

/** GET, following MAS's own redirects (on the login base), to the page it shows. No cookies: no session. */
async function pageAt(e: HsEnv, url: string): Promise<{ status: number; html: string }> {
  let at = viaLogin(e, url);
  for (let i = 0; i < 6; i++) {
    const r = await fetch(at, { redirect: "manual" });
    if (r.status >= 300 && r.status < 400) { at = viaLogin(e, new URL(r.headers.get("location")!, at).toString()); await r.body?.cancel(); continue; }
    return { status: r.status, html: await r.text() };
  }
  throw new Error("too many redirects");
}
const signInForm = (h: string) => /name="username"/.test(h) && /name="password"/.test(h) && /name="csrf"/.test(h);
const createAccount = (h: string) => /href="[^"]*(\/|&#x2f;)register/.test(h);
const ADD_LINE = /You are adding a way to sign in to your account/;

async function authorizeUrl(e: HsEnv, extra: Record<string, string>, client = e.clientId, redirect?: string): Promise<string> {
  const u = new URL((await endpoints(e)).authorization);
  const params = {
    client_id: client, redirect_uri: redirect ?? await registeredRedirect(e, await adminToken(e)), response_type: "code",
    scope: "openid", state: "hs-templates", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256", ...extra,
  };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

test("(a) MAS's sign-in page opened directly, with no `next`, renders", { skip }, async () => {
  const p = await pageAt(env!, `${env!.login}/login`);
  assert.equal(p.status, 200);
  assert.ok(signInForm(p.html));
  assert.doesNotMatch(p.html, ADD_LINE);
});

test("(b) the site's ordinary sign-in (device scope, no marker) renders the full sign-in page", { skip }, async () => {
  const p = await pageAt(env!, await authorizeUrl(env!, { scope: "openid urn:matrix:org.matrix.msc2967.client:api:* urn:matrix:org.matrix.msc2967.client:device:HSTPL1" }));
  assert.equal(p.status, 200);
  assert.ok(signInForm(p.html));
  assert.doesNotMatch(p.html, ADD_LINE);
  assert.ok(createAccount(p.html), "sign-up is open on the pair: the ordinary page keeps Create account");
});

test("(c) leg 1 of adding a way to sign in: a password only, the add line, the name filled in — the bundle's template is the one MAS runs", { skip }, async () => {
  const p = await pageAt(env!, await authorizeUrl(env!, { bb_purpose: "add_sign_in", login_hint: `mxid:@hstemplates:${process.env.HS_TEST_SERVER_NAME ?? "x"}` }));
  assert.equal(p.status, 200);
  assert.ok(signInForm(p.html));
  assert.match(p.html, ADD_LINE, "the add line is missing: MAS is not running the bundle's login.html");
  assert.equal(createAccount(p.html), false, "Create account must not be offered while adding a way in");
  assert.doesNotMatch(p.html, /(\/|&#x2f;)upstream(\/|&#x2f;)authorize/);
  // Another value of the parameter is just an ordinary sign-in.
  const q = await pageAt(env!, await authorizeUrl(env!, { bb_purpose: "anything-else" }));
  assert.equal(q.status, 200);
  assert.doesNotMatch(q.html, ADD_LINE);
});

test("(f) another client's sign-in (registered the way Element registers, its own grant) renders", { skip }, async () => {
  const reg = await fetch(viaLogin(env!, `${env!.login}/oauth2/registration`), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "hs templates", client_uri: "https://client.example.test/", redirect_uris: ["https://client.example.test/cb"],
      application_type: "web", token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  assert.equal(reg.status, 201);
  const client = ((await reg.json()) as { client_id?: string }).client_id!;
  const p = await pageAt(env!, await authorizeUrl(env!, { scope: "openid urn:matrix:org.matrix.msc2967.client:api:* urn:matrix:org.matrix.msc2967.client:device:HSTPL2" }, client, "https://client.example.test/cb"));
  assert.equal(p.status, 200);
  assert.ok(signInForm(p.html));
  assert.doesNotMatch(p.html, ADD_LINE);
});

test("(g) MAS's own register page renders", { skip }, async () => {
  const p = await pageAt(env!, `${env!.login}/register`);
  assert.equal(p.status, 200);
});
