// Settings › Ways to sign in (signinWays.ts) and the Matrix half of Delete my account
// (matrixAccountErase.ts), against a fake MAS admin API in the shape MAS 1.26 answers (recorded on a
// private MAS 1.26.0, task 90). Every refusal is written as what a person trying to take over an
// account would do, and asserts they got nothing: no link removed, no leg 2, no tokens kept.
// Run: node --test app/lib/signinWays.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  removalVerdict, removeWay, waysOf, startAdd, addCallback, grantFromLoginRedirect, upstreamAuthorizeUrl, addAuthorizeUrl,
  addReturnPath, isAddState, ownLocalpart, ADD_SIGN_IN_MARKER, ADD_PURPOSE, REMOVE_WORDS,
  type AddState, type CallbackDeps, type RemoveDeps, type StartDeps,
} from "./signinWays.ts";
import { sealState, openState } from "./signedStateCookie.ts";
import { eraseMatrixAccount, removeLinksOfDeletedAccount } from "./matrixAccountErase.ts";
import type { MasAdmin } from "./matrixMasAdmin.ts";

const SERVER = "site.test";
const ME = "@alice:site.test";
const ALICE = "01M71EQ1QKVTDHYXMH9N4TQHEX";
const BOB = "01M71EQ1QKVTDHYXMH9N4TQHEY";
const TWITCH = "01M6W7E48SP2C7JKD41P73GKF0";
const GOOGLE = "01M6W7E48RDHCVFV08SQ68SZTB";
const DISCORD = "01M6W7E48SQRP7WM6CF3PM0QQH";
const ISSUER = "https://matrix.site.test/auth/";
const AUTHZ = "https://matrix.site.test/auth/authorize";

type L = { id: string; provider: string; user: string; subject: string; name?: string };
type World = { links: L[]; providers: { id: string; name: string; enabled?: boolean }[]; users: Record<string, { id: string; deactivated?: boolean }>; failDelete?: boolean; failDeactivate?: boolean;
  /** A MAS (or a proxy in front of it) that ignores `filter[user]` and answers every link on the server. */
  ignoresUserFilter?: boolean };

function fakeMas(w: World): MasAdmin & { calls: string[]; deleted: string[] } {
  const calls: string[] = []; const deleted: string[] = [];
  const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  return {
    calls, deleted, base: "https://mas.test/api/admin/v1",
    token: async () => ({ ok: true, token: "t" }),
    fetch: (async (url: string, init?: RequestInit) => {
      const u = new URL(url); const p = u.pathname.replace("/api/admin/v1", ""); const method = init?.method ?? "GET";
      calls.push(`${method} ${p}`);
      let m;
      if ((m = /^\/users\/by-username\/(.+)$/.exec(p))) {
        const user = w.users[decodeURIComponent(m[1]!)];
        return user ? json(200, { data: { type: "user", id: user.id, attributes: { deactivated_at: user.deactivated ? "2026-01-01T00:00:00Z" : null } } }) : json(404, {});
      }
      if ((m = /^\/users\/([0-9A-Z]{26})\/deactivate$/.exec(p))) {
        if (w.failDeactivate) return json(500, {});
        for (const k of Object.keys(w.users)) if (w.users[k]!.id === m[1]) w.users[k]!.deactivated = true;
        return json(200, {});
      }
      if (p === "/upstream-oauth-links") {
        const who = u.searchParams.get("filter[user]");
        return json(200, { data: w.links.filter((l) => w.ignoresUserFilter || l.user === who).map((l) => ({ type: "upstream-oauth-link", id: l.id, attributes: { provider_id: l.provider, subject: l.subject, user_id: l.user, human_account_name: l.name ?? null } })) });
      }
      if (p === "/upstream-oauth-providers") {
        return json(200, { data: w.providers.filter((x) => x.enabled !== false).map((x) => ({ type: "upstream-oauth-provider", id: x.id, attributes: { issuer: "https://idp.test/", human_name: x.name, brand_name: null, disabled_at: null } })) });
      }
      if ((m = /^\/upstream-oauth-links\/([0-9A-Z]{26})$/.exec(p)) && method === "DELETE") {
        if (w.failDelete) return json(500, {});
        const i = w.links.findIndex((l) => l.id === m![1]);
        if (i < 0) return json(404, {});
        deleted.push(m[1]!); w.links.splice(i, 1);
        return json(204, null);
      }
      return json(404, {});
    }) as typeof fetch,
  };
}

const L1 = "01M7AAAAAAAAAAAAAAAAAAAA01", L2 = "01M7AAAAAAAAAAAAAAAAAAAA02", LBOB = "01M7AAAAAAAAAAAAAAAAAAAA03", LOLD = "01M7AAAAAAAAAAAAAAAAAAAA04";
const world = (links: L[], extra: Partial<World> = {}): World => ({
  links, providers: [{ id: TWITCH, name: "Twitch" }, { id: GOOGLE, name: "Google" }], users: { alice: { id: ALICE }, bob: { id: BOB } }, ...extra,
});
const aliceTwitch: L = { id: L1, provider: TWITCH, user: ALICE, subject: "123456789", name: "AliceTV" };
const aliceGoogle: L = { id: L2, provider: GOOGLE, user: ALICE, subject: "108000000000000000001" };
const bobTwitch: L = { id: LBOB, provider: TWITCH, user: BOB, subject: "987654321" };

function removeDeps(admin: MasAdmin, lines: string[] = []): RemoveDeps {
  let tail = Promise.resolve();
  return {
    admin, serverName: SERVER, log: (l) => lines.push(l),
    // A real mutex: what the pg advisory lock gives — one holder per key at a time.
    withLock: (_key, fn) => { const run = tail.then(fn); tail = run.then(() => {}, () => {}); return run; },
  };
}

// ── the list ──────────────────────────────────────────────────────────────────────────────────
test("the list: every provider MAS offers, with THIS account's own links only", () => {
  const ways = waysOf({ providers: [{ id: TWITCH, name: "Twitch", brand: null }, { id: GOOGLE, name: "Google", brand: null }], links: [{ id: L1, providerId: TWITCH, userId: ALICE, subject: "1", accountName: "AliceTV" }] });
  assert.deepEqual(ways, [{ providerId: TWITCH, name: "Twitch", links: [{ linkId: L1, accountName: "AliceTV" }] }, { providerId: GOOGLE, name: "Google", links: [] }]);
  assert.equal(JSON.stringify(ways).includes('"1"'), false, "the provider's id for the person (the subject) never reaches the page");
});

// ── remove: takeover attempts ─────────────────────────────────────────────────────────────────
test("remove: another person's link id answers 404 and deletes nothing", async () => {
  const w = world([aliceTwitch, aliceGoogle, bobTwitch]); const mas = fakeMas(w);
  const r = await removeWay(removeDeps(mas), ME, LBOB);
  assert.deepEqual(r, { ok: false, status: 404, error: REMOVE_WORDS.not_yours });
  assert.deepEqual(mas.deleted, []);
  assert.equal(mas.calls.some((c) => c.startsWith("DELETE")), false, "no DELETE was even sent");
  assert.equal(w.links.length, 3);
});

test("remove: a guessed id, a malformed id, an id in another field answer 404 and delete nothing", async () => {
  for (const id of ["01M7AAAAAAAAAAAAAAAAAAAA99", "../users/x", "", null, 42, { id: L1 }, [L1], `${L1} `]) {
    const mas = fakeMas(world([aliceTwitch, aliceGoogle]));
    const r = await removeWay(removeDeps(mas), ME, id);
    assert.equal(r.ok, false, `id ${JSON.stringify(id)}`);
    assert.equal((r as { status: number }).status, 404);
    assert.deepEqual(mas.deleted, []);
  }
});

test("remove: an account on another server has nothing here to remove", async () => {
  const mas = fakeMas(world([aliceTwitch, aliceGoogle]));
  const r = await removeWay(removeDeps(mas), "@alice:elsewhere.test", L1);
  assert.equal(r.ok, false); assert.deepEqual(mas.deleted, []);
  assert.equal(mas.calls.length, 0, "MAS was not even asked");
});

test("remove: the last way in is refused — computed at delete time from MAS, never from the page", async () => {
  const w = world([aliceTwitch]); const mas = fakeMas(w);
  const r = await removeWay(removeDeps(mas), ME, L1);
  assert.deepEqual(r, { ok: false, status: 409, error: REMOVE_WORDS.last });
  assert.deepEqual(mas.deleted, []);
  // A link to a provider MAS no longer offers is no way in: it does not count as "another way".
  const w2 = world([aliceTwitch, { id: LOLD, provider: DISCORD, user: ALICE, subject: "55" }]); const mas2 = fakeMas(w2);
  assert.equal((await removeWay(removeDeps(mas2), ME, L1)).ok, false, "a dead provider's link is not a way in");
  // …and removing that dead link is always allowed (it lets nobody in).
  assert.deepEqual(await removeWay(removeDeps(mas2), ME, LOLD), { ok: true });
  assert.deepEqual(mas2.deleted, [LOLD]);
});

test("remove: with another way in, exactly the asked link goes, and one audit line names who and which provider — never the subject", async () => {
  const lines: string[] = [];
  const w = world([aliceTwitch, aliceGoogle]); const mas = fakeMas(w);
  assert.deepEqual(await removeWay(removeDeps(mas, lines), ME, L1), { ok: true });
  assert.deepEqual(mas.deleted, [L1]);
  assert.deepEqual(lines, [`[sign-in-ways] removed account=${ME} provider=${TWITCH}`]);
  assert.equal(lines.join("").includes(aliceTwitch.subject), false);
});

test("remove: two removals at once cannot leave the account with no way in (the account's lock)", async () => {
  const w = world([aliceTwitch, aliceGoogle]); const mas = fakeMas(w); const deps = removeDeps(mas);
  const [a, b] = await Promise.all([removeWay(deps, ME, L1), removeWay(deps, ME, L2)]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal(w.links.filter((l) => l.user === ALICE).length, 1, "one way in stays");
});

test("remove: MAS answering a row of another user for this account's filter is not trusted", () => {
  const v = removalVerdict({ providers: [{ id: TWITCH, name: "Twitch", brand: null }], links: [] }, LBOB);
  assert.deepEqual(v, { ok: false, status: 404, reason: "not_yours" });
});

test("remove: a MAS that ignores filter[user] (answers every link on the server) still never removes another person's link", async () => {
  // Bob's link id, asked for by Alice: 404, nothing deleted.
  let w = world([aliceTwitch, aliceGoogle, bobTwitch], { ignoresUserFilter: true }); let mas = fakeMas(w);
  assert.deepEqual(await removeWay(removeDeps(mas), ME, LBOB), { ok: false, status: 404, error: REMOVE_WORDS.not_yours });
  assert.deepEqual(mas.deleted, []);
  // Alice's ONLY link while Bob's link is also answered: still her last way in (Bob's is not hers).
  w = world([aliceTwitch, bobTwitch], { ignoresUserFilter: true }); mas = fakeMas(w);
  assert.deepEqual(await removeWay(removeDeps(mas), ME, L1), { ok: false, status: 409, error: REMOVE_WORDS.last });
  assert.deepEqual(mas.deleted, []);
  // And the list shows only hers.
  const { readWays } = await import("./signinWays.ts");
  const r = await readWays({ admin: fakeMas(world([aliceTwitch, bobTwitch], { ignoresUserFilter: true })), serverName: SERVER }, ME);
  assert.ok(r.ok);
  assert.deepEqual(r.ways.find((x) => x.providerId === TWITCH)?.links, [{ linkId: L1, accountName: "AliceTV" }]);
});

test("remove RETRY: a sign-in service that fails the DELETE changes nothing and says so; the next press removes it", async () => {
  const w = world([aliceTwitch, aliceGoogle], { failDelete: true }); const mas = fakeMas(w);
  assert.deepEqual(await removeWay(removeDeps(mas), ME, L1), { ok: false, status: 503, error: REMOVE_WORDS.unavailable });
  assert.equal(w.links.length, 2);
  w.failDelete = false;
  assert.deepEqual(await removeWay(removeDeps(mas), ME, L1), { ok: true });
});

// ── add ───────────────────────────────────────────────────────────────────────────────────────
const startDeps = (admin: MasAdmin): StartDeps => {
  let n = 0;
  return { admin, serverName: SERVER, authorizationEndpoint: AUTHZ, clientId: "01JS1TE0000000000000000000", redirectUri: "https://site.test/api/auth/mas-callback",
    fresh: () => { n++; return { state: `state-${n}-`.padEnd(22, "x"), verifier: `verifier-${n}-`.padEnd(43, "v"), challenge: `challenge-${n}` }; } };
};

test("add: a provider the site does not offer, one already linked, an account on another server — refused, no URL", async () => {
  const mas = fakeMas(world([aliceTwitch]));
  const who = { matrixId: ME, sessionId: "s1" };
  assert.equal((await startAdd(startDeps(mas), who, DISCORD)).ok, false);
  assert.equal((await startAdd(startDeps(mas), who, TWITCH)).ok, false);
  assert.equal((await startAdd(startDeps(mas), who, "not-a-ulid")).ok, false);
  assert.equal((await startAdd(startDeps(mas), { matrixId: "@alice:elsewhere.test", sessionId: "s1" }, GOOGLE)).ok, false);
});

test("add leg 1: an ordinary authorization of the site's client — openid only, PKCE, the name filled in, the marker; bound to this session", async () => {
  const r = await startAdd(startDeps(fakeMas(world([aliceTwitch]))), { matrixId: ME, sessionId: "s1" }, GOOGLE);
  assert.ok(r.ok);
  const u = new URL(r.url);
  assert.equal(`${u.origin}${u.pathname}`, AUTHZ);
  assert.deepEqual(Object.fromEntries(u.searchParams), {
    client_id: "01JS1TE0000000000000000000", redirect_uri: "https://site.test/api/auth/mas-callback", response_type: "code", scope: "openid",
    state: r.state.state, code_challenge: "challenge-1", code_challenge_method: "S256", login_hint: `mxid:${ME}`, ...ADD_SIGN_IN_MARKER,
  });
  assert.deepEqual({ leg: r.state.leg, matrixId: r.state.matrixId, sessionId: r.state.sessionId, providerId: r.state.providerId }, { leg: 1, matrixId: ME, sessionId: "s1", providerId: GOOGLE });
  assert.ok(isAddState(r.state));
});

function cbDeps(admin: MasAdmin, o: { username?: string | null; exchange?: boolean; peek?: { status: number; location: string | null } | null } = {}) {
  const log: string[] = []; const revoked: string[] = []; const exchanged: string[] = []; const peeked: string[] = [];
  const deps: CallbackDeps = {
    ...startDeps(admin), issuer: ISSUER,
    exchange: async (code) => { exchanged.push(code); return o.exchange === false ? null : { accessToken: `at-${code}`, refreshToken: null }; },
    usernameOf: async () => (o.username === undefined ? "alice" : o.username),
    revoke: async (t) => { revoked.push(t.accessToken); },
    peek: async (url) => { peeked.push(url); return o.peek === undefined ? { status: 303, location: "/auth/login?kind=continue_authorization_grant&id=01M7GRANT00000000000000000" } : o.peek; },
    log: (l) => log.push(l),
  };
  return { deps, log, revoked, exchanged, peeked };
}
const leg1: AddState = { v: 1, leg: 1, state: "state-0-xxxxxxxxxxxxxx", verifier: "v".repeat(43), matrixId: ME, sessionId: "s1", providerId: GOOGLE };

test("add leg 1 back: the sign-in page was another account → refused, nothing changed, no leg 2, its token revoked", async () => {
  const c = cbDeps(fakeMas(world([aliceTwitch])), { username: "bob" });
  const r = await addCallback(c.deps, leg1, { code: "c1", error: null }, { matrixId: ME, sessionId: "s1" });
  assert.deepEqual(r, { redirect: addReturnPath("other_account", GOOGLE), next: null });
  assert.deepEqual(c.peeked, [], "no leg-2 grant was opened");
  assert.deepEqual(c.revoked, ["at-c1"]);
});

test("add leg 1 back: another site session (or none) in this browser → expired, the code is never exchanged", async () => {
  for (const current of [null, { matrixId: "@bob:site.test", sessionId: "s1" }, { matrixId: ME, sessionId: "s2" }]) {
    const c = cbDeps(fakeMas(world([aliceTwitch])));
    const r = await addCallback(c.deps, leg1, { code: "c1", error: null }, current);
    assert.deepEqual(r, { redirect: addReturnPath("expired", GOOGLE), next: null });
    assert.deepEqual(c.exchanged, []);
  }
});

test("add leg 1 back: a cancel, a missing code, an unreachable token endpoint, an unknown account → nothing changed", async () => {
  const cur = { matrixId: ME, sessionId: "s1" };
  assert.equal((await addCallback(cbDeps(fakeMas(world([]))).deps, leg1, { code: null, error: "access_denied" }, cur)).redirect, addReturnPath("cancelled", GOOGLE));
  assert.equal((await addCallback(cbDeps(fakeMas(world([]))).deps, leg1, { code: null, error: null }, cur)).redirect, addReturnPath("cancelled", GOOGLE));
  assert.equal((await addCallback(cbDeps(fakeMas(world([])), { exchange: false }).deps, leg1, { code: "c", error: null }, cur)).redirect, addReturnPath("unavailable", GOOGLE));
  const u = cbDeps(fakeMas(world([])), { username: null });
  assert.equal((await addCallback(u.deps, leg1, { code: "c", error: null }, cur)).redirect, addReturnPath("unavailable", GOOGLE));
  assert.deepEqual(u.peeked, []);
});

test("add leg 1 back as THIS account: leg 2 = MAS's upstream authorize for the provider, continuing a grant this server opened; new state", async () => {
  const c = cbDeps(fakeMas(world([aliceTwitch])));
  const r = await addCallback(c.deps, leg1, { code: "c1", error: null }, { matrixId: ME, sessionId: "s1" });
  assert.equal(r.redirect, `${ISSUER}upstream/authorize/${GOOGLE}?kind=continue_authorization_grant&id=01M7GRANT00000000000000000`);
  assert.ok(r.next && r.next.leg === 2 && r.next.state !== leg1.state && r.next.verifier !== leg1.verifier && r.next.providerId === GOOGLE && r.next.sessionId === "s1");
  assert.deepEqual(c.revoked, ["at-c1"], "leg 1's token only told us who signed in");
  const peeked = new URL(c.peeked[0]!);
  assert.equal(peeked.searchParams.get("scope"), "openid"); assert.equal(peeked.searchParams.get("bb_purpose"), "add_sign_in");
});

test("add leg 2 grant: only MAS's own sign-in page for a grant on the issuer is believed", () => {
  const ok = "https://matrix.site.test/auth/login?kind=continue_authorization_grant&id=01M7GRANT00000000000000000";
  assert.equal(grantFromLoginRedirect(ok, AUTHZ, ISSUER), "01M7GRANT00000000000000000");
  assert.equal(grantFromLoginRedirect("/auth/login?kind=continue_authorization_grant&id=01M7GRANT00000000000000000", AUTHZ, ISSUER), "01M7GRANT00000000000000000");
  for (const bad of [null, "https://evil.test/auth/login?kind=continue_authorization_grant&id=01M7GRANT00000000000000000",
    "https://matrix.site.test/auth/consent/01M7GRANT00000000000000000", "https://matrix.site.test/auth/login?kind=link_upstream&id=01M7GRANT00000000000000000",
    "https://matrix.site.test/auth/login?kind=continue_authorization_grant&id=../x", "https://matrix.site.test/login?kind=continue_authorization_grant&id=01M7GRANT00000000000000000"]) {
    assert.equal(grantFromLoginRedirect(bad, AUTHZ, ISSUER), null, String(bad));
  }
  const c = cbDeps(fakeMas(world([])), { peek: { status: 200, location: null } });
  return addCallback(c.deps, leg1, { code: "c", error: null }, { matrixId: ME, sessionId: "s1" }).then((r) => assert.equal(r.redirect, addReturnPath("unavailable", GOOGLE)));
});

test("add leg 1 back: the provider got linked meanwhile → already; MAS stopped offering it → not added", async () => {
  const cur = { matrixId: ME, sessionId: "s1" };
  assert.equal((await addCallback(cbDeps(fakeMas(world([aliceGoogle]))).deps, leg1, { code: "c", error: null }, cur)).redirect, addReturnPath("already", GOOGLE));
  assert.equal((await addCallback(cbDeps(fakeMas(world([], { providers: [{ id: TWITCH, name: "Twitch" }] }))).deps, leg1, { code: "c", error: null }, cur)).redirect, addReturnPath("not_added", GOOGLE));
});

const leg2: AddState = { ...leg1, leg: 2, state: "state-9-xxxxxxxxxxxxxx" };
test("add leg 2 back: linked to THIS account → added; not there → not added; another account → said, never 'added'", async () => {
  const cur = { matrixId: ME, sessionId: "s1" };
  const lines: string[] = [];
  const c = cbDeps(fakeMas(world([aliceTwitch, aliceGoogle])));
  c.deps.log = (l) => lines.push(l);
  assert.deepEqual(await addCallback(c.deps, leg2, { code: "c", error: null }, cur), { redirect: addReturnPath("added", GOOGLE), next: null });
  assert.deepEqual(lines, [`[sign-in-ways] added account=${ME} provider=${GOOGLE}`]);
  assert.equal((await addCallback(cbDeps(fakeMas(world([aliceTwitch]))).deps, leg2, { code: "c", error: null }, cur)).redirect, addReturnPath("not_added", GOOGLE));
  assert.equal((await addCallback(cbDeps(fakeMas(world([aliceGoogle])), { username: "bob" }).deps, leg2, { code: "c", error: null }, cur)).redirect, addReturnPath("other_account_linked", GOOGLE));
});

test("add RESTART: an add in flight survives a web restart — its state is the sealed cookie, nothing in memory", async () => {
  const secrets = ["one-secret-for-the-test-only-000000"];
  const raw = sealState(ADD_PURPOSE, leg1, secrets);
  // A fresh process: only the cookie and the secret.
  const opened = openState(ADD_PURPOSE, raw, secrets, 600_000);
  assert.ok(isAddState(opened));
  const r = await addCallback(cbDeps(fakeMas(world([aliceTwitch]))).deps, opened, { code: "c", error: null }, { matrixId: ME, sessionId: "s1" });
  assert.match(r.redirect, /upstream\/authorize\//);
  // Another purpose's cookie, a forged one, an old one: no add.
  assert.equal(openState(ADD_PURPOSE, sealState("link discord", leg1, secrets), secrets, 600_000), null);
  // Forged = the MAC's FIRST character swapped. Never the last: a 32-byte MAC is 43 base64url
  // characters and the last carries only 4 bits, so "A" → "B" there decodes to the SAME bytes — a
  // cookie that is not forged at all, in one seal of sixteen (CI run 44643612302 went red on it).
  const forged = raw.replace(/\.([^.])([^.]*)$/, (_m, c: string, rest: string) => `.${c === "A" ? "B" : "A"}${rest}`);
  assert.notEqual(forged, raw);
  assert.equal(openState(ADD_PURPOSE, forged, secrets, 600_000), null);
  assert.equal(openState(ADD_PURPOSE, sealState(ADD_PURPOSE, leg1, secrets, Date.now() - 601_000), secrets, 600_000), null);
});

test("add RETRY: after a failed leg the next press starts from scratch (a new state); the old leg cannot be replayed", async () => {
  const mas = fakeMas(world([aliceTwitch]));
  const deps = startDeps(mas);
  const x = await startAdd(deps, { matrixId: ME, sessionId: "s1" }, GOOGLE);
  const y = await startAdd(deps, { matrixId: ME, sessionId: "s1" }, GOOGLE);
  assert.ok(x.ok && y.ok && x.state.state !== y.state.state, "two presses, two states");
  // The callback route deletes the cookie before the leg runs (source below): a replayed callback finds none.
});

test("the helpers' shapes", () => {
  assert.equal(ownLocalpart(ME, SERVER), "alice");
  assert.equal(ownLocalpart("@alice:site.test.evil", SERVER), null);
  assert.equal(upstreamAuthorizeUrl("https://m.test/auth", GOOGLE, "01M7GRANT00000000000000000"), `https://m.test/auth/upstream/authorize/${GOOGLE}?kind=continue_authorization_grant&id=01M7GRANT00000000000000000`);
  assert.equal(addReturnPath("added", "../x"), "/?signin_way=added");
  assert.match(addAuthorizeUrl(AUTHZ, { clientId: "c", redirectUri: "r", state: "s", challenge: "h", matrixId: ME }), /bb_purpose=add_sign_in/);
});

// ── Delete my account: the sign-in links go with it ──────────────────────────────────────────
test("delete my account: deactivated, then its own sign-in links removed — a person returning through the provider starts clean", async () => {
  const w = world([aliceTwitch, aliceGoogle, bobTwitch]); const mas = fakeMas(w);
  assert.deepEqual(await eraseMatrixAccount(ME, mas, SERVER), { ok: true });
  assert.equal(w.users.alice!.deactivated, true);
  assert.deepEqual(mas.deleted.sort(), [L1, L2].sort());
  assert.deepEqual(w.links, [bobTwitch], "nobody else's link is touched");
  const deact = mas.calls.findIndex((c) => c.endsWith("/deactivate")); const firstDelete = mas.calls.findIndex((c) => c.startsWith("DELETE"));
  assert.ok(deact >= 0 && deact < firstDelete, "deactivated first: a failure after it never leaves a live account without its links");
});

test("delete my account: a MAS that ignores filter[user] still only loses THIS account's links — nobody else's sign-in goes with it", async () => {
  const w = world([aliceTwitch, aliceGoogle, bobTwitch], { ignoresUserFilter: true }); const mas = fakeMas(w);
  assert.deepEqual(await eraseMatrixAccount(ME, mas, SERVER), { ok: true });
  assert.deepEqual(mas.deleted.sort(), [L1, L2].sort());
  assert.deepEqual(w.links, [bobTwitch]);
});

test("delete my account RETRY: a failed link removal is the erase's failure (the hourly retry runs it again); the retry skips the deactivation and finishes", async () => {
  const w = world([aliceTwitch, aliceGoogle], { failDelete: true }); const mas = fakeMas(w);
  const first = await eraseMatrixAccount(ME, mas, SERVER);
  assert.equal(first.ok, false);
  assert.equal(w.users.alice!.deactivated, true);
  w.failDelete = false;
  const before = mas.calls.length;
  assert.deepEqual(await eraseMatrixAccount(ME, mas, SERVER), { ok: true });
  assert.equal(mas.calls.slice(before).some((c) => c.endsWith("/deactivate")), false);
  assert.deepEqual(w.links, []);
  // A failed deactivation removes no link (the account is still live).
  const w2 = world([aliceTwitch], { failDeactivate: true }); const mas2 = fakeMas(w2);
  assert.equal((await eraseMatrixAccount(ME, mas2, SERVER)).ok, false);
  assert.deepEqual(mas2.deleted, []);
});

test("amnesty: an account deleted before this removed links — its links go only while MAS shows it deactivated, and only its own", async () => {
  // Deactivated (deleted earlier): its links go; Bob's stays even from a MAS that ignores filter[user].
  let w = world([aliceTwitch, aliceGoogle, bobTwitch], { ignoresUserFilter: true, users: { alice: { id: ALICE, deactivated: true }, bob: { id: BOB } } });
  let mas = fakeMas(w);
  assert.deepEqual(await removeLinksOfDeletedAccount(ME, mas, SERVER), { ok: true });
  assert.deepEqual(w.links, [bobTwitch]);
  assert.equal(mas.calls.some((c) => c.endsWith("/deactivate")), false, "the amnesty never deactivates anyone");
  // Live account (a row that names an account MAS still has active): refused, nothing removed.
  w = world([aliceTwitch], {}); mas = fakeMas(w);
  assert.deepEqual(await removeLinksOfDeletedAccount(ME, mas, SERVER), { ok: false, code: "still_active" });
  assert.deepEqual(mas.deleted, []);
  // No such account, or another server's: nothing to do.
  assert.deepEqual(await removeLinksOfDeletedAccount("@nobody:site.test", fakeMas(world([])), SERVER), { ok: true });
  assert.deepEqual(await removeLinksOfDeletedAccount("@alice:elsewhere.test", fakeMas(world([aliceTwitch])), SERVER), { ok: true });
});

// ── wiring (source) ───────────────────────────────────────────────────────────────────────────
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
test("wiring: the sign-in callback hands an add's leg over BEFORE its own error handling; the leg's cookie is one use", () => {
  const cb = src("../api/auth/mas-callback/route.ts");
  const hand = cb.indexOf("const addLeg = await finishAddLeg(stateParam, code, error, {");
  assert.ok(hand > 0 && hand < cb.indexOf('if (error) return NextResponse.redirect'), "an add's cancel is the add's, not a sign-in error");
  const leg = src("./signinWaysCallback.ts");
  const clear = leg.indexOf('jar.set(c.name, "", { ...c.options, maxAge: 0 });');
  assert.ok(clear > 0 && clear < leg.indexOf("addCallback(await callbackDeps(tokens)"), "the cookie goes before the leg runs");
  assert.match(leg, /if \(!isAddState\(st\) \|\| st\.state !== stateParam\) return null;/);
});

test("wiring: the route — same-origin writes, the session's own account only, a limit per account, a recent sign-in to add AND to remove", () => {
  const r = src("../api/me/sign-in-ways/route.ts");
  for (const verb of ["POST", "DELETE"]) {
    const body = r.slice(r.indexOf(`export async function ${verb}`));
    const head = body.slice(0, body.indexOf("\n}\n"));
    assert.match(head, /if \(!sameOriginRequest\(req\.headers\)\)/, verb);
    assert.match(head, /isLimited\(/, verb);
    assert.doesNotMatch(head, /body\?\.(matrixId|userId|account)/, `${verb} takes no account from the body`);
  }
  const del = r.slice(r.indexOf("export async function DELETE"));
  assert.ok(del.indexOf("sessionIsFresh(") > 0 && del.indexOf("sessionIsFresh(") < del.indexOf("removeWay("), "the fresh sign-in is checked before a removal");
  // Review S2: an ADD is the more lasting change (it survives a sign-out and a password change).
  const post = r.slice(r.indexOf("export async function POST"), r.indexOf("export async function DELETE"));
  assert.ok(post.indexOf("sessionIsFresh(") > 0 && post.indexOf("sessionIsFresh(") < post.indexOf("startAdd("), "the fresh sign-in is checked before an add starts");
  assert.ok(post.indexOf("sessionIsFresh(") < post.indexOf("cookies()"), "and before any add state is sealed");
  const ui = src("../components/MatrixSettings/SignInWaysSection.tsx");
  assert.match(ui, /disabled=\{busy !== null \|\| !data\.fresh\} onClick=\{\(\) => void add\(w\)\}/, "Add waits for a recent sign-in on the page too");
  // Task 104: a state label and the way to it, not a sentence.
  assert.match(ui, /<StateLabel>Needs a recent sign-in<\/StateLabel>\s*<a className="[^"]*" href="\/auth\/signin">Sign in again<\/a>/);
});

// Vacuity anchor: the scans above read these exact files (a move fails here, not silently).
test("vacuity anchor: scanned files exist", () => {
  for (const f of ["../api/auth/mas-callback/route.ts", "./signinWaysCallback.ts", "../api/me/sign-in-ways/route.ts"]) assert.ok(src(f).length > 200, f);
});
