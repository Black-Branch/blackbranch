"use client";
// What the replay plays now, for the parts around the player: the stream time in whole seconds and
// the platform actually playing (the mode bar, the bar under the video, the band). The player writes
// it; a seek asked by the band goes back the other way. One small store, so the page around the
// player is not drawn again twice a second.
import { useSyncExternalStore } from "react";
import type { RecordingPlatform } from "./replayClock";
import { nextRead, seekRead, type ReplayRead } from "./replayCaptions";

type Now = { t: number; platform: RecordingPlatform | null };

let now: Now = { t: 0, platform: null };
const listeners = new Set<() => void>();
let seekTo: ((t: number) => void) | null = null;

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** The player: where the replay is (stream time, seconds) and which platform plays it. */
export function setReplayNow(t: number, platform: RecordingPlatform | null): void {
  const next = { t: Math.max(0, Math.floor(t)), platform };
  if (next.t === now.t && next.platform === now.platform) return;
  now = next;
  for (const l of listeners) l();
}

/** The stream time now, in whole seconds (0 on the server). */
export function useReplayT(): number {
  return useSyncExternalStore(subscribe, () => now.t, () => 0);
}

/** The platform the replay plays from now; null while nothing plays. */
export function useReplayPlatform(): RecordingPlatform | null {
  return useSyncExternalStore(subscribe, () => now.platform, () => null);
}

// The exact position, for the subtitles (replayCaptions.ts): every read of the player, kept apart
// from the whole seconds above so nothing else is drawn again for it.
let read: ReplayRead | null = null;
const readListeners = new Set<() => void>();
const subscribeRead = (cb: () => void) => { readListeners.add(cb); return () => { readListeners.delete(cb); }; };
const noRead = () => () => {};

/** The player read where it is (`seek`: it was moved there); null = nothing plays any more. */
export function noteReplayRead(t: number | null, seek = false): void {
  read = t === null ? null : seek ? seekRead(read, t, Date.now()) : nextRead(read, t, Date.now());
  for (const l of readListeners) l();
}

/** The player's last read, while `on` (off: nothing is subscribed, nothing re-draws). */
export function useReplayRead(on: boolean): ReplayRead | null {
  return useSyncExternalStore(on ? subscribeRead : noRead, () => (on ? read : null), () => null);
}

/** The player takes seeks while it is mounted; returns the release. */
export function takeReplaySeeks(fn: (t: number) => void): () => void {
  seekTo = fn;
  return () => { if (seekTo === fn) seekTo = null; };
}

/** Move the replay to stream time `t` (a chapter, a link). */
export function seekReplay(t: number): void {
  seekTo?.(t);
}
