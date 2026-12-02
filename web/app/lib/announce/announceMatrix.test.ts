// The announcements account's homeserver calls, with a scripted homeserver: the exact request a
// post makes, the join-once when it is not in the room yet, which refusals are final, and the
// read-only check (whoami, membership, power, the levels to post and to notify, encryption).
// announce.hs.test.ts asks a real Synapse the same things.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAnnounceMatrix } from "./announceMatrix.ts";
import { announcementContent } from "./announceText.ts";

type Req = { method: string; url: string; auth: string | null; body: unknown };
function hs(answer: (r: Req) => Response | Promise<Response>) {
  const reqs: Req[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const r: Req = { method: init?.method ?? "GET", url: String(url), auth: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : null };
    reqs.push(r);
    return answer(r);
  }) as typeof fetch;
  return { reqs, m: createAnnounceMatrix({ base: () => "https://hs.test/", fetchImpl }) };
}
const ROOM = "!alerts:hs.test";
const err = (status: number, errcode: string, error = "") => Response.json({ errcode, error }, { status });

test("a post: PUT m.room.message under the transaction id, with the account's token and the content as built", async () => {
  const { reqs, m } = hs(() => Response.json({ event_id: "$e1" }));
  const content = announcementContent("Casey is live", true);
  assert.deepEqual(await m.send(ROOM, "bb-announce-7", content, "tok"), { ok: true, eventId: "$e1" });
  assert.deepEqual(reqs, [{ method: "PUT", url: "https://hs.test/_matrix/client/v3/rooms/!alerts%3Ahs.test/send/m.room.message/bb-announce-7", auth: "Bearer tok", body: content }]);
});

test("not in the room: it joins once and posts again under the SAME transaction id", async () => {
  let joined = false;
  const { reqs, m } = hs((r) => {
    if (r.method === "POST") { joined = true; return Response.json({ room_id: ROOM }); }
    return joined ? Response.json({ event_id: "$e2" }) : err(403, "M_FORBIDDEN", "User not in room");
  });
  assert.deepEqual(await m.send(ROOM, "bb-announce-8", announcementContent("x", false), "tok"), { ok: true, eventId: "$e2" });
  assert.deepEqual(reqs.map((r) => `${r.method} ${r.url.replace("https://hs.test/_matrix/client", "")}`), [
    "PUT /v3/rooms/!alerts%3Ahs.test/send/m.room.message/bb-announce-8",
    "POST /v3/join/!alerts%3Ahs.test",
    "PUT /v3/rooms/!alerts%3Ahs.test/send/m.room.message/bb-announce-8",
  ]);
});

test("a join refused says to invite the account; it is not final (an invite fixes it)", async () => {
  const { m } = hs(() => err(403, "M_FORBIDDEN", "You are not invited to this room."));
  const r = await m.send(ROOM, "t", announcementContent("x", false), "tok");
  assert.ok(!r.ok);
  assert.match(r.error, /invite it first/);
  assert.notEqual(r.final, true);
});

test("which refusals are final: 400 and 413 are; 401, 429, 5xx and no answer are tried again", async () => {
  for (const [status, final] of [[400, true], [413, true], [401, false], [429, false], [502, false]] as const) {
    const { m } = hs(() => err(status, "M_X"));
    const r = await m.send(ROOM, "t", announcementContent("x", false), "tok");
    assert.ok(!r.ok);
    assert.equal(r.final === true, final, String(status));
    assert.match(r.error, new RegExp(`answered ${status} M_X`));
  }
  const { m } = hs(() => { throw new Error("ECONNREFUSED"); });
  const r = await m.send(ROOM, "t", announcementContent("x", false), "tok");
  assert.ok(!r.ok && /did not answer \(ECONNREFUSED\)/.test(r.error) && r.final !== true);
});

test("the check: whoami, membership, power, the levels to post and to notify, encryption — read only", async () => {
  const state: Record<string, Response | (() => Response)> = {
    "m.room.power_levels": () => Response.json({ users: { "@ann:hs.test": 50 }, users_default: 0, events: { "m.room.message": 50 }, events_default: 0, notifications: { room: 50 }, ban: 50, kick: 60, redact: 55, state_default: 70 }),
    "m.room.create": () => Response.json({ room_version: "12" }),
    "m.room.encryption": () => err(404, "M_NOT_FOUND"),
  };
  const { reqs, m } = hs((r) => {
    if (r.url.endsWith("/whoami")) return Response.json({ user_id: "@ann:hs.test" });
    if (r.url.endsWith("/joined_rooms")) return Response.json({ joined_rooms: [ROOM] });
    const type = decodeURIComponent(r.url.split("/state/")[1]!.replace(/\/$/, ""));
    const s = state[type]!;
    return typeof s === "function" ? s() : s;
  });
  assert.deepEqual(await m.check(ROOM, "tok"), { userId: "@ann:hs.test", tokenError: null, joined: true, power: 50, postLevel: 50, notifyLevel: 50, modLevel: 50, encrypted: false, roomError: null });
  assert.ok(reqs.every((r) => r.method === "GET"), "the check never writes");
  // An encrypted room, a default notify level, an additional creator.
  state["m.room.encryption"] = () => Response.json({ algorithm: "m.megolm.v1.aes-sha2" });
  state["m.room.power_levels"] = () => Response.json({ users_default: 0, events_default: 0 });
  state["m.room.create"] = () => Response.json({ room_version: "12", additional_creators: ["@ann:hs.test"] });
  const f = await m.check(ROOM, "tok");
  assert.deepEqual([f.encrypted, f.notifyLevel, f.postLevel, f.power], [true, 50, 0, 1e9]);
  assert.equal(f.modLevel, 50, "Matrix's own defaults: ban, kick, redact and state_default 50");
  state["m.room.power_levels"] = () => Response.json({ ban: 75, kick: 60, redact: 80, state_default: 90 });
  assert.equal((await m.check(ROOM, "tok")).modLevel, 60, "the lowest of the four");
});

test("the check: a v12 room's creator (the create event's sender, read from the full state) holds unlimited power", async () => {
  const full: unknown[] = [{ type: "m.room.create", state_key: "", sender: "@ann:hs.test", content: { room_version: "12" } }];
  let version = "12";
  const { reqs, m } = hs((r) => {
    if (r.url.endsWith("/whoami")) return Response.json({ user_id: "@ann:hs.test" });
    if (r.url.endsWith("/joined_rooms")) return Response.json({ joined_rooms: [ROOM] });
    if (r.url.endsWith("/state")) return Response.json(full);
    const type = decodeURIComponent(r.url.split("/state/")[1]!.replace(/\/$/, ""));
    if (type === "m.room.create") return Response.json({ room_version: version });
    if (type === "m.room.power_levels") return Response.json({ users: {}, events_default: 50 });
    return err(404, "M_NOT_FOUND");
  });
  assert.equal((await m.check(ROOM, "tok")).power, 1e9);
  // Before v12 a creator has no such power: the list decides, and the full state is never read.
  version = "11";
  const before = reqs.length;
  assert.equal((await m.check(ROOM, "tok")).power, 0);
  assert.ok(!reqs.slice(before).some((r) => r.url.endsWith("/state")));
});

test("the check: a refused token, a room it is not in", async () => {
  const bad = hs(() => err(401, "M_UNKNOWN_TOKEN", "Invalid access token"));
  const f = await bad.m.check(ROOM, "tok");
  assert.equal(f.userId, null);
  assert.equal(f.tokenError, "the homeserver answered 401 M_UNKNOWN_TOKEN: Invalid access token");
  const out = hs((r) => (r.url.endsWith("/whoami") ? Response.json({ user_id: "@ann:hs.test" }) : Response.json({ joined_rooms: ["!other:hs.test"] })));
  const g = await out.m.check(ROOM, "tok");
  assert.deepEqual([g.userId, g.joined, g.power], ["@ann:hs.test", false, null]);
  assert.equal(out.reqs.length, 2, "nothing is read from a room it is not in");
});
