// The socket reconnecting, mounted for real with the page's own feed: a second subscriber joining
// the open socket ends nothing, and a real reopen followed by the server's snapshot leaves every
// shown word in the same element (nothing blanks, nothing fades in again), the new words appended.
// Run: env -u DATABASE_URL -u DB_PASSWORD systemd-run --user --scope -p MemoryMax=3G node --test app/features/player/captionsReconnect.render.test.ts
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

class FakeWS {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  static all: FakeWS[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor() { FakeWS.all.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  frame(f: object) { this.onmessage?.({ data: JSON.stringify(f) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
  close() { this.readyState = 3; }
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWS;

const { CaptionsOverlay, useCaptionsFeed } = await import("./Captions.tsx");
const { captionsNow, resetCaptions } = await import("../../lib/captions.ts");
const { useChatSocket } = await import("../../lib/useChatSocket.ts");
const { createRoot } = await import("react-dom/client");

const doc = dom.window.document;
const ls = dom.window.localStorage;
const tick = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const latest = () => FakeWS.all[FakeWS.all.length - 1]!;
ls.setItem("chatStyle_captionsOn", "1");
// Our player keeps the difference from its measured delay: a minus as large as it goes is no delay.
ls.setItem("chatStyle_captionsDelay", JSON.stringify({ native: -60 }));

function Page() {
  useCaptionsFeed();
  return React.createElement(CaptionsOverlay, { player: { source: "native", mode: null }, playing: true });
}
/** Another part of the page subscribing to the open socket (the pop-out's own feed, a remount). */
function Late() {
  useCaptionsFeed();
  return null;
}

const WORDS = ["the", "river", "was", "calm", "this", "morning"];
const word = (host: Element, w: string) => [...host.querySelectorAll("span")].find((s) => s.textContent?.trim() === w);

test("a late subscriber ends nothing; a reopen and its snapshot keep every shown word's element", async () => {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const late = doc.createElement("div");
  const lateRoot = createRoot(late);
  try {
    await act(async () => { root.render(React.createElement(Page)); });
    const t0 = Date.now();
    const said = WORDS.map((w, i) => ({ kind: "add" as const, src: "mic", id: `m${i}`, w, a: t0 - 2000 + i * 300, b: t0 - 1900 + i * 300 }));
    await act(async () => {
      latest().open();
      latest().frame({ type: "captions", now: t0, events: said });
    });
    await tick();
    const shown = WORDS.map((w) => word(host, w));
    assert.ok(shown.every(Boolean), "premise: every word shows");

    // A subscriber joining the open socket hears it is up, but nothing reconnected.
    await act(async () => { lateRoot.render(React.createElement(Late)); });
    assert.equal(captionsNow().state.reopen, undefined, "a late subscriber ends nothing");

    // The connection drops and opens again; the server's snapshot (its last words of the block, and two new ones) follows.
    await act(async () => { latest().drop(); });
    await tick(1100); // the reconnect backoff
    const t1 = Date.now();
    await act(async () => {
      latest().open();
      assert.equal(typeof captionsNow().state.reopen, "number", "premise: the real reopen counts");
      latest().frame({
        type: "captions", now: t1,
        events: [{
          kind: "snapshot", sources: [{ src: "mic", label: "" }],
          words: { mic: [...said.slice(2), { id: "m6", w: "again", a: t1 - 200, b: t1 - 100 }].map(({ id, w, a, b }) => ({ id, w, a, b })) },
        }],
      });
    });
    await tick();
    WORDS.forEach((w, i) => {
      const el = word(host, w);
      assert.ok(el !== undefined && el === shown[i], `"${w}" is the same element`);
      assert.ok(el.isConnected);
    });
    assert.ok(word(host, "again"), "the snapshot's new word is appended");
  } finally {
    await act(async () => { lateRoot.unmount(); root.unmount(); });
    host.remove();
    act(() => { resetCaptions(); });
  }
});

/** Another part of the page that keeps the socket open (the tab's live icon, in the root layout). */
function Other() {
  useChatSocket(() => {});
  return null;
}

test("leaving the stream page mid-sentence and coming back: the words heard before leaving end, and leave on the hold", async () => {
  const keep = doc.createElement("div");
  const keepRoot = createRoot(keep);
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  let root = createRoot(host);
  try {
    await act(async () => { keepRoot.render(React.createElement(Other)); });
    await act(async () => { root.render(React.createElement(Page)); });
    const t0 = Date.now();
    await act(async () => {
      latest().open();
      latest().frame({ type: "captions", now: t0, events: WORDS.map((w, i) => ({ kind: "add", src: "mic", id: `p${i}`, w, a: t0 - 2000 + i * 300, b: t0 - 1900 + i * 300 })) });
    });
    await tick();
    assert.ok(word(host, "morning"), "premise: the words show");
    // Away by a client navigation: the socket stays open for the rest of the page; the `clear` reaches no feed.
    await act(async () => { root.unmount(); });
    await act(async () => { latest().frame({ type: "captions", now: Date.now(), events: [{ kind: "clear", src: "mic" }] }); });
    root = createRoot(host);
    await act(async () => { root.render(React.createElement(Page)); });
    // Past the reading hold and the fade, in steps (one act flushes React's work only as it ends).
    for (let i = 0; i < 8; i++) await tick(500);
    assert.ok(word(host, "morning") === undefined, "the words heard before leaving have gone");
    // The speaker's next word starts its own block: nothing joins the old one.
    const t1 = Date.now();
    await act(async () => { latest().frame({ type: "captions", now: t1, events: [{ kind: "add", src: "mic", id: "n0", w: "onward", a: t1 - 200, b: t1 - 100 }] }); });
    const mic = captionsNow().state.words.mic ?? [];
    assert.deepEqual(mic.filter((x) => x.end === undefined).map((x) => x.id), ["n0"], "no word heard before leaving is left open");
  } finally {
    await act(async () => { root.unmount(); keepRoot.unmount(); });
    host.remove();
    act(() => { resetCaptions(); });
  }
});
