// What a saved look carries, and its two sides (#245). One copy, shared by the preset buttons
// (save), the settings menu (apply), and the presets / house-looks routes (what may be stored).
//
// A look is a blob of storage names → values. It carries LOOK_KEYS only (settingsRegistry.ts):
// never Behavior, a device's own choices (Low power, the "On a phone" switches) or your name
// colour, which is your account's (/api/me/color), not a look's.
//
// A `phoneValue` setting (text and bar sizes, border thickness, panel gap, Shadow, Glass blur) is
// stored once per device class: `desktop:<name>` and `mobile:<name>`. Saving on a phone writes the
// phone's side and keeps the computer's from the slot's last save (and the reverse), so one slot
// ends up with both. Applying sets THIS device's side, and leaves the device's own value when the
// look has none — a look made on a computer no longer puts a computer's borders on a phone.
//
// Looks saved before this change hold those settings plainly (`theme_frameWidth`). Measured on
// prod 2026-11-11: of the saved looks whose text size matches only one of their account's two devices, 13
// match the computer and 3 the phone — so a plain value is read as the COMPUTER's side.
// On a phone such a look leaves the phone's sizes alone until it is saved there.
import { ENTRIES, LOOK_KEYS, setValue, serializeValue, type SettingKey, type Values } from "./settingsRegistry";
import { SETTINGS_VERSION_KEY } from "./settingsMigrate";
import { lowPowerOn, LOW_POWER_KEYS } from "./lowPower";

export type DeviceClass = "desktop" | "mobile";
const CLASSES: readonly DeviceClass[] = ["desktop", "mobile"];

const LOOK_LS = new Set(LOOK_KEYS.map((k) => ENTRIES[k].ls));
const PHONE_VALUE_LS = new Set(LOOK_KEYS.filter((k) => ENTRIES[k].phoneValue).map((k) => ENTRIES[k].ls));

const sideKey = (cls: DeviceClass, ls: string) => `${cls}:${ls}`;
/** "desktop:theme_frameWidth" → ["desktop", "theme_frameWidth"]; null when it is not a side key. */
function splitSide(key: string): [DeviceClass, string] | null {
  const i = key.indexOf(":");
  if (i < 0) return null;
  const cls = key.slice(0, i) as DeviceClass;
  const ls = key.slice(i + 1);
  return CLASSES.includes(cls) && PHONE_VALUE_LS.has(ls) ? [cls, ls] : null;
}

/** A key a stored look may hold: a look setting, one side of a phone-value one, or the layout stamp. */
function isLookStorageKey(key: string): boolean {
  return key === SETTINGS_VERSION_KEY || LOOK_LS.has(key) || splitSide(key) !== null;
}

/**
 * Any blob → a look: only the keys a look may hold. A blob saved while Low power was on has its
 * effects OFF and the real look in Low power's memory; those effects are put back first (what
 * turning Low power off does), or the look would carry them switched off.
 */
export function lookOnly(blob: Readonly<Record<string, string>>): Record<string, string> {
  const src: Record<string, string> = { ...blob };
  if (src[ENTRIES.lowPower.ls] === "1") {
    for (const k of (src[ENTRIES.lowPowerPrev.ls] ?? "").split(",")) {
      if ((LOW_POWER_KEYS as readonly string[]).includes(k)) src[ENTRIES[k as SettingKey].ls] = "1";
    }
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (isLookStorageKey(k)) out[k] = v;
  return out;
}

/**
 * The look to store when `current` (this device's settings, plain names) is saved on `cls`. The
 * other device's side of each phone-value setting is kept from `previous` (the slot's own last
 * look, if any); a plain value there is the computer's.
 */
export function lookToSave(
  current: Readonly<Record<string, string>>, cls: DeviceClass, previous?: Readonly<Record<string, string>> | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(lookOnly(current))) {
    if (splitSide(k)) continue; // a device's own settings never hold side keys
    out[PHONE_VALUE_LS.has(k) ? sideKey(cls, k) : k] = v;
  }
  if (previous) {
    const other: DeviceClass = cls === "desktop" ? "mobile" : "desktop";
    const prev = lookOnly(previous);
    for (const ls of PHONE_VALUE_LS) {
      const v = prev[sideKey(other, ls)] ?? (other === "desktop" ? prev[ls] : undefined);
      if (v != null) out[sideKey(other, ls)] = v;
    }
  }
  return out;
}

/** The plain storage names → values a look sets on `cls`.
 *  @test-only exported so lookSides.test.ts can read one side of a stored look on its own; applyLook below is its production caller. */
export function lookFor(blob: Readonly<Record<string, string>>, cls: DeviceClass): Record<string, string> {
  const look = lookOnly(blob);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(look)) {
    if (splitSide(k)) continue;
    // A plain phone-value setting is an old look's computer side.
    if (PHONE_VALUE_LS.has(k) && cls !== "desktop") continue;
    out[k] = v;
  }
  for (const [k, v] of Object.entries(look)) {
    const side = splitSide(k);
    if (side && side[0] === cls) out[side[1]] = v;
  }
  return out;
}

/** Which devices a look has its own sizes for — the slot's tooltip says so. */
export function lookSides(blob: Readonly<Record<string, string>>): DeviceClass[] {
  const look = lookOnly(blob);
  const keys = Object.keys(look);
  return CLASSES.filter((cls) =>
    keys.some((k) => splitSide(k)?.[0] === cls) || (cls === "desktop" && keys.some((k) => PHONE_VALUE_LS.has(k))));
}

/**
 * The settings after Low power is held over `next`: Low power is the device's, so a look or a
 * Reset landing while it is on files the look's effects in its memory instead of switching them on.
 */
function holdLowPower(next: Values): SettingKey[] {
  if (!next.lowPower) return [];
  const lp = lowPowerOn(next as unknown as Record<string, unknown>);
  const keys = Object.keys(lp) as SettingKey[];
  for (const k of keys) (next as unknown as Record<string, unknown>)[k] = lp[k];
  return keys;
}

/**
 * Apply a look on `cls` over `current`: the new values, and each storage write (name, value) to
 * make. Keys the look does not hold keep their value (a look saved before a setting existed).
 */
export function applyLook(
  current: Readonly<Values>, blob: Readonly<Record<string, string>>, cls: DeviceClass,
): { next: Values; writes: [string, string][] } {
  const look = lookFor(blob, cls);
  const next = { ...current } as Values;
  const writes: [string, string][] = [];
  for (const key of LOOK_KEYS) {
    const raw = look[ENTRIES[key].ls];
    if (raw == null) continue;
    setValue(next, key, raw);
    writes.push([ENTRIES[key].ls, raw]);
  }
  for (const k of holdLowPower(next)) writes.push([ENTRIES[k].ls, serializeValue(k, next[k])]);
  return { next, writes };
}

/** Reset on this device: every look setting to `defaultOf`, Behavior and the device's own choices kept. */
export function resetLook(
  current: Readonly<Values>, defaultOf: <K extends SettingKey>(k: K) => Values[K],
): { next: Values; writes: [string, string][] } {
  const next = { ...current } as Values;
  for (const k of LOOK_KEYS) (next as unknown as Record<string, unknown>)[k] = defaultOf(k);
  const touched = new Set<SettingKey>([...LOOK_KEYS, ...holdLowPower(next)]);
  return { next, writes: [...touched].map((k) => [ENTRIES[k].ls, serializeValue(k, next[k])]) };
}
