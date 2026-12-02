// A refunded boost's sticker returns to its true size for a viewer already connected (task 113b,
// round 2). stream-api sends `stickerTotal` (chat-mod.js POST /chat/sticker-total) after a refused
// boost's release changed the stored total; the frame carries the size and nothing else.
//   • the site's chat (useChatMessages) and the OBS chat overlay (ChatOverlay) take the size for
//     that sticker only: same place, no move, no entrance replay, every other row untouched;
//   • an unknown id, or a sticker no longer on screen, changes nothing (the list itself is kept);
//   • a page that reconnects takes a shown sticker's size from the server's copy in the history
//     frame, as it already took a vote's score and a deletion.
// Driven: a fake WebSocket runs the real shared connection and the real hook is mounted in jsdom.
// Run: node --test app/lib/stickerTotalFrame.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mountHook } from "./testDom.ts";
import { stripComments } from "./testSource.ts";
import "./testTsx.ts";
import type { ChatMsg } from "./chatMsg.ts";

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

const { useChatMessages, withStickerTotal } = await import("./useChatMessages.ts");
const latest = () => FakeWS.all[FakeWS.all.length - 1]!;

function line(id: number): ChatMsg {
  return { type: "message", platform: "twitch", id: `t${id}`, username: "casey", message: `line ${id}`, ts: 1_000 + id } as unknown as ChatMsg;
}
const STICKER = 50;
function sticker(boostCoins: number): ChatMsg {
  return { type: "message", platform: "native", id: STICKER, username: "robin", system: "sticker", emoteName: "Look",
    emoteUrl: "https://example.test/look.png", boostCoins, ts: 1_001.5 } as unknown as ChatMsg;
}
const total = (messageId: number | string, boostCoins: number, platform = "native") => ({ type: "stickerTotal", platform, messageId, boostCoins });

async function mounted() {
  FakeWS.all = [];
  const seed = [line(1), sticker(60), line(2)];
  const chat = await mountHook(() => useChatMessages({ isMod: false, initialMessages: seed }));
  await chat.act(() => { latest().open(); latest().frame({ type: "hello", internal: false }); });
  return chat;
}

test("the site: a stickerTotal frame sets that sticker's size, in place, and nothing else", async () => {
  const chat = await mounted();
  try {
    const before = chat.current.messages;
    await chat.act(() => { latest().frame(total(STICKER, 40)); });
    const after = chat.current.messages;
    assert.deepEqual(after.map((m) => m.id), ["t1", STICKER, "t2"], "no move: the sticker keeps its place");
    const s = after[1]!;
    assert.equal(s.boostCoins, 40, "the true size");
    assert.ok(!s._justMoved && !s._anim, "no slide, no entrance replay");
    assert.equal(s._prevBoostCoins, undefined, "no grow-from: it is drawn at the true size");
    assert.ok(after[0] === before[0] && after[2] === before[2], "every other row is the same object (nothing re-renders, nothing scrolls)");
    assert.equal(chat.current.messages.length, 3);
  } finally { await chat.unmount(); }
});

test("the site: an unknown id, another platform's id, or a sticker not on screen changes nothing", async () => {
  const chat = await mounted();
  try {
    const before = chat.current.messages;
    await chat.act(() => { latest().frame(total(STICKER + 1, 10)); });
    await chat.act(() => { latest().frame(total(STICKER, 10, "twitch")); });
    await chat.act(() => { latest().frame(total("t1", 10, "twitch")); }); // a line that is no sticker
    assert.ok(chat.current.messages === before, "the list itself is kept: no re-render");
    assert.equal(chat.current.messages[0]!.boostCoins, undefined);
  } finally { await chat.unmount(); }
});

test("the site: a page that reconnects takes a shown sticker's size from the server's copy", async () => {
  const chat = await mounted();
  try {
    await chat.act(() => {
      latest().frame({ type: "history", epoch: "ffff6666", seq: 3, messages: [] });
      latest().drop();
    });
    await new Promise((r) => setTimeout(r, 1_100));
    await chat.act(() => {
      latest().open();
      latest().frame({ type: "history", delta: true, epoch: "ffff6666", seq: 4, messages: [{ ...sticker(40), seq: 4 }] });
    });
    const s = chat.current.messages.find((m) => m.id === STICKER)!;
    assert.equal(s.boostCoins, 40, "the server's copy wins over the one the page held");
    assert.deepEqual(chat.current.messages.map((m) => m.id), ["t1", STICKER, "t2"], "in place");
    assert.ok(!s._justMoved, "no slide");
  } finally { await chat.unmount(); }
});

test("withStickerTotal (the one rule both chats use): the size in place; anything else is the list itself", () => {
  const rows = [line(1), sticker(60), line(2)];
  const next = withStickerTotal(rows, { platform: "native", messageId: STICKER, boostCoins: 40 });
  assert.notEqual(next, rows);
  assert.equal(next[1]!.boostCoins, 40);
  assert.ok(next[0] === rows[0] && next[2] === rows[2]);
  assert.ok(withStickerTotal(rows, { platform: "native", messageId: 99, boostCoins: 40 }) === rows, "unknown id");
  assert.ok(withStickerTotal(rows, { platform: "native", messageId: STICKER, boostCoins: 60 }) === rows, "already true: nothing to do");
  for (const bad of [NaN, Infinity, "40" as unknown as number]) {
    assert.ok(withStickerTotal(rows, { platform: "native", messageId: STICKER, boostCoins: bad }) === rows, `a size that is not a number (${String(bad)}) is ignored`);
  }
  assert.ok(withStickerTotal(rows, { platform: "native", messageId: String(STICKER), boostCoins: 40 })[1]!.boostCoins === 40, "a string id on the wire");
  const moved = { ...sticker(60), _prevBoostCoins: 30, _justMoved: true } as ChatMsg;
  const after = withStickerTotal([moved], { platform: "native", messageId: STICKER, boostCoins: 40 })[0]!;
  assert.ok(after._prevBoostCoins === undefined && after._justMoved === false, "an earlier boost's slide and grow are not replayed");
});

test("the OBS chat overlay applies the frame through the same rule", () => {
  const raw = readFileSync(join(import.meta.dirname, "../features/chat/ChatOverlay.tsx"), "utf8");
  assert.match(raw.slice(-200), /<\/>\s*\)\s*;\s*}\s*$/, "END anchor: the overlay read to its end");
  const src = stripComments(raw);
  assert.match(src, /data\.type === "stickerTotal"\) \{\s*setMessages\(\(prev\) => withStickerTotal\(prev, data\)\);/);
  assert.match(src, /import \{[^}]*\bwithStickerTotal\b[^}]*\} from "@\/app\/lib\/useChatMessages"/);
});
