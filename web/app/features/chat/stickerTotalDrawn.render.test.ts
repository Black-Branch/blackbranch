// What a viewer SEES when a refunded boost's sticker returns to its true size (task 113b, round 3; the
// sticker re-review's must-fix). The row keeps its component instance (stable keys), and the grow of
// an earlier live boost held its size in the row's own state: a `stickerTotal` frame then changed the
// message and the picture stayed big, for exactly the viewer who had watched it grow. Now the held
// size counts only while it is still the size of the message's total.
//
// Mounted for real: the chat hook over a fake socket, drawing the real ChatMessage rows; and the OBS
// overlay's history merge drawn the same way. The drawn size is read from the picture's own style.
// Run: node --test app/features/chat/stickerTotalDrawn.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";
import type { ChatMsg } from "../../lib/chatMsg.ts";

installResizeObserverStub();
installRafStub();
for (const k of ["HTMLElement", "Node", "Element"] as const) {
  (globalThis as Record<string, unknown>)[k] ??= dom.window[k];
}

class FakeWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWS[] = [];
  readyState = FakeWS.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  url: string;
  constructor(url: string) { this.url = String(url); FakeWS.all.push(this); }
  open() { this.readyState = FakeWS.OPEN; this.onopen?.(); }
  frame(f: object) { this.onmessage?.({ data: JSON.stringify(f) }); }
  drop() { this.readyState = FakeWS.CLOSED; this.onclose?.(); }
  close() { this.readyState = FakeWS.CLOSING; }
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWS;
(dom.window as unknown as { WebSocket: unknown }).WebSocket = FakeWS;

/** The DB history answer: held until the test releases it (null: answer at once with nothing). */
let historyAnswer: { messages: ChatMsg[] } | null = null;
let releaseHistory: (() => void) | null = null;
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
  if (String(url).includes("/api/chat/history")) {
    await new Promise<void>((r) => { releaseHistory = r; if (!historyAnswer) r(); });
    return new Response(JSON.stringify(historyAnswer ?? { messages: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
};

const { default: ChatMessage } = await import("./ChatMessage.tsx");
const { useChatMessages, withStickerTotal } = await import("../../lib/useChatMessages.ts");
const { mergeOverlayHistory } = await import("../../lib/chatOverlaySeed.ts");
const { stickerImgSize } = await import("../../lib/stickerFit.ts");
const { stickerBoostScale } = await import("../../lib/coins.ts");
const { createRoot } = await import("react-dom/client");

const ID = 70;
function sticker(boostCoins: number): ChatMsg {
  return { type: "message", platform: "native", id: ID, username: "Wren Hollow", system: "sticker", emoteName: "Look",
    emoteUrl: "https://example.test/look.png", boostCoins, message: "", ts: 2_000 } as unknown as ChatMsg;
}
const line = (n: number) => ({ type: "message", platform: "twitch", id: `t${n}`, username: "casey", message: `line ${n}`, ts: 1_000 + n }) as unknown as ChatMsg;
/** The height a picture of this total is drawn at (before its proportions are known, as in jsdom). */
const heightFor = (coins: number) => String(stickerImgSize(stickerBoostScale(coins), null).height);
const drawn = (host: HTMLElement) => (host.querySelector("img.sticker-grow") as HTMLImageElement | null)?.style.height ?? null;
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const latest = () => FakeWS.all[FakeWS.all.length - 1]!;

const mounted: (() => Promise<void>)[] = [];
test.afterEach(async () => { for (const u of mounted.splice(0)) await u(); historyAnswer = null; releaseHistory = null; });

/** The site's chat: the real hook, drawing real rows. */
async function siteChat(seed: ChatMsg[] | undefined) {
  FakeWS.all = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  let messages: ChatMsg[] = [];
  function Feed() {
    const chat = useChatMessages({ isMod: false, initialMessages: seed });
    messages = chat.messages;
    return React.createElement(React.Fragment, null,
      chat.messages.map((m) => React.createElement(ChatMessage, { key: `${m.platform}-${m.id}`, msg: m, emotes: {} })));
  }
  await act(async () => { root.render(React.createElement(Feed)); });
  await act(async () => { latest().open(); latest().frame({ type: "hello", internal: false }); });
  mounted.push(async () => { await act(async () => { root.unmount(); }); host.remove(); });
  return { host, get messages() { return messages; } };
}

/** A live boost: stream-api's stickerMove (the whole row, its new total), then the grow's beat. */
async function growLive(boostCoins: number) {
  await act(async () => { latest().frame({ ...sticker(boostCoins), type: "stickerMove" }); });
  await wait(260);
}

test("site: a sticker a live boost grew returns to its true size on the stickerTotal frame", async () => {
  const c = await siteChat([line(1), sticker(60)]);
  assert.equal(drawn(c.host), heightFor(60), "premise: drawn at the size it loaded with");
  await growLive(200);
  assert.equal(drawn(c.host), heightFor(200), "premise: the viewer watched it grow");
  await act(async () => { latest().frame({ type: "stickerTotal", platform: "native", messageId: ID, boostCoins: 50 }); });
  await wait(20);
  assert.equal(drawn(c.host), heightFor(50), "the picture is drawn at the true size again");
});

test("site: a later boost back to exactly the size it once grew to still rests at the old size, then grows", async () => {
  const c = await siteChat([line(1), sticker(60)]);
  await growLive(200);
  await act(async () => { latest().frame({ type: "stickerTotal", platform: "native", messageId: ID, boostCoins: 50 }); });
  await wait(20);
  assert.equal(drawn(c.host), heightFor(50), "premise: corrected down");
  await act(async () => { latest().frame({ ...sticker(200), type: "stickerMove" }); });
  assert.equal(drawn(c.host), heightFor(50), "the new boost first rests at the size it grows from");
  await wait(260);
  assert.equal(drawn(c.host), heightFor(200), "then grows");
});

test("site: grown 50 to 200, corrected to exactly 50, boosted 50 to 200 again: rests at 50, then grows", async () => {
  const c = await siteChat([line(1), sticker(50)]);
  await growLive(200);
  assert.equal(drawn(c.host), heightFor(200), "premise: grown");
  await act(async () => { latest().frame({ type: "stickerTotal", platform: "native", messageId: ID, boostCoins: 50 }); });
  await wait(20);
  assert.equal(drawn(c.host), heightFor(50), "premise: corrected to exactly where it grew from");
  await act(async () => { latest().frame({ ...sticker(200), type: "stickerMove" }); });
  assert.equal(drawn(c.host), heightFor(50), "the new boost rests at its starting size first");
  await wait(260);
  assert.equal(drawn(c.host), heightFor(200), "then grows");
});

test("site: a boost on top of a boost while the first is still resting rests at the second's start, then grows to its end", async () => {
  const c = await siteChat([line(1), sticker(60)]);
  await act(async () => { latest().frame({ ...sticker(200), type: "stickerMove" }); });
  await wait(50);
  await act(async () => { latest().frame({ ...sticker(230), type: "stickerMove" }); });
  assert.equal(drawn(c.host), heightFor(200), "rests at the size the second boost starts from");
  await wait(260);
  assert.equal(drawn(c.host), heightFor(230));
});

test("site: a correction during a boost's rest is drawn at once and the stale grow never lands", async () => {
  const c = await siteChat([line(1), sticker(60)]);
  await act(async () => { latest().frame({ ...sticker(200), type: "stickerMove" }); });
  await wait(50);
  await act(async () => { latest().frame({ type: "stickerTotal", platform: "native", messageId: ID, boostCoins: 50 }); });
  await wait(20);
  assert.equal(drawn(c.host), heightFor(50));
  await wait(260);
  assert.equal(drawn(c.host), heightFor(50), "the cancelled grow did not land");
});

test("site: the same through a reconnect (the socket's history frame carries the corrected copy)", async () => {
  const c = await siteChat([line(1), sticker(60)]);
  await act(async () => { latest().frame({ type: "history", epoch: "abab1212", seq: 2, messages: [] }); });
  await growLive(200);
  assert.equal(drawn(c.host), heightFor(200));
  await act(async () => { latest().drop(); });
  await wait(1_100);
  await act(async () => {
    latest().open();
    latest().frame({ type: "history", delta: true, epoch: "abab1212", seq: 4, messages: [{ ...sticker(50), seq: 4 }] });
  });
  await wait(20);
  assert.equal(drawn(c.host), heightFor(50));
});

test("site: a database page that left before a live boost and lands after it never draws the older size back", async () => {
  historyAnswer = { messages: [line(1), sticker(60)] };
  const c = await siteChat(undefined); // no seed: the page asks /api/chat/history
  await act(async () => { latest().frame({ type: "history", epoch: "cdcd3434", seq: 2, messages: [line(1), sticker(60)] }); });
  await growLive(200);
  await act(async () => { releaseHistory?.(); });
  await wait(30);
  const s = c.messages.find((m) => m.id === ID)!;
  assert.equal(s.boostCoins, 200, "the live total stands over the older page");
  assert.equal(drawn(c.host), heightFor(200));
});

test("OBS chat overlay: a sticker it grew returns to its true size on the frame, and through its history merge", async () => {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push(async () => { await act(async () => { root.unmount(); }); host.remove(); });
  const draw = (m: ChatMsg) => act(async () => { root.render(React.createElement(ChatMessage, { key: `native-${ID}`, msg: m, emotes: {} })); });
  // The overlay's own stickerMove step (ChatOverlay.tsx): the row with its pre-boost total stamped.
  const grown = { ...sticker(200), _prevBoostCoins: 60, _justMoved: false } as ChatMsg;
  await draw(sticker(60));
  await draw(grown);
  await wait(260);
  assert.equal(drawn(host), heightFor(200), "premise: grown");
  await draw(withStickerTotal([grown], { platform: "native", messageId: ID, boostCoins: 50 })[0]!);
  await wait(20);
  assert.equal(drawn(host), heightFor(50), "the frame");
  await draw(grown);
  await wait(260);
  await draw(mergeOverlayHistory([grown], [sticker(50)])[0]!);
  await wait(20);
  assert.equal(drawn(host), heightFor(50), "the history merge");
});
