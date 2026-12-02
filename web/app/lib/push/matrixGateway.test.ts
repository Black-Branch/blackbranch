// The Matrix push gateway as a hostile caller meets it (no database: the device lookup and the
// queue are stand-ins that record what they were asked). What a homeserver's call turns into for a
// person: a DM → "New message from …", a mention → "… mentioned you in …", anything else nothing;
// never any message text, never anyone's Matrix id; an unknown pushkey is rejected (the homeserver
// then drops that pusher); shapes, sizes and rates are capped; failures answer fixed words.
// The real chain (Synapse → this gateway → a push service that decrypts) is matrixPush.hs.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMatrixGateway, classify } from "./matrixGateway.ts";
import { pushkeyHash } from "./matrixPusher.ts";

const KEY = "k".repeat(43);
const SECRET = "the words nobody may see";

type Taken = import("./pushSender.ts").MatrixTake;
function world(o: { rows?: Record<string, unknown>[]; fail?: boolean; now?: () => number; announcement?: (e: { sender: string; roomId: string; eventId: string }) => boolean; state?: { on: boolean; ready: boolean } } = {}) {
  const taken: Taken[] = [];
  const seen = new Set<string>();
  let kicks = 0;
  const asked: unknown[][] = [];
  const g = createMatrixGateway({
    query: async (_sql, params) => {
      asked.push(params ?? []);
      if (o.fail) throw new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2");
      const hashes = (params?.[0] ?? []) as string[];
      return { rows: (o.rows ?? [{ id: "7", matrix_id: "@ana:site.test", kinds: ["golive", "dm", "mention"], matrix_pushkey_hash: pushkeyHash(KEY) }]).filter((r) => hashes.includes(String(r.matrix_pushkey_hash))), rowCount: null };
    },
    sender: {
      takeMatrix: async (m) => { const k = `${m.subscriptionId}:${m.eventId}`; if (seen.has(k)) return false; seen.add(k); taken.push(m); return true; },
      kick: () => { kicks++; },
    },
    settings: () => ({ on: o.state?.on ?? true, ready: o.state?.ready ?? true, site: "Casey's place", icon: "/icon.png" }),
    isAnnouncement: (e) => o.announcement?.(e) ?? false,
    now: o.now,
    log: { warn() {} },
  });
  return { g, taken, asked, kicks: () => kicks };
}

const dm = (over: Record<string, unknown> = {}, tweaks: Record<string, unknown> = { sound: "default" }) => JSON.stringify({
  notification: {
    event_id: "$ev1", room_id: "!dm:site.test", type: "m.room.message", sender: "@bo:site.test", sender_display_name: "Bo", prio: "high",
    content: { msgtype: "m.text", body: SECRET }, counts: { unread: 3 },
    devices: [{ app_id: "app.blackbranch.webpush", pushkey: KEY, pushkey_ts: 1, data: {}, tweaks }], ...over,
  },
});

test("a direct message: 'New message from Bo', the room to open, never what was written", async () => {
  const w = world();
  const r = await w.g.handle(dm());
  assert.deepEqual(r, { status: 200, body: { rejected: [] } });
  assert.equal(w.taken.length, 1);
  const t = w.taken[0]!;
  assert.deepEqual([t.kind, t.subscriptionId, t.eventId, t.roomId], ["dm", "7", "$ev1", "!dm:site.test"]);
  assert.equal(t.payload.body, "New message from Bo");
  assert.equal(t.payload.title, "Casey's place");
  assert.equal(t.payload.url, "/community?room=!dm%3Asite.test");
  assert.equal(t.payload.room, "!dm:site.test");
  assert.match(t.payload.tag, /^room-[A-Za-z0-9_-]{16}$/);
  const all = JSON.stringify(t);
  assert.ok(!all.includes(SECRET) && !all.includes("@bo:site.test"), "no message text and no Matrix id of a person");
  assert.equal(w.kicks(), 1, "the sender runs at once");
});

test("the homeserver calls twice for one event (a retry): one notification", async () => {
  const w = world();
  assert.equal((await w.g.handle(dm())).status, 200);
  assert.equal((await w.g.handle(dm())).status, 200);
  assert.equal(w.taken.length, 1);
});

test("a mention in a room names who and where; an encrypted DM; a request; everything else is nothing", () => {
  const room = { type: "m.room.message", sender_display_name: "Bo", room_name: "General" };
  assert.deepEqual(classify(room, { highlight: true, sound: "default" }), { kind: "mention", body: "Bo mentioned you in General" });
  assert.deepEqual(classify({ ...room, room_name: undefined, type: "m.room.encrypted" }, { sound: "default" }), { kind: "dm", body: "New message from Bo" });
  assert.deepEqual(classify({ ...room, room_name: "Bo" }, { highlight: true }), { kind: "dm", body: "New message from Bo" }, "a mention in a DM is the DM");
  assert.deepEqual(classify({ type: "m.room.member", membership: "invite", user_is_target: true, sender_display_name: "Bo" }, { sound: "default" }),
    { kind: "dm", body: "New message request from Bo" });
  assert.equal(classify({ type: "m.room.member", membership: "invite", user_is_target: true, sender_display_name: "Bo", room_name: "Book club" }, { sound: "default" }), null,
    "an invitation to a named room is not a message");
  assert.equal(classify(room, {}), null, "a plain room message (no highlight, no ring) is nothing");
  assert.equal(classify({ ...room, room_name: "General" }, { sound: "default" }), null, "a ringing named room is not a DM");
  assert.equal(classify({ ...room, type: "m.reaction" }, { highlight: true }), null);
  assert.equal(classify({ ...room, type: "m.call.invite", room_name: undefined }, { sound: "ring" }), null);
  assert.equal(classify({ type: "m.room.message" }, { sound: "default" })?.body, "New message from Someone");
});

test("a name is cleaned: no control or direction characters, one line, clipped", () => {
  const c = classify({ type: "m.room.message", sender_display_name: "Bo‮\u0000\n  evil\tname" + "x".repeat(200), room_name: "Gen​eral" }, { highlight: true })!;
  assert.ok(!/[‮\u0000\n\t​]/.test(c.body), c.body);
  assert.match(c.body, /^Bo evil namex+… mentioned you in General$/);
  assert.ok(c.body.length < 100);
});

test("an unknown pushkey is rejected (the homeserver drops that pusher); a device that no longer takes DMs or mentions too", async () => {
  const w = world();
  const r = await w.g.handle(JSON.stringify({ notification: { event_id: "$e", room_id: "!r:s", type: "m.room.message", devices: [{ pushkey: "nope" }, { pushkey: KEY, tweaks: { sound: "default" } }] } }));
  assert.deepEqual(r, { status: 200, body: { rejected: ["nope"] } });
  const off = world({ rows: [{ id: "7", matrix_id: "@ana:site.test", kinds: ["golive"], matrix_pushkey_hash: pushkeyHash(KEY) }] });
  assert.deepEqual((await off.g.handle(dm())).body, { rejected: [KEY] });
  assert.equal(off.taken.length, 0);
  assert.deepEqual(w.asked[0], [[pushkeyHash("nope"), pushkeyHash(KEY)]], "looked up by the pushkey's hash only");
});

test("a kind the device does not take, a badge-only call, the announcements account: answered, nothing sent", async () => {
  const mentionsOnly = world({ rows: [{ id: "7", matrix_id: "@ana:site.test", kinds: ["mention"], matrix_pushkey_hash: pushkeyHash(KEY) }] });
  assert.deepEqual((await mentionsOnly.g.handle(dm())).body, { rejected: [] });
  assert.equal(mentionsOnly.taken.length, 0);
  const w = world();
  const badge = JSON.stringify({ notification: { id: "", type: null, sender: "", counts: { unread: 0 }, devices: [{ pushkey: KEY }] } });
  assert.deepEqual(await w.g.handle(badge), { status: 200, body: { rejected: [] } });
  const asked: unknown[] = [];
  const ann = world({ announcement: (e) => { asked.push(e); return e.sender === "@bo:site.test"; } });
  await ann.g.handle(dm({}, { highlight: true }));
  assert.equal(ann.taken.length + w.taken.length, 0);
  assert.deepEqual(asked, [{ sender: "@bo:site.test", roomId: "!dm:site.test", eventId: "$ev1" }], "asked about THIS event, in its room");
  // Posting as the owner's own account: their other messages are not announcements and still notify.
  const own = world({ announcement: (e) => e.eventId === "$posted" });
  await own.g.handle(dm({}, { highlight: true }));
  assert.equal(own.taken.length, 1);
});

test("hostile shapes: not JSON, no devices, too many devices, an oversized pushkey, a room or event id that is not one", async () => {
  const w = world();
  for (const body of [null, "", "{", "[]", JSON.stringify({ notification: [] }), JSON.stringify({ notification: { devices: [] } }),
    JSON.stringify({ notification: { devices: Array.from({ length: 5 }, () => ({ pushkey: KEY })) } })]) {
    const r = await w.g.handle(body);
    assert.equal(r.status, 400, String(body));
    assert.deepEqual(Object.keys(r.body).sort(), ["errcode", "error"]);
  }
  assert.deepEqual((await w.g.handle(JSON.stringify({ notification: { devices: [{ pushkey: "x".repeat(600) }] } }))).body, { rejected: [] }, "never looked up");
  await w.g.handle(dm({ room_id: "not a room" }));
  await w.g.handle(dm({ event_id: "$" + "e".repeat(400) }));
  assert.equal(w.taken.length, 0);
});

test("a flood of junk in the same second never delays or refuses a real call: no budget is shared with callers who know no pushkey", async () => {
  const t = 1_000_000;
  const w = world({ now: () => t });
  const junk: Promise<{ status: number }>[] = [];
  for (let i = 0; i < 2000; i++) {
    junk.push(w.g.handle(i % 2 ? "{not json" : JSON.stringify({ notification: { event_id: `$j${i}`, room_id: "!r:s", type: "m.room.message", devices: [{ pushkey: `guess-${i}` }] } })));
  }
  const real = await w.g.handle(dm({ event_id: "$real" }));
  const answers = await Promise.all(junk);
  assert.deepEqual(real, { status: 200, body: { rejected: [] } }, "the real call is answered as usual");
  assert.deepEqual(w.taken.map((m) => m.eventId), ["$real"], "and its notification is taken");
  assert.ok(answers.every((a) => a.status === 400 || a.status === 200), "junk is answered (400 or rejected), never 'busy'");
  assert.equal(w.asked.length, 1000 + 1, "a bad shape costs no lookup; a well-formed guess costs one");
});

test("rates: one KNOWN device past 30 notifications a minute is answered and dropped; the next minute it is sent again", async () => {
  let t = 1_000_000;
  const w = world({ now: () => t });
  const answers: number[] = [];
  for (let i = 0; i < 40; i++) answers.push((await w.g.handle(dm({ event_id: `$e${i}` }))).status);
  assert.ok(answers.every((s) => s === 200), "never 'busy' (a refusal would hold the homeserver's queue for that person)");
  assert.equal(w.taken.length, 30, "one device: at most 30 a minute");
  t += 61_000;
  await w.g.handle(dm({ event_id: "$later" }));
  assert.equal(w.taken.length, 31, "the next minute it is sent again");
});

test("a database failure answers fixed words (the homeserver retries), never what failed", async () => {
  const w = world({ fail: true });
  const r = await w.g.handle(dm());
  assert.deepEqual(r, { status: 503, body: { errcode: "M_UNKNOWN", error: "unavailable" } });
});

test("the site's own state never rejects a pusher: switched off → answered and dropped; no usable key → 503 (retried); an unknown pushkey is still rejected", async () => {
  const both = (state: { on: boolean; ready: boolean }) => world({ state }).g.handle(JSON.stringify({
    notification: { event_id: "$e", room_id: "!dm:site.test", type: "m.room.message", sender_display_name: "Bo",
      devices: [{ pushkey: KEY, tweaks: { sound: "default" } }, { pushkey: "nope" }] },
  }));
  const off = world({ state: { on: false, ready: true } });
  assert.deepEqual(await off.g.handle(dm()), { status: 200, body: { rejected: [] } }, "the owner switched it off: kept, dropped");
  assert.equal(off.taken.length, 0);
  const nokey = world({ state: { on: true, ready: false } });
  assert.deepEqual(await nokey.g.handle(dm()), { status: 503, body: { errcode: "M_UNKNOWN", error: "unavailable" } }, "a key that can't be read for a moment: retried, kept");
  assert.equal(nokey.taken.length, 0);
  assert.deepEqual((await both({ on: false, ready: false })).body, { rejected: ["nope"] }, "off: only the unknown one");
  assert.deepEqual(await both({ on: true, ready: false }), { status: 503, body: { errcode: "M_UNKNOWN", error: "unavailable" } }, "no key: nothing rejected");
});

test("an own address's pushkey: the notification is taken for that address (never a browser device of the same id); a stopped one is rejected", async () => {
  // The database answers an address's kinds as empty while it is not on (matrixGateway's query).
  const w = world({ rows: [
    { t: "a", id: "7", matrix_id: "@ana:site.test", kinds: ["dm"], matrix_pushkey_hash: pushkeyHash(KEY) },
    { t: "a", id: "8", matrix_id: "@ana:site.test", kinds: [], matrix_pushkey_hash: pushkeyHash("s".repeat(43)) },
  ] });
  assert.deepEqual(await w.g.handle(dm()), { status: 200, body: { rejected: [] } });
  assert.deepEqual([w.taken[0]!.addressId, w.taken[0]!.subscriptionId], ["7", undefined]);
  const stopped = await w.g.handle(dm({ devices: [{ app_id: "app.blackbranch.webpush", pushkey: "s".repeat(43), data: {}, tweaks: { sound: "default" } }] }));
  assert.deepEqual(stopped, { status: 200, body: { rejected: ["s".repeat(43)] } });
  assert.equal(w.taken.length, 1);
});
