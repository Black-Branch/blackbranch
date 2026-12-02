// The persisted chat/appearance settings keys — the single list used to export
// localStorage → DB and hydrate DB → localStorage (see /api/me/settings and the
// ChatSettings hydrate). Derived from the settings registry so it can never drift
// from the actual controls.
//
// Scope: durable look-and-feel ("my config"). Device/session-local UI state
// (chatWidth, panelMode, dismissedPinId, recentEmotes, welcomeSeen) is
// deliberately excluded — it shouldn't follow you across devices.
//
// Your name colour (`chatUsernameColor`) is NOT here (#245): it is the account's
// (site.users.username_color, /api/me/color), and a copy in each device class's blob went stale —
// on 2026-11-11 34 synced copies differed from the account's. /api/me/settings GET hands back the
// account's colour and accountSettings.ts writes it locally; a PUT drops a copy an older tab sends.
//
// All values are stored as strings (their localStorage form) inside the JSONB blob.
import { ENTRIES, SETTING_KEYS, settingGet } from "./settingsRegistry";
import { migrateSettingsBlob, SETTINGS_VERSION_KEY } from "./settingsMigrate";
import { lookOnly } from "./lookSides";

const SETTINGS_KEYS: string[] = [
  // Registry entries flagged `deviceLocal` are excluded — they shouldn't follow
  // the account across devices (e.g. auto-suggest emotes: off desktop, on mobile).
  ...SETTING_KEYS.filter((k) => !ENTRIES[k].deviceLocal).map((k) => ENTRIES[k].ls),
  // The layout stamp (settingsMigrate.ts) rides with the blob so a converted
  // account is never converted twice.
  SETTINGS_VERSION_KEY,
];

const SETTINGS_KEY_SET = new Set(SETTINGS_KEYS);

// Whitelist an incoming settings blob to known keys and coerce values to
// strings — never persist arbitrary client-supplied JSON. Values are length-
// capped defensively. Shared by the /api/me/settings and /api/me/presets PUT
// routes so the two can't drift.
export function sanitizeSettingsBlob(incoming: Record<string, unknown>): Record<string, string> {
  // Convert BEFORE whitelisting: a tab still running pre-deploy code sends v1
  // keys, and the v2 whitelist would drop them — silently resetting that
  // viewer's panel colours.
  const migrated = migrateSettingsBlob(incoming);
  const clean: Record<string, string> = {};
  for (const [k, s] of Object.entries(migrated)) {
    if (!SETTINGS_KEY_SET.has(k)) continue;
    if (s.length > 256) continue;
    clean[k] = s;
  }
  return clean;
}

/** What a preset slot saves from this device: the look only (lookSides.ts lookOnly). */
export function collectLookSettings(): Record<string, string> {
  return lookOnly(collectLocalSettings());
}

/**
 * A look sent to /api/me/presets or /api/house-looks → what may be stored: converted, the look's
 * keys only (both sides of a phone-value setting kept), each value capped. A look sent by a tab
 * still running older code loses its name colour, Low power and Behavior here.
 */
export function sanitizeLookBlob(incoming: Record<string, unknown>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, s] of Object.entries(lookOnly(migrateSettingsBlob(incoming)))) {
    if (s.length <= 256) clean[k] = s;
  }
  return clean;
}

// Read the persisted settings out of localStorage into a plain object.
export function collectLocalSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof window === "undefined") return out;
  // Scope-aware: on the "ov:" pages (/chat, /overlay/chat) this reads the isolated keyspace, so
  // preset snapshots taken there capture the overlay's look (not the site's).
  for (const k of SETTINGS_KEYS) {
    const v = settingGet(k);
    if (v != null) out[k] = v;
  }
  return out;
}
