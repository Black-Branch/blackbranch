// Settings that stay across presets, and settings with their own phone value (#245, ROADMAP 36).
//
// The model runs for real here (lookSides.ts over the real registry); the menu wiring, the routes
// and the name-colour pull are pinned by source where node cannot load them.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/lookSides.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { stripComments } from "./testSource.ts";
import { prepaintScript } from "./testPrepaint.ts";

const { ENTRIES, DEFAULTS, LOOK_KEYS, SETTING_KEYS, readValues, settingSet } = await import("./settingsRegistry.ts");
const { lookOnly, lookToSave, lookFor, lookSides, applyLook, resetLook } = await import("./lookSides.ts");
const { sanitizeLookBlob, sanitizeSettingsBlob } = await import("./settingsKeys.ts");
const { CURRENT_SETTINGS_VERSION } = await import("./settingsMigrate.ts");

const ls = (k: keyof typeof ENTRIES) => ENTRIES[k].ls;
const W = ls("frameWidth"), GAP = ls("panelGap"), SIZE = ls("sliderVal"), SHADOW = ls("shadowOn");
const BG = ls("bgStart"), FONT = ls("fontFamily"), LP = ls("lowPower"), LPP = ls("lowPowerPrev");
const E2E = ls("phoneEdgeToEdge"), MXT = ls("communityPhoneText"), SOUND = ls("mentionSound");
const defaults = <K extends keyof typeof DEFAULTS>(k: K) => DEFAULTS[k];
const src = (...p: string[]) => stripComments(readFileSync(join(process.cwd(), ...p), "utf8"));

test.beforeEach(() => resetStorage());

// ── the registry decides, one entry at a time ─────────────────────────────────
test("the phone-value settings are the sizes, the border, the gap, Shadow and Glass blur — and only those", () => {
  const marked = SETTING_KEYS.filter((k) => ENTRIES[k].phoneValue).sort();
  // Task 86: a window's border thickness, corners and a sliding window's padding are sizes too.
  assert.deepEqual(marked, ["frameWidth", "glassOn", "pageSize", "panelGap", "shadowOn", "sliderVal",
    "tabSize", "titleSize", "windowSize", "wordmarkSize", "winBorderWidth", "winRadius", "winSlidePad"].sort());
  for (const k of marked) assert.ok(LOOK_KEYS.includes(k), `${k} is still part of a look`);
});

test("a device's own choices are Low power (and its memory) and the two On a phone switches", () => {
  const marked = SETTING_KEYS.filter((k) => ENTRIES[k].deviceChoice).sort();
  assert.deepEqual(marked, ["communityPhoneText", "lowPower", "lowPowerPrev", "phoneEdgeToEdge"]);
  for (const k of marked) assert.ok(!LOOK_KEYS.includes(k), `${k} is still carried by a look`);
  // Never-synced device settings are not part of a look either (Reset used to switch Mute on load off).
  for (const k of SETTING_KEYS.filter((x) => ENTRIES[x].deviceLocal)) assert.ok(!LOOK_KEYS.includes(k), k);
  for (const k of SETTING_KEYS.filter((x) => ENTRIES[x].behavior)) assert.ok(!LOOK_KEYS.includes(k), k);
  assert.ok(LOOK_KEYS.length > 60, `parsed ${LOOK_KEYS.length} look keys`);
});

// ── the defect ────────────────────────────────────────────────────────────────
test("the defect: a look made on a computer, applied on a phone, keeps the phone's borders, gap, sizes and shadow", () => {
  // Saved on a computer: thick border, wide gap, big text, shadow on, a blue background.
  const computer = { [W]: "4", [GAP]: "16", [SIZE]: "1.501rem", [SHADOW]: "1", [BG]: "#112244", [FONT]: "x-font" };
  const look = lookToSave(computer, "desktop", null);
  // The phone had its own: no border, no gap, its text size, shadow off.
  const phone = { ...DEFAULTS, frameWidth: 0, panelGap: 0, sliderVal: 40, shadowOn: false };
  const { next } = applyLook(phone, look, "mobile");
  assert.equal(next.frameWidth, 0, "the computer's border landed on the phone");
  assert.equal(next.panelGap, 0, "the computer's gap landed on the phone");
  assert.equal(next.sliderVal, 40, "the computer's text size landed on the phone");
  assert.equal(next.shadowOn, false, "the computer's shadow switched the phone's on");
  assert.equal(next.bgStart, "#112244", "the look's colours still apply on the phone");
  assert.equal(next.fontFamily, "x-font", "the look's font still applies on the phone");
  // …and on a computer the same look sets all of it.
  const back = applyLook({ ...DEFAULTS }, look, "desktop").next;
  assert.equal(back.frameWidth, 4);
  assert.equal(back.panelGap, 16);
  assert.equal(back.shadowOn, true);
});

// ── class resolution ──────────────────────────────────────────────────────────
test("saving on each device fills that device's side and keeps the other's", () => {
  const desk = lookToSave({ [W]: "4", [BG]: "#111111" }, "desktop", null);
  assert.deepEqual(desk, { [`desktop:${W}`]: "4", [BG]: "#111111" });
  // The same slot saved again on the phone: the phone's side added, the computer's kept,
  // the shared colour is the phone's current one.
  const both = lookToSave({ [W]: "0", [BG]: "#222222" }, "mobile", desk);
  assert.deepEqual(both, { [`mobile:${W}`]: "0", [`desktop:${W}`]: "4", [BG]: "#222222" });
  assert.deepEqual(lookSides(both), ["desktop", "mobile"]);
  assert.equal(lookFor(both, "mobile")[W], "0");
  assert.equal(lookFor(both, "desktop")[W], "4");
  // Saving on the computer again replaces only the computer's side.
  const again = lookToSave({ [W]: "2", [BG]: "#333333" }, "desktop", both);
  assert.equal(again[`desktop:${W}`], "2");
  assert.equal(again[`mobile:${W}`], "0");
  assert.equal(again[W], undefined, "a plain size key is left behind");
});

test("a look with no phone side leaves a setting the phone never set at the phone's own default", () => {
  const look = lookToSave({ [SHADOW]: "1" }, "desktop", null);
  const { next, writes } = applyLook({ ...DEFAULTS, shadowOn: false }, look, "mobile");
  assert.equal(next.shadowOn, false);
  assert.ok(!writes.some(([k]) => k === SHADOW), "a value was written for the phone anyway");
});

test("a house look that has a phone side gives every phone those sizes (an admin's phone defaults)", () => {
  const house = sanitizeLookBlob({ [`desktop:${W}`]: "3", [`mobile:${W}`]: "0", [`mobile:${GAP}`]: "2", [BG]: "#101010" });
  assert.equal(applyLook({ ...DEFAULTS }, house, "mobile").next.frameWidth, 0);
  assert.equal(applyLook({ ...DEFAULTS }, house, "mobile").next.panelGap, 2);
  assert.equal(applyLook({ ...DEFAULTS }, house, "desktop").next.frameWidth, 3);
});

// ── looks saved before this change (the amnesty) ──────────────────────────────
test("a look saved before this change: its plain sizes are the computer's, and its person/device keys are read past", () => {
  const old = {
    [W]: "4", [GAP]: "12", [SIZE]: "1.501rem", [BG]: "#445566",
    chatUsernameColor: "#ff0000", [E2E]: "1", [MXT]: "chat", [SOUND]: "ping",
    settingsVersion: "2",
  };
  const phone = { ...DEFAULTS, frameWidth: 0, phoneEdgeToEdge: false, communityPhoneText: "16" as const, mentionSound: "off" as const };
  const { next, writes } = applyLook(phone, old, "mobile");
  assert.equal(next.frameWidth, 0, "an old look put its border on the phone");
  assert.equal(next.phoneEdgeToEdge, false, "an old look switched the phone's edge to edge");
  assert.equal(next.communityPhoneText, "16", "an old look changed the phone's Community text");
  assert.equal(next.mentionSound, "off", "an old look changed a Behavior setting");
  assert.equal(next.bgStart, "#445566");
  assert.ok(!writes.some(([k]) => k === "chatUsernameColor"), "an old look rewrote your name colour");
  assert.equal(applyLook({ ...DEFAULTS }, old, "desktop").next.frameWidth, 4, "on a computer the old look applies as before");
  // Saving that slot on the phone turns its plain sizes into the computer's side.
  const resaved = lookToSave({ [W]: "0", [BG]: "#445566" }, "mobile", old);
  assert.equal(resaved[`desktop:${W}`], "4");
  assert.equal(resaved[`mobile:${W}`], "0");
  assert.equal(resaved[W], undefined);
});

test("a look saved before this change under Low power: the effects come back, Low power stays the device's", () => {
  const old = { [LP]: "1", [LPP]: "glassOn,shadowOn", [ls("glassOn")]: "0", [SHADOW]: "0", [ls("seamOn")]: "0", [FONT]: "x" };
  // lookOnly: the look Low power remembered, without Low power.
  assert.deepEqual(lookOnly(old), { [ls("glassOn")]: "1", [SHADOW]: "1", [ls("seamOn")]: "0", [FONT]: "x" });
  // Applied on a computer whose Low power is OFF: the look's effects arrive, Low power stays off.
  const off = applyLook({ ...DEFAULTS, lowPower: false }, old, "desktop").next;
  assert.equal(off.lowPower, false, "an old look switched Low power on");
  assert.equal(off.glassOn, true);
  assert.equal(off.shadowOn, true);
  // Applied while Low power is ON: the effects stay off and go into its memory.
  const on = applyLook({ ...DEFAULTS, lowPower: true, lowPowerPrev: "" }, { [SHADOW]: "1", [ls("glassOn")]: "1" }, "desktop").next;
  assert.equal(on.lowPower, true);
  assert.equal(on.shadowOn, false);
  assert.match(on.lowPowerPrev, /shadowOn/);
  assert.match(on.lowPowerPrev, /glassOn/);
  assert.equal(lookOnly(old)[LP], undefined);
});

test("lookOnly does not change what it is given", () => {
  const blob = { chatUsernameColor: "#fff", [LP]: "1", [LPP]: "shadowOn", [SHADOW]: "0" };
  lookOnly(blob);
  assert.equal(blob.chatUsernameColor, "#fff");
  assert.equal(blob[SHADOW], "0");
});

// ── a value written by an older client ────────────────────────────────────────
test("an older tab saving a look: the server keeps its plain sizes (the computer's) and drops what is not a look", () => {
  const sent = { [W]: "4", [BG]: "#123456", chatUsernameColor: "#00ff00", [LP]: "0", [LPP]: "", [SOUND]: "ping", [E2E]: "1", junk: "x" };
  const stored = sanitizeLookBlob(sent);
  assert.deepEqual(stored, { [W]: "4", [BG]: "#123456", settingsVersion: CURRENT_SETTINGS_VERSION });
  // A side key for a setting that has no phone value, or a made-up side, is junk.
  assert.deepEqual(sanitizeLookBlob({ [`mobile:${BG}`]: "#000000", [`tablet:${W}`]: "1", [`mobile:${W}`]: "1" }),
    { [`mobile:${W}`]: "1", settingsVersion: CURRENT_SETTINGS_VERSION });
  // An over-long value is not stored.
  assert.equal(sanitizeLookBlob({ [FONT]: "x".repeat(300) })[FONT], undefined);
});

test("an older tab reading a new look ignores the side keys (its look loop walks plain names only)", () => {
  const look = lookToSave({ [W]: "4", [BG]: "#111111" }, "desktop", null);
  const plainNames = new Set(LOOK_KEYS.map((k) => ENTRIES[k].ls));
  const seen = Object.keys(look).filter((k) => plainNames.has(k));
  assert.deepEqual(seen, [BG], "an older tab would apply a side as if it were the plain value");
});

test("an older tab syncing its settings: its copy of your name colour is dropped", () => {
  const clean = sanitizeSettingsBlob({ chatUsernameColor: "#ff0000", [W]: "2" });
  assert.equal(clean.chatUsernameColor, undefined);
  assert.equal(clean[W], "2");
});

// ── Reset ────────────────────────────────────────────────────────────────────
test("Reset puts the look back to this device's defaults and leaves Behavior and the device's own choices", () => {
  const cur = { ...DEFAULTS, frameWidth: 5, mentionSound: "ping" as const, phoneEdgeToEdge: true, communityPhoneText: "chat" as const, streamAutoMute: true };
  const { next, writes } = resetLook(cur, defaults);
  assert.equal(next.frameWidth, DEFAULTS.frameWidth);
  assert.equal(next.mentionSound, "ping");
  assert.equal(next.phoneEdgeToEdge, true);
  assert.equal(next.communityPhoneText, "chat");
  assert.equal(next.streamAutoMute, true, "Reset switched Mute on load off");
  assert.ok(!writes.some(([k]) => k === E2E || k === SOUND || k === LP));
  // Under Low power the defaults' effects go into its memory instead of switching on.
  const lp = resetLook({ ...DEFAULTS, lowPower: true, lowPowerPrev: "", shadowOn: false }, defaults).next;
  assert.equal(lp.lowPower, true);
  assert.equal(lp.shadowOn, false);
  assert.match(lp.lowPowerPrev, /shadowOn/);
});

// ── restart and retry ─────────────────────────────────────────────────────────
const script = prepaintScript();
function prepaint(stored: Record<string, string>): HTMLElement {
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(script);
  return w.document.documentElement as unknown as HTMLElement;
}

test("restart: a look applied on a phone, then a reload, paints the phone's border and gap first", () => {
  // The phone had its own border and gap stored; a computer's look lands on it.
  settingSet(W, "0");
  settingSet(GAP, "0");
  const look = lookToSave({ [W]: "4", [GAP]: "16", [BG]: "#224466" }, "desktop", null);
  const { writes } = applyLook(readValues(), look, "mobile");
  for (const [k, v] of writes) settingSet(k, v);
  // What a reload paints, from this device's storage, before any script of ours runs.
  const stored: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; stored[k] = localStorage.getItem(k)!; }
  const el = prepaint(stored);
  assert.equal(el.style.getPropertyValue("--frame-width"), "0px");
  assert.equal(el.style.getPropertyValue("--panel-gap"), "0px");
  // …and the hydrator reads the same values back after the reload.
  const v = readValues();
  assert.equal(v.frameWidth, 0);
  assert.equal(v.panelGap, 0);
  assert.equal(v.bgStart, "#224466");
  // Vacuity: the script ran to its end (the emote button, on by default, marks itself on).
  assert.equal(el.classList.contains("chat-emote-btn-on"), true);
});

test("RESTART: a look survives the trip to the account and back (JSON, the server's whitelist, a new page)", () => {
  const saved = lookToSave({ [W]: "1", [SIZE]: "1.379rem", [BG]: "#0a0a0a" }, "mobile", { [W]: "3" });
  const stored = JSON.parse(JSON.stringify(sanitizeLookBlob(saved))) as Record<string, string>;
  assert.equal(lookFor(stored, "mobile")[W], "1");
  assert.equal(lookFor(stored, "desktop")[W], "3");
  assert.equal(lookFor(stored, "mobile")[SIZE], "1.379rem");
  assert.equal(lookFor(stored, "desktop")[SIZE], undefined, "the phone's size became the computer's");
});

test("retry: saving the same slot twice on a phone, and applying it twice, changes nothing more", () => {
  const cur = { [W]: "1", [BG]: "#0a0a0a" };
  const once = lookToSave(cur, "mobile", { [W]: "3" });
  const twice = lookToSave(cur, "mobile", once);
  assert.deepEqual(twice, once);
  const a = applyLook({ ...DEFAULTS }, once, "mobile");
  const b = applyLook(a.next, once, "mobile");
  assert.deepEqual(b.next, a.next);
  assert.deepEqual(b.writes, a.writes);
});

// ── the wiring (source) ───────────────────────────────────────────────────────
test("the menu applies and resets through the model; the buttons save through it", () => {
  const cs = src("app", "components", "ChatSettings.tsx");
  const apply = cs.slice(cs.indexOf("const applyBlob = useCallback"), cs.indexOf("function resetToDefaults"));
  assert.match(apply, /applyLook\(valuesRef\.current, migrateSettingsBlob\(savedBlob\), deviceClass\(\)\)/);
  assert.doesNotMatch(apply, /chatUsernameColor/, "applying a look writes your name colour again");
  const reset = cs.slice(cs.indexOf("function resetToDefaults"), cs.indexOf("function renderControl"));
  assert.match(reset, /resetLook\(valuesRef\.current, defaultFor\)/);
  const slots = src("app", "components", "PresetSlots.tsx");
  assert.match(slots, /savePreset\(store\(\), n, lookToSave\(collectLookSettings\(\), deviceClass\(\), presetFor\(n\)\?\.settings\)\)/);
  // Re-pinned by task 101: which device the menu changes is a mark beside Presets, not a paragraph.
  assert.doesNotMatch(slots, /You are changing this|It leaves Behavior/);
  assert.match(slots, /data-device-mark=\{onPhone \? "phone" : "computer"\}/);
  assert.match(src("app", "lib", "settingsKeys.ts"), /return lookOnly\(collectLocalSettings\(\)\);/);
});

test("the presets and house-looks routes store a look, never the active-settings whitelist", () => {
  const presets = src("app", "api", "me", "presets", "route.ts");
  assert.match(presets, /const clean = sanitizeLookBlob\(incoming as Record<string, unknown>\);/);
  assert.doesNotMatch(presets, /sanitizeSettingsBlob/);
  const house = src("app", "api", "house-looks", "route.ts");
  assert.match(house, /settings: lookOnly\(migrateSettingsBlob\(r\.settings \?\? \{\}\)\)/);
  assert.match(house, /const clean = sanitizeLookBlob\(incoming as Record<string, unknown>\);/);
});

test("your name colour comes from the account on every pull, never from a device's blob", () => {
  const route = src("app", "api", "me", "settings", "route.ts");
  assert.match(route, /SELECT s\.settings, u\.username_color/);
  assert.match(route, /color: row\.username_color \?\? null/);
  const pull = src("app", "lib", "accountSettings.ts");
  assert.doesNotMatch(pull, /blob\.chatUsernameColor/, "the pull writes a blob's copy again");
  assert.match(pull, /if \(authed && color !== undefined\) syncOwnColor\(color\);/);
  assert.match(pull, /if \(ownColorSaving\(\)\) return;/, "a pull could undo a colour you just picked");
  const keys = src("app", "lib", "settingsKeys.ts");
  assert.doesNotMatch(keys, /"chatUsernameColor"/, "the settings sync carries a name colour again");
  // Vacuity anchor: the END of the pull was read.
  assert.match(pull.slice(-300), /window\.dispatchEvent\(new window\.Event\("storage"\)\);\s*\}\s*$/);
});
