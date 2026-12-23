// matrix-discover and matrix-initiate, RUN: the real routes, with the SSRF-guarded transport, the
// database and the cookie jar stubbed at their module seams; everything else is real (the
// discovery, the metadata validation, the sign-in policy read from its env setting).
//  - A Matrix server whose issuer is its bare domain while every sign-in page is on its matrix host
//    (the spec allows it) is discovered, and initiate registers there and hands out its authorize URL.
//  - An outside server's fault is answered 4xx with its JSON body: a 502's body is replaced by the
//    proxy's own page, and the sign-in page could not say what went wrong.
// Made-up domains only.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/auth/outsideServer.test.ts
import "../../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../lib/testStubs.ts";
import { PEER_HEADER } from "../../lib/rateLimit.ts";

process.env.AUTH_FEDERATED_SIGNIN = "on";
process.env.AUTH_SECRET ??= "test-secret-not-a-real-one";

type Answer = () => Response;
type State = { routes: Record<string, Answer>; calls: string[]; cookies: string[]; clients: Map<string, string> };
const S: State = { routes: {}, calls: [], cookies: [], clients: new Map() };
(globalThis as unknown as { __outsideServerTest: State }).__outsideServerTest = S;
const G = "globalThis.__outsideServerTest";

stubModules({
  // Every outbound request the routes make goes through safeFetch: a fixed answer per URL, recorded.
  "@/app/lib/ssrf": `export async function safeFetch(url) {
      const s = ${G}; s.calls.push(url);
      const r = s.routes[url];
      if (!r) throw new Error("unreachable " + url);
      return r();
    }`,
  "@/lib/db": `export default { query: async (sql, params = []) => {
      const s = ${G}; const k = params[0] + "\\n" + params[1];
      if (/^\\s*SELECT client_id FROM site\\.oauth_clients/.test(sql)) return { rows: s.clients.has(k) ? [{ client_id: s.clients.get(k) }] : [] };
      if (/^\\s*INSERT INTO site\\.oauth_clients/.test(sql)) { s.clients.set(k, params[2]); return { rows: [{ client_id: params[2] }] }; }
      throw new Error("unexpected SQL " + sql);
    } };`,
  "next/headers": `export async function cookies() { return { set: (name) => ${G}.cookies.push(name) }; }`,
});

const { GET: discover } = await import("./matrix-discover/route.ts");
const { POST: initiate } = await import("./matrix-initiate/route.ts");

const json = (v: unknown, status = 200): Answer => () => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

const HS = "https://matrix.example.org";
const SPLIT = {
  issuer: "https://example.org/",
  authorization_endpoint: "https://matrix.example.org/authorize",
  token_endpoint: "https://matrix.example.org/oauth2/token",
  revocation_endpoint: "https://matrix.example.org/oauth2/revoke",
  registration_endpoint: "https://matrix.example.org/oauth2/registration",
};
const splitRoutes = (over: Record<string, Answer> = {}): Record<string, Answer> => ({
  "https://example.org/.well-known/matrix/client": json({ "m.homeserver": { base_url: HS }, "m.authentication": { issuer: SPLIT.issuer } }),
  [`${HS}/_matrix/client/v1/auth_metadata`]: json(SPLIT),
  [SPLIT.registration_endpoint]: json({ client_id: "client-at-example" }, 201),
  ...over,
});

let peer = 0;
function req(url: string, init?: RequestInit) {
  // A fresh address per request: the routes' per-address limits are not what is tested here.
  const r = new Request(url, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), [PEER_HEADER]: `203.0.113.${++peer % 250}` } });
  Object.defineProperty(r, "nextUrl", { value: new URL(r.url) });
  return r as never;
}
const askDiscover = (mxid: string) => discover(req(`https://example.tv/api/auth/matrix-discover?mxid=${encodeURIComponent(mxid)}`));
const askInitiate = (serverName: string) => initiate(req("https://example.tv/api/auth/matrix-initiate", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ serverName, deviceId: "DEVICEABCDEF" }),
}));

function reset(routes: Record<string, Answer>) {
  S.routes = routes; S.calls = []; S.cookies = []; S.clients.clear();
}

test("split setup: discover answers the server's own endpoints, all on its matrix host", async () => {
  reset(splitRoutes());
  const res = await askDiscover("@casey:example.org");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.homeserver, HS);
  assert.equal(body.issuer, "https://example.org");
  assert.deepEqual([body.authorizationEndpoint, body.tokenEndpoint, body.registrationEndpoint],
    [SPLIT.authorization_endpoint, SPLIT.token_endpoint, SPLIT.registration_endpoint]);
});

test("split setup: initiate registers this site there, signs the state cookie, and hands out that server's authorize URL", async () => {
  reset(splitRoutes());
  const res = await askInitiate("example.org");
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const { authorizationUrl } = await res.json();
  const u = new URL(authorizationUrl);
  assert.equal(`${u.origin}${u.pathname}`, SPLIT.authorization_endpoint);
  assert.equal(u.searchParams.get("client_id"), "client-at-example");
  assert.ok(S.calls.includes(SPLIT.registration_endpoint), "registered at the published registration endpoint");
  assert.deepEqual(S.cookies, ["mx_fed_state"]);
});

test("an outside server's fault is a 4xx with its JSON body — never a 5xx the proxy would replace", async () => {
  const spread = { ...SPLIT, token_endpoint: "https://other.example.org/oauth2/token" };
  const cases: Array<[string, Record<string, Answer>, string]> = [
    ["endpoints over two origins", splitRoutes({
      [`${HS}/_matrix/client/v1/auth_metadata`]: json(spread),
      "https://example.org/.well-known/openid-configuration": json(spread),
    }), "oidc_invalid"],
    ["a document naming another issuer", splitRoutes({
      [`${HS}/_matrix/client/v1/auth_metadata`]: json({}, 404),
      "https://example.org/.well-known/openid-configuration": json({ ...SPLIT, issuer: "https://attacker.example/" }),
    }), "oidc_invalid"],
    ["a javascript: authorize URL", splitRoutes({
      [`${HS}/_matrix/client/v1/auth_metadata`]: json({ ...SPLIT, authorization_endpoint: "javascript:alert(1)" }),
      "https://example.org/.well-known/openid-configuration": json({ ...SPLIT, authorization_endpoint: "data:text/html,x" }),
    }), "oidc_invalid"],
    ["the issuer's discovery answers an error", splitRoutes({
      [`${HS}/_matrix/client/v1/auth_metadata`]: json({}, 404),
      "https://example.org/.well-known/openid-configuration": json({}, 500),
    }), "oidc_discovery_failed"],
    ["no homeserver named", { "https://example.org/.well-known/matrix/client": json({}) }, "no_homeserver_url"],
    ["the server answers an error", { "https://example.org/.well-known/matrix/client": json({}, 500) }, "well_known_failed"],
    ["the server cannot be reached", {}, "well_known_unreachable"],
  ];
  for (const [what, routes, code] of cases) {
    reset(routes);
    const res = await askDiscover("@casey:example.org");
    assert.ok(res.status >= 400 && res.status < 500, `${what}: discover answered ${res.status}`);
    assert.equal((await res.json()).error, code, what);
  }
  // initiate: discovery and registration failures alike.
  reset(splitRoutes({ [`${HS}/_matrix/client/v1/auth_metadata`]: json(spread), "https://example.org/.well-known/openid-configuration": json(spread) }));
  const bad = await askInitiate("example.org");
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).error, "oidc_invalid");
  reset(splitRoutes({ [SPLIT.registration_endpoint]: json({ error: "nope" }, 500) }));
  const refused = await askInitiate("example.org");
  assert.equal(refused.status, 422);
  assert.equal((await refused.json()).error, "registration_failed");
  assert.deepEqual(S.cookies, [], "no state cookie for a sign-in that cannot start");
});
