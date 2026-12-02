// The forum mirror's way to the relay (mirrorDoor.ts): what the door says is checked for its shape
// before the mirror reads it — an unknown bridge account stays unknown (the gate then fails closed),
// junk is dropped, and no answer is "could not reach", never a yes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { doorTransport } from "./mirrorDoor.ts";

const CFG = { base: "http://10.0.0.5:6694", key: "k".repeat(40) };
const answering = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const T = "100000000000000301";
const author = { id: "200000000000000001", username: "casey", globalName: "Casey", nick: null, bot: false };

test("events: a bridge account is kept, null stays null, a missing or odd one is unknown; junk events are dropped", async () => {
  const tr = doorTransport(() => CFG, answering({ head: 4, events: [
    { seq: 1, kind: "post", threadId: T, title: "a", tags: [], author: { ...author, ghost: "@_ooye_casey:site.test" }, content: "x", attachments: 0 },
    { seq: 2, kind: "post", threadId: T, title: "b", tags: [], author: { ...author, ghost: null }, content: "x", attachments: 0 },
    { seq: 3, kind: "post", threadId: T, title: "c", tags: [], author: { ...author, ghost: "not an account" }, content: "x", attachments: 0 },
    { seq: 4, kind: "post", threadId: T, title: "d", tags: [], author, content: "x", attachments: 0 },
    { seq: 5, kind: "post", threadId: "nope", title: "e", tags: [], author, content: "x" },
    { seq: 6, kind: "made-up", threadId: T },
  ] }));
  const got = await tr.events(0);
  assert.deepEqual(got!.events.map((e) => (e.kind === "post" ? e.author.ghost : "?")), ["@_ooye_casey:site.test", null, undefined, undefined]);
});

test("answers: a yes carries only well-formed ids and Discord's gone; anything else is a no", async () => {
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, gone: true, threadId: "x" })).discord({ op: "gone" }), { ok: true, gone: true });
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: false, outcome: "weird" })).discord({}), { ok: false, outcome: "unreachable" });
  assert.deepEqual(await doorTransport(() => CFG, answering({ error: "busy" }, 429)).matrix({}), { ok: false, outcome: "unreachable" });
  assert.deepEqual(await doorTransport(() => null, answering({ ok: true })).discord({}), { ok: false, outcome: "unreachable" }, "no door: never a yes");
});

// Task 113a (the re-review's should-fix 1): the relay says a post's removal took its whole thread
// (install/ooye/forum.js); through the real connection the site hears it, so a post removed whole is
// not counted as "may remain". Only a true boolean is a yes.
test("answers (task 113a): a removal's whole flag reaches the mirror through the door; anything but true is dropped", async () => {
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, threadId: T, messageId: T, whole: true })).discord({ op: "delete" }), { ok: true, threadId: T, messageId: T, whole: true });
  for (const whole of [false, "yes", 1, null]) {
    assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, threadId: T, messageId: T, whole })).discord({ op: "delete" }), { ok: true, threadId: T, messageId: T }, String(whole));
  }
});

// Task 113a round 3: the relay states its wait for the site in its status limits; the site believes a
// copy the relay found only from a relay that states it. Only a positive whole number passes.
test("status (task 113a round 3): the relay's stated wait for the site reaches the mirror; anything else is dropped", async () => {
  const lim = { fileMax: 8, filesMax: 4, types: ["image/png"] };
  const st = async (siteWaitMs: unknown) => (await doorTransport(() => CFG, answering({ config: null, gateway: { state: "on", words: "" }, head: 0, lastEventAt: null, limits: { ...lim, siteWaitMs } })).status())?.limits;
  assert.deepEqual(await st(60_000), { ...lim, siteWaitMs: 60_000 });
  for (const v of [0, -1, 1.5, "60000", null, undefined]) assert.deepEqual(await st(v), lim, String(v));
});

test("answers (seat round 3): a no keeps the relay's cause when it is one of its three — the admin card's true cause rides on it; any other is dropped", async () => {
  for (const why of ["notOurs", "noRecord", "tooMany", "ambiguous"]) {
    assert.deepEqual(await doorTransport(() => CFG, answering({ ok: false, outcome: "unsure", why, words: "x" })).discord({}), { ok: false, outcome: "unsure", why });
  }
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: false, outcome: "refused", why: "<script>" })).discord({}), { ok: false, outcome: "refused" });
});

// ── Task 78: files, emoji, replies, reactions ────────────────────────────────────────────────────
const M = "100000000000000777";
const FILE = { id: "400000000000000001", filename: "a.png", size: 9, contentType: "image/png", width: 4, height: 3, description: "a cat", url: "https://cdn.discordapp.com/attachments/1/2/a.png" };

test("events (task 78): a message carries its files, custom emoji and the message it replies to; reactions are events; junk in any of them is dropped", async () => {
  const t = doorTransport(() => CFG, answering({ head: 9, events: [
    { seq: 1, kind: "comment", threadId: T, messageId: M, author, content: "x", attachments: 1, files: [FILE, { id: "x", url: 5 }], emoji: [{ id: "300000000000000002", name: "wave", animated: false }, { id: "1", name: "bad name!" }], replyTo: T },
    { seq: 2, kind: "react", threadId: T, messageId: M, userId: author.id, emoji: { unicode: "👍" }, author },
    { seq: 3, kind: "unreact", threadId: T, messageId: M, userId: author.id, emoji: { id: "300000000000000002", name: "wave", animated: false } },
    { seq: 4, kind: "unreact-all", threadId: T, messageId: M },
    { seq: 5, kind: "react", threadId: T, messageId: M, userId: "nope", emoji: { unicode: "👍" }, author },
    { seq: 6, kind: "react", threadId: T, messageId: M, userId: author.id, emoji: { unicode: "lol" }, author },
  ] }));
  const got = (await t.events(0))!.events;
  assert.deepEqual(got.map((e) => e.kind), ["comment", "react", "unreact", "unreact-all"], "a bad person id or a free-text emoji is no reaction");
  const c = got[0] as Extract<(typeof got)[0], { kind: "comment" }>;
  assert.deepEqual(c.files, [FILE]);
  assert.deepEqual(c.emoji, [{ id: "300000000000000002", name: "wave", animated: false }]);
  assert.equal(c.replyTo, T);
});

test("answers (task 78): a send says how many files it carried and skipped, and the Matrix events of the message's later files; noEmoji is a cause", async () => {
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, eventId: "$a", as: "@_ooye_x:site.test", parts: ["$b", "bad id", "$c"], skipped: 1, files: 2 })).matrix({}),
    { ok: true, eventId: "$a", as: "@_ooye_x:site.test", parts: ["$b", "$c"], skipped: 1, files: 2 });
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: false, outcome: "refused", why: "noEmoji" })).discord({}), { ok: false, outcome: "refused", why: "noEmoji" });
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, reacted: false })).discord({}), { ok: true, reacted: false }, "a reacted read keeps its answer");
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, reacted: "yes" })).discord({}), { ok: true }, "never a non-boolean");
});

test("status (task 78): what the relay carries, its limits and the bridge's emoji table — an old relay says none of it (the site then sends none of it)", async () => {
  const s = await doorTransport(() => CFG, answering({ config: null, gateway: { state: "on", words: "" }, head: 1, lastEventAt: null,
    features: ["files", "emoji", "reactions", "replies", "made-up"], limits: { fileMax: 8388608, filesMax: 4, types: ["image/png", "image/svg+xml"] }, emojiTable: "ok" })).status();
  assert.deepEqual(s!.features, ["files", "emoji", "reactions", "replies"]);
  assert.deepEqual(s!.limits, { fileMax: 8388608, filesMax: 4, types: ["image/png"] }, "never a type the site does not know is safe");
  assert.equal(s!.emojiTable, "ok");
  const old = await doorTransport(() => CFG, answering({ config: null, gateway: { state: "on", words: "" }, head: 1, lastEventAt: null })).status();
  assert.deepEqual(old!.features, []);
  assert.equal(old!.limits, null);
});

test("answers (task 78 round 2): each carried file's address and a half-way write's record are kept only in their shapes — another kind of address or a malformed one is dropped; a failed write carries no addresses of its own; 'expired' is a cause", async () => {
  const media = [{ id: "400000000000000001", mxc: "mxc://site.test/abc", size: 9 }, { id: "x", mxc: "mxc://site.test/abd", size: 1 }, { id: "400000000000000002", mxc: "https://evil.test/x", size: 1 }];
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: true, eventId: "$a", media })).matrix({}), { ok: true, eventId: "$a", media: [media[0]] });
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: false, outcome: "unreachable", partial: { eventId: "$a", as: "@_ooye_x:site.test", parts: ["$b", "bad"], media }, media })).matrix({}),
    { ok: false, outcome: "unreachable", partial: { eventId: "$a", as: "@_ooye_x:site.test", parts: ["$b"], media: [media[0]] } });
  assert.deepEqual(await doorTransport(() => CFG, answering({ ok: false, outcome: "refused", why: "expired" })).matrix({}), { ok: false, outcome: "refused", why: "expired" });
});

test("events (round 4, the reviewer's B2): this site asks for reactions; the page's last seq is the relay's word or the highest seq it sent, and events the door cannot read are counted, never a wall", async () => {
  let url = "";
  const t = doorTransport(() => CFG, async (u: string) => { url = u; return new Response(JSON.stringify({ head: 9, last: 9, events: [
    { seq: 7, kind: "made-up" }, { seq: 8, kind: "comment", threadId: T, messageId: M, author: { id: "nope" }, content: "x", attachments: 0 }, { seq: 9, kind: "also-unknown" },
  ] }), { status: 200 }); });
  const got = (await t.events(6))!;
  assert.match(url, /\/v1\/forum\/events\?after=6&reactions=1$/);
  assert.deepEqual([got.events.length, got.last, got.skipped], [0, 9, 3]);
  // An older relay sends no `last`: the highest seq it sent.
  const old = doorTransport(() => CFG, answering({ head: 12, events: [{ seq: 11, kind: "made-up" }, { seq: 12, kind: "made-up" }] }));
  assert.equal((await old.events(10))!.last, 12);
});

test("status (round 6): the relay's janitor report is read field by field — counts clamped, junk dropped, a missing one is null", async () => {
  const base = { v: 1, config: null, gateway: { state: "on", words: "" }, head: 0, lastEventAt: null, features: [], limits: null };
  const st = await doorTransport(() => CFG, answering({ ...base, janitor: { ready: true, matches: true, accountsProblem: "x".repeat(500), cap: 30, capHitAt: 5, hour: { deleted: 2, limited: -1, junk: 9 }, day: { deleted: 1e9 }, extra: "<script>" } })).status();
  assert.deepEqual(st!.janitor, { ready: true, matches: true, accountsProblem: "x".repeat(200), cap: 30, capHitAt: 5,
    hour: { deleted: 2, gone: 0, notOurs: 0, limited: 0, notAllowed: 0, unsupported: 0, unreachable: 0, off: 0 },
    day: { deleted: 1e6, gone: 0, notOurs: 0, limited: 0, notAllowed: 0, unsupported: 0, unreachable: 0, off: 0 } });
  assert.equal((await doorTransport(() => CFG, answering(base)).status())!.janitor, null);
  const odd = (await doorTransport(() => CFG, answering({ ...base, janitor: { ready: "yes", matches: 1, cap: -3, capHitAt: "now" } })).status())!.janitor!;
  assert.deepEqual([odd.ready, odd.matches, odd.cap, odd.capHitAt], [false, false, null, null], "anything odd reads as the safe side");
});

test("mediaDelete (round 4): the bridge's own outcomes pass, anything else is 'unreachable'; an older door without the route is 'notOffered' (nothing deleted)", async () => {
  for (const o of ["deleted", "gone", "notOurs", "unsupported", "notAllowed", "refused", "off", "limited"]) assert.equal(await doorTransport(() => CFG, answering({ outcome: o })).mediaDelete!({ key: "k", mxc: "mxc://s/a", eventId: "$e", at: 1 }), o);
  assert.equal(await doorTransport(() => CFG, answering({ outcome: "<script>" })).mediaDelete!({ key: "k", mxc: "mxc://s/a", eventId: "$e", at: 1 }), "unreachable");
  assert.equal(await doorTransport(() => CFG, answering({ error: "not found" }, 404)).mediaDelete!({ key: "k", mxc: "mxc://s/a", eventId: "$e", at: 1 }), "notOffered");
});
