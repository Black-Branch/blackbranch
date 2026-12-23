// The in-house stream.place player's reconnect machine — RUN, not source-scanned.
//
// The transport cannot handshake offline, so this mounts the real component
// against a fake RTCPeerConnection and a fake fetch, on mocked timers, and drives
// the same events the browser fires. The rows it posts to /api/client-error are
// read exactly as prod's site.client_errors reads them.
//
// What prod showed (site.client_errors, 10-18 → 10-31, all node prod-sea0):
//  · `player ended: track-ended — pc=closed/closed attempt=0` ×10 on one Windows
//    Chrome viewer while stream.place stayed live (ingest's poller said
//    streamplace=live through 02:25 PT on 10-31): the player painted "Stream has
//    ended" over a live stream and waited for a tap.
//  · an Android phone's rows arrived in one 30 ms burst, newest first
//    (`watchdog attempt=2`, `attempt=1`, `grace-expired attempt=0` at 20:11:02):
//    its own HTTP was held, not the node's. The watchdog then gave a first
//    connect "Can't connect … Compatibility mode usually works" for a request
//    our own site never answered.
//
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/player/streamplaceReconnect.render.test.ts

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { React, act, dom } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const { default: StreamplaceThinPlayer } = await import("@/app/features/player/StreamplaceThinPlayer");
const { _resetClientErrorThrottle } = await import("@/app/lib/clientError");
const { reconnectDelayMs, MAX_RECONNECTS, CONNECT_TIMEOUT_MS, SIGNAL_DEADLINE_MS } = await import("@/app/lib/whepEscalation");
const { SMOOTH_JITTER_BUFFER_MS } = await import("@/app/lib/hlsConfig");
const { createRoot } = await import("react-dom/client");

// ── fakes ────────────────────────────────────────────────────────────────────

class FakeTrack extends EventTarget {}

class FakePC extends EventTarget {
  static all: FakePC[] = [];
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  iceGatheringState: RTCIceGatheringState = "complete";
  localDescription = { type: "offer", sdp: "v=0 fake-offer" };
  closed = false;
  answered = false;
  constructor() { super(); FakePC.all.push(this); }
  addTransceiver() { /* recvonly — nothing to record */ }
  async createOffer() { return { type: "offer", sdp: "v=0 fake-offer" }; }
  async setLocalDescription() { /* nothing */ }
  async setRemoteDescription() { this.answered = true; }
  /** What getStats answers: the candidate reports a real browser gathers, by default none. */
  stats: Record<string, unknown>[] = [];
  async getStats() { return new Map(this.stats.map((r, i) => [`r${i}`, r])); }
  receivers: { jitterBufferTarget: number | null }[] = [];
  getReceivers() { return this.receivers; }
  close() { this.closed = true; this.connectionState = "closed"; this.iceConnectionState = "closed"; }
  setState(s: RTCPeerConnectionState) {
    this.connectionState = s;
    this.iceConnectionState = (s === "connected" ? "connected" : s) as RTCIceConnectionState;
    this.dispatchEvent(new Event("connectionstatechange"));
  }
  /** A remote track arrives, then (optionally) the node ends it. */
  track(): FakeTrack {
    const t = new FakeTrack();
    const e = new Event("track") as Event & { track: unknown; streams: unknown[]; receiver: unknown };
    e.track = t;
    e.streams = [{ id: "s" }];
    const receiver = { jitterBufferTarget: null as number | null };
    this.receivers.push(receiver);
    e.receiver = receiver;
    this.dispatchEvent(e);
    return t;
  }
}
const g = globalThis as Record<string, unknown>;
g.RTCPeerConnection = FakePC;
g.MediaStream = class { addTrack() {} };
const media = dom.window.HTMLMediaElement.prototype as unknown as Record<string, unknown>;
media.play = () => Promise.resolve();
media.pause = () => {};

// "busy" = the relay's 429 with Retry-After: 7; "busy-bare" = a 429 with none.
type Whep = "answer" | "hang" | "throw" | "busy" | "busy-bare";
let whepPlan: Whep[] = [];
const rows: string[] = [];
// Each row's payload (the JSON the player puts in `stack`), parsed, in row order.
const payloads: Record<string, unknown>[] = [];
// What stream.place's HLS playlist answers (compatibility mode's end probe).
let playlistStatus = 200;
g.fetch = (url: string, init?: RequestInit) => {
  if (String(url).startsWith("/api/client-error")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as { source?: string; message?: string; stack?: string };
    if (body.source === "player") { rows.push(body.message ?? ""); payloads.push(JSON.parse(body.stack ?? "{}")); }
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  if (String(url).includes("place.stream.playback.getLivePlaylist")) {
    return Promise.resolve(new Response(playlistStatus === 404 ? '{"message":"StreamNotLive"}' : "#EXTM3U", { status: playlistStatus }));
  }
  if (String(url).startsWith("/api/streamplace/whep")) {
    const step = whepPlan.shift() ?? "answer";
    if (step === "throw") return Promise.reject(new TypeError("Failed to fetch"));
    if (step === "busy") return Promise.resolve(new Response("too many requests", { status: 429, headers: { "retry-after": "7" } }));
    if (step === "busy-bare") return Promise.resolve(new Response("too many requests", { status: 429 }));
    if (step === "hang") {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    return Promise.resolve(new Response("v=0 fake-answer", {
      status: 201, headers: { "x-playback-server": "https://node.example" },
    }));
  }
  return Promise.reject(new Error(`unexpected fetch ${url}`));
};

// ── harness ──────────────────────────────────────────────────────────────────

async function flush() {
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
}

type Media = { streamTitle: string; streamerName: string; streamerAvatar: string | null };
async function mount(t: { mock: typeof mock }, opts: { transport?: "hls" | "webrtc"; smooth?: boolean; autoPip?: "0" | "1"; media?: Media } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  FakePC.all = [];
  rows.length = 0;
  payloads.length = 0;
  _resetClientErrorThrottle();
  dom.window.localStorage.clear();
  dom.window.sessionStorage.clear();
  if (opts.transport) dom.window.localStorage.setItem("player_transport", opts.transport);
  if (opts.smooth) dom.window.localStorage.setItem("chatStyle_playerSmooth", "1");
  if (opts.autoPip) dom.window.localStorage.setItem("chatStyle_playerAutoPip", opts.autoPip);
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(StreamplaceThinPlayer, { startMuted: true, channel: "casey.example", onFallback: () => {}, ...(opts.media ? { media: opts.media } : {}) }));
  });
  await flush();
  const tick = async (ms: number) => { await act(async () => { t.mock.timers.tick(ms); }); await flush(); };
  return {
    host,
    text: () => host.textContent ?? "",
    pc: () => FakePC.all[FakePC.all.length - 1]!,
    video: () => host.querySelector("video")!,
    tick,
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

/** Mount and bring the first attempt to "connected". */
async function playing(t: { mock: typeof mock }) {
  const p = await mount(t);
  assert.equal(FakePC.all.length, 1, "the first attempt was made");
  assert.ok(p.pc().answered, "the relay's answer was applied");
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  return p;
}

// ── the kinds prod showed ────────────────────────────────────────────────────

test("track-ended on a live stream reconnects — never a dead 'Stream has ended'", async (t) => {
  const p = await playing(t);
  const pc1 = p.pc();
  const tr = pc1.track();
  await act(async () => { tr.dispatchEvent(new Event("ended")); });
  await flush();

  assert.doesNotMatch(p.text(), /Stream has ended/, "the player must not decide the stream is over; liveness does");
  assert.match(p.text(), /Reconnecting/, "the viewer sees that it is coming back, not a frozen frame");
  assert.ok(rows.some((r) => r.startsWith("player reconnect: track-ended — ")), `rows: ${rows.join(" | ")}`);
  assert.ok(!rows.some((r) => r.startsWith("player ended")), "no 'ended' row any more");

  await p.tick(reconnectDelayMs(1));
  assert.equal(FakePC.all.length, 2, "a fresh negotiation was started by itself");
  assert.ok(pc1.closed, "the old connection was torn down");
  await p.unmount();
});

test("grace-expired after a drop reconnects, and the second track of the same end adds no second row", async (t) => {
  const p = await playing(t);
  const a = p.pc().track();
  const v = p.pc().track();
  await act(async () => { p.pc().setState("disconnected"); });
  await flush();
  assert.equal(rows.length, 0, "disconnected alone is a wait");
  await p.tick(6000);
  assert.ok(rows.some((r) => r.startsWith("player reconnect: grace-expired — ")), `rows: ${rows.join(" | ")}`);
  const before = rows.length;
  await act(async () => { a.dispatchEvent(new Event("ended")); v.dispatchEvent(new Event("ended")); });
  await flush();
  assert.equal(rows.length, before, "a reconnect already armed absorbs the track ends");
  await p.unmount();
});

test("retry: a player that has played keeps trying past the old budget, offers the escapes, and never shows the dead panel", async (t) => {
  const p = await playing(t);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  // Every attempt from here fails the way a phone with no network does.
  whepPlan = Array.from({ length: MAX_RECONNECTS + 3 }, () => "throw" as const);
  for (let n = 1; n <= MAX_RECONNECTS + 2; n++) {
    await p.tick(reconnectDelayMs(n));
    assert.doesNotMatch(p.text(), /Can't connect/, `attempt ${n}: the "can't connect" panel is for a session that never played`);
    assert.match(p.text(), /Reconnecting/, `attempt ${n}`);
  }
  assert.match(p.text(), /Compatibility mode/, "after the old budget the reconnect screen also offers the escapes");
  assert.match(p.text(), /Use the embed/);
  // The network comes back: the next try answers and connects.
  whepPlan = [];
  await p.tick(reconnectDelayMs(MAX_RECONNECTS + 3));
  assert.ok(p.pc().answered);
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  assert.doesNotMatch(p.text(), /Reconnecting|Compatibility mode/, "playing again: the reconnect screen is gone");
  await p.unmount();
});

test("watchdog: an unanswered first offer waits for the relay's own deadline, then retries instead of blaming the network", async (t) => {
  whepPlan = ["hang"];
  const p = await mount(t);
  await p.tick(CONNECT_TIMEOUT_MS);
  assert.equal(rows.length, 0, "at 9 s the relay may still be answering — nothing is judged yet");
  assert.doesNotMatch(p.text(), /Can't connect/);
  await p.tick(SIGNAL_DEADLINE_MS - CONNECT_TIMEOUT_MS);
  assert.ok(rows.some((r) => /^player reconnect: watchdog — pc=new\/new phase=signal attempt=0 /.test(r)), `rows: ${rows.join(" | ")}`);
  assert.doesNotMatch(p.text(), /Can't connect/, "our own site not answering is not a network that blocks WebRTC");
  await p.tick(reconnectDelayMs(1));
  assert.equal(FakePC.all.length, 2, "the retry ran");
  await p.unmount();
});

test("watchdog: answered but the media path never comes up on a first connect — a viewer who chose low latency gets the choice panel, as before", async (t) => {
  const p = await mount(t, { transport: "webrtc" });
  assert.ok(p.pc().answered);
  await act(async () => { p.pc().setState("connecting"); });
  await p.tick(CONNECT_TIMEOUT_MS);
  assert.match(p.text(), /Can't connect to the low-latency stream/);
  assert.ok(rows.some((r) => /^player failed: watchdog — pc=connecting\/connecting phase=connect attempt=0 /.test(r)), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

// ── a busy relay (parked P18) ────────────────────────────────────────────────
// A 429 used to end in a panel ("Too many connection attempts … try again") that
// waited for a tap. Busy is not a broken transport: the player says so, waits as
// long as Retry-After says and tries again by itself.

test("429 → busy, retried after Retry-After", async (t) => {
  whepPlan = ["busy"];
  const p = await mount(t);
  assert.match(p.text(), /The stream is busy/);
  assert.doesNotMatch(p.text(), /Can't connect|Too many connection attempts/, "busy is not a broken transport");
  assert.ok(rows.some((r) => r.startsWith("player busy: relay:429 — ")), `rows: ${rows.join(" | ")}`);
  assert.ok(!rows.some((r) => r.startsWith("player failed")), "no 'failed' row for a busy relay");
  await p.tick(7000 - 1);
  assert.equal(FakePC.all.length, 1, "it waits the whole Retry-After");
  await p.tick(1);
  assert.equal(FakePC.all.length, 2, "then tries again by itself");
  assert.ok(p.pc().answered, "and the relay answered this time");
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  assert.doesNotMatch(p.text(), /busy/i, "playing: the busy screen is gone");
  await p.unmount();
});

test("429 → busy: the connect watchdog never turns a busy wait into 'Can't connect'", async (t) => {
  whepPlan = ["busy-bare"];
  const p = await mount(t);
  await p.tick(CONNECT_TIMEOUT_MS);
  assert.doesNotMatch(p.text(), /Can't connect/);
  assert.equal(FakePC.all.length, 1, "without a header the wait is 10 s");
  await p.tick(10_000 - CONNECT_TIMEOUT_MS);
  assert.equal(FakePC.all.length, 2);
  await p.unmount();
});

test("retry: busy twice, then the relay answers — the viewer never had to tap", async (t) => {
  whepPlan = ["busy", "busy"];
  const p = await mount(t);
  await p.tick(7000);
  assert.equal(FakePC.all.length, 2);
  assert.match(p.text(), /The stream is busy/, "the second answer was busy too");
  await p.tick(7000);
  assert.equal(FakePC.all.length, 3);
  assert.ok(p.pc().answered);
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  assert.doesNotMatch(p.text(), /busy|Can't connect/i);
  await p.unmount();
});

test("restart: unmounting while busy cancels the retry", async (t) => {
  whepPlan = ["busy"];
  const p = await mount(t);
  await p.unmount();
  const made = FakePC.all.length;
  await act(async () => { t.mock.timers.tick(60_000); });
  await flush();
  assert.equal(FakePC.all.length, made, "no negotiation after unmount");
});

// ── the end hold and `disconnected` (parked P18; live since 2d868fda) ────────
// A track ending while the picture still moves is held, not acted on. If the
// connection then goes `disconnected` and stays there, the disconnect's own grace
// reconnects within DISCONNECT_GRACE_MS — the hold never leaves it waiting for the
// browser's ~30 s consent timeout to say `failed`.
test("disconnected stands the hold down: a reconnect within the grace, not at the consent timeout", async (t) => {
  const p = await playing(t);
  const v = p.video();
  Object.defineProperty(v, "paused", { value: false, configurable: true });
  Object.defineProperty(v, "readyState", { value: 4, configurable: true });
  const progress = async () => { await act(async () => { v.dispatchEvent(new dom.window.Event("timeupdate")); }); };
  await progress();
  const tr = p.pc().track();
  await act(async () => { tr.dispatchEvent(new Event("ended")); });
  await flush();
  assert.equal(rows.length, 0, "a moving picture after a track end is held");
  await act(async () => { p.pc().setState("disconnected"); });
  for (let s = 0; s < 6; s++) { await p.tick(1000); await progress(); }
  assert.ok(rows.some((r) => r.startsWith("player reconnect: grace-expired — ")), `rows: ${rows.join(" | ")}`);
  assert.ok(!rows.some((r) => r.startsWith("player reconnect: track-ended")), "one decision, one row");
  await p.tick(reconnectDelayMs(1));
  assert.equal(FakePC.all.length, 2, "the reconnect ran");
  await p.unmount();
});

// ── compatibility mode's end (parked P18) ────────────────────────────────────
// The element's own `ended` was not listened to: when the playlist finished, the
// picture froze under "Paused" and nothing asked stream.place whether it was over.
test("HLS end + offline → ended", async (t) => {
  playlistStatus = 404;
  const proto = dom.window.HTMLMediaElement.prototype as unknown as { canPlayType: (s: string) => string };
  const canPlayType = proto.canPlayType;
  proto.canPlayType = () => "maybe"; // the native (Safari) path: no MediaSource in this DOM
  t.after(() => { proto.canPlayType = canPlayType; playlistStatus = 200; });
  const p = await mount(t, { transport: "hls" });
  await flush();
  const v = p.video();
  assert.match(v.getAttribute("src") ?? "", /getLivePlaylist/, "compatibility mode attached the playlist");
  await act(async () => { v.dispatchEvent(new dom.window.Event("playing")); });
  await flush();
  assert.doesNotMatch(p.text(), /Stream has ended/);
  await act(async () => { v.dispatchEvent(new dom.window.Event("ended")); });
  await flush();
  assert.match(p.text(), /Stream has ended/, "the playlist is over and stream.place says the stream is not live");
  await p.unmount();
});

// ── "Smoother playback (adds delay)" on the low-latency player (parked P19) ──
test("smooth: the receivers aim for a bigger buffer; switching it off hands the buffer back, with no renegotiation", async (t) => {
  const p = await mount(t, { smooth: true });
  await act(async () => { p.pc().setState("connected"); });
  const pc = p.pc();
  pc.track();
  pc.track();
  assert.deepEqual(pc.receivers.map((r) => r.jitterBufferTarget), [SMOOTH_JITTER_BUFFER_MS, SMOOTH_JITTER_BUFFER_MS]);
  await act(async () => {
    dom.window.localStorage.setItem("chatStyle_playerSmooth", "0");
    dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_playerSmooth" }));
  });
  await flush();
  assert.deepEqual(pc.receivers.map((r) => r.jitterBufferTarget), [null, null], "the browser's own buffer again");
  assert.equal(FakePC.all.length, 1, "flipping the switch never tears the connection down");
  await p.unmount();
});

test("smooth off (the default): the receivers are left alone", async (t) => {
  const p = await playing(t);
  p.pc().track();
  assert.deepEqual(p.pc().receivers.map((r) => r.jitterBufferTarget), [null]);
  await p.unmount();
});

// ── restart ──────────────────────────────────────────────────────────────────

test("restart: the negotiation after a reconnect starts clean — its next drop counts from attempt 0", async (t) => {
  const p = await playing(t);
  await act(async () => { p.pc().setState("failed"); });
  await p.tick(reconnectDelayMs(1));
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  assert.doesNotMatch(p.text(), /Reconnecting/);
  rows.length = 0;
  _resetClientErrorThrottle();
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  assert.ok(rows.some((r) => / phase=media attempt=0 /.test(r)), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

test("restart: unmounting mid-reconnect stops every timer — nothing reconnects a player that is gone", async (t) => {
  const p = await playing(t);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  await p.unmount();
  const made = FakePC.all.length;
  rows.length = 0;
  await act(async () => { t.mock.timers.tick(5 * 60_000); });
  await flush();
  assert.equal(FakePC.all.length, made, "no negotiation after unmount");
  assert.equal(rows.length, 0, "no row after unmount");
});

// ── fullscreen (site.client_errors 2026-11-02 00:33 PT, Mac Safari) ─────────────
// `e.requestFullscreen().catch is not a function`: that Safari's requestFullscreen()
// returned nothing. The button is clicked on the mounted player with that engine shape.

test("fullscreen: an engine whose requestFullscreen() returns nothing — the tap goes in and out, nothing throws", async (t) => {
  const doc = dom.window.document as unknown as { fullscreenElement: Element | null; exitFullscreen?: () => unknown };
  const proto = dom.window.HTMLElement.prototype as unknown as { requestFullscreen?: () => unknown };
  const thrown: unknown[] = [];
  const onError = (e: Event) => { thrown.push((e as ErrorEvent).error ?? e); e.preventDefault(); };
  dom.window.addEventListener("error", onError);
  const calls: string[] = [];
  Object.defineProperty(doc, "fullscreenElement", { value: null, writable: true, configurable: true });
  proto.requestFullscreen = function (this: Element) { calls.push("req"); doc.fullscreenElement = this; return undefined; };
  doc.exitFullscreen = () => { calls.push("exit"); doc.fullscreenElement = null; return undefined; };
  t.after(() => {
    delete proto.requestFullscreen;
    delete doc.exitFullscreen;
    delete (doc as { fullscreenElement?: unknown }).fullscreenElement;
    dom.window.removeEventListener("error", onError);
  });
  const p = await playing(t);
  const button = p.host.querySelector('button[title="Fullscreen"]') as HTMLButtonElement | null;
  assert.ok(button, "the Fullscreen button is on the playing player");
  await act(async () => { button.click(); });
  await flush();
  await act(async () => { button.click(); });
  await flush();
  assert.deepEqual(calls, ["req", "exit"]);
  assert.equal(thrown.length, 0, `thrown: ${thrown.map(String).join(" | ")}`);
  await p.unmount();
});

// ── the page put away (ticket #265) ──────────────────────────────────────────
// A phone viewer: "I can't minimize the stream and do other things on my phone while I continue
// to watch it, audio, and video both shut off." What a phone's BROWSER does on hide cannot run
// in jsdom (app/lib/playerBackground.ts names each engine's rule and its source); what runs here
// is OUR side: nothing of ours stops the player on hide, a pause the browser made is undone on
// return, a frozen background clock is not a verdict, and Picture in Picture is asked for on
// leaving where the viewer's setting says so.

function setHidden(hidden: boolean) {
  const doc = dom.window.document;
  Object.defineProperty(doc, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
  Object.defineProperty(doc, "hidden", { value: hidden, configurable: true });
  doc.dispatchEvent(new dom.window.Event("visibilitychange"));
}
function restoreVisibility() {
  const doc = dom.window.document as unknown as Record<string, unknown>;
  delete doc.visibilityState;
  delete doc.hidden;
}

/** A video whose paused state the test owns: jsdom's is always `true` and its play() is absent. */
function controllable(v: HTMLVideoElement) {
  let paused = false;
  const calls = { play: 0, pause: 0 };
  Object.defineProperty(v, "paused", { get: () => paused, configurable: true });
  (v as unknown as { play: () => Promise<void> }).play = () => { calls.play += 1; paused = false; return Promise.resolve(); };
  (v as unknown as { pause: () => void }).pause = () => { calls.pause += 1; paused = true; v.dispatchEvent(new dom.window.Event("pause")); };
  /** The browser's own pause (iOS backgrounding): no call of ours, just the event. */
  const browserPause = () => { paused = true; v.dispatchEvent(new dom.window.Event("pause")); };
  return { calls, browserPause };
}

/** navigator.mediaSession and MediaMetadata, recording what the player hands them. */
function fakeMediaSession(t: { after: (fn: () => void) => void }) {
  const handlers: Record<string, ((...a: unknown[]) => unknown) | null> = {};
  const ms = {
    metadata: null as unknown,
    playbackState: "none",
    setActionHandler(name: string, fn: ((...a: unknown[]) => unknown) | null) { handlers[name] = fn; },
  };
  const nav = dom.window.navigator as unknown as Record<string, unknown>;
  Object.defineProperty(nav, "mediaSession", { value: ms, configurable: true });
  g.MediaMetadata = class { constructor(init: Record<string, unknown>) { Object.assign(this, init); } };
  t.after(() => { delete nav.mediaSession; delete g.MediaMetadata; });
  return { ms, handlers };
}

test("hide: nothing of ours pauses, mutes, reconnects or tears down a playing player", async (t) => {
  t.after(restoreVisibility);
  const p = await playing(t);
  const v = p.video();
  const c = controllable(v);
  const pc = p.pc();
  const mutedBefore = v.muted;
  await act(async () => { setHidden(true); });
  await p.tick(5 * 60_000);
  assert.equal(c.calls.pause, 0, "no pause() of ours");
  assert.equal(v.muted, mutedBefore, "no mute of ours");
  assert.equal(pc.closed, false, "the connection stays up");
  assert.equal(FakePC.all.length, 1, "no renegotiation");
  assert.equal(rows.length, 0, `no decision row: ${rows.join(" | ")}`);
  assert.ok(p.host.querySelector("video"), "still mounted");
  await act(async () => { setHidden(false); });
  await p.tick(1000);
  assert.equal(pc.closed, false);
  assert.equal(c.calls.play, 0, "it was never paused, so nothing restarts it");
  await p.unmount();
});

test("hide: a pause the browser made in the background is undone on return; the viewer's own pause stays", async (t) => {
  t.after(restoreVisibility);
  const p = await playing(t);
  const v = p.video();
  const c = controllable(v);
  await act(async () => { setHidden(true); c.browserPause(); });
  await flush();
  await act(async () => { setHidden(false); });
  await flush();
  assert.equal(c.calls.play, 1, "back on the page: it plays again by itself");
  assert.equal(v.paused, false);

  // The viewer pauses, then leaves and comes back: still paused.
  const button = p.host.querySelector('button[title="Pause"]') as HTMLButtonElement | null;
  assert.ok(button, "the Pause button");
  await act(async () => { button.click(); });
  await flush();
  assert.equal(v.paused, true);
  await act(async () => { setHidden(true); });
  await flush();
  await act(async () => { setHidden(false); });
  await flush();
  assert.equal(c.calls.play, 1, "a viewer's pause is never undone");
  await p.unmount();
});

test("hide: a pause from the lock screen is the viewer's — not undone on return", async (t) => {
  t.after(restoreVisibility);
  const { handlers } = fakeMediaSession(t);
  const p = await playing(t);
  const v = p.video();
  const c = controllable(v);
  await act(async () => { setHidden(true); });
  await act(async () => { handlers.pause?.(); });
  await flush();
  assert.equal(v.paused, true);
  await act(async () => { setHidden(false); });
  await flush();
  assert.equal(c.calls.play, 0, "the lock screen's pause holds");
  await p.unmount();
});

test("watchdog: a first connect left in the background is retried on return, never 'Can't connect'", async (t) => {
  t.after(restoreVisibility);
  const p = await mount(t);
  assert.ok(p.pc().answered);
  await act(async () => { p.pc().setState("connecting"); });
  // The phone goes in a pocket mid-connect; its clock runs on while the page is frozen.
  await act(async () => { setHidden(true); });
  await p.tick(CONNECT_TIMEOUT_MS);
  assert.doesNotMatch(p.text(), /Can't connect/, "a frozen page's slow connect is not a network that blocks WebRTC");
  assert.ok(rows.some((r) => /^player reconnect: watchdog — pc=connecting\/connecting phase=connect attempt=0 .* page=hidden$/.test(r)),
    `the row says the page was hidden: ${rows.join(" | ")}`);
  await act(async () => { setHidden(false); });
  await p.tick(reconnectDelayMs(1));
  assert.equal(FakePC.all.length, 2, "tried again");
  await p.unmount();
});

test("compatibility mode: a start left in the background is judged after the page returns, not while it is away", async (t) => {
  t.after(restoreVisibility);
  const proto = dom.window.HTMLMediaElement.prototype as unknown as { canPlayType: (s: string) => string };
  const canPlayType = proto.canPlayType;
  proto.canPlayType = () => "maybe"; // the native (Safari) path
  t.after(() => { proto.canPlayType = canPlayType; });
  const p = await mount(t, { transport: "hls" });
  await act(async () => { setHidden(true); });
  await p.tick(CONNECT_TIMEOUT_MS * 3);
  assert.doesNotMatch(p.text(), /Can't reach the stream/, "no verdict on a start that ran in the background");
  await act(async () => { setHidden(false); });
  await p.tick(CONNECT_TIMEOUT_MS);
  assert.match(p.text(), /Can't reach the stream/, "a visible start that never plays still ends in the choice");
  await p.unmount();
});

test("auto picture in picture: on by default on a phone — the attribute and the Media Session action", async (t) => {
  fakePhone(t);
  const { handlers } = fakeMediaSession(t);
  const p = await playing(t);
  const v = p.video();
  assert.ok(v.hasAttribute("autopictureinpicture"), "the attribute is on");
  assert.equal(typeof handlers.enterpictureinpicture, "function", "Chrome may ask the page for Picture in Picture on leaving");
  let asked = 0;
  (v as unknown as { requestPictureInPicture: () => Promise<unknown> }).requestPictureInPicture = () => { asked += 1; return Promise.resolve({}); };
  await act(async () => { await handlers.enterpictureinpicture?.({ action: "enterpictureinpicture" }); });
  assert.equal(asked, 1, "the action opens the player's own video in Picture in Picture");
  await p.unmount();
  assert.equal(handlers.enterpictureinpicture, null, "unmounting hands the action back");
});

test("auto picture in picture: a phone viewer who switched it off — neither the attribute nor the action", async (t) => {
  fakePhone(t);
  const { handlers } = fakeMediaSession(t);
  const p = await mount(t, { autoPip: "0" });
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  assert.equal(p.video().hasAttribute("autopictureinpicture"), false);
  assert.ok(!handlers.enterpictureinpicture, "no action registered");
  // Switched back on from Settings while the player is up.
  dom.window.localStorage.setItem("chatStyle_playerAutoPip", "1");
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_playerAutoPip" })); });
  await flush();
  assert.ok(p.video().hasAttribute("autopictureinpicture"), "the switch applies live");
  assert.equal(typeof handlers.enterpictureinpicture, "function");
  await p.unmount();
});

test("auto picture in picture: off by default on a computer", async (t) => {
  const pip = dom.window.document as unknown as Record<string, unknown>;
  Object.defineProperty(pip, "pictureInPictureEnabled", { value: true, configurable: true });
  t.after(() => { delete pip.pictureInPictureEnabled; });
  const { handlers } = fakeMediaSession(t);
  const p = await playing(t);
  assert.equal(p.video().hasAttribute("autopictureinpicture"), false, "a desktop tab switch does not pop a window unasked");
  assert.ok(!handlers.enterpictureinpicture);
  await p.unmount();
});

test("media session: the lock screen names the stream, and play/pause are wired", async (t) => {
  const { ms, handlers } = fakeMediaSession(t);
  const p = await mount(t, { media: { streamTitle: "Late show", streamerName: "Casey", streamerAvatar: "https://cdn.example/a.png" } });
  await act(async () => { p.pc().setState("connected"); });
  await flush();
  const md = ms.metadata as { title?: string; artist?: string; artwork?: { src: string }[] } | null;
  assert.equal(md?.title, "Late show");
  assert.equal(md?.artist, "Casey");
  assert.equal(md?.artwork?.[0]?.src, "https://cdn.example/a.png");
  assert.equal(typeof handlers.play, "function");
  assert.equal(typeof handlers.pause, "function");
  await p.unmount();
});

/** A touch phone (deviceClass "mobile") with the Picture in Picture API. */
function fakePhone(t: { after: (fn: () => void) => void }) {
  const w = dom.window as unknown as Record<string, unknown>;
  const had = w.matchMedia;
  w.matchMedia = (q: string) => ({ matches: q.includes("pointer: coarse") || q.includes("max-width"), addEventListener() {}, removeEventListener() {} });
  const doc = dom.window.document as unknown as Record<string, unknown>;
  Object.defineProperty(doc, "pictureInPictureEnabled", { value: true, configurable: true });
  t.after(() => { w.matchMedia = had; delete doc.pictureInPictureEnabled; });
}

// ── the narrow bar's options menu (task 92 follow-up; playerBarFits.render.test.ts holds the sizes) ──
test("narrow bar: the options menu holds Compatibility mode and the stats, and both still work", async (t) => {
  const p = await playing(t);
  const open = async (title: string) => {
    const b = p.host.querySelector(`button[title="${title}"]`) as HTMLButtonElement | null;
    assert.ok(b, `the ${title} button`);
    await act(async () => { b.click(); });
    await flush();
  };
  const item = (text: string) => [...p.host.querySelectorAll('[aria-label="Player options menu"] button')]
    .find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
  await open("Quality");
  assert.ok(item("Source") && item("Audio only"), "the renditions, as before");
  // With the subtitles' rows in it the menu is taller than a phone's screen above the bar: capped, it scrolls.
  const menu = p.host.querySelector('[aria-label="Player options menu"]')!;
  const cls = (menu.getAttribute("class") ?? "").split(/\s+/);
  assert.ok(cls.some((c) => c.startsWith("max-h-")) && cls.includes("overflow-y-auto"), "the options menu has a height cap and scrolls");
  const stats = item("Connection stats");
  assert.ok(stats, "the stats toggle");
  await act(async () => { stats.click(); });
  await flush();
  assert.match(p.text(), /connection/i, "the stats panel opened");
  await open("Quality");
  const compat = item("Compatibility mode (HLS)");
  assert.ok(compat);
  await act(async () => { compat.click(); });
  await flush();
  assert.equal(dom.window.localStorage.getItem("player_transport"), "hls", "the same switch as the row's HLS button");
  // In compatibility mode the narrow menu is the only way back to low latency on a phone.
  await open("Player options");
  const back = item("Low-latency");
  assert.ok(back, "the way back");
  await act(async () => { back.click(); });
  await flush();
  assert.equal(dom.window.localStorage.getItem("player_transport"), "webrtc");
  await p.unmount();
});

// ── a connection no longer in charge (site.client_errors 11-22, a Firefox Windows viewer) ──
// The watchdog scheduled a reconnect; the OLD connection then went "failed", which painted
// "Can't connect" and wrote a "player failed" row while the player was still trying.

test("in charge: the old connection's late 'failed' with a retry pending shows no panel and writes no row", async (t) => {
  t.after(restoreVisibility);
  const p = await mount(t, { transport: "webrtc" });
  const old = p.pc();
  await act(async () => { old.setState("connecting"); });
  await act(async () => { setHidden(true); });
  await p.tick(CONNECT_TIMEOUT_MS); // a hidden attempt is retried: the reconnect is scheduled
  assert.ok(rows.some((r) => r.startsWith("player reconnect: watchdog — ")), `rows: ${rows.join(" | ")}`);
  await act(async () => { setHidden(false); });
  await p.tick(1000);
  await act(async () => { old.setState("failed"); });
  await flush();
  assert.doesNotMatch(p.text(), /Can't connect/, "the player is still trying");
  assert.match(p.text(), /Reconnecting/);
  assert.ok(!rows.some((r) => r.startsWith("player failed")), `no failed row: ${rows.join(" | ")}`);
  await p.tick(reconnectDelayMs(1));
  assert.equal(FakePC.all.length, 2, "the retry ran");
  await p.unmount();
});

test("in charge: a declared failure's own late 'failed' writes no second row", async (t) => {
  const p = await mount(t, { transport: "webrtc" });
  await act(async () => { p.pc().setState("connecting"); });
  await p.tick(CONNECT_TIMEOUT_MS);
  assert.match(p.text(), /Can't connect to the low-latency stream/);
  await p.tick(4000);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  assert.equal(rows.filter((r) => r.startsWith("player failed")).length, 1, `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

test("in charge: a mount that never played and ran out of tries still ends on the failed panel", async (t) => {
  whepPlan = Array.from({ length: MAX_RECONNECTS + 1 }, () => "throw" as const);
  const p = await mount(t);
  for (let n = 1; n <= MAX_RECONNECTS; n++) await p.tick(reconnectDelayMs(n));
  assert.match(p.text(), /Can't connect to the low-latency stream/);
  assert.ok(rows.some((r) => r.startsWith("player failed: max-reconnects — ")), `rows: ${rows.join(" | ")}`);
  assert.ok(!rows.some((r) => r.startsWith("player auto-compat")), "our own site's silence is not a network that blocks WebRTC");
  whepPlan = [];
  await p.unmount();
});

// ── Compatibility mode by itself, once (2026-12-09) ──────────────────────────
// A viewer whose network blocks the low-latency transport got no video unless they found the
// panel's Compatibility mode button. A first connect that fails now switches by itself — never
// for a viewer who chose low latency, never for a session that has played, never stored.

function nativeHls(t: { after: (fn: () => void) => void }) {
  const proto = dom.window.HTMLMediaElement.prototype as unknown as { canPlayType: (s: string) => string };
  const canPlayType = proto.canPlayType;
  proto.canPlayType = () => "maybe"; // the native (Safari) path: no MediaSource in this DOM
  t.after(() => { proto.canPlayType = canPlayType; });
}

test("auto compatibility: a first connect that fails, with no stored choice, ends playing in Compatibility mode with no panel", async (t) => {
  nativeHls(t);
  const p = await mount(t);
  await act(async () => { p.pc().setState("connecting"); });
  await p.tick(CONNECT_TIMEOUT_MS);
  await flush();
  assert.doesNotMatch(p.text(), /Can't connect/);
  const v = p.video();
  assert.match(v.getAttribute("src") ?? "", /getLivePlaylist/, "compatibility mode attached the playlist");
  await act(async () => { v.dispatchEvent(new dom.window.Event("playing")); });
  await flush();
  assert.match(p.text(), /LIVE/);
  assert.ok(rows.some((r) => /^player auto-compat: watchdog — pc=connecting\/connecting phase=connect attempt=0 /.test(r)), `rows: ${rows.join(" | ")}`);
  assert.ok(!rows.some((r) => r.startsWith("player failed")), "its own message, never counted as failed");
  assert.equal(dom.window.localStorage.getItem("player_transport"), null, "nothing written to the viewer's settings");
  assert.equal(dom.window.sessionStorage.getItem("player_transport_auto"), "hls", "kept for this tab");
  // The player's own control is the way back, and that is the viewer's choice.
  const back = p.host.querySelector('button[title="Switch to low-latency (WebRTC)"]') as HTMLButtonElement | null;
  assert.ok(back, "the mode label shows Compatibility mode is on");
  const before = FakePC.all.length;
  await act(async () => { back.click(); });
  await flush();
  assert.equal(dom.window.localStorage.getItem("player_transport"), "webrtc");
  assert.equal(dom.window.sessionStorage.getItem("player_transport_auto"), null);
  assert.equal(FakePC.all.length, before + 1, "low latency again");
  await p.unmount();
});

test("auto compatibility: a stored low-latency choice gets the panel and nothing switches", async (t) => {
  const p = await mount(t, { transport: "webrtc" });
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  assert.match(p.text(), /Can't connect to the low-latency stream/);
  assert.ok(rows.some((r) => r.startsWith("player failed: state:failed — ")), `rows: ${rows.join(" | ")}`);
  assert.equal(dom.window.sessionStorage.getItem("player_transport_auto"), null);
  assert.equal(p.video().getAttribute("src"), null, "no playlist attached");
  await p.unmount();
});

test("auto compatibility: a session that has played is not switched — it retries low latency", async (t) => {
  const p = await playing(t);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  await p.tick(reconnectDelayMs(1));
  assert.equal(FakePC.all.length, 2, "a low-latency retry");
  assert.equal(p.video().getAttribute("src"), null, "no playlist attached");
  assert.equal(dom.window.sessionStorage.getItem("player_transport_auto"), null);
  assert.equal(dom.window.localStorage.getItem("player_transport"), null);
  assert.ok(!rows.some((r) => r.startsWith("player auto-compat")), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

// ── Connections that play and fail again and again (the 2026-12-12 stream) ───
// One Windows Firefox viewer: twenty connections in twenty minutes, each ending `failed` 56 to 61 s
// after it began, no packet lost. A session that has played kept retrying low latency for ever.

/** The current connection plays for `ms`, then fails; the reconnect runs and connects again. */
async function playsThenFails(p: Awaited<ReturnType<typeof mount>>, ms: number) {
  await p.tick(ms);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  await p.tick(reconnectDelayMs(1));
}
async function connectNow(p: Awaited<ReturnType<typeof mount>>) {
  await act(async () => { p.pc().setState("connected"); });
  await flush();
}

test("short-lived connections: three in a row, each failing within 90 s of connecting, move to Compatibility mode for this tab", async (t) => {
  nativeHls(t);
  const p = await playing(t);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 61_000);
  assert.equal(p.video().getAttribute("src"), null, "two short ones: still low latency");
  assert.ok(!rows.some((r) => r.startsWith("player auto-compat")), `rows: ${rows.join(" | ")}`);
  await connectNow(p);
  const made = FakePC.all.length;
  await playsThenFails(p, 56_000);
  assert.match(p.video().getAttribute("src") ?? "", /getLivePlaylist/, "the third moved it to Compatibility mode");
  assert.equal(FakePC.all.length, made, "no fourth low-latency connection");
  assert.ok(rows.some((r) => /^player auto-compat: short-lived:3 — pc=failed\/failed phase=media .* run=3 chosen=none$/.test(r)), `the row names the rule: ${rows.join(" | ")}`);
  assert.ok(rows.some((r) => /^player reconnect: state:failed — .* run=2 chosen=none$/.test(r)), `the second ending's row: ${rows.join(" | ")}`);
  assert.doesNotMatch(p.text(), /Compatibility mode often works/, "the move, not the offer");
  assert.equal(dom.window.localStorage.getItem("player_transport"), null, "never stored as the viewer's choice");
  assert.equal(dom.window.sessionStorage.getItem("player_transport_auto"), "hls", "kept for this tab only");
  await p.unmount();
});

test("short-lived connections: one that lasted past 90 s ends the run", async (t) => {
  nativeHls(t);
  const p = await playing(t);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 95_000);
  await connectNow(p);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 58_000);
  assert.equal(p.video().getAttribute("src"), null, "two, a long one, two: still low latency");
  assert.ok(!rows.some((r) => r.startsWith("player auto-compat")), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

test("short-lived connections: one that held and ended on a hidden page still ends the run", async (t) => {
  nativeHls(t);
  t.after(restoreVisibility);
  const p = await playing(t);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await p.tick(100_000);
  setHidden(true);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  await p.tick(reconnectDelayMs(1));
  setHidden(false);
  await flush();
  await connectNow(p);
  await playsThenFails(p, 58_000);
  assert.equal(p.video().getAttribute("src"), null, "two, a long one ended hidden, one: still low latency");
  assert.ok(!rows.some((r) => r.startsWith("player auto-compat")), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

test("short-lived connections: a viewer who chose low latency keeps it", async (t) => {
  nativeHls(t);
  const p = await mount(t, { transport: "webrtc" });
  await connectNow(p);
  for (let i = 0; i < 4; i++) { await playsThenFails(p, 58_000); await connectNow(p); }
  assert.equal(p.video().getAttribute("src"), null);
  assert.equal(dom.window.localStorage.getItem("player_transport"), "webrtc");
  assert.ok(!rows.some((r) => r.startsWith("player auto-compat")), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

test("short-lived connections: a viewer who chose low latency is offered the escapes at the third short ending, until one holds", async (t) => {
  nativeHls(t);
  const p = await mount(t, { transport: "webrtc" });
  await connectNow(p);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 58_000);
  assert.match(p.text(), /Reconnecting/);
  assert.doesNotMatch(p.text(), /Compatibility mode/, "two short endings: no escapes yet");
  await connectNow(p);
  await playsThenFails(p, 58_000);
  assert.match(p.text(), /Reconnecting/, "still trying");
  assert.match(p.text(), /Compatibility mode/, "the third: the escapes are offered");
  assert.equal(p.video().getAttribute("src"), null, "and nothing moved");
  assert.ok(rows.some((r) => /^player reconnect: state:failed — .* run=3 chosen=webrtc$/.test(r)), `rows: ${rows.join(" | ")}`);
  // A retry that fails before it plays keeps the offer up while the player keeps trying.
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  assert.match(p.text(), /Compatibility mode/, "kept while it keeps trying");
  await p.tick(reconnectDelayMs(2));
  await connectNow(p);
  assert.doesNotMatch(p.text(), /Compatibility mode/, "connected: the screen is gone");
  await playsThenFails(p, 95_000);
  assert.doesNotMatch(p.text(), /Compatibility mode/, "a connection that held ends the run and the offer");
  assert.ok(rows.some((r) => /^player reconnect: state:failed — .* run=0 chosen=webrtc$/.test(r)), `rows: ${rows.join(" | ")}`);
  assert.equal(dom.window.localStorage.getItem("player_transport"), "webrtc");
  await p.unmount();
});

// The 2026-12-19 rows: thirteen `reconnect` endings about a minute apart, every one at phase=media, the
// third to sixth with page=hidden-earlier (the page went away and came back during the connection, and
// was visible when it ended). No stored choice. The hidden rule judges the page at the ending, so a
// connection hidden only earlier counts like any other: the move is due at the third ending.
test("short-lived connections: the 12-19 sequence (thirteen endings, the third to sixth hidden earlier) moves at the third", async (t) => {
  nativeHls(t);
  t.after(restoreVisibility);
  const p = await playing(t);
  let endings = 0;
  for (let n = 1; n <= 13; n++) {
    if (p.video().getAttribute("src")) break;
    if (n >= 3 && n <= 6) {
      await p.tick(20_000);
      setHidden(true);
      await p.tick(10_000);
      setHidden(false);
      await flush();
      await playsThenFails(p, 28_000);
    } else await playsThenFails(p, 58_000);
    endings = n;
    if (!p.video().getAttribute("src")) await connectNow(p);
  }
  assert.equal(endings, 3, `moved at ending ${endings}: ${rows.join(" | ")}`);
  assert.match(p.video().getAttribute("src") ?? "", /getLivePlaylist/);
  assert.ok(rows.some((r) => /^player auto-compat: short-lived:3 — pc=failed\/failed phase=media .* page=hidden-earlier$/.test(r)), `rows: ${rows.join(" | ")}`);
  await p.unmount();
});

// The 2026-12-17 connections were declared `failed` while frames still arrived (3,526 in 60.6 s, none
// lost), so the picture moving at the third failure must not hold the move back.
test("short-lived connections: the move happens even while the picture still moves", async (t) => {
  nativeHls(t);
  const p = await playing(t);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  await playsThenFails(p, 58_000);
  await connectNow(p);
  const v = p.video();
  Object.defineProperty(v, "paused", { value: false, configurable: true });
  Object.defineProperty(v, "readyState", { value: 4, configurable: true });
  await p.tick(58_000);
  await act(async () => { v.dispatchEvent(new dom.window.Event("timeupdate")); });
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  assert.match(v.getAttribute("src") ?? "", /getLivePlaylist/, "frames advancing at the third failure: moved all the same");
  assert.ok(rows.some((r) => r.startsWith("player auto-compat: short-lived:3")), `rows: ${rows.join(" | ")}`);
  delete (v as unknown as Record<string, unknown>).paused;
  delete (v as unknown as Record<string, unknown>).readyState;
  await p.unmount();
});

// ── a player that gave up on a hidden page (the 2026-12-06 row, `max-reconnects … page=hidden`) ──
test("hidden give-up: back on the page, the player starts again by itself", async (t) => {
  t.after(restoreVisibility);
  whepPlan = Array.from({ length: MAX_RECONNECTS + 1 }, () => "throw" as const);
  const p = await mount(t);
  await act(async () => { setHidden(true); });
  for (let n = 1; n <= MAX_RECONNECTS; n++) await p.tick(reconnectDelayMs(n));
  assert.ok(rows.some((r) => /^player failed: max-reconnects — .* page=hidden$/.test(r)), `rows: ${rows.join(" | ")}`);
  whepPlan = [];
  const made = FakePC.all.length;
  await act(async () => { setHidden(false); });
  await flush();
  assert.equal(FakePC.all.length, made + 1, "a fresh negotiation on return");
  assert.ok(p.pc().answered);
  await connectNow(p);
  assert.doesNotMatch(p.text(), /Can't connect/);
  await p.unmount();
});

test("visible give-up: coming back to the page does not restart a panel the viewer has seen", async (t) => {
  t.after(restoreVisibility);
  whepPlan = Array.from({ length: MAX_RECONNECTS + 1 }, () => "throw" as const);
  const p = await mount(t);
  for (let n = 1; n <= MAX_RECONNECTS; n++) await p.tick(reconnectDelayMs(n));
  assert.match(p.text(), /Can't connect to the low-latency stream/);
  whepPlan = [];
  const made = FakePC.all.length;
  await act(async () => { setHidden(true); });
  await act(async () => { setHidden(false); });
  await flush();
  assert.equal(FakePC.all.length, made, "the panel waits for the viewer");
  await p.unmount();
});

// A browser with WebRTC switched off (Windows Firefox, `RTCPeerConnection is not defined` in
// site.client_errors): the low-latency transport cannot even start.
function noWebRtc(t: { after: (fn: () => void) => void }) {
  const had = g.RTCPeerConnection;
  delete g.RTCPeerConnection;
  t.after(() => { g.RTCPeerConnection = had; });
}

test("no WebRTC in the browser, no stored choice: Compatibility mode by itself, nothing thrown", async (t) => {
  nativeHls(t);
  noWebRtc(t);
  const p = await mount(t);
  assert.equal(FakePC.all.length, 0);
  assert.doesNotMatch(p.text(), /Can't connect/);
  assert.match(p.video().getAttribute("src") ?? "", /getLivePlaylist/, "compatibility mode attached the playlist");
  assert.equal(dom.window.localStorage.getItem("player_transport"), null, "nothing written to the viewer's settings");
  assert.equal(dom.window.sessionStorage.getItem("player_transport_auto"), "hls", "kept for this tab");
  await p.unmount();
});

test("no WebRTC in the browser, a stored low-latency choice: the panel, nothing thrown, the choice kept", async (t) => {
  noWebRtc(t);
  const p = await mount(t, { transport: "webrtc" });
  assert.match(p.text(), /Can't connect to the low-latency stream/);
  assert.equal(dom.window.localStorage.getItem("player_transport"), "webrtc");
  assert.equal(p.video().getAttribute("src"), null, "no playlist attached");
  await p.unmount();
});

// ── why a connect failed (the rows' own evidence) ───────────────────────────

const GATHERED = [
  { type: "local-candidate", candidateType: "host", protocol: "udp", address: "192.0.2.10", port: 50000 },
  { type: "local-candidate", candidateType: "srflx", protocol: "udp", address: "198.51.100.7", port: 50001 },
  { type: "remote-candidate", candidateType: "host", protocol: "udp", address: "203.0.113.5", port: 40000 },
];

test("report: a failed row carries the candidate counts and 'hidden earlier', never an address", async (t) => {
  t.after(restoreVisibility);
  const p = await mount(t, { transport: "webrtc" });
  p.pc().stats = GATHERED;
  await p.tick(100);
  await act(async () => { setHidden(true); });
  await p.tick(100);
  await act(async () => { setHidden(false); });
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  const i = rows.findIndex((r) => r.startsWith("player failed: state:failed — "));
  assert.ok(i >= 0, `rows: ${rows.join(" | ")}`);
  assert.match(rows[i]!, / page=hidden-earlier$/);
  const pl = payloads[i]!;
  assert.deepEqual(pl.candidates, { local: { "host/udp": 1, "srflx/udp": 1 }, remote: { "host/udp": 1 } });
  assert.equal(pl.hiddenNow, false);
  assert.equal(pl.hiddenEarlier, true);
  assert.doesNotMatch(JSON.stringify(pl), /192\.0|198\.51|203\.0/);
  await p.unmount();
});

test("report: the switch's row carries the counts and 'hidden now'", async (t) => {
  t.after(restoreVisibility);
  nativeHls(t);
  const p = await mount(t);
  p.pc().stats = GATHERED;
  await act(async () => { setHidden(true); });
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  const i = rows.findIndex((r) => r.startsWith("player auto-compat: state:failed — "));
  assert.ok(i >= 0, `rows: ${rows.join(" | ")}`);
  assert.match(rows[i]!, / page=hidden$/);
  assert.deepEqual(payloads[i]!.candidates, { local: { "host/udp": 1, "srflx/udp": 1 }, remote: { "host/udp": 1 } });
  assert.equal(payloads[i]!.hiddenNow, true);
  assert.equal(payloads[i]!.hiddenEarlier, false);
  await p.unmount();
});

test("report: an attempt older than 60 s (a frozen page) writes nothing", async (t) => {
  const p = await mount(t, { transport: "webrtc" });
  await act(async () => { p.pc().setState("connecting"); });
  // The page was frozen: the clock moved two minutes and no timer ran.
  t.mock.timers.setTime(Date.now() + 120_000);
  await act(async () => { p.pc().setState("failed"); });
  await flush();
  assert.equal(rows.length, 0, `rows: ${rows.join(" | ")}`);
  assert.match(p.text(), /Can't connect/, "the decision itself stands; only its row is withheld");
  await p.unmount();
});
