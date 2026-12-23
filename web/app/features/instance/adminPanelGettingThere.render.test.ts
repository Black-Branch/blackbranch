// The Admin Panel, mounted for real: a search result opens its place and marks the setting (the
// row brought into view, focused, said out loud), a folded card opens for a setting inside it, a
// setting hidden until another holds a value marks its card and says what shows it, and a link
// (an address) does the same. The panel reopens where this person left it on this device — after
// a restart of the page (a fresh mount), never another person's place, and a link wins over it.
// Choosing the same result again marks it again (the retry).
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/adminPanelGettingThere.render.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import { LEFT_AT_KEY, whoTag } from "./adminReopen.ts";
(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = dom.window.MutationObserver;
const { default: AdminPanel } = await import("./AdminPanel.tsx");
const { createRoot } = await import("react-dom/client");

type Pkg = "web" | "stream-api" | "stream-ingest";
const pkg = (display: unknown) => ({ package: "web" as Pkg, known: true, source: "database", envName: null, display, error: null, envOverrides: false });
const key = (k: string, label: string, display: unknown = null, over: Record<string, unknown> = {}) => ({
  key: k, label, description: "", tier: "instance", kind: "string", secret: false, reload: "live", module: "core",
  defaultValue: null, testable: false, envNames: [], hostApplied: false, stored: null, tests: [], disagree: false,
  packages: [pkg(display)], ...over,
});
const VIEW = {
  processes: [], botName: null, botSpeakOn: null, canRestart: false, bundle: true, render: null, guides: [], ownerPlugin: true,
  keys: [
    key("streamer.displayName", "Streamer display name", "Casey"),
    key("mail.smtp.host", "Mail server"), key("mail.smtp.password", "Mail server password", null, { secret: true }), key("mail.from", "Mail sender address"),
    key("backup.target", "Backup target", "local", { kind: "enum", values: ["local", "s3", "sftp"] }),
    key("backup.repository", "Backup address"), key("backup.s3.region", "Bucket region"),
    key("site.origin", "Site address", "https://site.test", { tier: "install", permanent: true }),
    key("chat.autoPin.off", "Turn off auto-pin", false, { kind: "bool", description: "On = upvotes never pin a message by themselves." }),
  ],
};

let me = "@casey:site.test";
globalThis.fetch = (async (url: string) => {
  const u = String(url);
  const body = u.startsWith("/api/me") ? { matrixId: me } : u.startsWith("/api/admin/instance") ? VIEW : {};
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

async function mount(props: Record<string, unknown> = {}) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(AdminPanel as never, props)); });
  await settle();
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}
const place = (el: Element) => el.querySelector("[data-admin-place]")?.getAttribute("data-admin-place");
const said = (el: Element) => el.querySelector("[data-mark-said]")?.textContent ?? "";
async function search(el: Element, q: string) {
  const input = el.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, q);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
async function click(b: Element | null) {
  assert.ok(b, "the button is there");
  await act(async () => { (b as HTMLElement).click(); });
  await settle();
}

beforeEach(() => { resetStorage(); me = "@casey:site.test"; });

test("a search result opens its place and marks the setting: brought into view, focused, said", async () => {
  const { el, unmount } = await mount();
  assert.equal(place(el), "overview", "nothing named: the panel's home");
  await search(el, "password reset");
  const hit = el.querySelector('[data-hit="mail"]');
  assert.ok(hit, "the Mail card is a result for an everyday word");
  await click(hit);
  const card = el.querySelector('[data-card="mail"]')!;
  assert.ok(card.hasAttribute("data-marked"), "the card is marked");
  assert.equal(dom.window.document.activeElement, card, "focus is on what was found, so Tab carries on inside it");
  assert.match(said(el), /^Showing Mail\.$/);
  assert.equal(el.querySelector<HTMLInputElement>('input[type="search"]')!.value, "", "the search clears");
  await unmount();
});

test("retry: choosing the same result again marks it again", async () => {
  const { el, unmount } = await mount();
  await search(el, "smtp password");
  await click(el.querySelector('[data-hit="mail.smtp.password"]'));
  const row = el.querySelector('[data-key="mail.smtp.password"]')!;
  assert.ok(row.hasAttribute("data-marked"));
  row.removeAttribute("data-marked");
  await search(el, "smtp password");
  await click(el.querySelector('[data-hit="mail.smtp.password"]'));
  assert.ok(row.hasAttribute("data-marked"), "marked a second time");
  await unmount();
});

test("an address opens and marks a setting in a folded card, opening the card", async () => {
  const { el, unmount } = await mount({ at: "site.origin" });
  const folded = el.querySelector<HTMLDetailsElement>('[data-card="install-values"]')!;
  assert.equal(folded.open, true, "the folded card opened");
  assert.ok(el.querySelector('[data-key="site.origin"]')!.hasAttribute("data-marked"));
  await unmount();
});

test("a setting hidden until another holds a value marks its card and says what shows it", async () => {
  const { el, unmount } = await mount({ at: "backup.s3.region" });
  assert.equal(el.querySelector('[data-key="backup.s3.region"]'), null, "the row is hidden while the target is local");
  assert.ok(el.querySelector('[data-card="backups"]')!.hasAttribute("data-marked"));
  assert.match(el.textContent ?? "", /It shows once Backup target is s3\./);
  await unmount();
});

test("restart: the panel reopens where this person left it, and a link wins over that", async () => {
  const first = await mount();
  await first.unmount();
  // Leave it on Backups' place by choosing a result there.
  const a = await mount();
  await search(a.el, "backup");
  await click(a.el.querySelector('[data-hit="backups"]'));
  assert.equal(place(a.el), "server");
  await search(a.el, "streamplace");
  await click(a.el.querySelector('[data-hit="streamplace"]'));
  assert.equal(place(a.el), "streamplace");
  const kept = dom.window.localStorage.getItem(LEFT_AT_KEY)!;
  assert.deepEqual(JSON.parse(kept), { who: await whoTag("@casey:site.test"), at: "streamplace" });
  assert.ok(!kept.includes("casey") && !kept.includes("site.test"), "the record never holds the person's id");
  await a.unmount();
  // A fresh page: nothing named → where it was left.
  const b = await mount();
  assert.equal(place(b.el), "streamplace");
  await b.unmount();
  // A link names a place: it wins.
  const c = await mount({ at: "backups" });
  assert.equal(place(c.el), "server");
  assert.ok(c.el.querySelector('[data-card="backups"]')!.hasAttribute("data-marked"));
  await c.unmount();
  // The old address form names a place too.
  const d = await mount({ section: "site", initialSub: "general" });
  assert.equal(place(d.el), "name-and-look");
  await d.unmount();
});

test("the Overview is a place the record keeps: left on it, the panel reopens on it, not on the place before", async () => {
  const a = await mount();
  await search(a.el, "streamplace");
  await click(a.el.querySelector('[data-hit="streamplace"]'));
  assert.equal(place(a.el), "streamplace");
  await search(a.el, "overview");
  await click(a.el.querySelector('[data-hit="overview"]'));
  assert.equal(place(a.el), "overview");
  assert.equal(JSON.parse(dom.window.localStorage.getItem(LEFT_AT_KEY)!).at, "overview");
  await a.unmount();
  const b = await mount();
  assert.equal(place(b.el), "overview");
  await b.unmount();
});

test("another person's record on the same device is never used", async () => {
  dom.window.localStorage.setItem(LEFT_AT_KEY, JSON.stringify({ who: await whoTag("@someone:site.test"), at: "streamplace" }));
  const { el, unmount } = await mount();
  assert.equal(place(el), "overview");
  await unmount();
});

test("a link naming nothing on this install opens the home and says so", async () => {
  const { el, unmount } = await mount({ at: "no-such-card" });
  assert.equal(place(el), "overview");
  assert.match(el.textContent ?? "", /That link names nothing on this install/);
  await unmount();
});

test("Alerts and TTS control draws the overlay cards, which link /overlay", async () => {
  const obs = await mount({ at: "obs" });
  assert.equal(place(obs.el), "obs");
  assert.equal(obs.el.querySelector("[data-overlay-directory]")?.getAttribute("href"), "/overlay");
  await obs.unmount();
});

test("no result is a dead end in the panel either", async () => {
  const { el, unmount } = await mount();
  await search(el, "zzqqxx");
  assert.match(el.querySelector("[data-find-nothing]")?.textContent ?? "", /Try one word/);
  await search(el, "text size");
  assert.match(el.querySelector("[data-find-outside]")?.textContent ?? "", /profile card → Settings/);
  await unmount();
});

test("sign-out forgets the place this person left, and only that: the one sign-out list clears the key, other keys stay", async () => {
  const { runSignOutHooks } = await import("../../lib/plugins/session.ts");
  const a = await mount();
  await search(a.el, "streamplace");
  await click(a.el.querySelector('[data-hit="streamplace"]'));
  await a.unmount();
  assert.ok(dom.window.localStorage.getItem(LEFT_AT_KEY), "the place was kept");
  dom.window.localStorage.setItem("mx_device_id_kept_for_this_test", "x");
  runSignOutHooks();
  assert.equal(dom.window.localStorage.getItem(LEFT_AT_KEY), null, "forgotten on sign-out");
  assert.equal(dom.window.localStorage.getItem("mx_device_id_kept_for_this_test"), "x", "nothing else is touched");
  // Signing in again (a fresh mount): the panel's home, not the last person's place.
  const b = await mount();
  assert.equal(place(b.el), "overview");
  await b.unmount();
});

// Task 88 (the row rules): a switch renamed for what On does is found by its old name and its new,
// and marked and said by the new; a locked setting in the name-and-value list is said by its name.
test("a renamed switch: found by the old words, marked, and said by its new name; a locked one by its own", async () => {
  const { el, unmount } = await mount();
  await search(el, "turn off auto-pin");
  const hit = el.querySelector('[data-hit="chat.autoPin.off"]');
  assert.ok(hit, "the old words still find it");
  assert.match(hit!.textContent ?? "", /^Auto-pin/, "listed by its new name");
  await click(hit);
  const row = el.querySelector('[data-key="chat.autoPin.off"]')!;
  assert.ok(row.hasAttribute("data-marked"), "the row is marked");
  assert.match(said(el), /^Showing Auto-pin\.$/);
  await unmount();
  const again = await mount({ at: "site.origin" });
  assert.match(said(again.el), /^Showing Site address\.$/, "a locked row is said by its name, not its value or its \"?\"");
  await again.unmount();
});
