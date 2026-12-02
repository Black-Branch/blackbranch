// The room header's search (ROADMAP 24a slice 2, task 42), mounted: the panel under the header's
// search button. It says what it searches (every message, or — in an encrypted room — the messages
// loaded on this device), lists the hits, and a hit jumps to the message.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/community/roomSearch.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act } from "../../lib/testDom.ts";
import { stripComments } from "../../lib/testSource.ts";
import "../../lib/testTsx.ts";
const { RoomSearch } = await import("./RoomSearch.tsx");
const { createRoot } = await import("react-dom/client");

const ROOM = "!general:example.test";
function ev(id: string, body: string, ts: number) {
  return {
    getId: () => id, getSender: () => "@casey:example.test", getTs: () => ts, getType: () => "m.room.message",
    isRedacted: () => false, isDecryptionFailure: () => false, isRelation: () => false, getContent: () => ({ msgtype: "m.text", body }),
  };
}
function room(id: string, encrypted: boolean, events: unknown[] = []) {
  return {
    roomId: id,
    currentState: { getStateEvents: (t: string) => (t === "m.room.encryption" && encrypted ? [{}] : []) },
    getUnfilteredTimelineSet: () => ({ getTimelines: () => [{ getEvents: () => events }] }),
    getMember: () => null,
  };
}
function client(script: Array<"ok" | "fail"> = []) {
  const calls: unknown[] = [];
  return {
    calls,
    search: async (a: unknown) => {
      calls.push(a);
      if (script.shift() === "fail") throw new Error("M_UNKNOWN");
      return { search_categories: { room_events: { results: [
        { rank: 1, result: { event_id: "$new", room_id: ROOM, sender: "@casey:example.test", origin_server_ts: 2_000, content: { body: "the town hall replay" } } },
        { rank: 1, result: { event_id: "$old", room_id: ROOM, sender: "@casey:example.test", origin_server_ts: 1_000, content: { body: "Did anyone watch the town hall" } } },
      ] } } };
    },
  };
}

async function mount(props: Record<string, unknown>) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  const base = { open: true, onClose: () => {}, onJump: async () => true };
  const render = async (p: Record<string, unknown>) => { await act(async () => { root.render(React.createElement(RoomSearch as never, { ...base, ...p })); }); };
  await render(props);
  const input = () => el.querySelector("input[data-room-search]") as HTMLInputElement;
  const search = async (v: string) => {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
      set.call(input(), v);
      input().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => { (input().form as HTMLFormElement).requestSubmit(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  const hits = () => [...el.querySelectorAll("[data-search-hit]")] as HTMLButtonElement[];
  const note = () => el.querySelector("[data-search-note]")?.textContent ?? null;
  return { el, render, input, search, hits, note, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}

test("an unencrypted room: the server is asked for this room; the hits list newest first and say who and what", async () => {
  const c = client();
  const m = await mount({ client: c, room: room(ROOM, false) });
  try {
    assert.ok(m.input(), "the search box");
    assert.equal(m.input().getAttribute("aria-label"), "Search this room");
    assert.match(m.note() ?? "", /every message in this room/);
    await m.search("town hall");
    assert.equal(c.calls.length, 1);
    assert.deepEqual((c.calls[0] as { body: { search_categories: { room_events: { filter: unknown } } } }).body.search_categories.room_events.filter, { rooms: [ROOM] });
    assert.deepEqual(m.hits().map((h) => h.getAttribute("data-search-hit")), ["$new", "$old"]);
    assert.match(m.hits()[0]!.textContent ?? "", /the town hall replay/);
    assert.match(m.hits()[0]!.textContent ?? "", /casey/);
  } finally { await m.done(); }
});

test("an encrypted room: it SAYS it searches the messages loaded on this device, and never asks the server", async () => {
  const c = client();
  const m = await mount({ client: c, room: room(ROOM, true, [ev("$e1", "town hall tonight", 5), ev("$e2", "other", 6)]) });
  try {
    assert.match(m.note() ?? "", /^Searches the messages loaded on this device\./);
    await m.search("TOWN");
    assert.equal(c.calls.length, 0);
    assert.deepEqual(m.hits().map((h) => h.getAttribute("data-search-hit")), ["$e1"]);
  } finally { await m.done(); }
});

test("a hit jumps to the message and closes the panel; one too far back says so and stays", async () => {
  const jumped: string[] = [];
  let closed = 0;
  let ok = true;
  const m = await mount({ client: client(), room: room(ROOM, false), onJump: async (id: string) => { jumped.push(id); return ok; }, onClose: () => { closed++; } });
  try {
    await m.search("town hall");
    await act(async () => { m.hits()[1]!.click(); });
    assert.deepEqual(jumped, ["$old"]);
    assert.equal(closed, 1);
    ok = false;
    await act(async () => { m.hits()[0]!.click(); });
    assert.equal(closed, 1, "not closed");
    assert.match(m.el.textContent ?? "", /too far back to jump to/);
  } finally { await m.done(); }
});

test("nothing found says so", async () => {
  const m = await mount({ client: client(), room: room(ROOM, true, []) });
  try {
    await m.search("nothing here");
    assert.equal(m.hits().length, 0);
    assert.match(m.el.textContent ?? "", /No messages found/);
  } finally { await m.done(); }
});

test("RETRY: a refused search says so, and pressing Search again asks again and shows the hits", async () => {
  const c = client(["fail", "ok"]);
  const m = await mount({ client: c, room: room(ROOM, false) });
  try {
    await m.search("town hall");
    assert.match(m.el.textContent ?? "", /Search didn.t work/);
    assert.equal(m.hits().length, 0);
    await m.search("town hall");
    assert.equal(c.calls.length, 2);
    assert.equal(m.hits().length, 2);
    assert.doesNotMatch(m.el.textContent ?? "", /Search didn.t work/, "the old error is gone");
  } finally { await m.done(); }
});

test("RESTART: another room (or a fresh panel) starts empty, with that room's own words", async () => {
  const c = client();
  const m = await mount({ client: c, room: room(ROOM, false) });
  try {
    await m.search("town hall");
    assert.equal(m.hits().length, 2);
    await m.render({ client: c, room: room("!secret:example.test", true) });
    assert.equal(m.hits().length, 0, "the last room's hits do not follow");
    assert.equal(m.input().value, "", "nor its term");
    assert.match(m.note() ?? "", /loaded on this device/);
  } finally { await m.done(); }
  const again = await mount({ client: c, room: room(ROOM, false) });
  try { assert.equal(again.hits().length, 0); } finally { await again.done(); }
});

test("closed: nothing renders; Escape closes", async () => {
  let closed = 0;
  const m = await mount({ client: client(), room: room(ROOM, false), open: false, onClose: () => { closed++; } });
  try {
    assert.equal(m.el.innerHTML, "");
    await m.render({ client: client(), room: room(ROOM, false), open: true, onClose: () => { closed++; } });
    await act(async () => { dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" })); });
    assert.equal(closed, 1);
  } finally { await m.done(); }
});

// ── the header's wiring (Timeline.tsx): source pins ─────────────────────────
const tlRaw = readFileSync(new URL("./Timeline.tsx", import.meta.url), "utf8");
const tl = stripComments(tlRaw);

test("the header shows the room's own topic (roomTopic) and never the raw topic event", () => {
  assert.match(tl, /import \{ roomTopic \} from "@\/app\/lib\/roomTopic";/);
  assert.match(tl, /const topic = [^;]*roomTopic\(room\)/);
  assert.match(tl, /data-room-topic/);
  assert.doesNotMatch(tl, /getStateEvents\("m\.room\.topic"\)/, "the bridge's bookkeeping came from reading it raw");
});

test("the header's search button opens the panel, which jumps through the timeline's own jump", () => {
  assert.match(tl, /label="Search this room"/);
  assert.match(tl, /<RoomSearch client=\{client\} room=\{room\} open=\{searchOpen\} onClose=\{closeSearch\} onJump=\{jumpToEvent\} \/>/);
});

test("vacuity anchors", () => {
  assert.match(tlRaw, /\n {6}\)\}\n {4}<\/div>\n {2}\);\n\}\n$/, "Timeline.tsx read to its end");
});
