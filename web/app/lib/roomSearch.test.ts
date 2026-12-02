// Search of one room (ROADMAP 24a slice 2, task 42), the simple version: the homeserver's /search
// for an unencrypted room; for an encrypted room, the messages this device has decrypted — and the
// panel says which.
// Run: node --test app/lib/roomSearch.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import "./testTsx.ts";
const { searchRequest, searchHits, searchLoaded, searchRoom, searchScope, SCOPE_WORDS } = await import("./roomSearch.ts");

const ROOM = "!general:example.test";

function ev(id: string, body: unknown, ts: number, o: { type?: string; redacted?: boolean; failed?: boolean; edit?: boolean } = {}) {
  return {
    getId: () => id, getSender: () => "@casey:example.test", getTs: () => ts,
    getType: () => o.type ?? "m.room.message", isRedacted: () => !!o.redacted, isDecryptionFailure: () => !!o.failed,
    isRelation: (t: string) => !!o.edit && t === "m.replace",
    getContent: () => (o.type === "m.room.encrypted" ? { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "x" } : { msgtype: "m.text", body }),
  };
}
function room(encrypted: boolean, timelines: unknown[][] = []) {
  return {
    roomId: ROOM,
    currentState: { getStateEvents: (t: string) => (t === "m.room.encryption" && encrypted ? [{}] : []) },
    getUnfilteredTimelineSet: () => ({ getTimelines: () => timelines.map((evs) => ({ getEvents: () => evs })) }),
  } as never;
}

test("the request: this room only, the body, newest first, no context", () => {
  assert.deepEqual(searchRequest(ROOM, "town hall"), {
    search_categories: {
      room_events: {
        search_term: "town hall",
        keys: ["content.body"],
        filter: { rooms: [ROOM] },
        order_by: "recent",
        event_context: { before_limit: 0, after_limit: 0, include_profile: false },
      },
    },
  });
});

test("the answer: one hit per message of THIS room, the reply quote taken off; malformed results dropped", () => {
  const res = {
    search_categories: {
      room_events: {
        next_batch: "b1",
        results: [
          { rank: 1, result: { event_id: "$a", room_id: ROOM, sender: "@a:example.test", origin_server_ts: 20, content: { body: "> <@b:x> old\n\nthe town hall was good" } } },
          { rank: 1, result: { event_id: "$b", room_id: "!other:example.test", sender: "@a:example.test", origin_server_ts: 10, content: { body: "town hall" } } },
          { rank: 1, result: { event_id: "$c", room_id: ROOM, sender: "@a:example.test", origin_server_ts: 5, content: {} } },
          { rank: 1 },
        ],
      },
    },
  };
  const { hits, next } = searchHits(res as never, ROOM);
  assert.deepEqual(hits, [{ eventId: "$a", sender: "@a:example.test", ts: 20, body: "the town hall was good" }]);
  assert.equal(next, "b1");
  assert.deepEqual(searchHits({} as never, ROOM).hits, [], "an empty answer");
});

test("an encrypted room searches what this device decrypted: any case, newest first, never ciphertext, an edit's own event, a deleted line or a failure", () => {
  const live = [
    ev("$1", "Did anyone watch the Town Hall", 1),
    ev("$2", "unrelated", 2),
    ev("$3", null, 3, { type: "m.room.encrypted" }),
    ev("$4", "town hall again", 4, { failed: true }),
    ev("$5", "* town hall (edited)", 5, { edit: true }),
    ev("$6", "town hall", 6, { redacted: true }),
    ev("$7", "the TOWN HALL replay", 7),
  ];
  const older = [ev("$0", "town hall last week", 0), ev("$1", "Did anyone watch the Town Hall", 1)];
  const hits = searchLoaded(room(true, [older, live]), "  town hall ");
  assert.deepEqual(hits.map((h) => h.eventId), ["$7", "$1", "$0"], "each message once, newest first, from every loaded timeline");
  assert.deepEqual(searchLoaded(room(true, [live]), "   "), [], "a blank term finds nothing");
});

test("the scope and its words: an encrypted room says it searches this device's loaded messages", () => {
  assert.equal(searchScope(room(true)), "loaded");
  assert.equal(searchScope(room(false)), "server");
  assert.match(SCOPE_WORDS.loaded, /^Searches the messages loaded on this device\./);
  assert.match(SCOPE_WORDS.server, /every message in this room/);
});

test("searchRoom: the server for an unencrypted room, never for an encrypted one; a blank term asks nobody", async () => {
  const calls: unknown[] = [];
  const client = { search: async (a: unknown) => { calls.push(a); return { search_categories: { room_events: { results: [
    { rank: 1, result: { event_id: "$s", room_id: ROOM, sender: "@a:example.test", origin_server_ts: 9, content: { body: "town hall" } } },
  ] } } }; } } as never;
  const hits = await searchRoom(client, room(false), " town hall ");
  assert.deepEqual(calls, [{ body: searchRequest(ROOM, "town hall") }], "one request, the term trimmed");
  assert.deepEqual(hits.map((h) => h.eventId), ["$s"]);
  calls.length = 0;
  const enc = await searchRoom(client, room(true, [[ev("$e", "town hall", 1)]]), "town hall");
  assert.deepEqual(calls, [], "an encrypted room's words never go to the server");
  assert.deepEqual(enc.map((h) => h.eventId), ["$e"]);
  assert.deepEqual(await searchRoom(client, room(false), "  "), []);
  assert.deepEqual(calls, []);
});

test("RETRY: a refused search rejects, and the next press asks again", async () => {
  let n = 0;
  const client = { search: async () => { n++; if (n === 1) throw new Error("M_LIMIT_EXCEEDED"); return { search_categories: { room_events: { results: [] } } }; } } as never;
  await assert.rejects(searchRoom(client, room(false), "x"));
  assert.deepEqual(await searchRoom(client, room(false), "x"), []);
  assert.equal(n, 2);
});
