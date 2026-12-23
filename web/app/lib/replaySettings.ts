"use client";
// The person's two replay choices (settingsRegistry replayBand, replaySource): the band under the
// bar unfolded or not, and the platform Watch on plays from. Synced with their account.
import { useCallback } from "react";
import { useSetting } from "./useSetting";
import { settingSet } from "./settingsRegistry";
import { scheduleSettingsSave } from "./settingsSave";
import type { RecordingPlatform } from "./replayClock";

const BAND_KEY = "chatStyle_replayBand";
const SOURCE_KEY = "chatStyle_replaySource";

function write(key: string, value: string): void {
  settingSet(key, value);
  window.dispatchEvent(new CustomEvent("bb:setting", { detail: key }));
  scheduleSettingsSave();
}

/** The band unfolded (default folded), and its toggle. */
export function useReplayBand(): [boolean, () => void] {
  const open = useSetting(BAND_KEY) === "1";
  const toggle = useCallback(() => write(BAND_KEY, open ? "0" : "1"), [open]);
  return [open, toggle];
}

/** The platform chosen in Watch on (null = none chosen: the timeline plays the platform that holds
 *  the most of the stream, pastStreamTimeline.ts), and its writer. */
export function useReplaySource(): [RecordingPlatform | null, (p: RecordingPlatform) => void] {
  const raw = useSetting(SOURCE_KEY);
  const source: RecordingPlatform | null = raw === "peertube" || raw === "youtube" || raw === "twitch" ? raw : null;
  const set = useCallback((p: RecordingPlatform) => write(SOURCE_KEY, p), []);
  return [source, set];
}
