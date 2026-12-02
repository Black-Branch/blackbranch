// The person's layout cookie as the page's REAL settings hydrator leaves it (task 102, second
// review, finding 1): the hydrator runs every setting's effect on every load. With nothing saved
// under the new key (home_grid), the new cookie must not say "nothing of mine" — the server would
// then paint the site's layout and the page jump to the person's converted old one. Each case runs
// the hydrator, then compares what the SERVER would paint from the cookies with what the client
// draws, and says which cookies exist.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/home/homeLayoutHydrate.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { dom, mountHook, act, resetStorage } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
(globalThis as unknown as { Event: unknown; CustomEvent: unknown }).Event = dom.window.Event;
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const { default: SettingsHydrator } = await import("../../components/SettingsHydrator.tsx");
const { useHomeLayout } = await import("./useHomeLayout.ts");
const { HomeLayoutSeed } = await import("./HomeLayoutSeed.tsx");
const { homeLayoutFromCookies } = await import("../../lib/homeLayoutCookie.ts");
const { resolveLayout, serializeLayout, moveTo, productLayout } = await import("./widgetLayout.ts");

const doc = dom.window.document;
const cookies = () => Object.fromEntries(doc.cookie.split("; ").filter(Boolean).map((c) => { const i = c.indexOf("="); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
const clearCookies = () => { for (const k of Object.keys(cookies())) doc.cookie = `${k}=; path=/; max-age=0`; };
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
/** The account answers /api/me/settings with this blob (signed in), or as a visitor (null). */
function account(blob: Record<string, string> | null) {
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
    if (String(url).startsWith("/api/me/settings")) return new Response(JSON.stringify(blob ? { settings: blob, authed: true } : { settings: {}, authed: false }), { headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };
}
/** One page load: the server paints from the cookies it got; then the hydrator runs; the client
 *  draws from storage. Returns both arrangements as strings and the cookies left behind. */
async function load(site: string | null = null) {
  const serverMine = homeLayoutFromCookies((n) => cookies()[n]);
  const server = serializeLayout(resolveLayout(site, serverMine));
  const host = doc.createElement("div");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(host);
  await act(async () => { root.render(createElement(SettingsHydrator)); });
  await act(async () => { await tick(); await tick(); });
  const Seeded = ({ children }: { children: ReactNode }) => createElement(HomeLayoutSeed, { site, mine: serverMine, isAdmin: false }, children);
  const h = await mountHook(() => useHomeLayout(false), { wrapper: Seeded });
  const client = serializeLayout(h.current.layout);
  await h.unmount();
  await act(async () => root.unmount());
  return { server, client, cookies: cookies() };
}

const OLD = "1:news.w2,me,status";
const converted = serializeLayout(resolveLayout(null, OLD));

test("an old-format layout only (this device): load 1 and load 2 paint on the server what the client draws; no 'nothing of mine' cookie is ever written", async () => {
  resetStorage(); clearCookies(); account(null);
  localStorage.setItem("home_layout", OLD);
  doc.cookie = `home_layout=${encodeURIComponent(OLD)}; path=/`;
  const one = await load();
  assert.equal(one.client, converted, "vacuity: the client draws the converted old arrangement");
  assert.equal(one.server, one.client, "load 1: the server's paint is the client's");
  assert.notEqual(one.cookies.home_grid, "2:", "never 'nothing of mine' for a person who has an arrangement");
  const two = await load();
  assert.equal(two.server, two.client, "load 2: still the same (the hydrator's cookie carries it)");
  assert.equal(two.client, converted);
  assert.equal(localStorage.getItem("home_grid"), null, "the new key is not written by reading");
  assert.equal(localStorage.getItem("home_layout"), OLD, "nor the old one");
});

test("a second device that brings only the old key from the account (no cookies at all): from its second load on, server = client", async () => {
  resetStorage(); clearCookies(); account({ home_layout: OLD });
  const first = await load();
  assert.equal(first.client, converted, "vacuity: the account's old arrangement is drawn");
  const second = await load();
  assert.equal(second.server, second.client, "the cookie the hydrator left paints it on the server");
  const third = await load();
  assert.equal(third.server, third.client);
});

test("signed out with nothing saved: no new-key cookie at all (cleared, as before), and the server paints the site's layout like the client", async () => {
  resetStorage(); clearCookies(); account(null);
  const site = serializeLayout(moveTo(productLayout(), "news", "me", "before"));
  const one = await load(site);
  assert.equal(one.cookies.home_grid, undefined, "no cookie: never a one-year '2:' for every visitor");
  assert.equal(one.server, one.client);
  const two = await load(site);
  assert.equal(two.cookies.home_grid, undefined);
  assert.equal(two.server, two.client);
});

test("a saved new-key layout: its cookie is the layout; a Reset's '2:' stays only for a person who reset", async () => {
  resetStorage(); clearCookies(); account(null);
  const mine = serializeLayout(moveTo(productLayout(), "status", "me", "before"));
  localStorage.setItem("home_grid", mine);
  // (Stored here without the cookie a real write sets beside it: the first load only repairs it.)
  const one = await load();
  assert.equal(one.cookies.home_grid, mine);
  const two = await load();
  assert.equal(two.server, two.client);
  localStorage.setItem("home_grid", "");
  localStorage.setItem("home_layout", OLD);
  const reset = await load();
  assert.equal(reset.cookies.home_grid, "2:", "reset: 'nothing of mine' (never the old one back)");
  const after = await load();
  assert.equal(after.server, after.client);
  assert.equal(after.client, serializeLayout(productLayout()), "the site's (here the product's) layout, not the old one");
});

test("third review F1: local storage lost, the OLD cookie left behind — load 1 may paint it once, but the hydrator expires it, so from load 2 the server paints what the client draws (the site's), forever after", async () => {
  resetStorage(); clearCookies(); account(null);
  doc.cookie = `home_layout=${encodeURIComponent(OLD)}; path=/`;
  const one = await load();
  assert.notEqual(one.server, one.client, "vacuity: the stale old cookie paints the old arrangement on load 1");
  assert.equal(one.cookies.home_layout, undefined, "the old cookie is expired once it has nothing to mirror");
  assert.equal(one.cookies.home_grid, undefined, "and no new one is written for nothing");
  const two = await load();
  assert.equal(two.server, two.client, "load 2: server = client");
  const three = await load();
  assert.equal(three.server, three.client);
});

// ── after the lead's look: the own card's facts ride the same cookie ────────────────────────
const { homeCardFactsFromCookies } = await import("../../lib/homeLayoutCookie.ts");
const { useOwnFacts } = await import("./useOwnFacts.ts");
const { meRows, ME_ASSUMED } = await import("./cardRows.ts");
if (!(globalThis as { getComputedStyle?: unknown }).getComputedStyle) (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
const SHAPE = { stats: true, status: true, account: "half" as const };
const OWNER = "@someone:example.test";
type Lines = { bio: boolean; read: boolean };
/** One signed-in load: the server counts the own card from the cookie's facts; the real hydrator
 *  runs; the client's first frame, then the card reports what it draws. */
async function loadOwn(actual: Lines) {
  const seed = homeCardFactsFromCookies((n) => cookies()[n], OWNER);
  const server = meRows(SHAPE, false, 0, seed ?? ME_ASSUMED);
  const host = doc.createElement("div");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(host);
  await act(async () => { root.render(createElement(SettingsHydrator)); });
  await act(async () => { await tick(); await tick(); });
  // The FIRST render (what hydration draws over the server's HTML), before any effect has measured.
  let firstFacts: ReturnType<typeof useOwnFacts>["facts"] | null = null;
  const h = await mountHook(() => { const r = useOwnFacts(seed, OWNER); firstFacts ??= r.facts; return r; });
  const first = meRows(SHAPE, false, 0, firstFacts!);
  await act(async () => { h.current.report(actual); await tick(); });
  const client = meRows(SHAPE, false, 0, h.current.facts);
  const facts = h.current.facts;
  await h.unmount();
  await act(async () => root.unmount());
  return { seed, server, first, client, facts };
}

test("the lead's look 1: the own card's facts in the layout cookie (real hydrator) — no facts, both, bio only, read only, neither: the client's first frame is the server's paint, and from load 2 the server counts what the client draws", async () => {
  for (const actual of [{ bio: true, read: true }, { bio: true, read: false }, { bio: false, read: true }, { bio: false, read: false }]) {
    resetStorage(); clearCookies(); account({});
    const one = await loadOwn(actual);
    assert.equal(one.seed, null, "load 1 on this device: no facts");
    assert.equal(one.first, one.server, "the first frame is the server's paint (everything assumed)");
    assert.ok(one.server >= one.client, "assumed: never fewer rows than the card needs");
    const two = await loadOwn(actual);
    assert.deepEqual(two.seed, { ...actual, scale: 1, phoneField: false }, `${JSON.stringify(actual)}: the cookie says what the card draws`);
    assert.equal(two.first, two.server);
    assert.equal(two.client, two.server, `${JSON.stringify(actual)}: load 2, server = client`);
    const three = await loadOwn(actual);
    assert.equal(three.client, three.server);
  }
  // A bio added (or removed) after: the card re-counts at once, and the next load agrees.
  resetStorage(); clearCookies(); account({});
  await loadOwn({ bio: false, read: false });
  const added = await loadOwn({ bio: true, read: true });
  assert.deepEqual(added.seed, { bio: false, read: false, scale: 1, phoneField: false }, "the server still counts what was drawn before");
  assert.deepEqual(added.facts, { bio: true, read: true, scale: 1, phoneField: false }, "the card re-counts from what it draws now");
  assert.ok(added.client >= added.server, "a bio and a read line added: never fewer rows");
  const next = await loadOwn({ bio: true, read: true });
  assert.deepEqual(next.seed, { bio: true, read: true, scale: 1, phoneField: false }, "the next load's server knows");
  assert.equal(next.client, next.server);
});

test("the lead's look 1: the facts never disturb the layout — a full layout and its facts in one cookie read back whole, and the hydrator's mirror keeps the facts", async () => {
  resetStorage(); clearCookies(); account({});
  let full = serializeLayout(productLayout());
  while (full.length < 250) full += ".h3";
  full = full.slice(0, 256);
  localStorage.setItem("home_grid", full);
  await loadOwn({ bio: false, read: true });
  assert.equal(homeLayoutFromCookies((n) => cookies()[n]), full, "the layout, whole, beside the facts");
  assert.deepEqual(homeCardFactsFromCookies((n) => cookies()[n], OWNER), { bio: false, read: true, scale: 1, phoneField: false });
  const raw = doc.cookie.split("; ").find((c) => c.startsWith("home_grid="))!;
  assert.ok(raw.length < 4096, `one cookie well under a browser's limit: ${raw.length} bytes`);
  const again = await load();
  assert.equal(again.server, again.client, "the layout: server = client");
  assert.deepEqual(homeCardFactsFromCookies((n) => cookies()[n], OWNER), { bio: false, read: true, scale: 1, phoneField: false }, "the hydrator's mirror kept the facts");
});
