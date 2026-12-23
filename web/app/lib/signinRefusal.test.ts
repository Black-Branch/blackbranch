// N1 (task 65 fix check): a sign-in the site refuses AFTER the account server issued tokens must not
// leave those tokens alive. Both refusal paths of mas-callback that come after the token exchange —
// a deleted account and the raid switch refusing a NEW account — revoke what they just received,
// before any site row or session is written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { revokeIssued, revokeAtIssuer, revokesOnDeleted, revokesOnGate } from "./signinRefusal.ts";
import { stripComments } from "./testSource.ts";

test("revokes the access token and the refresh token it was given", async () => {
  const calls: string[] = [];
  await revokeIssued({ access_token: "acc", refresh_token: "ref" }, async (t, kind) => { calls.push(`${kind}:${t}`); return true; });
  assert.deepEqual(calls.sort(), ["access_token:acc", "refresh_token:ref"]);
});

test("no refresh token: the access token alone", async () => {
  const calls: string[] = [];
  await revokeIssued({ access_token: "acc" }, async (t, kind) => { calls.push(`${kind}:${t}`); return true; });
  assert.deepEqual(calls, ["access_token:acc"]);
});

test("retry: a revocation that fails or throws never fails the refusal, and the other one still runs", async () => {
  const calls: string[] = [];
  await revokeIssued({ access_token: "acc", refresh_token: "ref" }, async (t, kind) => {
    calls.push(`${kind}:${t}`);
    if (kind === "access_token") throw new Error("account server down");
    return false;
  });
  assert.deepEqual(calls.sort(), ["access_token:acc", "refresh_token:ref"]);
  // A second refusal of the same tokens (a retried return) just asks again.
  await revokeIssued({ access_token: "acc", refresh_token: "ref" }, async (t, kind) => { calls.push(`${kind}:${t}`); return true; });
  assert.equal(calls.length, 4);
});

const route = stripComments(readFileSync(join(process.cwd(), "app/api/auth/mas-callback/route.ts"), "utf8"));
function at(needle: string, from = 0): number {
  const i = route.indexOf(needle, from);
  assert.ok(i >= 0, `mas-callback no longer has: ${needle}`);
  return i;
}

test("the raid switch's refusal revokes the tokens it received, before redirecting, and before any write", () => {
  const gate = at("const gate = await checkSignupAllowed(matrixId);");
  const refused = at("if (!gate.allowed) {", gate);
  const revoke = at("if (revokesOnGate(gate)) await revokeIssued(tokens, oauthRevoke);", refused);
  const redirect = at(`return NextResponse.redirect(new URL(\`/auth/signin?error=\${gate.reason}\`, BASE_URL));`, refused);
  assert.ok(revoke < redirect, "revoked before the person is sent back");
  // No half-made session: the refusal comes before the first row of any kind.
  assert.ok(redirect < at("INSERT INTO site.users"), "refused before the account row");
  assert.ok(redirect < at("INSERT INTO site.user_sessions"), "refused before the session row");
});

test("the deleted-account refusal uses the same helper (one way to throw tokens away)", () => {
  const deleted = at("if (deleted !== false) {");
  const revoke = at("if (revokesOnDeleted(deleted)) await revokeIssued(tokens, oauthRevoke);", deleted);
  assert.ok(revoke < at("return NextResponse.redirect(new URL(\"/auth/deleted\", BASE_URL));", deleted));
  assert.equal((route.match(/await revokeIssued\(tokens, oauthRevoke\);/g) ?? []).length, 2, "both post-exchange refusals");
  assert.match(route, /\}\s*$/, "END anchor");
});

// A refusal revokes only on a DECISION, never on a fault (review of task 69; auth-session.md: an
// outage is transient — keep the row and the store). The tokens just issued are bound to the
// browser's existing device; on a MAS-like server revoking them ends that session and deletes the
// device upstream, the next boot finds no keys for it and discards the crypto store. So a database
// hiccup must refuse WITHOUT revoking.
test("deleted-account check: a confirmed deletion revokes; a failed lookup refuses and revokes nothing", () => {
  assert.equal(revokesOnDeleted(true), true, "confirmed deleted → revoked");
  assert.equal(revokesOnDeleted(null), false, "the lookup failed → refused, nothing revoked");
  assert.equal(revokesOnDeleted(false), false);
});

test("raid switch: a newcomer refused by the switch is revoked; an unreadable check refuses and revokes nothing", () => {
  assert.equal(revokesOnGate({ allowed: false, reason: "signups_disabled" }), true, "raid switch + newcomer → revoked");
  // checkSignupAllowed answers `unavailable` on a database error BEFORE it knows whether the account
  // exists — so this refusal can reach an existing user, whose device must survive it.
  assert.equal(revokesOnGate({ allowed: false, reason: "unavailable" }), false, "check unavailable (an existing user, maybe) → nothing revoked");
  assert.equal(revokesOnGate({ allowed: true, existing: true }), false);
});

// The FEDERATED callback (matrix-callback): an outside server's tokens are revoked at THAT server's
// revocation endpoint — the one completeFederatedCallback re-discovered from the vouching server — as
// the client this sign-in registered, through the SSRF-guarded fetch the exchange used.
test("an outside server's tokens go to its own revocation endpoint, as its own client", async () => {
  const sent: { url: string; body: string }[] = [];
  const revoke = revokeAtIssuer("https://auth.gadget.test/oauth2/revoke", "01GADGET", async (url, init) => {
    sent.push({ url, body: String(init.body) });
    return new Response(null, { status: 200 });
  });
  await revokeIssued({ access_token: "acc", refresh_token: "ref" }, revoke);
  assert.deepEqual(sent.map((x) => x.url), ["https://auth.gadget.test/oauth2/revoke", "https://auth.gadget.test/oauth2/revoke"]);
  const bodies = sent.map((x) => Object.fromEntries(new URLSearchParams(x.body))).sort((a, b) => a.token!.localeCompare(b.token!));
  assert.deepEqual(bodies, [
    { token: "acc", token_type_hint: "access_token", client_id: "01GADGET" },
    { token: "ref", token_type_hint: "refresh_token", client_id: "01GADGET" },
  ]);
});

test("an outside server that publishes no revocation endpoint: nothing is sent anywhere", async () => {
  let calls = 0;
  const revoke = revokeAtIssuer(null, "01GADGET", async () => { calls++; return new Response(null); });
  await revokeIssued({ access_token: "acc", refresh_token: "ref" }, revoke);
  assert.equal(calls, 0, "a token sent somewhere the issuer did not name");
});

test("retry: an outside server that fails or hangs up never fails the refusal", async () => {
  const revoke = revokeAtIssuer("https://auth.gadget.test/oauth2/revoke", "01GADGET", async () => { throw new Error("connection reset"); });
  await revokeIssued({ access_token: "acc", refresh_token: "ref" }, revoke);
});

const fed = stripComments(readFileSync(join(process.cwd(), "app/api/auth/matrix-callback/route.ts"), "utf8"));
function fedAt(needle: string, from = 0): number {
  const i = fed.indexOf(needle, from);
  assert.ok(i >= 0, `matrix-callback no longer has: ${needle}`);
  return i;
}

test("the federated callback's two refusals revoke what the outside server just issued, before any write", () => {
  fedAt("const revokeHere = revokeAtIssuer(outcome.revocationEndpoint, outcome.clientId, (url, init) => safeFetch(url, init));");
  const deleted = fedAt("if (deleted !== false) {");
  assert.ok(fedAt("if (revokesOnDeleted(deleted)) await revokeIssued(tokens, revokeHere);", deleted) < fedAt("return NextResponse.redirect(new URL(\"/auth/deleted\", BASE_URL));", deleted));
  const refused = fedAt("if (!gate.allowed) {");
  const revoke = fedAt("if (revokesOnGate(gate)) await revokeIssued(tokens, revokeHere);", refused);
  const redirect = fedAt("return NextResponse.redirect(new URL(`/auth/signin?error=${gate.reason}`, BASE_URL));", refused);
  assert.ok(revoke < redirect, "revoked before the person is sent back");
  assert.ok(redirect < fedAt("INSERT INTO site.users"), "refused before the account row");
  assert.equal((fed.match(/await revokeIssued\(tokens, revokeHere\);/g) ?? []).length, 2, "both post-exchange refusals");
  assert.match(fed, /return NextResponse\.redirect\(new URL\(`\/auth\/federated-complete\?token=\$\{pendingToken\}`, BASE_URL\)\);\s*\}\s*$/, "END anchor");
});
