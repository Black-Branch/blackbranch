// The Notifications card mounted for real: it never asks the browser's permission on load; one
// line instead of a dead button where the browser cannot (iPhone off the Home Screen, no Push API,
// blocked); the button asks once, subscribes with the site's key and hands it to the site; switches
// per kind (only the kinds offered); stop on this device ends the browser's subscription too; the
// other devices with Stop; a subscription the site no longer takes says "Turn on again".
// Run: node --test app/lib/push/notificationsCard.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dom, React, act } from "../testDom.ts";
import "../testTsx.ts";
(globalThis as unknown as { self: unknown }).self ??= globalThis;
const { default: NotificationsSettings } = await import("../../components/NotificationsSettings.tsx");
const { createRoot } = await import("react-dom/client");
/** A token in ntfy's tk_ form (29 characters after the prefix); deliberately plain, not a real one. */
const TOKEN = `tk_${"abcd".repeat(7)}e`;

const KEY = "B" + "k".repeat(86);
const EP = "https://push.example.test/send/here";
const handle = (e: string) => createHash("sha256").update(e).digest("base64url").slice(0, 16);
const dev = (id: string, over: Record<string, unknown> = {}) => ({ id, label: "Chrome on Android", kinds: ["golive", "announcement"], createdAt: "2026-11-01T00:00:00Z", lastSuccessAt: null, lastError: null, key: `k${id}`, ...over });
const KINDS = [{ id: "golive", label: "The stream went live" }, { id: "announcement", label: "An announcement" }];
const addr = (id: string, over: Record<string, unknown> = {}) => ({ id, label: "ntfy (your address)", where: "ntfy.sh/cas…", state: "on", kinds: ["golive"], hasToken: false, codeSent: false, lastError: null, lastSuccessAt: null, createdAt: "2026-11-01T00:00:00Z", ...over });

type Facts = { serviceWorker: boolean; pushManager: boolean; notification: boolean; ios: boolean; standalone: boolean; permission: string | null };
const OK: Facts = { serviceWorker: true, pushManager: true, notification: true, ios: false, standalone: false, permission: "default" };

let posts: Record<string, unknown>[] = [];
let asked = 0;
let unsubscribed = 0;
/** The site and a browser. `local` = the browser's subscription (endpoint + the key it was made with). */
function world(o: { view?: Record<string, unknown>; local?: { endpoint: string; key: string } | null; answer?: string } = {}) {
  posts = []; asked = 0; unsubscribed = 0;
  let local = o.local ?? null;
  const view = { state: "ready", publicKey: KEY, kinds: KINDS, devices: [], quiet: null, ownAddress: true, addresses: [], ...o.view } as Record<string, unknown> & { addresses: Record<string, unknown>[] };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "POST") {
      const b = JSON.parse(String(init!.body)) as Record<string, unknown>;
      posts.push(b);
      if (b.action === "subscribe") (view.devices as unknown[]).push(dev("9", { key: handle(EP) }));
      if (b.action === "stop") view.devices = (view.devices as { id: string }[]).filter((d) => d.id !== b.id) as never;
      if (b.action === "kinds") (view.devices as { id: string; kinds: unknown }[]).find((d) => d.id === b.id)!.kinds = b.kinds;
      if (b.action === "quiet") view.quiet = b.off ? null : { zone: b.zone, start: b.start, end: b.end };
      if (b.action === "address-add") view.addresses.push(addr("5", { state: "unconfirmed", codeSent: true }));
      if (b.action === "address-confirm") Object.assign(view.addresses.find((a) => a.id === b.id)!, { state: "on", kinds: ["golive", "announcement"] });
      if (b.action === "address-kinds") Object.assign(view.addresses.find((a) => a.id === b.id)!, { kinds: b.kinds });
      if (b.action === "address-stop") view.addresses = view.addresses.filter((a) => a.id !== b.id);
      return new Response(b.action === "address-add" ? JSON.stringify({ sent: true }) : "{}", { status: 200 });
    }
    assert.equal(String(url), "/api/push");
    return new Response(JSON.stringify(view), { status: 200 });
  }) as typeof fetch;
  const sub = () => local && ({
    endpoint: local.endpoint,
    options: { applicationServerKey: Buffer.from(local.key, "base64url") },
    toJSON: () => ({ endpoint: local!.endpoint, keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => { unsubscribed++; local = null; return true; },
  });
  Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: {
    userAgent: "test",
    serviceWorker: { ready: Promise.resolve({ pushManager: {
      getSubscription: async () => sub(),
      subscribe: async (opts: { applicationServerKey: Uint8Array }) => { local = { endpoint: EP, key: Buffer.from(opts.applicationServerKey).toString("base64url") }; return sub(); },
    } }) },
  } });
  (globalThis as unknown as { Notification: unknown }).Notification = {
    permission: "default",
    requestPermission: async () => { asked++; return o.answer ?? "granted"; },
  };
}

async function mount(facts: Facts = OK) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(NotificationsSettings, { facts: () => facts })); });
  const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await settle();
  const text = () => host.textContent ?? "";
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label) ?? null;
  const press = async (label: string) => { const b = button(label); assert.ok(b, `no button ${label}: ${text()}`); await act(async () => { b.click(); }); await settle(); };
  const type = async (label: RegExp, value: string) => {
    const l = [...host.querySelectorAll("label")].find((x) => label.test(x.textContent ?? ""));
    const input = l?.querySelector("input") as HTMLInputElement | null;
    assert.ok(input, `no field ${label}: ${text()}`);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  return { host, text, button, press, type, unmount: () => act(async () => root.unmount()) };
}

test("loading never asks the browser; the button asks once, subscribes with the site's key and tells the site", async () => {
  world();
  const c = await mount();
  assert.equal(asked, 0, "nothing asked on load");
  assert.match(c.text(), /Notifications on this device/);
  await c.press("Turn on notifications");
  assert.equal(asked, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.action, "subscribe");
  assert.equal(posts[0]!.serverKey, KEY);
  assert.deepEqual((posts[0]!.subscription as { endpoint: string }).endpoint, EP);
  assert.ok(c.button("The stream went live") && c.button("An announcement"), "a switch per kind");
  assert.ok(c.button("Stop on this device"));
  await c.unmount();
});

test("a person who says no: nothing is sent to the site, and the card says how to undo it", async () => {
  world({ answer: "denied" });
  const c = await mount();
  await c.press("Turn on notifications");
  assert.equal(posts.length, 0);
  // Task 104: a state label, and one line that says what to do.
  assert.match(c.text(), /Blocked in this browser.*Allow notifications in this site's settings in your browser, then come back here\./);
  await c.unmount();
});

test("no dead buttons: iPhone off the Home Screen, a browser without push, blocked, switched off, no key yet", async () => {
  const cases: [Facts, Record<string, unknown>, RegExp][] = [
    [{ ...OK, ios: true }, {}, /Needs the Home Screen app.*Tap Share, then Add to Home Screen/],
    [{ ...OK, pushManager: false }, {}, /Not in this browser.*Open the site in Chrome, Firefox, Edge or Safari/],
    [{ ...OK, permission: "denied" }, {}, /Blocked in this browser/],
    [OK, { state: "off", publicKey: null }, /Off on this site/],
    [OK, { state: "nokey", publicKey: null }, /can't send notifications yet/],
  ];
  for (const [facts, view, words] of cases) {
    world({ view });
    const c = await mount(facts);
    assert.match(c.text(), words);
    assert.ok(c.button("Turn on notifications") === null, `no button: ${c.text()}`);
    assert.equal(asked, 0);
    await c.unmount();
  }
  // On the Home Screen, an iPhone gets the button.
  world();
  const c = await mount({ ...OK, ios: true, standalone: true });
  assert.ok(c.button("Turn on notifications"));
  await c.unmount();
});

test("on: the kinds offered only; a switch saves the device's kinds; Stop on this device ends the browser's subscription too", async () => {
  world({ local: { endpoint: EP, key: KEY }, view: { kinds: [KINDS[0]], devices: [dev("9", { key: handle(EP) }), dev("3", { label: "Firefox on Windows" })] } });
  const c = await mount();
  assert.ok(c.button("The stream went live"));
  assert.ok(c.button("An announcement") === null, "the Announcements module is off: no dead switch");
  assert.match(c.text(), /Your other devices.*Firefox on Windows/);
  await c.press("The stream went live");
  assert.deepEqual(posts.at(-1), { action: "kinds", id: "9", kinds: ["announcement"] });
  await c.press("Stop on this device");
  assert.deepEqual(posts.at(-1), { action: "stop", id: "9" });
  assert.equal(unsubscribed, 1, "the browser's own subscription ended");
  await c.press("Stop");
  assert.deepEqual(posts.at(-1), { action: "stop", id: "3" });
  assert.equal(unsubscribed, 1, "stopping another device leaves this browser alone");
  await c.unmount();
});

test("the site's key changed (or it was stopped elsewhere): 'Turn on again', which replaces the old subscription", async () => {
  world({ local: { endpoint: EP, key: "B" + "o".repeat(86) }, view: { devices: [] } });
  const c = await mount();
  assert.equal(c.host.querySelector('[data-push-state="stopped"]')?.textContent, "Stopped");
  await c.press("Turn on again");
  assert.equal(unsubscribed, 1, "the subscription under the old key was ended first");
  assert.equal(posts.at(-1)!.serverKey, KEY);
  assert.ok(c.button("Stop on this device"));
  await c.unmount();
});

test("quiet hours: per person, off by default; switching on saves 22:00–07:00 in this browser's zone; no paragraph (task 104)", async () => {
  world();
  const c = await mount();
  assert.match(c.text(), /Quiet hours/);
  assert.doesNotMatch(c.text(), /nothing arrives, on any of your devices/);
  await c.press("Quiet hours");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.deepEqual(posts.at(-1), { action: "quiet", zone, start: 22 * 60, end: 7 * 60 });
  assert.match(c.text(), new RegExp(zone.replace("/", "\\/")));
  await c.type(/^From/, "23:30");
  await c.press("Save");
  assert.deepEqual(posts.at(-1), { action: "quiet", zone, start: 23 * 60 + 30, end: 7 * 60 });
  await c.press("Quiet hours");
  assert.deepEqual(posts.at(-1), { action: "quiet", off: true });
  await c.unmount();
});

test("own push address: folded under the main button, one line for what it does not protect; a test, its code, then kinds and Stop", async () => {
  world();
  const c = await mount();
  // The one fold (chrome Fold): its heading button says whether it is open.
  const fold = c.host.querySelector(".chrome-fold-summary");
  assert.ok(fold && fold.getAttribute("aria-expanded") === "false", "folded for most people");
  assert.match(c.text(), /Send to my own push address/);
  assert.doesNotMatch(c.text(), /no Google services/, "who it is for is the wiki's (task 104)");
  assert.match(c.text(), /Anyone who knows the topic's name can read these\./);
  await c.type(/^Topic address/, "https://ntfy.sh/casey-alerts");
  await c.type(/^Access token/, TOKEN);
  await c.press("Send a test");
  assert.deepEqual(posts.at(-1), { action: "address-add", url: "https://ntfy.sh/casey-alerts", token: TOKEN });
  assert.match(c.text(), /type the code it shows/);
  assert.match(c.text(), /Your other devices.*ntfy \(your address\).*waiting for its code/);
  await c.type(/^Code from the test/, "123 456");
  await c.press("Confirm");
  assert.deepEqual(posts.at(-1), { action: "address-confirm", code: "123 456", id: "5" });
  await c.press("The stream went live (your address)");
  assert.deepEqual(posts.at(-1), { action: "address-kinds", kinds: ["announcement"], id: "5" });
  const stops = [...c.host.querySelectorAll("button")].filter((b) => b.textContent === "Stop");
  await act(async () => { stops.at(-1)!.click(); });
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(posts.at(-1), { action: "address-stop", id: "5" });
  assert.doesNotMatch(c.text(), /ntfy \(your address\)/);
  await c.unmount();
});

test("own push address: switched off by the owner → not offered; a stopped address says why, and Send a new test starts it again", async () => {
  world({ view: { ownAddress: false } });
  let c = await mount();
  assert.doesNotMatch(c.text(), /Send to my own push address/);
  await c.unmount();
  world({ view: { addresses: [addr("6", { state: "stopped", lastError: "the address refused it (status 401)" })] } });
  c = await mount();
  assert.equal(c.host.querySelector(".chrome-fold-summary")!.getAttribute("aria-expanded"), "true", "open when the person has one");
  assert.ok([...c.host.querySelectorAll("[data-state-label]")].some((e) => e.textContent === "Stopped"), "the address's state label");
  assert.match(c.text(), /The address refused it \(status 401\)/);
  assert.ok(c.button("Send a new test"));
  await c.unmount();
});
