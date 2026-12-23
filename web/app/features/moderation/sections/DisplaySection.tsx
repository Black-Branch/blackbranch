"use client";

// The Display section of the mod panel, extracted from ModPanel.tsx.
// Internal to the `moderation` feature — nothing outside can import it.

import { Card } from "@/app/components/chrome";
import { Toggle } from "@/app/components/SettingsControls";
import { SettingRow } from "@/app/components/SettingRows";
import { useLocalStorageString } from "@/app/lib/useClientState";
import { MOD_SHOW_DELETED_LS_KEY } from "@/app/lib/useChatMessages";

// ─── Display prefs ─────────────────────────────────────────────────────────────

// Per-viewer, not a site setting — a mod who's just clearing spam doesn't want
// to keep seeing what they removed, but a mod reviewing moderation for
// transparency wants the struck-out copies. Off by default (see useChatMessages.ts).
export default function DisplaySection() {
  const [showDeleted, setShowDeleted] = useLocalStorageString(MOD_SHOW_DELETED_LS_KEY);
  const on = showDeleted === "1";
  return (
    <Card title="Display">
      <SettingRow layout="line" name="Show deleted messages" control={
        <Toggle on={on} onToggle={() => setShowDeleted(on ? "0" : "1")} label="Show deleted messages" />
      } />
    </Card>
  );
}
