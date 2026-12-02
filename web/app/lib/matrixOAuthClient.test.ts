// The revocation request's answer (matrixOAuthClient.ts revokeAtOutcome), EXECUTED against a stub
// transport: confirmed only on 2xx, and when not, the reason the journal line needs — the server's
// OAuth error and description, or what failed on the way.
// Run: node --test app/lib/matrixOAuthClient.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { oauthTokenRequest, revokeAt, revokeAtOutcome } from "./matrixOAuthClient.ts";

const EP = "https://auth.gadget.test/oauth2/revoke";
const answer = (status: number, body: string) => async () => new Response(body, { status, headers: { "Content-Type": "application/json" } });

test("a 2xx is confirmed (RFC 7009 §2.2: an already-invalid token answers 200 too)", async () => {
  assert.deepEqual(await revokeAtOutcome(EP, null, "rt", "refresh_token", { client_id: "c" }, answer(200, "")), { ok: true, endpoint: EP });
  assert.equal(await revokeAt(EP, null, "rt", "refresh_token", {}, answer(200, "")), true);
});

test("a refusal carries the server's error and error_description", async () => {
  const r = await revokeAtOutcome(EP, null, "rt", "refresh_token", {}, answer(401, JSON.stringify({ error: "invalid_client", error_description: "client authentication failed" })));
  assert.deepEqual(r, { ok: false, endpoint: EP, error: "invalid_client", description: "client authentication failed" });
  assert.equal(await revokeAt(EP, null, "rt", "refresh_token", {}, answer(401, "{}")), false);
});

test("a refusal without an OAuth body is named by its status; an unreadable body too", async () => {
  assert.deepEqual(await revokeAtOutcome(EP, null, "rt", "refresh_token", {}, answer(503, "upstream down")), { ok: false, endpoint: EP, error: "http_503" });
  assert.deepEqual(await revokeAtOutcome(EP, null, "rt", "refresh_token", {}, answer(400, JSON.stringify({ error: "x", pad: "p".repeat(40_000) }))), { ok: false, endpoint: EP, error: "http_400" });
});

test("a network failure is named by its code and never throws", async () => {
  const failed = async (): Promise<Response> => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "CERT_HAS_EXPIRED" } }); };
  assert.deepEqual(await revokeAtOutcome(EP, null, "rt", "refresh_token", {}, failed), { ok: false, endpoint: EP, error: "CERT_HAS_EXPIRED" });
  const odd = async (): Promise<Response> => { throw "not an error"; };
  assert.deepEqual(await revokeAtOutcome(EP, null, "rt", "refresh_token", {}, odd), { ok: false, endpoint: EP, error: "network" });
});

// The token request's closed list (task 78 round 5, the reviewer's S5): the site's client asks the
// account server for exactly three things — a sign-in's code, a session's refresh, and the MAS
// admin scope — and anything else throws BEFORE a byte leaves (no discovery, no fetch).
test("oauthTokenRequest refuses every grant, scope or parameter outside its closed list, before any request", async (t) => {
  const reached: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => { reached.push(String(url)); throw new Error("stub: reached the network"); });
  const refused: Record<string, string>[] = [
    { grant_type: "client_credentials", scope: "urn:synapse:admin:*" },
    { grant_type: "client_credentials", scope: "urn:mas:admin urn:synapse:admin:*" },
    { grant_type: "client_credentials", scope: "urn:matrix:client:api:*" },
    { grant_type: "client_credentials", scope: " urn:mas:admin" },
    { grant_type: "client_credentials" },
    { grant_type: "refresh_token", refresh_token: "r", scope: "urn:synapse:admin:*" },
    { grant_type: "authorization_code", code: "c", redirect_uri: "https://s.test/cb", code_verifier: "v", scope: "urn:mas:admin" },
    { grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: "x" },
    { grant_type: "password", username: "u", password: "p" },
    { refresh_token: "r" },
  ];
  for (const p of refused) {
    await assert.rejects(oauthTokenRequest(new URLSearchParams(p)), /^Error: oauthTokenRequest: refused/, JSON.stringify(p));
  }
  // A repeated key is refused too (a second grant_type or scope would be read by the server, not by us).
  const twice = new URLSearchParams({ grant_type: "client_credentials", scope: "urn:mas:admin" });
  twice.append("scope", "urn:synapse:admin:*");
  await assert.rejects(oauthTokenRequest(twice), /^Error: oauthTokenRequest: refused/);
  assert.deepEqual(reached, [], "nothing refused reached the network");
  // The three allowed shapes pass the list (they then fail on the stub or the unconfigured client).
  for (const p of [
    { grant_type: "client_credentials", scope: "urn:mas:admin" } as Record<string, string>,
    { grant_type: "refresh_token", refresh_token: "r" },
    { grant_type: "authorization_code", code: "c", redirect_uri: "https://s.test/cb", code_verifier: "v" },
  ]) {
    await assert.rejects(oauthTokenRequest(new URLSearchParams(p)), (e: unknown) => !/oauthTokenRequest: refused/.test(String(e)), JSON.stringify(p));
  }
});
