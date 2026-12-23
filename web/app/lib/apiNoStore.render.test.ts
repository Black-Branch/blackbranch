// A browser may hand a page an answer it kept for a GET at a fixed address when the route sent no
// Cache-Control (Firefox on a restored tab): an old balance, an old Matrix token, a 200 hiding the
// 401 that ends a session. getJson asks with `cache: "no-store"` unless its caller says otherwise;
// the routes that cache on purpose (the emote catalog and its meta) opt back in at the call.
// Every case drives the real module against a stubbed fetch and reads the init it was handed.
// Run: node --test app/lib/apiNoStore.render.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, mountHook, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { getJson } from "./http.ts";
import { refreshCoinBalance } from "./useCoinBalance.ts";
import { refreshStorePrices } from "./useStorePrices.ts";
const { useEmotes } = await import("./useEmotes.ts");
const { useEmoteChannelName } = await import("./useEmoteMeta.ts");

type Call = { url: string; init: RequestInit | undefined };
const realFetch = (globalThis as unknown as { fetch: unknown }).fetch;
afterEach(() => { (globalThis as unknown as { fetch: unknown }).fetch = realFetch; });

function recordFetch(body: unknown = {}): Call[] {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  };
  return calls;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const callTo = (calls: Call[], url: string) => {
  const c = calls.find((x) => x.url === url);
  assert.ok(c, `no fetch to ${url}; saw ${calls.map((x) => x.url).join(", ") || "none"}`);
  return c;
};

test("getJson asks with no-store when the caller names no cache", async () => {
  const calls = recordFetch({ ok: 1 });
  assert.deepEqual(await getJson("/api/me/settings"), { ok: 1 });
  assert.deepEqual(calls, [{ url: "/api/me/settings", init: { cache: "no-store" } }]);
});

test("getJson keeps the caller's cache and leaves every other init field as given", async () => {
  const calls = recordFetch();
  const signal = new AbortController().signal;
  const headers = { "x-test": "1" };
  await getJson("/api/a", { cache: "default", headers, signal, credentials: "same-origin" });
  await getJson("/api/b", { headers, signal });
  const [first, second] = calls;
  assert.equal(calls.length, 2);
  assert.deepEqual(first?.init, { cache: "default", headers, signal, credentials: "same-origin" });
  assert.deepEqual(second?.init, { cache: "no-store", headers, signal });
  assert.ok(second?.init?.signal === signal, "the same signal object, not a copy");
});

test("the emote catalog and its meta keep the browser cache their routes ask for", async () => {
  resetStorage();
  const calls = recordFetch();
  const a = await mountHook(() => useEmotes());
  const b = await mountHook(() => useEmoteChannelName());
  await a.act(async () => { await tick(); });
  assert.equal(callTo(calls, "/api/emotes").init?.cache, "default");
  assert.equal(callTo(calls, "/api/emotes/meta").init?.cache, "default");
  await a.unmount();
  await b.unmount();
});

test("the Matrix token the provider asks for on mount is fetched fresh", async () => {
  const calls = recordFetch();
  const { MatrixClientProvider } = await import("./MatrixClientContext.tsx");
  const { createRoot } = await import("react-dom/client");
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(MatrixClientProvider, null, null)); });
  await act(async () => { await tick(); });
  assert.equal(callTo(calls, "/api/matrix/token").init?.cache, "no-store");
  await act(async () => { root.unmount(); });
  host.remove();
});

test("the coin balance and the store prices are fetched fresh", async () => {
  const calls = recordFetch({ balance: 5, earned: 1, prices: { sticker: 10 }, e: 100 });
  refreshCoinBalance();
  refreshStorePrices();
  await tick();
  assert.equal(callTo(calls, "/api/points/balance").init?.cache, "no-store");
  assert.equal(callTo(calls, "/api/store/prices").init?.cache, "no-store");
});
