// A live subtitles pop-out (a browser window of its own) left open while a past stream is watched,
// mounted for real (the 2026-12-14 review): the past stream's subtitles were hidden by it, and
// leaving the replay cleared the shared "popped out" state, so the live subtitles were drawn in the
// picture as well as in the still-open pop-out.
// Run: env -u DATABASE_URL -u DB_PASSWORD systemd-run --user --scope -p MemoryMax=3G node --test app/features/player/captionsPopout.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { get: () => 800, configurable: true });
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { get: () => 450, configurable: true });
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
  matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
});
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
(globalThis as unknown as { fetch: unknown }).fetch = async () => new Response("{}", { status: 401 });
Object.assign(globalThis, { CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });

const { CaptionsOverlay, PastCaptionsOverlay, CaptionsMenuItems } = await import("./Captions.tsx");
const { receiveCaptions } = await import("../../lib/captions.ts");
const { createRoot } = await import("react-dom/client");

const doc = dom.window.document;
const e = React.createElement;
dom.window.localStorage.setItem("chatStyle_captionsOn", "1");
const now = Date.now();
receiveCaptions({ type: "captions", now, events: [{ kind: "add", src: "mic", id: "m1", w: "hello", a: now - 400, b: now - 300 }] }, now);

function mount(el: React.ReactElement) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  return {
    host,
    first: act(async () => { root.render(el); }),
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
// The pop-out document writes the key itself; this page hears it as the browser's storage event.
const popout = (state: "open" | "closed") => act(async () => {
  dom.window.localStorage.setItem("bb_captions_popout", `${state}:${Date.now()}`);
  dom.window.dispatchEvent(new dom.window.StorageEvent("storage", { key: "bb_captions_popout", newValue: `${state}:${Date.now()}` }));
});
const live = () => e(CaptionsOverlay, { player: { source: "twitch", mode: null }, playing: true });
const past = () => e(PastCaptionsOverlay, { streamId: "s1", langs: ["en"] });

test("a live pop-out stays the live feed's: a past stream shows its own subtitles, and leaving it draws no live ones in the picture", async () => {
  const a = mount(live());
  await a.first;
  assert.ok(a.host.childElementCount > 0, "live subtitles in the picture");
  await popout("open");
  assert.equal(a.host.childElementCount, 0, "popped out to a browser window: none in the picture");
  await a.unmount();

  const b = mount(past());
  await b.first;
  assert.ok(b.host.childElementCount > 0, "the past stream's subtitles are drawn in its picture");
  await b.unmount();

  const c = mount(live());
  await c.first;
  assert.equal(c.host.childElementCount, 0, "back on live with the pop-out still open: none in the picture");
  await popout("closed");
  assert.ok(c.host.childElementCount > 0, "the pop-out closed: back in the picture");
  await c.unmount();
});

test("a live pop-out closed while a past stream plays: back on live, the subtitles are in the picture", async () => {
  const a = mount(live());
  await a.first;
  await popout("open");
  await a.unmount();
  const b = mount(past());
  await b.first;
  await popout("closed");
  await b.unmount();
  const c = mount(live());
  await c.first;
  assert.ok(c.host.childElementCount > 0, "the subtitles are in the picture, not nowhere");
  await c.unmount();
});

test("a past stream popped into the site's Window while a live pop-out is open: leaving it draws no live ones in the picture", async () => {
  const a = mount(live());
  await a.first;
  await popout("open");
  await a.unmount();
  const b = mount(past());
  await b.first;
  const menu = mount(e(CaptionsMenuItems, { past: ["en"] }));
  await menu.first;
  const pop = [...menu.host.querySelectorAll("button")].find((x) => x.textContent?.includes("Pop out"));
  assert.ok(pop, "the past stream's menu offers Pop out");
  await act(async () => { pop.click(); });
  await menu.unmount();
  await b.unmount();
  const c = mount(live());
  await c.first;
  assert.equal(c.host.childElementCount, 0, "the live pop-out is still open: none in the picture");
  await popout("closed");
  await c.unmount();
});
