// A change of the room's GIF settings reaches a chat already open: stream-api's `chat_settings`
// frame (chat-mod.js POST /chat/settings, asked by the Admin Panel's save) carries what changed, and
// the site's chat (useChatMessages) hands each GIF setting on as the page-wide `bb:chat-settings`
// event that chatGifs.tsx keeps the page's copy from (chatGifs.render.test.ts follows it from there).
// Driven: a fake WebSocket runs the real shared connection and the real hook is mounted in jsdom.
// Run: node --test app/lib/gifSettingsFrame.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, mountHook } from "./testDom.ts";
import "./testTsx.ts";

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
  close() { this.readyState = FakeWS.CLOSING; }
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWS;
// The page's window takes only its own events (Node's CustomEvent is another class).
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;

const { useChatMessages } = await import("./useChatMessages.ts");
const latest = () => FakeWS.all[FakeWS.all.length - 1]!;

test("a chat_settings frame hands on the changed GIF gap and rating, and only valid values", async () => {
  FakeWS.all = [];
  const seen: unknown[] = [];
  const on = (e: Event) => seen.push((e as CustomEvent).detail);
  dom.window.addEventListener("bb:chat-settings", on);
  const chat = await mountHook(() => useChatMessages({ isMod: false, initialMessages: [] }));
  try {
    await chat.act(() => { latest().open(); latest().frame({ type: "hello", internal: false }); });
    await chat.act(() => { latest().frame({ type: "chat_settings", gifGapSeconds: 45 }); });
    await chat.act(() => { latest().frame({ type: "chat_settings", gifRating: "g" }); });
    await chat.act(() => { latest().frame({ type: "chat_settings", gifMode: "everyone", gifGapSeconds: 0, gifRating: "pg-13" }); });
    await chat.act(() => { latest().frame({ type: "chat_settings", gifGapSeconds: -1, gifRating: "nc-17" }); });
    assert.deepEqual(seen, [
      { gifGapSeconds: 45 },
      { gifRating: "g" },
      { gifMode: "everyone", gifGapSeconds: 0, gifRating: "pg-13" },
    ]);
  } finally {
    dom.window.removeEventListener("bb:chat-settings", on);
    await chat.unmount();
  }
});
