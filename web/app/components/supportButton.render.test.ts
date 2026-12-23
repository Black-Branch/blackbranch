// The player's one Support button (k, 2026-12-13): the bar under the video draws one button, and it
// opens the Support window, which holds everything the old store / Donate / Subscribe buttons
// reached. Real mounts: the bar, the click hook StreamView uses (useSupportEntry), and the window
// (SupportContent) on the kinds of site it meets — with a provider, outside payments only, and no
// provider at all. Nothing here reaches a payment: every POST is refused.
//
// Run: systemd-run --user --scope -p MemoryMax=6G --quiet node --test app/components/supportButton.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage, mountHook } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

const g = globalThis as unknown as Record<string, unknown>;
g.self ??= dom.window;
g.getComputedStyle ??= dom.window.getComputedStyle.bind(dom.window);
g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Site", "currency.name": "gem", "currency.namePlural": "gems" });

type Answer = { publishableKey: string | null; paypalClientId: string | null; supporter: unknown; subscribe: unknown };
const MONTH = { amount: 500, currency: "usd" };
const SITES: Record<"stripe" | "stripeNoSubs" | "neither", Answer> = {
  stripe: { publishableKey: "pk_test_casey", paypalClientId: null, supporter: MONTH, subscribe: MONTH },
  // Tips by card here; subscriptions sold elsewhere (money.subscribeUrl).
  stripeNoSubs: { publishableKey: "pk_test_casey", paypalClientId: null, supporter: null, subscribe: null },
  neither: { publishableKey: null, paypalClientId: null, supporter: null, subscribe: null },
};
let served: Answer = SITES.neither;
(globalThis as unknown as { fetch: unknown }).fetch = async (url: unknown, init?: RequestInit) => {
  const u = String(url);
  if ((init?.method ?? "GET") !== "GET") return new Response("refused-for-test", { status: 400 });
  const body: unknown =
    u.startsWith("/api/billing/stripe/config") ? served
    : u.startsWith("/api/billing/gifts") ? { given: [], received: [] }
    : u.startsWith("/api/me/tip-styling") ? { hideStyling: false }
    : u.startsWith("/api/me") ? { tier: null, subscriptions: [] }
    : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

const pushed: string[] = [];
const router = { push(p: string) { pushed.push(p); }, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { StreamMetaBar } = await import("./StreamMetaBar.tsx");
const { useSupportEntry } = await import("./useSupportEntry.ts");
const { default: SupportContent } = await import("./SupportContent.tsx");
const { createRoot } = await import("react-dom/client");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => act(async () => { await sleep(20); });
const withRouter = ({ children }: { children: React.ReactNode }) => React.createElement(AppRouterContext.Provider, { value: router as never }, children);

const live: (() => void)[] = [];
test.afterEach(() => { while (live.length) live.pop()!(); });
async function mount(el: React.ReactElement) {
  resetStorage();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(withRouter({ children: el })));
  live.push(() => { act(() => root.unmount()); host.remove(); });
  await settle();
  await settle();
  return host;
}
const text = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
const buttons = (host: HTMLElement) => [...host.querySelectorAll("button")];
const links = (host: HTMLElement) => [...host.querySelectorAll("a")] as HTMLAnchorElement[];

/** Listens for one window event; claims it as a mounted host does. */
function listen(name: string) {
  const seen: unknown[] = [];
  const on = (e: Event) => { e.preventDefault(); seen.push((e as CustomEvent).detail); };
  dom.window.addEventListener(name, on);
  live.push(() => dom.window.removeEventListener(name, on));
  return seen;
}

test("the bar under the video draws one Support button, and its click is the one handler", async () => {
  let clicks = 0;
  const host = await mount(React.createElement(StreamMetaBar, {
    overlay: false, hidden: false, live: true, community: null, communities: [], onPickCommunity: () => {},
    tab: "live", streamerAvatar: null, streamerName: "Casey Rivers", pfpFailed: false, setPfpFailed: () => {},
    streamTitle: "A test stream", selectedVod: null, followerCount: 3, liveViewers: 2, onSupport: () => { clicks++; },
  }));
  const labels = buttons(host).map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(labels, ["Support"], "one button: no store, Donate, Subscribe or Gift beside it");
  act(() => { buttons(host)[0]!.click(); });
  assert.equal(clicks, 1);
});

test("an install with no provider and no outside link: no button for a guest; signed in, the button stays (the store row)", async () => {
  const guest = await mountHook(() => useSupportEntry({ isSignedIn: false, donateUrl: null, subscribeUrl: "" }), { wrapper: withRouter });
  assert.equal(guest.current.open, null);
  await guest.unmount();
  const outsideOnly = await mountHook(() => useSupportEntry({ isSignedIn: false, donateUrl: null, subscribeUrl: "https://subs.example/casey" }), { wrapper: withRouter });
  assert.equal(typeof outsideOnly.current.open, "function", "an outside subscribe link is somewhere to go");
  await outsideOnly.unmount();
  const viewer = await mountHook(() => useSupportEntry({ isSignedIn: true, donateUrl: null, subscribeUrl: "" }), { wrapper: withRouter });
  assert.equal(typeof viewer.current.open, "function");
  await viewer.unmount();
  const bar = await mount(React.createElement(StreamMetaBar, {
    overlay: false, hidden: false, live: false, community: null, communities: [], onPickCommunity: () => {},
    tab: "live", streamerAvatar: null, streamerName: "Casey Rivers", pfpFailed: false, setPfpFailed: () => {},
    streamTitle: "", selectedVod: null, followerCount: 3, liveViewers: null, onSupport: null,
  }));
  assert.equal(bar.querySelector('button[aria-label="Support"]'), null, "no button that leads nowhere");
});

test("the window opened from the button on such an install: the store row, never the operator's 'Billing isn't configured'", async () => {
  served = SITES.neither;
  const host = await mount(React.createElement(SupportContent, { signedIn: true, outside: { donation: null, subscribe: null } }));
  assert.doesNotMatch(text(host), /Billing isn’t configured/);
  assert.ok(buttons(host).some((b) => text(b) === "Buy Gems"));
});

test("subscriptions sold outside: a guest gets the outside link and no sign-in line (signing in would lead to 'not available')", async () => {
  served = SITES.stripeNoSubs;
  const host = await mount(React.createElement(SupportContent, { signedIn: false, sections: ["donation"], outside: { donation: null, subscribe: "https://subs.example/casey" }, onSignIn: () => {} }));
  assert.equal(buttons(host).find((b) => text(b) === "Sign in to subscribe"), undefined);
  assert.equal(links(host).find((l) => text(l) === "Subscribe")?.getAttribute("href"), "https://subs.example/casey");
});

test("the Gift card's button wears the viewer's Gift color", async () => {
  served = SITES.stripe;
  const host = await mount(React.createElement(SupportContent, { signedIn: true }));
  const gift = buttons(host).find((b) => /^Gift /.test(text(b)));
  assert.ok(gift, "the Gift card's button");
  assert.match(gift.className, /var\(--gift-color\)/);
  assert.doesNotMatch(buttons(host).find((b) => text(b) === "Become a Supporter")!.className, /--gift-color/, "only the gift");
});

test("signed in: the click opens the whole Support window (no section) and carries the outside links", async () => {
  const seen = listen("bb:open-support");
  const h = await mountHook(() => useSupportEntry({ isSignedIn: true, donateUrl: "/donate", subscribeUrl: "https://subs.example/casey" }), { wrapper: withRouter });
  await h.act(() => h.current.open!());
  assert.deepEqual(seen, [{ outside: { donation: null, subscribe: "https://subs.example/casey" } }],
    "no section (the whole window); /donate is the site's own page, not an outside link");
  assert.equal(h.current.guestOpen, false);
  await h.unmount();
});

test("signed out: the click opens the guest window; its sign-in line parks the pending section and goes to sign-in", async () => {
  resetStorage();
  pushed.length = 0;
  const seen = listen("bb:open-support");
  const h = await mountHook(() => useSupportEntry({ isSignedIn: false, donateUrl: "https://tips.example/casey", subscribeUrl: "" }), { wrapper: withRouter });
  await h.act(() => h.current.open!());
  assert.equal(h.current.guestOpen, true);
  assert.deepEqual(seen, [], "no signed-in window for a guest");
  assert.deepEqual(h.current.outside, { donation: "https://tips.example/casey", subscribe: null });
  await h.act(() => h.current.signIn());
  assert.equal(dom.window.sessionStorage.getItem("bb_pending-support"), "subscribe");
  assert.deepEqual(pushed, ["/auth/signin"]);
  await h.act(() => h.current.closeGuest());
  assert.equal(h.current.guestOpen, false);
  await h.unmount();
});

test("the guest window: the tip, and one line to sign in for the rest", async () => {
  served = SITES.stripe;
  let signIns = 0;
  const host = await mount(React.createElement(SupportContent, { signedIn: false, sections: ["donation"], outside: { donation: null, subscribe: null }, onSignIn: () => { signIns++; } }));
  assert.match(text(host), /One-time tip/);
  const line = buttons(host).find((b) => text(b) === "Sign in to subscribe");
  assert.ok(line, "the sign-in line");
  act(() => { line.click(); });
  assert.equal(signIns, 1);
  assert.equal(buttons(host).find((b) => /^Buy /.test(text(b))), undefined, "no top-up for a guest: the store needs an account");
});

test("signed in: the top-up row opens the store at top-up", async () => {
  served = SITES.stripe;
  const seen = listen("bb:open-store");
  const host = await mount(React.createElement(SupportContent, { signedIn: true }));
  const row = buttons(host).find((b) => text(b) === "Buy Gems");
  assert.ok(row, "the top-up row");
  act(() => { row.click(); });
  assert.deepEqual(seen, [{ tab: "topup" }]);
});

test("subscriptions sold outside: the window shows the outside link (new tab), not 'not available'", async () => {
  served = SITES.stripeNoSubs;
  const host = await mount(React.createElement(SupportContent, { signedIn: true, outside: { donation: null, subscribe: "https://subs.example/casey" } }));
  const a = links(host).find((l) => text(l) === "Subscribe");
  assert.ok(a, "the outside subscribe link");
  assert.equal(a.getAttribute("href"), "https://subs.example/casey");
  assert.equal(a.getAttribute("target"), "_blank");
  assert.match(a.getAttribute("rel") ?? "", /\bnoopener\b/);
  assert.doesNotMatch(text(host), /Subscriptions aren’t available/);
  assert.match(text(host), /One-time tip/, "the tip still opens in place");
});

test("a site that sells subscriptions here shows no outside subscribe link", async () => {
  served = SITES.stripe;
  const host = await mount(React.createElement(SupportContent, { signedIn: true, outside: { donation: null, subscribe: "https://subs.example/casey" } }));
  assert.equal(links(host).find((l) => text(l) === "Subscribe"), undefined);
  assert.match(text(host), /Become a Supporter/);
});

test("no provider: the window shows the outside links instead of 'Billing isn't configured'; with none, the line stays", async () => {
  served = SITES.neither;
  const host = await mount(React.createElement(SupportContent, { signedIn: true, outside: { donation: "https://tips.example/casey", subscribe: "https://subs.example/casey" } }));
  assert.deepEqual(links(host).filter((l) => l.target === "_blank").map((l) => [text(l), l.getAttribute("href")]),
    [["Donate", "https://tips.example/casey"], ["Subscribe", "https://subs.example/casey"]]);
  assert.doesNotMatch(text(host), /Billing isn’t configured/);
  assert.ok(buttons(host).some((b) => text(b) === "Buy Gems"), "the store is still reached");
  live.pop()!();
  const bare = await mount(React.createElement(SupportContent, { signedIn: true }));
  assert.match(text(bare), /Billing isn’t configured/);
});
