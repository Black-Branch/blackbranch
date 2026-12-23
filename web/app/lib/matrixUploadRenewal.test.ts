// A picture attached in the moment the access token is refused (it expired while the tab slept, or
// another tab's renewal rotated it) used to fail once with no renewal: matrix-js-sdk sends uploads
// with XMLHttpRequest, past the fetch function that renews every other request (renewingFetch).
// renewingUpload gives uploads the same renewal.
//
// These are REAL executions of matrix-js-sdk 45.2's upload path. Node has no XMLHttpRequest, and
// without one the SDK sends uploads through the fetch function instead; so this file installs a
// minimal XMLHttpRequest on globalThis, which puts the SDK on the branch a browser takes
// (uploadContent → withTokenRefresh → uploadContentXhr). Every test also asserts that no upload
// went through fetch. The clients are made by createRenewingClient, the function the site's client
// is made with, so these also prove its wiring (they replace a test that read that wiring's source).
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createClient, HttpApiEvent, MatrixError } from "matrix-js-sdk";
import { createRenewingClient, type FreshToken } from "./matrixTokenRefresh.ts";

const HS = "https://hs.test";

/** The homeserver: accepts exactly the tokens in `live`; records each upload's token, in order. */
const server = { live: new Set<string>(), uploads: [] as string[], stored: 0, fetchUploads: 0, tooLarge: false };

function answer(token: string): { status: number; body: string } {
  if (server.tooLarge) return { status: 413, body: JSON.stringify({ errcode: "M_TOO_LARGE", error: "too large" }) };
  if (!server.live.has(token)) {
    return { status: 401, body: JSON.stringify({ errcode: "M_UNKNOWN_TOKEN", error: "Token is not active", soft_logout: false }) };
  }
  server.stored++;
  return { status: 200, body: JSON.stringify({ content_uri: `mxc://hs.test/m${server.stored}` }) };
}

/** Just what the SDK's XHR upload uses; answers in a later task, as a browser's network does. */
class FakeXhr {
  static DONE = 4;
  readyState = 0;
  status = 0;
  statusText = "";
  responseText = "";
  responseURL = "";
  onreadystatechange: (() => void) | null = null;
  upload: { onprogress: ((ev: { loaded: number; total: number }) => void) | null } = { onprogress: null };
  private token = "";
  private aborted = false;
  open(_method: string, url: string) { this.responseURL = url; }
  setRequestHeader(name: string, value: string) {
    if (name.toLowerCase() === "authorization") this.token = value.replace(/^Bearer /, "");
  }
  getResponseHeader(name: string) { return name.toLowerCase() === "content-type" ? "application/json" : null; }
  getAllResponseHeaders() { return "content-type: application/json\r\n"; }
  abort() { this.aborted = true; }
  send() {
    const token = this.token;
    server.uploads.push(token);
    setTimeout(() => {
      if (this.aborted) return;
      const r = answer(token);
      this.status = r.status;
      this.responseText = r.body;
      this.readyState = FakeXhr.DONE;
      this.onreadystatechange?.();
    }, 1);
  }
}
const g = globalThis as { XMLHttpRequest?: unknown };
const hadXhr = "XMLHttpRequest" in g;
g.XMLHttpRequest = FakeXhr;
after(() => { if (!hadXhr) delete g.XMLHttpRequest; });

/** Every other request: the fetch path. Only /sync is answered; an upload here would be counted. */
const hsFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input)).pathname;
  if (path.endsWith("/upload")) server.fetchUploads++;
  const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
  const r = server.live.has(token) ? { status: 200, body: JSON.stringify({ next_batch: "s1" }) } : answer(token);
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

function reset(live: string[]) {
  server.live = new Set(live);
  server.uploads = [];
  server.stored = 0;
  server.fetchUploads = 0;
  server.tooLarge = false;
}

/** The site's token endpoint, deduped as MatrixClientContext's is: callers at once share one call. */
function siteTokens(answers: (FreshToken | null)[], delayMs = 5) {
  let calls = 0;
  let inFlight: Promise<FreshToken | null> | null = null;
  const fetchFresh = () => inFlight ??= (async () => {
    calls++;
    await new Promise((r) => setTimeout(r, delayMs));
    inFlight = null;
    return answers.shift() ?? null;
  })();
  return { fetchFresh, calls: () => calls };
}

/** A client made by the function MatrixClientContext makes it with, over the fake homeserver. */
function client(site: ReturnType<typeof siteTokens>) {
  const fresh: FreshToken[] = [];
  const c = createRenewingClient(createClient, { baseUrl: HS, accessToken: "A", userId: "@casey:hs.test", deviceId: "D" },
    { fetchFresh: site.fetchFresh, onFresh: (f) => { fresh.push(f); } }, hsFetch);
  let loggedOut = 0;
  c.on(HttpApiEvent.SessionLoggedOut, () => { loggedOut++; });
  const upload = (name = "a.png") => c.uploadContent(new Blob(["picture"], { type: "image/png" }), { name, type: "image/png" });
  const sync = () => c.http.authedRequest("GET" as never, "/sync");
  return { c, upload, sync, fresh, loggedOut: () => loggedOut };
}

const refusedToken = (e: unknown) => e instanceof MatrixError && e.errcode === "M_UNKNOWN_TOKEN";

test("the defect: without renewal, the SDK's own XHR upload fails on the first refused token", async () => {
  reset(["B"]);
  const c = createClient({ baseUrl: HS, accessToken: "A", userId: "@casey:hs.test", deviceId: "D", fetchFn: hsFetch });
  let out = 0;
  c.on(HttpApiEvent.SessionLoggedOut, () => { out++; });
  await assert.rejects(c.uploadContent(new Blob(["picture"]), { name: "a.png", type: "image/png" }), refusedToken);
  assert.deepEqual(server.uploads, ["A"], "sent once, by XHR, and never renewed");
  assert.equal(server.fetchUploads, 0);
  assert.equal(out, 1, "the SDK emits its logged-out event (nothing in the site listens to it)");
  assert.equal(c.getAccessToken(), "A", "the event changes no client state");
});

test("refused upload → one site call → one retry → the picture is uploaded", async () => {
  reset(["B"]);
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }]);
  const m = client(site);
  assert.deepEqual(await m.upload(), { content_uri: "mxc://hs.test/m1" });
  assert.deepEqual(server.uploads, ["A", "B"]);
  assert.equal(server.stored, 1, "stored once: the refused try stored nothing");
  assert.equal(server.fetchUploads, 0, "the browser's path: XHR, not fetch");
  assert.equal(site.calls(), 1);
  assert.equal(m.c.getAccessToken(), "B", "later requests carry the new token");
  assert.deepEqual(m.fresh, [{ accessToken: "B", expiresAt: 1 }], "the timed renewal is re-armed from the new expiry");
  assert.deepEqual(await m.sync(), { next_batch: "s1" }, "not signed out: the client carries on");
});

test("token already changed under the upload: resent with the client's token, without asking the site", async () => {
  reset(["B"]);
  const site = siteTokens([]);
  const m = client(site);
  const up = m.upload();
  while (server.uploads.length === 0) await new Promise((r) => setImmediate(r)); // sent with A
  m.c.setAccessToken("B"); // the timed renewal, or another request, renewed while the upload was out
  assert.deepEqual(await up, { content_uri: "mxc://hs.test/m1" });
  assert.deepEqual(server.uploads, ["A", "B"]);
  assert.equal(site.calls(), 0);
  assert.equal(m.loggedOut(), 0);
});

test("the site answers the very token that was refused: the upload fails, nothing else changes", async () => {
  reset([]);
  const site = siteTokens([{ accessToken: "A", expiresAt: 1 }]);
  const m = client(site);
  await assert.rejects(m.upload(), refusedToken);
  assert.deepEqual(server.uploads, ["A"], "the refused token is not sent again");
  assert.equal(site.calls(), 1);
  assert.deepEqual(m.fresh, []);
  assert.equal(m.c.getAccessToken(), "A");
  assert.equal(m.c.isLoggedIn(), true, "no sign-out: the client keeps its session");
});

test("site unreachable: the upload fails, no sign-out; the next upload renews and goes through", async () => {
  reset(["B"]);
  const site = siteTokens([null, { accessToken: "B", expiresAt: 1 }]);
  const m = client(site);
  await assert.rejects(m.upload(), refusedToken);
  assert.deepEqual(server.uploads, ["A"]);
  assert.equal(m.c.getAccessToken(), "A");
  assert.equal(m.c.isLoggedIn(), true);
  assert.deepEqual(await m.upload(), { content_uri: "mxc://hs.test/m1" }, "the same client, once the site answers");
  assert.equal(site.calls(), 2);
});

test("the retry refused too: fails once, one site call, no loop", async () => {
  reset([]);
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }, { accessToken: "C", expiresAt: 2 }]);
  const m = client(site);
  await assert.rejects(m.upload(), refusedToken);
  assert.deepEqual(server.uploads, ["A", "B"]);
  assert.equal(site.calls(), 1);
  assert.equal(m.c.getAccessToken(), "B");
});

test("two uploads refused together share ONE site call, and each is stored once", async () => {
  reset(["B"]);
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }], 20);
  const m = client(site);
  const got = await Promise.all([m.upload("a.png"), m.upload("b.png")]);
  assert.deepEqual(got.map((r) => r.content_uri).sort(), ["mxc://hs.test/m1", "mxc://hs.test/m2"]);
  assert.equal(site.calls(), 1);
  assert.equal(server.stored, 2);
  assert.deepEqual([...server.uploads].sort(), ["A", "A", "B", "B"]);
  assert.equal(server.fetchUploads, 0);
});

test("the client's fetch carries both corrections: a refused token is renewed, and a refused key batch is marked done", async () => {
  const sent: string[] = [];
  const keysServer = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    sent.push(`${token} ${String(init?.body)}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (token !== "B") return json(401, { errcode: "M_UNKNOWN_TOKEN", error: "Token is not active" });
    if (init?.body === "{}") return json(200, { one_time_key_counts: { signed_curve25519: 500 } });
    return json(400, { errcode: "M_TOO_LARGE", error: "too many one-time keys" });
  }) as typeof fetch;
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }]);
  const c = createRenewingClient(createClient, { baseUrl: HS, accessToken: "A", userId: "@casey:hs.test", deviceId: "D" },
    { fetchFresh: site.fetchFresh, onFresh: () => {} }, keysServer);
  const batch = JSON.stringify({ one_time_keys: { "signed_curve25519:AAAA": { key: "k" } } });
  const res = await c.http.authedRequest("POST" as never, "/keys/upload", {}, batch);
  assert.deepEqual(res, { one_time_key_counts: { signed_curve25519: 500 } });
  // The counts request reuses the batch's headers (token A); the renewal resends it with B unasked.
  assert.deepEqual(sent, [`A ${batch}`, `B ${batch}`, "A {}", "B {}"]);
  assert.equal(site.calls(), 1);
});

test("an upload refused for anything but its token fails as before: no site call, no retry", async () => {
  reset(["A"]);
  server.tooLarge = true;
  const site = siteTokens([{ accessToken: "B", expiresAt: 1 }]);
  const m = client(site);
  await assert.rejects(m.upload(), (e: unknown) => e instanceof MatrixError && e.errcode === "M_TOO_LARGE");
  assert.deepEqual(server.uploads, ["A"]);
  assert.equal(site.calls(), 0);
});
