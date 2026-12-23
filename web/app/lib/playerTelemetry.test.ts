import { test } from "node:test";
import assert from "node:assert/strict";
import { readInboundVideoCounters, buildPlayerEvent, readCandidateCounts, attemptTooOldToReport } from "./playerTelemetry.ts";

test("reads the video inbound-rtp report and nothing else; absent fields are null, never 0", () => {
  const reports = [
    { type: "inbound-rtp", kind: "audio", packetsLost: 9, jitter: 0.02 },
    { type: "inbound-rtp", kind: "video", packetsLost: 3, freezeCount: 2, totalFreezesDuration: 1.25, nackCount: 7, jitter: 0.011, framesDecoded: 1200 },
    { type: "candidate-pair", state: "succeeded" },
  ];
  const c = readInboundVideoCounters(reports);
  assert.equal(c.packetsLost, 3);
  assert.equal(c.freezeCount, 2);
  assert.equal(c.totalFreezesDuration, 1.25);
  assert.equal(c.nackCount, 7);
  assert.equal(c.jitter, 0.011);
  assert.equal(c.framesDecoded, 1200);
  assert.equal(c.pliCount, null);
  assert.equal(c.totalPausesDuration, null);
  assert.equal(c.framesDropped, null);
});

test("no video report at all → every counter null", () => {
  const c = readInboundVideoCounters([{ type: "inbound-rtp", kind: "audio" }]);
  assert.ok(Object.values(c).every((v) => v === null));
});

test("the message names kind, reason, states, attempt and node, and the stack is the JSON payload", () => {
  const ev = buildPlayerEvent({
    kind: "reconnect", reason: "grace-expired", connectionState: "disconnected", iceConnectionState: "disconnected",
    attempt: 2, node: "https://prod-sea0.stream.place", mode: "webrtc", phase: "media", elapsedMs: 41234,
    counters: { freezeCount: 1, totalFreezesDuration: 0.5, totalPausesDuration: null, packetsLost: 4, nackCount: 0, pliCount: null, jitter: 0.01, framesDecoded: 10, framesDropped: null },
  });
  assert.equal(ev.message, "player reconnect: grace-expired — pc=disconnected/disconnected phase=media attempt=2 node=https://prod-sea0.stream.place");
  const parsed = JSON.parse(ev.stack);
  assert.equal(parsed.kind, "reconnect");
  assert.equal(parsed.counters.packetsLost, 4);
  assert.equal(parsed.counters.pliCount, null);
  assert.equal(parsed.elapsedMs, 41234, "the attempt's age rides in the payload");
  assert.doesNotMatch(ev.message, /41234/, "never in the message: it would split one decision into a row per millisecond");
});

test("the phase names how far the attempt got: a request our site never answered reads phase=signal", () => {
  const ev = buildPlayerEvent({ kind: "reconnect", reason: "watchdog", connectionState: "new", iceConnectionState: "new", attempt: 1, node: null, mode: "webrtc", phase: "signal", elapsedMs: 12500, counters: null });
  assert.match(ev.message, /^player reconnect: watchdog — pc=new\/new phase=signal attempt=1 /);
});

test("an unknown node prints as ? and a null counters block survives", () => {
  const ev = buildPlayerEvent({ kind: "failed", reason: "not-advancing", connectionState: "failed", iceConnectionState: "failed", attempt: 4, node: null, mode: "webrtc", phase: "connect", elapsedMs: 9000, counters: null });
  assert.match(ev.message, / node=\?$/);
  assert.equal(JSON.parse(ev.stack).counters, null);
});

test("hidden now and hidden earlier in the attempt are two markers; a visible one reads exactly as before", () => {
  const base = { kind: "reconnect" as const, reason: "watchdog", connectionState: "connecting", iceConnectionState: "checking", attempt: 0, node: null, mode: "webrtc" as const, phase: "connect" as const, elapsedMs: 9000, counters: null };
  assert.match(buildPlayerEvent({ ...base, hiddenNow: true, hiddenEarlier: true }).message, / node=\? page=hidden$/);
  assert.match(buildPlayerEvent({ ...base, hiddenNow: true }).message, / node=\? page=hidden$/);
  const earlier = buildPlayerEvent({ ...base, hiddenNow: false, hiddenEarlier: true });
  assert.match(earlier.message, / node=\? page=hidden-earlier$/);
  assert.equal(JSON.parse(earlier.stack).hiddenEarlier, true);
  assert.match(buildPlayerEvent({ ...base, hiddenNow: false, hiddenEarlier: false }).message, / node=\?$/);
  assert.match(buildPlayerEvent(base).message, / node=\?$/);
});

test("the short-lived run and the viewer's stored transport ride on the row, before the page marker", () => {
  const base = { kind: "reconnect" as const, reason: "state:failed", connectionState: "failed", iceConnectionState: "failed", attempt: 0, node: null, mode: "webrtc" as const, phase: "media" as const, elapsedMs: 58000, counters: null };
  assert.match(buildPlayerEvent({ ...base, run: 3, chosen: "webrtc" }).message, / node=\? run=3 chosen=webrtc$/);
  assert.match(buildPlayerEvent({ ...base, run: 0, chosen: null, hiddenEarlier: true }).message, / node=\? run=0 chosen=none page=hidden-earlier$/);
  assert.equal(JSON.parse(buildPlayerEvent({ ...base, run: 2, chosen: "hls" }).stack).run, 2);
});

test("candidate counts: by side, type and protocol — never an address", () => {
  const c = readCandidateCounts([
    { type: "local-candidate", candidateType: "host", protocol: "udp", address: "192.0.2.10", port: 50000 },
    { type: "local-candidate", candidateType: "host", protocol: "udp", address: "192.0.2.11", port: 50001 },
    { type: "local-candidate", candidateType: "srflx", protocol: "udp", address: "198.51.100.7" },
    { type: "remote-candidate", candidateType: "host", protocol: "tcp", address: "203.0.113.5" },
    { type: "remote-candidate", candidateType: "made-up", protocol: "203.0.113.5" },
    { type: "candidate-pair", state: "failed" },
  ]);
  assert.deepEqual(c, { local: { "host/udp": 2, "srflx/udp": 1 }, remote: { "host/tcp": 1, "other/other": 1 } });
  assert.doesNotMatch(JSON.stringify(c), /192\.0|198\.51|203\.0|50000/);
  assert.deepEqual(readCandidateCounts([]), { local: {}, remote: {} }, "nothing gathered: two empty sides");
});

test("an attempt still negotiating after 60 s is not reported; a playing connection of any age is", () => {
  assert.equal(attemptTooOldToReport({ phase: "connect", elapsedMs: 60_000 }), false);
  assert.equal(attemptTooOldToReport({ phase: "connect", elapsedMs: 60_001 }), true);
  assert.equal(attemptTooOldToReport({ phase: "signal", elapsedMs: 6 * 3600_000 }), true);
  assert.equal(attemptTooOldToReport({ phase: "ice", elapsedMs: 90_000 }), true);
  assert.equal(attemptTooOldToReport({ phase: "media", elapsedMs: 40 * 60_000 }), false);
});
