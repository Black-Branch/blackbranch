// Each player's delay behind live: the conversions, the clamp, the store and what the poll sends.
// Against the real module; the WebRTC figure against a recorded getStats() answer (Chrome's shape).
//
// Run: node --test app/lib/playerDelay.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampDelay, clearDelay, delayFromHls, delayFromNativeHls, delayFromStats, getDelay,
  secondsBehindNtp, secondsBehindPdt, setDelay, startDelaySampler, statusPollUrl,
} from "./playerDelay.ts";

const NOW = Date.UTC(2026, 11, 10, 20, 0, 0);
const NTP_OFFSET = 2_208_988_800_000; // 1900 → 1970, in ms

test("the WebRTC figure: the sender's NTP playout time 3.2 s before now reads 3.2 s behind", () => {
  assert.equal(secondsBehindNtp(NOW + NTP_OFFSET - 3200, NOW), 3.2);
  // A Unix-epoch value mistaken for NTP would read 70 years behind: refused, not believed.
  assert.equal(secondsBehindNtp(NOW - 3200, NOW), null);
  assert.equal(secondsBehindNtp(undefined, NOW), null);
  assert.equal(secondsBehindNtp(0, NOW), null);
});

test("a recorded getStats answer: the video inbound-rtp's estimatedPlayoutTimestamp is read, audio's is not", () => {
  // Shape as Chrome returns it (a Map-like report with forEach), trimmed to what matters.
  const report = new Map<string, Record<string, unknown>>([
    ["RTCInboundRTPAudioStream_1", { type: "inbound-rtp", kind: "audio", estimatedPlayoutTimestamp: NOW + NTP_OFFSET - 9000 }],
    ["RTCInboundRTPVideoStream_2", { type: "inbound-rtp", kind: "video", estimatedPlayoutTimestamp: NOW + NTP_OFFSET - 2400, framesDecoded: 1800 }],
    ["RTCTransport_0_1", { type: "transport", bytesReceived: 1 }],
  ]);
  assert.equal(delayFromStats(report, NOW), 2.4);
});

test("a getStats answer without the figure (Firefox) is unknown, never zero", () => {
  const report = new Map([["v", { type: "inbound-rtp", kind: "video", framesDecoded: 10 }]]);
  assert.equal(delayFromStats(report, NOW), null);
});

test("compatibility mode: a dated playlist gives now minus the playing frame's date (pdt)", () => {
  assert.deepEqual(delayFromHls({ playingDate: new Date(NOW - 6500), latency: 3 }, NOW), { seconds: 6.5, method: "pdt" });
  assert.equal(secondsBehindPdt(NOW - 1000, NOW), 1);
});

test("an undated playlist falls back to the distance from the live edge, labelled edge; 0 before load is unknown", () => {
  assert.deepEqual(delayFromHls({ playingDate: null, latency: 4.25 }, NOW), { seconds: 4.25, method: "edge" });
  assert.deepEqual(delayFromHls({ playingDate: null, latency: 0 }, NOW), { seconds: null, method: "edge" });
});

test("Safari's own HLS: start date plus current time is the playing frame's date; an undated stream is unknown", () => {
  assert.equal(delayFromNativeHls(NOW - 60_000, 55, NOW), 5);
  assert.equal(delayFromNativeHls(NaN, 55, NOW), null);
});

test("the clamp: below 0 or above 120 s is unknown (clock skew or garbage); the edges themselves stand", () => {
  assert.equal(clampDelay(-0.1), null);
  assert.equal(clampDelay(0), 0);
  assert.equal(clampDelay(120), 120);
  assert.equal(clampDelay(120.1), null);
  assert.equal(clampDelay(NaN), null);
  // A receiver clock 5 s ahead of the sender's would otherwise read negative.
  assert.equal(secondsBehindNtp(NOW + NTP_OFFSET + 5000, NOW), null);
  assert.equal(secondsBehindPdt(NOW + 2000, NOW), null);
});

test("the store keeps the latest figure; a player leaving clears only its own", () => {
  setDelay("native", "webrtc", 3.14, "ntp");
  assert.deepEqual(getDelay(), { source: "native", mode: "webrtc", seconds: 3.14, method: "ntp" });
  setDelay("twitch", null, 500, "api");
  assert.equal(getDelay()?.seconds, null, "a figure past the clamp is stored as unknown");
  clearDelay("native");
  assert.equal(getDelay()?.source, "twitch", "the old player's late teardown does not wipe the new one's figure");
  clearDelay("twitch");
  assert.equal(getDelay(), null);
});

test("a poll with no known source asks the bare URL and casts no vote, a figure or not", () => {
  const d = { source: "native" as const, mode: "webrtc" as const, seconds: 2, method: "ntp" as const };
  assert.equal(statusPollUrl("", "tab123abc", d), "/api/stream/status");
});

test("a poll with a source carries the source and the tab; the figure only when it is that source's, one decimal", () => {
  const d = { source: "native" as const, mode: "hls" as const, seconds: 3.14159, method: "pdt" as const };
  assert.equal(statusPollUrl("native", "tab123abc", d), "/api/stream/status?src=native&tab=tab123abc&lag=3.1&mode=hls&lm=pdt");
  assert.equal(statusPollUrl("twitch", "tab123abc", d), "/api/stream/status?src=twitch&tab=tab123abc",
    "a figure left from another player is not this source's");
  assert.equal(statusPollUrl("native", "tab123abc", null), "/api/stream/status?src=native&tab=tab123abc");
  assert.equal(statusPollUrl("kick", "tab123abc", { source: "kick", mode: null, seconds: null, method: "none" }),
    "/api/stream/status?src=kick&tab=tab123abc&lag=unknown&lm=none");
  assert.equal(statusPollUrl("a&b", "t=1", null), "/api/stream/status?src=a%26b&tab=t%3D1", "both values are encoded");
});

test("a poll carries the subtitle language this page wants translated, and nothing when it wants none", () => {
  assert.equal(statusPollUrl("native", "tab123abc", null, "es"), "/api/stream/status?src=native&tab=tab123abc&cc=es");
  assert.equal(statusPollUrl("native", "tab123abc", null, null), "/api/stream/status?src=native&tab=tab123abc");
});

test("the sampler writes at once and forgets the figure when stopped", async () => {
  const stop = startDelaySampler("native", "webrtc", async () => ({ seconds: 2.5, method: "ntp" }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(getDelay(), { source: "native", mode: "webrtc", seconds: 2.5, method: "ntp" });
  stop();
  assert.equal(getDelay(), null);
});
