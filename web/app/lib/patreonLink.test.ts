// "Link Patreon"'s OAuth round trip (task 71): the state is bound to the session, the patron's
// token never outlives the request, and the person is told a fixed result. Scripted Patreon.
import test from "node:test";
import assert from "node:assert/strict";
import { finishLink, redirectFor, startLink, CALLBACK_PATH } from "./patreonLink.ts";
import { patreonAuthorizeUrl } from "./patreonApi.ts";

const ORIGIN = "https://site.test";
const ME = "@casey:site.test";
const SECRET = "the-current-session-secret-0123456789";
const OLDER = "an-older-session-secret-still-accepted";

function begin(secret = SECRET, now = Date.now()) {
  const s = startLink({ matrixId: ME, clientId: "client-1", origin: ORIGIN, authorizeUrl: patreonAuthorizeUrl, secrets: [secret], now });
  const state = new URL(s.url).searchParams.get("state")!;
  return { ...s, state };
}
function deps(over: Partial<Parameters<typeof finishLink>[0]> = {}) {
  const linked: unknown[] = [];
  const exchanged: string[] = [];
  const base: Parameters<typeof finishLink>[0] = {
    cookie: null, query: { code: "c0de", state: null, error: null }, sessionUser: ME, origin: ORIGIN, configured: true,
    secrets: [SECRET, OLDER],
    api: async () => ({
      exchangeCode: async (code, redirect) => { exchanged.push(`${code}|${redirect}`); return "PATRON-TOKEN-SECRET"; },
      identity: async (tok) => { assert.equal(tok, "PATRON-TOKEN-SECRET"); return { userId: "4242", memberIds: ["m-1"] }; },
    }),
    link: async (a) => { linked.push(a); return { ok: true, checked: true }; },
    log: { warn: () => {} },
    ...over,
  };
  return { args: base, linked, exchanged };
}

test("start: scope identity, a fresh state per start, the cookie names the account", () => {
  const a = begin();
  const b = begin();
  assert.notEqual(a.state, b.state);
  assert.ok(a.state.length >= 24);
  assert.match(a.cookie, /^v1\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, "the state cookie is not signed");
  assert.ok(!a.cookie.includes(a.state) || a.cookie.split(".").length === 4);
  const u = new URL(a.url);
  assert.equal(u.searchParams.get("scope"), "identity");
  assert.equal(u.searchParams.get("redirect_uri"), `${ORIGIN}${CALLBACK_PATH}`);
});

test("finish: the right state and session link the patron — with the patron's own user id and memberships", async () => {
  const s = begin();
  const d = deps({ cookie: s.cookie, query: { code: "c0de", state: s.state, error: null } });
  assert.equal(await finishLink(d.args), "linked");
  assert.deepEqual(d.linked, [{ matrixId: ME, userId: "4242", memberIds: ["m-1"] }]);
  assert.deepEqual(d.exchanged, [`c0de|${ORIGIN}${CALLBACK_PATH}`]);
  // The token appears in nothing the function hands on.
  assert.ok(!JSON.stringify(d.linked).includes("PATRON-TOKEN-SECRET"));
});

test("finish refuses before any Patreon call: no cookie, a wrong state, another signed-in account, a forged cookie", async () => {
  const s = begin();
  for (const [over, want] of [
    [{ cookie: null, query: { code: "c", state: s.state, error: null } }, "session_expired"],
    [{ cookie: s.cookie, query: { code: "c", state: "x".repeat(32), error: null } }, "state_mismatch"],
    [{ cookie: s.cookie, query: { code: "c", state: s.state, error: null }, sessionUser: "@other:site.test" }, "session_mismatch"],
    [{ cookie: s.cookie, query: { code: "c", state: s.state, error: null }, sessionUser: null }, "session_mismatch"],
    [{ cookie: "{not json", query: { code: "c", state: s.state, error: null } }, "state_mismatch"],
    [{ cookie: JSON.stringify({ state: "", matrixId: ME }), query: { code: "c", state: "", error: null } }, "state_mismatch"],
    [{ cookie: s.cookie, query: { code: "c", state: s.state, error: "access_denied" } }, "cancelled"],
    [{ cookie: s.cookie, query: { code: null, state: s.state, error: null } }, "state_mismatch"],
    [{ cookie: s.cookie, query: { code: "c", state: s.state, error: null }, configured: false }, "not_set_up"],
  ] as const) {
    const d = deps(over as Partial<Parameters<typeof finishLink>[0]>);
    assert.equal(await finishLink(d.args), want, JSON.stringify(over));
    assert.deepEqual(d.exchanged, [], `${want}: no code exchange`);
    assert.deepEqual(d.linked, []);
  }
});

test("F4: the state cookie is sealed by the shared helper (signedStateCookie.ts) — a forged or edited one is refused before any Patreon call; an older secret still verifies; it expires", async () => {
  const s = begin();
  const [v, at, payload] = s.cookie.split(".") as [string, string, string, string];
  // The second seat's case: an attacker who can set a cookie names THEIR state and someone else's account.
  const forgedPayload = Buffer.from(JSON.stringify({ state: s.state, matrixId: "@victim:site.test" })).toString("base64url");
  const cases: [string, string][] = [
    [JSON.stringify({ state: s.state, matrixId: ME }), "an unsigned cookie"],
    [`${v}.${at}.${forgedPayload}.${s.cookie.split(".")[3]}`, "another account named under the old MAC"],
    [`${v}.${at}.${payload}.${"A".repeat(43)}`, "a made-up MAC"],
    [begin("a-secret-this-site-never-had-000000").cookie, "a cookie signed with another secret"],
  ];
  for (const [cookie, what] of cases) {
    const d = deps({ cookie, query: { code: "c", state: s.state, error: null }, sessionUser: what.includes("another account") ? "@victim:site.test" : ME });
    assert.equal(await finishLink(d.args), "state_mismatch", what);
    assert.deepEqual(d.exchanged, [], `${what}: Patreon was asked`);
  }
  const old = begin(OLDER);
  assert.equal(await finishLink(deps({ cookie: old.cookie, query: { code: "c", state: old.state, error: null } }).args), "linked", "a cookie made just before a secret rotation");
  const stale = begin(SECRET, Date.now() - 11 * 60_000);
  assert.equal(await finishLink(deps({ cookie: stale.cookie, query: { code: "c", state: stale.state, error: null } }).args), "state_mismatch", "an expired cookie was accepted");
  assert.equal(await finishLink(deps({ cookie: s.cookie, query: { code: "c", state: s.state, error: null }, secrets: [] }).args), "not_set_up", "no secret: refused, never unsigned");
});

test("finish: Patreon failing, the account taken, another Patreon already linked — fixed results", async () => {
  const s = begin();
  const q = { code: "c0de", state: s.state, error: null };
  const down = deps({ cookie: s.cookie, query: q, api: async () => ({ exchangeCode: async () => { throw new Error("<Patreon text>"); }, identity: async () => ({ userId: "1", memberIds: [] }) }) });
  assert.equal(await finishLink(down.args), "patreon_unavailable");
  const taken = deps({ cookie: s.cookie, query: q, link: async () => ({ ok: false, reason: "taken" }) });
  assert.equal(await finishLink(taken.args), "already_linked_to_another_account");
  const other = deps({ cookie: s.cookie, query: q, link: async () => ({ ok: false, reason: "other_account" }) });
  assert.equal(await finishLink(other.args), "another_patreon_is_linked");
  // Round 14: a lock wait that ran out (lockWait.ts) linked nothing, and the banner says try again.
  const busy = deps({ cookie: s.cookie, query: q, link: async () => ({ ok: false, reason: "busy" }) });
  assert.equal(await finishLink(busy.args), "busy_try_again");
  assert.equal(redirectFor(ORIGIN, "linked"), `${ORIGIN}/?linked=patreon`);
  assert.equal(redirectFor(ORIGIN, "patreon_unavailable"), `${ORIGIN}/?error=patreon_unavailable&platform=patreon`);
});
