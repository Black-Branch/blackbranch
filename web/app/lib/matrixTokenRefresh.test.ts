// Ticket #194: one expired or replaced access token stopped the community for good. matrix-js-sdk
// answers M_UNKNOWN_TOKEN by ending the session (SessionLoggedOut) and stopping its sync loop unless
// it can renew the token itself — which, since 43, needs the refresh token in the browser. The site
// keeps the refresh token server-side, so the renewal lives in the client's fetch (renewingFetch).
//
// The SDK tests below are REAL executions of matrix-js-sdk's request path (createClient →
// http.authedRequest → withTokenRefresh → fetchFn) against a fake homeserver, not a model of it.
import test from "node:test";
import assert from "node:assert/strict";
import { createClient, ConnectionError, HttpApiEvent, MatrixError } from "matrix-js-sdk";
import { renewingFetch, type FreshToken } from "./matrixTokenRefresh.ts";

const HS = "https://hs.test";
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const unknownToken = () => new Response(JSON.stringify({ errcode: "M_UNKNOWN_TOKEN", error: "Token is not active", soft_logout: false }), { status: 401, headers: { "content-type": "application/json" } });

/** A homeserver that accepts exactly the tokens in `live`, recording which token each request carried. */
function homeserver(live: Set<string>) {
  const seen: string[] = [];
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    seen.push(`${new URL(String(input)).pathname} ${token}`);
    return live.has(token) ? ok({ next_batch: "s1" }) : unknownToken();
  };
  return { fetchFn: fetchFn as typeof fetch, seen };
}

/** The site's token endpoint: hands out `answers` in turn (null = no answer), counting calls. */
function siteTokens(answers: (FreshToken | null)[]) {
  let calls = 0;
  return { fetch: async () => { calls++; return answers.shift() ?? null; }, calls: () => calls };
}

/** A client built the way MatrixClientContext builds it: no refresh token, renewal in the fetch. */
function client(hs: ReturnType<typeof homeserver>, fetchFresh: () => Promise<FreshToken | null>) {
  const fresh: FreshToken[] = [];
  const loggedOut: MatrixError[] = [];
  const own: { c?: ReturnType<typeof createClient> } = {};
  const c = own.c = createClient({
    baseUrl: HS, accessToken: "A", userId: "@casey:hs.test", deviceId: "D",
    fetchFn: renewingFetch({
      fetchFresh,
      current: () => own.c!.getAccessToken(),
      onFresh: (f) => { own.c!.setAccessToken(f.accessToken); fresh.push(f); },
    }, hs.fetchFn),
  });
  c.on(HttpApiEvent.SessionLoggedOut, (e) => loggedOut.push(e));
  const sync = () => c.http.authedRequest("GET" as never, "/sync");
  return { c, sync, fresh, loggedOut };
}

test("the defect: a 45.x client with no refresh token ends the session on the first refused token", async () => {
  const hs = homeserver(new Set(["B"]));
  const c = createClient({ baseUrl: HS, accessToken: "A", userId: "@casey:hs.test", deviceId: "D", fetchFn: hs.fetchFn });
  let out = 0;
  c.on(HttpApiEvent.SessionLoggedOut, () => { out++; });
  await assert.rejects(c.http.authedRequest("GET" as never, "/sync"), (e: unknown) => e instanceof MatrixError && e.errcode === "M_UNKNOWN_TOKEN");
  assert.equal(out, 1);
});

test("renewed: a request refused for its token is resent once with the site's token and succeeds", async () => {
  const hs = homeserver(new Set(["B"]));
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }]);
  const m = client(hs, site.fetch);
  assert.deepEqual(await m.sync(), { next_batch: "s1" });
  assert.deepEqual(hs.seen, ["/_matrix/client/v3/sync A", "/_matrix/client/v3/sync B"]);
  assert.equal(m.c.getAccessToken(), "B", "later requests carry the new token");
  assert.deepEqual(m.fresh, [{ accessToken: "B", expiresAt: 1 }], "the timed renewal is re-armed from the new expiry");
  assert.equal(site.calls(), 1);
  assert.equal(m.loggedOut.length, 0);
});

test("renewed again later: the token is rotated a second time and the client recovers again", async () => {
  const live = new Set(["B"]);
  const hs = homeserver(live);
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }, { accessToken: "C", expiresAt: 2 }]);
  const m = client(hs, site.fetch);
  await m.sync();
  live.clear(); live.add("C"); // MAS revokes B the moment anything refreshes this session
  assert.deepEqual(await m.sync(), { next_batch: "s1" });
  assert.equal(m.c.getAccessToken(), "C");
  assert.equal(site.calls(), 2);
});

test("ended: the site still holds the refused token, so the original 401 goes back and the SDK ends the session", async () => {
  const hs = homeserver(new Set());
  const site = siteTokens([{ accessToken: "A", expiresAt: 1 }, { accessToken: "A", expiresAt: 1 }]);
  const m = client(hs, site.fetch);
  await assert.rejects(m.sync(), (e: unknown) => e instanceof MatrixError && e.errcode === "M_UNKNOWN_TOKEN");
  assert.equal(hs.seen.length, 1, "the refused token is never sent again");
  assert.equal(m.loggedOut.length, 1, "the session ends as it did with the old refresh function");
  assert.deepEqual(m.fresh, []);
});

test("site unreachable: a network error, which the SDK retries — never a sign-out; the next try renews", async () => {
  const hs = homeserver(new Set(["B"]));
  const site = siteTokens([null, { accessToken: "B", expiresAt: 1 }]);
  const m = client(hs, site.fetch);
  await assert.rejects(m.sync(), (e: unknown) => e instanceof ConnectionError);
  assert.equal(m.loggedOut.length, 0, "no SessionLoggedOut: the sync loop keeps trying");
  assert.equal(m.c.getAccessToken(), "A");
  assert.deepEqual(await m.sync(), { next_batch: "s1" }, "once the site answers, the same client carries on");
  assert.equal(m.c.getAccessToken(), "B");
});

test("two refused at once make ONE call to the site (the site's fetch is deduped), and both go through", async () => {
  const hs = homeserver(new Set(["B"]));
  let calls = 0;
  let inFlight: Promise<FreshToken | null> | null = null;
  const fetchFresh = () => inFlight ??= (async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    return { accessToken: "B", expiresAt: 1 };
  })();
  const m = client(hs, fetchFresh);
  const both = await Promise.all([m.sync(), m.c.http.authedRequest("GET" as never, "/joined_rooms")]);
  assert.deepEqual(both, [{ next_batch: "s1" }, { next_batch: "s1" }]);
  assert.equal(calls, 1);
  assert.equal(m.loggedOut.length, 0);
});

test("a request refused AFTER another one renewed is resent with the client's token, without asking the site", async () => {
  const hs = homeserver(new Set(["B"]));
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }]);
  const m = client(hs, site.fetch);
  await m.sync();
  // A request that left with A before the renewal and is answered after it.
  const late = renewingFetch({ fetchFresh: site.fetch, current: () => m.c.getAccessToken(), onFresh: () => assert.fail("no renewal") }, hs.fetchFn);
  const res = await late(`${HS}/_matrix/client/v3/sync`, { headers: { Authorization: "Bearer A" } });
  assert.equal(res.status, 200);
  assert.equal(site.calls(), 1);
});

test("resent once: a fresh token the homeserver refuses too is a network error, not a loop of site calls", async () => {
  const hs = homeserver(new Set());
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }, { accessToken: "C", expiresAt: 2 }, { accessToken: "D", expiresAt: 3 }]);
  const m = client(hs, site.fetch);
  await assert.rejects(m.sync(), (e: unknown) => e instanceof ConnectionError);
  assert.deepEqual(hs.seen, ["/_matrix/client/v3/sync A", "/_matrix/client/v3/sync B"]);
  assert.equal(site.calls(), 1);
  assert.equal(m.loggedOut.length, 0);
});

test("the timed renewal sets the new token while a refused /sync waits on the same site fetch: the sync goes through with it", async () => {
  // The site's fetch is deduped (MatrixClientContext fetchFreshToken): its refresh revokes A on the
  // account server at once, and its answer B arrives a moment later. The timed renewal's
  // continuation awaits that same fetch and sets B on the client first.
  const live = new Set(["A"]);
  const hs = homeserver(live);
  let inFlight: Promise<FreshToken | null> | null = null;
  const fetchFresh = () => inFlight ??= (async () => {
    live.delete("A"); live.add("B");
    await new Promise((r) => setTimeout(r, 30));
    return { accessToken: "B", expiresAt: 1 };
  })();
  const m = client(hs, fetchFresh);
  const timer = (async () => { const f = await fetchFresh(); if (f) m.c.setAccessToken(f.accessToken); })();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await m.sync(), { next_batch: "s1" });
  await timer;
  assert.equal(hs.seen.at(-1), "/_matrix/client/v3/sync B");
  assert.equal(m.c.getAccessToken(), "B");
  assert.equal(m.loggedOut.length, 0);
});

test("anything that is not a refused token passes through untouched", async () => {
  const hs = homeserver(new Set());
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }]);
  const f = renewingFetch({ fetchFresh: site.fetch, current: () => "A", onFresh: () => assert.fail("no renewal") }, hs.fetchFn);
  assert.equal((await f(`${HS}/_matrix/client/v3/login`, {})).status, 401, "no token on the request: nothing to renew");
  const other = renewingFetch({ fetchFresh: site.fetch, current: () => "A", onFresh: () => assert.fail("no renewal") },
    (async () => new Response(JSON.stringify({ errcode: "M_MISSING_TOKEN" }), { status: 401 })) as typeof fetch);
  assert.equal((await other(`${HS}/_matrix/client/v3/sync`, { headers: { Authorization: "Bearer A" } })).status, 401);
  assert.equal(site.calls(), 0);
});
