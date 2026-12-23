// How many seconds the picture a viewer sees is behind real time, per live player.
//
// ONE RECORD, THREE READERS. The player that is playing writes its latest figure here; the 30 s
// status poll (useStreamStatusPoll) carries it to the server for the per-minute aggregate
// (app/lib/delayCensus.ts); the subtitles read it to know how far to hold a line back.
//
// MEASURED OR UNKNOWN, NEVER GUESSED. Each player gives what its API allows, named by `method`:
//   ntp   our WebRTC player: inbound-rtp video `estimatedPlayoutTimestamp` (the sender's NTP clock,
//         learnt from RTCP sender reports) against this device's clock. Firefox lacks it → unknown.
//   pdt   our compatibility (HLS) player: now minus the wall-clock time of the frame on screen
//         (the playlist's EXT-X-PROGRAM-DATE-TIME; hls.js `playingDate`, Safari `getStartDate()`).
//   edge  the same player when the playlist carries no date: hls.js `latency`, which is only the
//         distance from the playlist's live edge — the encoder and packaging delay come on top.
//   api   the Twitch embed: getPlaybackStats().hlsLatencyBroadcaster (dev.twitch.tv/docs/embed).
//   none  YouTube, Kick and the stream.place embed: their APIs publish no such figure.
// A figure below 0 or above MAX_DELAY_S is clock skew or garbage and is kept as unknown.
//
// Nothing here is per person on the server: the poll sends one number, the server keeps only the
// latest per tab in memory and writes aggregates.
import { useEffect, useSyncExternalStore } from "react";

export type DelaySource = "native" | "streamplace" | "youtube" | "twitch" | "kick";
export type DelayMode = "webrtc" | "hls";
export type DelayMethod = "ntp" | "pdt" | "edge" | "api" | "none";
export type PlayerDelay = {
  source: DelaySource;
  /** Our own player only; null for an embed. */
  mode: DelayMode | null;
  /** Seconds behind real time (or behind the live edge, for `edge`); null = unknown. */
  seconds: number | null;
  method: DelayMethod;
};

/** Past this a figure is not believed. */
const MAX_DELAY_S = 120;
/** NTP counts from 1900, Date.now() from 1970: this many ms apart. */
const NTP_EPOCH_OFFSET_MS = 2_208_988_800_000;
/** How often a playing player re-measures. */
const DELAY_SAMPLE_MS = 10_000;

/**
 * A believable figure, or null.
 * @test-only playerDelay.test.ts pins the 0 and 120 s edges directly; production reads it in-module
 * (setDelay and the converters below).
 */
export function clampDelay(seconds: number | null | undefined): number | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return null;
  return seconds < 0 || seconds > MAX_DELAY_S ? null : seconds;
}

/**
 * Seconds between the frame the receiver plays now (sender's NTP time, ms) and this device's now.
 * @test-only playerDelay.test.ts pins the 1900→1970 conversion directly; production reaches it
 * through delayFromStats in this module.
 */
export function secondsBehindNtp(estimatedPlayoutTimestamp: number | null | undefined, nowMs: number): number | null {
  if (typeof estimatedPlayoutTimestamp !== "number" || !Number.isFinite(estimatedPlayoutTimestamp) || estimatedPlayoutTimestamp <= 0) {
    return null;
  }
  return clampDelay((nowMs + NTP_EPOCH_OFFSET_MS - estimatedPlayoutTimestamp) / 1000);
}

/** The ntp figure from one getStats() answer: the video inbound-rtp's estimatedPlayoutTimestamp. */
export function delayFromStats(reports: Iterable<unknown> | { forEach(cb: (r: unknown) => void): void }, nowMs: number): number | null {
  let ept: number | undefined;
  const visit = (r: unknown) => {
    const s = r as { type?: string; kind?: string; estimatedPlayoutTimestamp?: number };
    if (s?.type === "inbound-rtp" && s.kind === "video" && typeof s.estimatedPlayoutTimestamp === "number") ept = s.estimatedPlayoutTimestamp;
  };
  if ("forEach" in reports && typeof reports.forEach === "function") reports.forEach(visit);
  else for (const r of reports as Iterable<unknown>) visit(r);
  return secondsBehindNtp(ept, nowMs);
}

/**
 * Seconds between the wall-clock time of the frame on screen and now.
 * @test-only playerDelay.test.ts pins it directly; production reaches it through delayFromHls and
 * delayFromNativeHls in this module.
 */
export function secondsBehindPdt(playingDate: Date | number | null | undefined, nowMs: number): number | null {
  const t = playingDate instanceof Date ? playingDate.getTime() : playingDate;
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) return null;
  return clampDelay((nowMs - t) / 1000);
}

/** The compatibility player's figure from hls.js: pdt when the playlist is dated, else edge. */
export function delayFromHls(hls: { playingDate: Date | null; latency: number }, nowMs: number): { seconds: number | null; method: DelayMethod } {
  if (hls.playingDate) return { seconds: secondsBehindPdt(hls.playingDate, nowMs), method: "pdt" };
  // hls.js answers 0 before its first playlist: no measurement, not "on the edge".
  return { seconds: hls.latency > 0 ? clampDelay(hls.latency) : null, method: "edge" };
}

/** The same from Safari's own HLS: getStartDate() is the date of time 0 (NaN when undated). */
export function delayFromNativeHls(startDateMs: number, currentTime: number, nowMs: number): number | null {
  if (!Number.isFinite(startDateMs) || !Number.isFinite(currentTime)) return null;
  return secondsBehindPdt(startDateMs + currentTime * 1000, nowMs);
}

/**
 * The status poll's URL (useStreamStatusPoll). No source known yet — the first poll of a page load,
 * which has nothing honest to report — fetches the bare endpoint and casts no census vote, rather
 * than voting "none" on a guess. Otherwise it carries the source and the tab id (app/lib/sourceCensus.ts),
 * and the delay figure when it belongs to that source, and the subtitle language this page wants
 * translated (captions.ts captionLangToAsk; null = none).
 */
export function statusPollUrl(source: string, tab: string, d: PlayerDelay | null, cc: string | null = null): string {
  if (!source) return "/api/stream/status";
  let url = `/api/stream/status?src=${encodeURIComponent(source)}&tab=${encodeURIComponent(tab)}`;
  if (d && d.source === source) {
    url += `&lag=${d.seconds === null ? "unknown" : d.seconds.toFixed(1)}${d.mode ? `&mode=${d.mode}` : ""}&lm=${d.method}`;
  }
  if (cc) url += `&cc=${encodeURIComponent(cc)}`;
  return url;
}

// ---- the store ----

let current: PlayerDelay | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };

/**
 * Store a figure (clamped). @test-only playerDelay.test.ts drives the store through it; the players
 * write through startDelaySampler and useUnknownDelay in this module.
 */
export function setDelay(source: DelaySource, mode: DelayMode | null, seconds: number | null, method: DelayMethod): void {
  current = { source, mode, seconds: clampDelay(seconds), method };
  notify();
}

/**
 * Forget the figure — only if it is still this source's (a newer player may already have written).
 * @test-only playerDelay.test.ts pins the own-source rule directly; the players clear through
 * startDelaySampler's stop and useUnknownDelay in this module.
 */
export function clearDelay(source: DelaySource): void {
  if (current?.source !== source) return;
  current = null;
  notify();
}

export function getDelay(): PlayerDelay | null {
  return current;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/**
 * The latest figure, for a component.
 * @parked the subtitles (the next job of this batch) are its reader: they hold a line back by this
 * figure. Nothing on screen shows it today.
 */
export function usePlayerDelay(): PlayerDelay | null {
  return useSyncExternalStore(subscribe, getDelay, () => null);
}

type Measure = () => Promise<{ seconds: number | null; method: DelayMethod }> | { seconds: number | null; method: DelayMethod };

/**
 * Measure now, then every DELAY_SAMPLE_MS, until the returned stop is called — which also forgets
 * the figure. `measure` returns the figure and how it was got; a throw skips that sample.
 */
export function startDelaySampler(source: DelaySource, mode: DelayMode | null, measure: Measure): () => void {
  let stopped = false;
  const sample = async () => {
    let r: { seconds: number | null; method: DelayMethod };
    try { r = await measure(); } catch { return; }
    if (!stopped) setDelay(source, mode, r.seconds, r.method);
  };
  void sample();
  const id = setInterval(() => { void sample(); }, DELAY_SAMPLE_MS);
  return () => { stopped = true; clearInterval(id); clearDelay(source); };
}

/** A player that cannot measure (an embed with no figure in its API): unknown while it is mounted. */
export function useUnknownDelay(source: DelaySource | null): void {
  useEffect(() => {
    if (!source) return;
    setDelay(source, null, null, "none");
    return () => clearDelay(source);
  }, [source]);
}

/** startDelaySampler while `active` (the player is playing). Pass a stable `measure` (useCallback). */
export function useDelaySampler(source: DelaySource, mode: DelayMode | null, active: boolean, measure: Measure): void {
  useEffect(() => (active ? startDelaySampler(source, mode, measure) : undefined), [source, mode, active, measure]);
}
