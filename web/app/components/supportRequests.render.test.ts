// Account › Support — what each pay button SENDS, on a real mount of SupportContent (the panel and
// the tip form it renders). The bodies below were captured from the panel before its 2026-12-09
// redesign (one card shape, one chip, one primary button): a look may change, a request may not.
// Every POST answers 400 so the panel stays on its home view and nothing mounts Stripe.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/components/supportRequests.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

const g = globalThis as unknown as Record<string, unknown>;
g.self ??= dom.window;
g.getComputedStyle ??= dom.window.getComputedStyle.bind(dom.window);
g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
delete process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

type Sent = { url: string; method: string; body: unknown };
let sent: Sent[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: unknown, init?: RequestInit) => {
  const u = String(url);
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    sent.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (u.startsWith("/api/billing/")) return new Response("refused-for-test", { status: 400 });
  }
  const body: unknown =
    u.startsWith("/api/billing/stripe/config") ? { publishableKey: "pk_test_casey", paypalClientId: null, supporter: { amount: 500, currency: "usd" } }
    : u.startsWith("/api/billing/gifts") ? { given: [], received: [] }
    : u.startsWith("/api/billing/gift/resolve") ? { displayName: "Jordan Test" }
    : u.startsWith("/api/billing/gift/suggest") ? { users: [] }
    : u.startsWith("/api/store/prices") ? { prices: [], e: 1, purchasable: true, clockMultiplier: 1 }
    : u.startsWith("/api/me/tip-styling") ? { hideStyling: false }
    : u.startsWith("/api/me") ? { tier: null, subscriptions: [] }
    : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

const { default: SupportContent } = await import("./SupportContent.tsx");
const { createRoot } = await import("react-dom/client");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => act(async () => { await sleep(20); });

const live: (() => void)[] = [];
test.afterEach(() => { while (live.length) live.pop()!(); });
async function mount() {
  resetStorage();
  sent = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(SupportContent, { signedIn: true })));
  live.push(() => { act(() => root.unmount()); host.remove(); });
  await settle();
  await settle();
  return host;
}

function button(host: HTMLElement, re: RegExp): HTMLButtonElement {
  const b = [...host.querySelectorAll("button")].find((el) => re.test(el.textContent?.trim() ?? ""));
  assert.ok(b, `no button matching ${re}`);
  return b as HTMLButtonElement;
}
function box(host: HTMLElement, label: string): HTMLInputElement {
  const el = ([...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[])
    .find((i) => i.closest("label")?.textContent?.trim() === label);
  assert.ok(el, `no checkbox "${label}"`);
  return el;
}
function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
async function click(el: HTMLElement) { act(() => { el.click(); }); await settle(); }
const posts = () => sent.filter((s) => s.url.startsWith("/api/billing/"));

test("Supporter: the button sends the same checkout request as before", async () => {
  const host = await mount();
  await click(button(host, /^Become a Supporter$/));
  assert.deepEqual(posts(), [{ url: "/api/billing/checkout", method: "POST", body: { tier: "supporter", alsoElsewhere: false } }]);
});

test("tip: a preset, a name and a message send the same donate body as before", async () => {
  const host = await mount();
  await click(button(host, /^\$10$/));
  setValue(host.querySelector('input[aria-label="Your name"]') as HTMLInputElement, "Casey");
  setValue(host.querySelector("textarea") as HTMLTextAreaElement, "hello there");
  await click(button(host, /^Tip \$10/));
  assert.deepEqual(posts(), [{
    url: "/api/billing/donate", method: "POST",
    body: { amount: 10, message: "hello there", displayName: "Casey", anonymous: false, hideStyling: false },
  }]);
});

test("tip: $ Other + anonymous sets anonymous and drops the name, as before", async () => {
  const host = await mount();
  setValue(host.querySelector('input[aria-label="Other amount"]') as HTMLInputElement, "7.5");
  setValue(host.querySelector('input[aria-label="Your name"]') as HTMLInputElement, "Casey");
  await click(box(host, "Tip anonymously"));
  assert.equal(box(host, "Hide my username styling").disabled, true, "anonymous greys out the styling box");
  await click(button(host, /^Tip \$7\.50/));
  assert.deepEqual(posts(), [{
    url: "/api/billing/donate", method: "POST",
    body: { amount: 7.5, displayName: "", anonymous: true, hideStyling: false },
  }]);
});

test("tip: hide-styling sets hideStyling on the body and is remembered, as before", async () => {
  const host = await mount();
  await click(box(host, "Hide my username styling"));
  await click(button(host, /^Tip \$5/));
  assert.deepEqual(sent.filter((s) => s.url === "/api/me/tip-styling"), [{ url: "/api/me/tip-styling", method: "PUT", body: { hideStyling: true } }]);
  assert.deepEqual(posts(), [{
    url: "/api/billing/donate", method: "POST",
    body: { amount: 5, displayName: "", anonymous: false, hideStyling: true },
  }]);
});

test("tip: Announce off is a quiet points purchase with only the amount, as before", async () => {
  const host = await mount();
  await click(host.querySelector('button[role="switch"][aria-label="Announce on stream"]') as HTMLButtonElement);
  await click(button(host, /^\$25$/));
  await click(button(host, /^Buy /));
  assert.deepEqual(posts(), [{ url: "/api/billing/points", method: "POST", body: { amount: 25 } }]);
});

test("tip: $ Other still validates the same range ($1 to $1,000)", async () => {
  const host = await mount();
  const other = host.querySelector('input[aria-label="Other amount"]') as HTMLInputElement;
  const tip = () => button(host, /^Tip /);
  for (const [v, ok] of [["0.5", false], ["1", true], ["1000", true], ["1000.01", false], ["", true]] as const) {
    setValue(other, v);
    await settle();
    assert.equal(tip().disabled, !ok, `Other = "${v}"`);
  }
  setValue(other, "0.5");
  await click(tip());
  assert.deepEqual(posts(), [], "an out-of-range amount sends nothing");
});

test("tip: the one privacy line stays under Tip anonymously", async () => {
  const host = await mount();
  assert.match(host.textContent ?? "", /The payment provider and site operator still have payment records\./);
});

test("gift to a user: same gift body as before", async () => {
  const host = await mount();
  setValue(host.querySelector('input[aria-label="Gift recipient username"]') as HTMLInputElement, "jordan_t");
  await click(button(host, /^3 mo$/));
  await click(box(host, "Gift anonymously"));
  await click(button(host, /^Gift \$15/));
  assert.deepEqual(posts(), [{
    url: "/api/billing/gift", method: "POST",
    body: { type: "direct", recipient: "jordan_t", months: 3, anonymous: true },
  }]);
});

test("gift to the community: same gift body as before", async () => {
  const host = await mount();
  await click(button(host, /^Community$/));
  setValue(host.querySelector('input[aria-label="Random viewers"]') as HTMLInputElement, "7");
  await click(button(host, /^6 mo$/));
  await click(button(host, /^Gift \$210/));
  assert.deepEqual(posts(), [{
    url: "/api/billing/gift", method: "POST",
    body: { type: "community", count: 7, months: 6, anonymous: false },
  }]);
});
