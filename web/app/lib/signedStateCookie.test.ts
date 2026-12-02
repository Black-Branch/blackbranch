// The OAuth state cookie, sealed (task 70's F2; task 71 reuses it): a `__Host-` name (path /, Secure,
// no Domain — a sibling host cannot set it) AND an HMAC with a key derived from the site's own
// session secret, verified against every live secret (rotation is additive: AUTH_SECRET and the
// numbered old lines all verify; the newest signs). Nothing in a cookie that fails the MAC or its age
// is read. Run: env -u DATABASE_URL node --test app/lib/signedStateCookie.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { hostCookie, openState, sealState, stateSecrets } from "./signedStateCookie.ts";

const NOW = 1_800_000_000_000;
const DATA = { state: "s1", codeVerifier: "v1", matrixId: "@casey:site.test", platform: "discord", scopes: "identify" };

test("sealed_state_round_trip: what is sealed opens, for its own purpose and within its age", () => {
  const raw = sealState("account-link", DATA, ["new-secret"], NOW);
  assert.deepEqual(openState("account-link", raw, ["new-secret"], 300_000, NOW + 299_000), DATA);
  assert.equal(openState("account-link", raw, ["new-secret"], 300_000, NOW + 301_000), null, "too old");
  assert.equal(openState("account-link", raw, ["new-secret"], 300_000, NOW - 120_000), null, "from the future");
  assert.equal(openState("membership-link", raw, ["new-secret"], 300_000, NOW), null, "another purpose's cookie");
});

test("sealed_state_refuses_a_forgery: plain JSON, a changed payload, another key, junk", () => {
  const raw = sealState("account-link", DATA, ["new-secret"], NOW);
  const [v, iat, payload, mac] = raw.split(".") as [string, string, string, string];
  const other = Buffer.from(JSON.stringify({ ...DATA, matrixId: "@victim:site.test" })).toString("base64url");
  for (const bad of [JSON.stringify(DATA), `${v}.${iat}.${other}.${mac}`, `${v}.${String(NOW + 1)}.${payload}.${mac}`,
    sealState("account-link", { ...DATA, matrixId: "@victim:site.test" }, ["attacker-secret"], NOW), "", "v1...", "v2.1.2.3", undefined, null]) {
    assert.equal(openState("account-link", bad as string, ["new-secret"], 300_000, NOW), null, String(bad).slice(0, 40));
  }
});

test("sealed_state_rotation: the newest secret signs; an old line still verifies until it is removed; no secret refuses to seal", () => {
  const old = sealState("account-link", DATA, ["old-secret"], NOW);
  assert.deepEqual(openState("account-link", old, ["new-secret", "old-secret"], 300_000, NOW), DATA, "a cookie from before a rotation");
  assert.equal(openState("account-link", old, ["new-secret"], 300_000, NOW), null, "after the old line is removed");
  const fresh = sealState("account-link", DATA, ["new-secret", "old-secret"], NOW);
  assert.deepEqual(openState("account-link", fresh, ["new-secret"], 300_000, NOW), DATA, "signed with the newest");
  assert.throws(() => sealState("account-link", DATA, [], NOW), /no secret/);
  assert.equal(openState("account-link", fresh, [], 300_000, NOW), null);
  assert.deepEqual(stateSecrets({ AUTH_SECRET: "a", AUTH_SECRET_1: "b", AUTH_SECRET_2: "", AUTH_SECRET_3: "a" }), ["a", "b"]);
  assert.deepEqual(stateSecrets({}), []);
});

test("link_state: the Linked accounts state opens only when sealed for account linking and whole; the callback never reads plain JSON", async () => {
  const { readLinkState, LINK_STATE_PURPOSE } = await import("./linkState.ts");
  const sealed = sealState(LINK_STATE_PURPOSE, DATA, ["k"], NOW);
  assert.deepEqual(readLinkState(sealed, ["k"], NOW + 1000), DATA);
  assert.equal(readLinkState(JSON.stringify(DATA), ["k"], NOW), null, "the old unsigned cookie");
  assert.equal(readLinkState(sealState("membership-link", DATA, ["k"], NOW), ["k"], NOW), null);
  assert.equal(readLinkState(sealState(LINK_STATE_PURPOSE, { ...DATA, matrixId: "" }, ["k"], NOW), ["k"], NOW), null);
  assert.equal(readLinkState(sealState(LINK_STATE_PURPOSE, { ...DATA, scopes: 7 }, ["k"], NOW), ["k"], NOW), null);
  const noScopes = { state: DATA.state, codeVerifier: DATA.codeVerifier, matrixId: DATA.matrixId, platform: DATA.platform };
  assert.deepEqual(readLinkState(sealState(LINK_STATE_PURPOSE, noScopes, ["k"], NOW), ["k"], NOW), noScopes);
  assert.equal(readLinkState(sealed, ["k"], NOW + 301_000), null, "older than its five minutes");
});

test("host_cookie: a __Host- name with path /, Secure and no Domain (what a sibling host cannot set)", () => {
  const c = hostCookie("mx_link_state", 300);
  assert.equal(c.name, "__Host-mx_link_state");
  assert.deepEqual(c.options, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 300 });
  assert.ok(!("domain" in c.options));
  assert.deepEqual(hostCookie("mx_link_state", 0).options.maxAge, 0, "the same attributes clear it");
});
