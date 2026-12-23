// Volume policy for StreamplaceThinPlayer's slider.
//
// Pure, and separate from the component, for the same reason whepEscalation.ts
// is: the parts that can break silently are decisions, not DOM. Three of them bite.
//
// 1. RESTORING A SAVED VOLUME MUST NEVER UNMUTE. `startMuted` is not a
//    preference — it is how the player satisfies autoplay policy on mobile and
//    for the "start muted" setting. If restoring a level also cleared `muted`,
//    play() would be blocked and the viewer would get a dead player with a
//    tap-to-play overlay instead of a stream. So volume and muted are
//    orthogonal, and nothing here returns a muted state.
//
// 2. SILENCE HAS TWO SOURCES. muted, and a slider dragged to zero. The UI has to
//    treat them the same (speaker-slash icon, slider at 0) or it contradicts
//    what the viewer hears — but unmuting has to restore an audible level, or
//    the button appears to do nothing.
//
// 3. ONE LEVEL ON THE DEVICE, PERSISTED ONLY FROM A VIEWER'S HAND. Every player the site can
//    set (ours, YouTube, Twitch, PeerTube) starts at the one level, so moving between sources
//    never changes how loud it is. Written with whatever an embed's iframe reports, it would let
//    a 3% level from anywhere (an embed's own stored level, a stray tap) reach every player — and
//    a phone embed with no slider of its own has no way back: Android plays it at 3%, which is
//    silence. So: an adapter writes only a level that evidently changed since `ready`, unmuted
//    and above the floor; a level below the floor restores as absent; and at `ready` every
//    adapter is SET to the level (the default with none) — each embed keeps its OWN stored
//    volume, so leaving it alone would play it at its own level. None of it unmutes.

/** The one level, device-local. */
export const VOLUME_KEY = "player_volume_device";

/** @test-only migrateVolume in this file is the production reader; the tests pin the spelling
 *  The keys before the one level: one per player, and the single key before those. */
export const RETIRED_VOLUME_KEYS = [
  "player_volume_native", "player_volume_youtube", "player_volume_twitch", "player_volume_peertube", "player_volume",
] as const;

/** @test-only restorableVolume in this file applies it; the test pins the value
 *  Below this a saved or reported level is treated as no level at all. A judgement call, to be
 *  re-derived from telemetry once there is data. Never used to clamp UP — 5% on a phone is
 *  still silence. */
export const MIN_RESTORE_VOLUME = 0.05;

/** What a player starts at when the device has no level yet (the element and the embeds: full). */
export const DEFAULT_VOLUME = 1;

/** Clamp to the element's valid range. */
export function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * @test-only restorableVolume in this file is the production caller; the test pins the parse alone
 * A persisted value, or null when it is absent/corrupt and the caller should
 * keep its default. Returns null rather than 0 deliberately — a failed parse
 * must not silently mute a new viewer.
 */
export function parseSavedVolume(raw: string | null): number | null {
  const n = parseFloat(raw ?? "");
  if (!Number.isFinite(n) || n < 0 || n > 1) return null;
  return n;
}

/** Is the viewer hearing nothing? Either source of silence counts. */
export function isSilent(muted: boolean, volume: number): boolean {
  return muted || volume === 0;
}

/** What the slider renders — 0 whenever silent, so it never contradicts the audio. */
export function sliderPercent(muted: boolean, volume: number): number {
  return isSilent(muted, volume) ? 0 : Math.round(volume * 100);
}

/**
 * The level to restore when unmuting. Falls back to the last audible level, then
 * to full — never to 0, which would make the unmute button a no-op.
 */
export function unmuteVolume(volume: number, lastAudible: number): number {
  if (volume > 0) return volume;
  return clampVolume(lastAudible) || 1;
}

/** A saved level worth restoring, or null (absent, corrupt, or below the floor). */
export function restorableVolume(raw: string | null): number | null {
  const v = parseSavedVolume(raw);
  return v !== null && v >= MIN_RESTORE_VOLUME ? v : null;
}

/**
 * Should an adapter persist what its iframe reports? Only a level the viewer evidently set: read
 * after `ready`, unmuted, at or above the floor, and more than 0.01 away from the level applied
 * (or found) at `ready`. A phone embed has no slider, so it never qualifies — which is the point.
 */
export function shouldPersistAdapterRead(
  read: { volume: number; muted: boolean } | null,
  appliedAtReady: number | null,
): boolean {
  if (!read || read.muted || appliedAtReady === null) return false;
  if (!Number.isFinite(read.volume) || read.volume < MIN_RESTORE_VOLUME || read.volume > 1) return false;
  return Math.abs(read.volume - appliedAtReady) > 0.01;
}

/**
 * One-time move to the one level, run on every player mount (idempotent). The level last set on
 * the IN-HOUSE player becomes the one level, only if there is none yet: that key was only ever
 * written by a hand on our own slider. An embed's own key, and the single key before them, are
 * dropped, never carried — either may hold exactly the poison. Every retired key is removed, so a
 * tab still open from before the change that writes one again is simply migrated next mount.
 */
export function migrateVolume(
  get: (k: string) => string | null,
  set: (k: string, v: string) => void,
  remove: (k: string) => void,
): void {
  const native = restorableVolume(get(RETIRED_VOLUME_KEYS[0]));
  if (native !== null && get(VOLUME_KEY) === null) set(VOLUME_KEY, String(native));
  for (const k of RETIRED_VOLUME_KEYS) if (get(k) !== null) remove(k);
}
