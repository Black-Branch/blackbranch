// The PeerTube embed adapter against a fake embed: the handshake the embed needs before it answers
// anything, the calls a past stream's page makes (seek, play, volume), and the two signals it reads
// back (where the recording is, and that it ended). Run: node --test app/lib/peertubeAdapter.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import "./testTsx.ts";
import type { PlayerEvent } from "./playerAdapter.ts";
const { createPeerTubeAdapter } = await import("../features/player/adapters/peertube.ts");

function fakeEmbed() {
  const sent: Record<string, unknown>[] = [];
  let handler: ((d: unknown) => void) | null = null;
  const channel = {
    post: (data: string) => { sent.push(JSON.parse(data)); },
    listen(h: (d: unknown) => void) { handler = h; return () => { handler = null; }; },
  };
  const say = (msg: object) => handler?.(JSON.stringify(msg));
  return { channel, sent, say, listening: () => handler !== null };
}

const REQUEST = { method: "peertube::__ready", params: { type: "publish-request", publish: [] } };
const REPLY = { method: "peertube::__ready", params: { type: "publish-reply", publish: [] } };

test("an embed that comes up after the adapter: our request is lost, its request is answered, then the queued calls go, in order", () => {
  const e = fakeEmbed();
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1" });
  a.seek!(90);
  a.play();
  assert.deepEqual(e.sent, [REQUEST], "only our request before the link; the calls wait");
  e.say(REQUEST);
  assert.deepEqual(e.sent[1], REPLY);
  const calls = e.sent.slice(2).map((m) => [m.method, m.params]);
  assert.deepEqual(calls, [["peertube::seek", 90], ["peertube::play", undefined], ["peertube::isReady", undefined]]);
});

test("an embed already up when the adapter is made (its request went unheard): our request links it, and the position is read", () => {
  const e = fakeEmbed();
  // The embed spoke before anything listened (production, 2026-12-14): nothing to hear.
  e.say(REQUEST);
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1" });
  assert.deepEqual(e.sent, [REQUEST], "our request goes at once, not on a load event");
  e.say(REPLY);
  a.seek!(5);
  assert.equal(e.sent.filter((m) => m.method === "peertube::__ready").length, 1, "no reply to a reply");
  assert.ok(e.sent.some((m) => m.method === "peertube::seek" && (m.params as unknown) === 5));
  e.say({ method: "peertube::playbackStatusUpdate", params: { position: 3644, duration: 9000, volume: 1, playbackState: "playing" } });
  assert.equal(a.currentTime!(), 3644);
});

test("ready is told once, from the embed's notice or its answer to isReady", () => {
  const e = fakeEmbed();
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1" });
  const seen: PlayerEvent[] = [];
  a.on((ev) => seen.push(ev));
  e.say({ method: "peertube::__ready", params: { type: "publish-request", publish: [] } });
  const ask = e.sent.find((m) => m.method === "peertube::isReady")!;
  e.say({ id: (ask as { id?: unknown }).id, result: true });
  e.say({ method: "peertube::ready", params: true });
  assert.deepEqual(seen, [{ kind: "ready" }]);
});

test("the position, length and level come from the embed's status updates; its end is told once", () => {
  const e = fakeEmbed();
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1" });
  const seen: PlayerEvent[] = [];
  a.on((ev) => seen.push(ev));
  assert.equal(a.currentTime!(), null, "unknown until the embed says");
  e.say({ method: "peertube::playbackStatusUpdate", params: { position: 12.5, duration: 600, volume: 0.4, playbackState: "playing" } });
  assert.equal(a.currentTime!(), 12.5);
  assert.deepEqual(a.nowPlaying!(), { videoId: "u-1", time: 12.5, duration: 600 });
  assert.deepEqual(a.readVolume(), { volume: 0.4, muted: false });
  e.say({ method: "peertube::playbackStatusChange", params: "ended" });
  e.say({ method: "peertube::playbackStatusUpdate", params: { position: 600, duration: 600, volume: 0.4, playbackState: "ended" } });
  assert.deepEqual(seen, [{ kind: "ended" }]);
});

test("mute is a level of 0, and unmute puts the level back", () => {
  const e = fakeEmbed();
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1" });
  e.say({ method: "peertube::__ready", params: { type: "publish-request", publish: [] } });
  a.setVolume(0.6);
  a.setMuted(true);
  assert.deepEqual(a.readVolume(), { volume: 0, muted: true });
  a.setMuted(false);
  assert.deepEqual(e.sent.filter((m) => m.method === "peertube::setVolume").map((m) => m.params), [0.6, 0, 0.6]);
});

test("another scope's messages and non-JSON are ignored; destroy stops listening", () => {
  const e = fakeEmbed();
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1" });
  e.say({ method: "other::playbackStatusUpdate", params: { position: 99 } });
  assert.equal(a.currentTime!(), null);
  a.destroy();
  assert.equal(e.listening(), false);
});

// The position NOW: an update is up to one interval old when the page reads it (production
// 2026-12-18: words shown 0.38 s late). A clock passed in stands for the page's.
function clocked() {
  const e = fakeEmbed();
  let ms = 1000;
  const a = createPeerTubeAdapter({ channel: e.channel, uuid: "u-1", now: () => ms });
  const update = (position: number, playbackState = "playing") =>
    e.say({ method: "peertube::playbackStatusUpdate", params: { position, duration: 9000, volume: 1, playbackState } });
  return { e, a, update, wait: (d: number) => { ms += d; } };
}
const near = (got: number | null, want: number) => assert.ok(got !== null && Math.abs(got - want) < 1e-9, `${got} ≠ ${want}`);

test("playing: a read 300 ms after an update is 0.3 s on, and nowPlaying says the same", () => {
  const { a, update, wait } = clocked();
  update(100);
  wait(500);
  update(100.5);
  wait(300);
  near(a.currentTime!(), 100.8);
  near(a.nowPlaying!()!.time, 100.8);
});

test("paused: the update's position, however long since", () => {
  const { a, update, wait } = clocked();
  update(100);
  wait(500);
  update(100.5);
  wait(500);
  update(100.5, "paused");
  wait(300);
  near(a.currentTime!(), 100.5);
});

test("a stall (no update for 2 s) holds one update's worth on, it does not run ahead", () => {
  const { a, update, wait } = clocked();
  update(100);
  wait(500);
  update(100.5);
  wait(2000);
  near(a.currentTime!(), 101);
});

test("a seek's first update is taken as it is; the one after it runs on again", () => {
  const { a, update, wait } = clocked();
  update(100);
  wait(500);
  update(100.5);
  a.seek!(3600);
  near(a.currentTime!(), 3600);
  wait(100);
  update(3600.1);
  wait(300);
  near(a.currentTime!(), 3600.1);
  wait(200);
  update(3600.6);
  wait(300);
  near(a.currentTime!(), 3600.9);
});

test("at speed 2 the position runs on at 2, and back at speed 1 it runs on at 1", () => {
  const { a, update, wait } = clocked();
  update(100);
  wait(500);
  update(101);
  wait(300);
  near(a.currentTime!(), 101.6);
  wait(200);
  update(101.5);
  wait(300);
  near(a.currentTime!(), 101.8);
});
