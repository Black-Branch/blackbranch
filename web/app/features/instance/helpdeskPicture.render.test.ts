// Admin Panel → AI → Help Desk shows the picture the help desk uses: the bot account's avatar, and
// the site icon when the bot has none (the avatar route answers 404) or there is no bot account —
// never a broken image. It says how to change it.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/helpdeskPicture.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: HelpdeskPicture, botMatrixId } = await import("./HelpdeskPicture.tsx");
const { createRoot } = await import("react-dom/client");

async function mount(botId: string | null) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(HelpdeskPicture as never, { botId })); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

test("a bot account: its picture from the public avatar route, and the account named in how to change it", async () => {
  const { el, done } = await mount("@helper:site.test");
  const card = el.querySelector("[data-helpdesk-picture]")!;
  assert.equal(card.getAttribute("data-helpdesk-picture"), "bot");
  assert.equal(card.querySelector("img")?.getAttribute("src"), "/api/avatar/public/bot");
  // Whose picture it is, as a value; how to change it is the wiki's (task 103).
  assert.equal(card.querySelector("[data-state-label]")?.textContent, "Bot account's picture");
  assert.equal(card.querySelector("[data-helpdesk-bot]")?.textContent, "@helper:site.test");
  assert.doesNotMatch(card.textContent ?? "", /sign in to the community|set its avatar/);
  await done();
});

test("the bot has no picture (the route answers 404): the site icon takes its place, and the page says why", async () => {
  const { el, done } = await mount("@helper:site.test");
  const img = el.querySelector("img")!;
  await act(async () => { img.dispatchEvent(new dom.window.Event("error")); });
  const card = el.querySelector("[data-helpdesk-picture]")!;
  assert.equal(card.getAttribute("data-helpdesk-picture"), "site-icon");
  assert.equal(card.querySelector("img")?.getAttribute("src"), "/brand/icon-192.png", "the product's set: this test install names no icon folder");
  assert.equal(card.querySelector("[data-state-label]")?.textContent, "Site icon");
  await done();
});

test("the bot picture's 404 landed before React listened (a server-rendered panel): the site icon all the same", async () => {
  // jsdom loads no images: an image that has finished with no pixels, stubbed before the ref attaches.
  const proto = dom.window.HTMLImageElement.prototype;
  const was = { complete: Object.getOwnPropertyDescriptor(proto, "complete")!, naturalWidth: Object.getOwnPropertyDescriptor(proto, "naturalWidth")! };
  Object.defineProperty(proto, "complete", { configurable: true, get: () => true });
  Object.defineProperty(proto, "naturalWidth", { configurable: true, get(this: HTMLImageElement) {
    return this.getAttribute("src") === "/api/avatar/public/bot" ? 0 : 192;
  } });
  try {
    const { el, done } = await mount("@helper:site.test");
    assert.equal(el.querySelector("[data-helpdesk-picture]")!.getAttribute("data-helpdesk-picture"), "site-icon");
    assert.equal(el.querySelector("img")?.getAttribute("src"), "/brand/icon-192.png");
    await done();
  } finally {
    Object.defineProperty(proto, "complete", was.complete);
    Object.defineProperty(proto, "naturalWidth", was.naturalWidth);
  }
});

test("no bot account: the site icon from the first frame, never a request for a picture nobody has", async () => {
  const { el, done } = await mount(null);
  assert.equal(el.querySelector("img")?.getAttribute("src"), "/brand/icon-192.png");
  assert.ok(el.querySelector("[data-helpdesk-bot]") === null, "no bot account: no id shown");
  assert.doesNotMatch(el.textContent ?? "", /AI → Chat Bot/, "no pointer sentence (task 103)");
  await done();
});

test("the bot account is read from the settings view: saved, else what the website reads; blank is none", () => {
  const k = (stored: unknown, web: unknown) => ({ keys: [{ key: "bot.matrixId", label: "Bot", kind: "string", tier: "instance",
    stored: stored === null ? null : { display: stored }, packages: [{ package: "web", known: true, display: web }] }] }) as never;
  assert.equal(botMatrixId(k("@a:site.test", "@b:site.test")), "@a:site.test");
  assert.equal(botMatrixId(k(null, "@b:site.test")), "@b:site.test");
  assert.equal(botMatrixId(k(null, "  ")), null);
  assert.equal(botMatrixId({ keys: [] } as never), null);
});
