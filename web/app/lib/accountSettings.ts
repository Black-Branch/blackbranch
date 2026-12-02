// The ONE place a page pulls the account's saved settings into localStorage
// (SettingsHydrator and ChatSettings both call it). Converts every blob
// to the current layout on the way (settingsMigrate.ts).
import { SETTING_KEYS, ENTRIES, isOverlayScope } from "./settingsRegistry";
import { lsGet, lsRemove, lsSet } from "./safeLocalStorage";
import { getJson } from "./http";
import { deviceClass } from "./deviceClass";
import { ownColorSaving } from "./ownColor";
import { migrateSettingsBlob, migrateStore, migrateHistLength, SETTINGS_VERSION_KEY } from "./settingsMigrate";

export async function pullAccountSettings(): Promise<{ authed: boolean }> {
  // Both local keyspaces, SITE FIRST: the ov: keyspace lazily seeds from the
  // site one on read, so converting the site first means a seed can only ever
  // copy a v2 key.
  try {
    migrateStore(window.localStorage, "");
    migrateStore(window.localStorage, "ov:");
    migrateHistLength(window.localStorage);
  } catch { /* storage blocked — nothing local to convert */ }

  // The ov: scope is device-local by design: never pull the account blob there.
  if (isOverlayScope()) return { authed: false };
  try {
    const { settings, authed, color } = await getJson<{ settings?: Record<string, unknown>; authed?: boolean; color?: string | null }>(
      `/api/me/settings?device_class=${deviceClass()}`,
    );
    if (settings && typeof settings === "object") {
      const blob = migrateSettingsBlob(settings);
      for (const key of SETTING_KEYS) {
        const v = blob[ENTRIES[key].ls];
        if (v != null) lsSet(ENTRIES[key].ls, v);
      }
      lsSet(SETTINGS_VERSION_KEY, blob[SETTINGS_VERSION_KEY]!);
    }
    // Your name colour is the account's: a stale copy in an old blob is never written back here.
    if (authed && color !== undefined) syncOwnColor(color);
    return { authed: !!authed };
  } catch {
    return { authed: false }; // offline / signed-out — local settings stand
  }
}

/** This page's copy of your name colour → the account's. The readers re-read on "storage". */
function syncOwnColor(color: string | null): void {
  if (ownColorSaving()) return; // your newer pick is on its way to the account
  const hex = typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color : null;
  if (lsGet("chatUsernameColor") === hex) return;
  if (hex) lsSet("chatUsernameColor", hex); else lsRemove("chatUsernameColor");
  window.dispatchEvent(new window.Event("storage"));
}
