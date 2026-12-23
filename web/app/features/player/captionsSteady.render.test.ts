// A word once shown on the picture stays the same element, mounted for real: the hold rising by half
// a second (a new delay figure, a press on the Delay row) and a late `settle` from the server leave
// every shown word's element in place (a new element fades in from nothing: a blink).
// Run: env -u DATABASE_URL -u DB_PASSWORD systemd-run --user --scope -p MemoryMax=3G node --test app/features/player/captionsSteady.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
Object.defineProperty(dom.window, "innerWidth", { value: 1440, configurable: true });
Object.defineProperty(dom.window, "innerHeight", { value: 900, configurable: true });
// jsdom lays nothing out: every box is the player's picture size, 800 × 450.
Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { get: () => 800, configurable: true });
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { get: () => 450, configurable: true });
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
  matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
});
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
(globalThis as unknown as { fetch: unknown }).fetch = async () => new Response("{}", { status: 401 });
Object.assign(globalThis, { CustomEvent: dom.window.CustomEvent, Event: dom.window.Event });

const { CaptionsOverlay } = await import("./Captions.tsx");
const { receiveCaptions, resetCaptions } = await import("../../lib/captions.ts");
const { createRoot } = await import("react-dom/client");

const doc = dom.window.document;
const ls = dom.window.localStorage;
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
/** The person's delay for an embed (seconds, as kept), and the page told so. */
const setDelay = (s: number) => act(async () => {
  ls.setItem("chatStyle_captionsDelay", JSON.stringify({ youtube: s }));
  dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_captionsDelay" }));
});
const WORDS = ["the", "river", "was", "calm", "this", "morning"];

test("the hold rising by 0.5 s and a late settle: every word shown keeps its element", async () => {
  ls.setItem("chatStyle_captionsOn", "1");
  await setDelay(1);
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  // Spoken over the last 1.6 s: the newest two are due at a 1 s hold and not at 1.5 s.
  const now = Date.now();
  receiveCaptions({
    type: "captions", now,
    events: WORDS.map((w, i) => ({ kind: "add" as const, src: "mic", id: `m${i}`, w, a: now - 2700 + i * 300, b: now - 2600 + i * 300 })),
  }, now);
  try {
    await act(async () => { root.render(React.createElement(CaptionsOverlay, { player: { source: "youtube", mode: null }, playing: true })); });
    await tick();
    const word = (w: string) => [...host.querySelectorAll("span")].find((s) => s.textContent?.trim() === w);
    const shown = WORDS.map((w) => word(w));
    assert.ok(shown.every(Boolean), "premise: every word shows at a 1 s hold");
    await setDelay(1.5);
    await tick();
    // A settle arriving after its words showed (the batch the server sends for pages on an older build).
    await act(async () => { receiveCaptions({ type: "captions", now: Date.now(), events: [{ kind: "settle", src: "mic", ids: WORDS.map((_, i) => `m${i}`) }] as never }, Date.now()); });
    await tick();
    WORDS.forEach((w, i) => {
      const el = word(w);
      assert.ok(el !== undefined && el === shown[i], `"${w}" is the same element`);
      assert.ok(el.isConnected);
    });
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    act(() => { resetCaptions(); });
  }
});
