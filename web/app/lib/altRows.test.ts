// Alternating rows has a strength: one slider (0 = off) in place of the old switch. An old ON
// starts at today's stripe (3 % white), an old OFF at zero, so nobody's chat changes by itself.
// The converter, the registry effect and the REAL pre-paint script run here.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=3G node --test app/lib/altRows.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { dom, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { prepaintScript } from "./testPrepaint.ts";
import { migrateSettingsBlob, migrateStore, SETTINGS_VERSION_KEY, CURRENT_SETTINGS_VERSION, type KeyStore } from "./settingsMigrate.ts";

const { ENTRIES, DEFAULTS, applyEffect, readValues } = await import("./settingsRegistry.ts");
const { sanitizeSettingsBlob } = await import("./settingsKeys.ts");

const NEW = ENTRIES.altRows.ls;
const OLD = "chatStyle_altRows";
const html = () => dom.window.document.documentElement;
const ctx = { get: <K extends keyof typeof DEFAULTS>(k: K) => DEFAULTS[k] };

test.beforeEach(() => {
  resetStorage();
  html().removeAttribute("style");
  html().className = "";
});

function memStore(init: Record<string, string>): KeyStore & { data: Record<string, string> } {
  const data = { ...init };
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => { data[k] = v; },
    removeItem: (k) => { delete data[k]; },
  };
}

// ── the old switch becomes the slider's starting value ────────────────────────
test("an old ON starts the slider at today's strength, an old OFF at zero", () => {
  assert.equal(migrateSettingsBlob({ [OLD]: "1", [SETTINGS_VERSION_KEY]: "2" })[NEW], "3");
  assert.equal(migrateSettingsBlob({ [OLD]: "0", [SETTINGS_VERSION_KEY]: "2" })[NEW], "0");
  const on = migrateSettingsBlob({ [OLD]: "1" });
  assert.equal(on[OLD], undefined, "the old key is gone after the carry");
  assert.equal(on[SETTINGS_VERSION_KEY], CURRENT_SETTINGS_VERSION);
  // Absent stays absent: the default (0) stands.
  assert.equal(migrateSettingsBlob({ [SETTINGS_VERSION_KEY]: "2" })[NEW], undefined);
  // A strength already chosen is never overwritten by a leftover switch.
  assert.equal(migrateSettingsBlob({ [OLD]: "1", [NEW]: "9" })[NEW], "9");
});

test("this browser: an old ON reads as 3 in the menu after the store converts, once", () => {
  const s = memStore({ [OLD]: "1", [SETTINGS_VERSION_KEY]: "2", theme_panelTint: "#2a1d4a" });
  assert.equal(migrateStore(s), true);
  assert.deepEqual(s.data, { [NEW]: "3", [SETTINGS_VERSION_KEY]: CURRENT_SETTINGS_VERSION, theme_panelTint: "#2a1d4a" });
  assert.equal(migrateStore(s), false, "a second pass is a no-op");
  for (const [k, v] of Object.entries(s.data)) dom.window.localStorage.setItem(k, v);
  assert.equal(readValues().altRows, 3);
});

test("the /chat window's own OFF stays off, even when the site's was on", () => {
  const s = memStore({ [OLD]: "1", [`ov:${OLD}`]: "0", [SETTINGS_VERSION_KEY]: "2", [`ov:${SETTINGS_VERSION_KEY}`]: "2" });
  migrateStore(s, "");
  migrateStore(s, "ov:");
  assert.equal(s.data[NEW], "3");
  assert.equal(s.data[`ov:${NEW}`], "0", "an absent ov: key would lazily seed the site's 3");
});

test("an old tab saving the switch to the account keeps it (the server converts first)", () => {
  const clean = sanitizeSettingsBlob({ [OLD]: "1", [SETTINGS_VERSION_KEY]: "2" });
  assert.equal(clean[NEW], "3");
  assert.equal(clean[OLD], undefined);
});

// ── what the slider writes to the document ────────────────────────────────────
test("the slider: zero paints no stripe; a strength paints it at that strength", () => {
  assert.equal(DEFAULTS.altRows, 0, "off for everyone who never touched it");
  applyEffect("altRows", 0, ctx);
  assert.equal(html().classList.contains("alt-rows"), false);
  applyEffect("altRows", 3, ctx);
  assert.equal(html().classList.contains("alt-rows"), true);
  assert.equal(html().style.getPropertyValue("--chat-alt-rows"), "0.03");
  applyEffect("altRows", 12, ctx);
  assert.equal(html().style.getPropertyValue("--chat-alt-rows"), "0.12");
  applyEffect("altRows", 0, ctx);
  assert.equal(html().classList.contains("alt-rows"), false, "back to zero takes the stripe away");
});

test("the slider's positions: 0 to the top in steps of 3, today's 3 among them, read as percent", () => {
  const c = ENTRIES.altRows.control;
  assert.equal(c.kind, "slider");
  if (c.kind !== "slider") return;
  assert.equal(c.label, "Alternating rows");
  const step = c.step ?? 1;
  const positions: number[] = [];
  for (let n = c.min; n <= c.max; n += step) positions.push(n);
  assert.deepEqual(positions, [0, 3, 6, 9, 12]);
  assert.equal(c.display(3), "3%");
  // An out-of-range stored value reads as the default.
  dom.window.localStorage.setItem(NEW, "40");
  assert.equal(readValues().altRows, 0);
});

// ── the pre-paint restore (a hard reload) ─────────────────────────────────────
const script = prepaintScript();
function prepaint(stored: Record<string, string>): HTMLElement {
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(script);
  return w.document.documentElement as unknown as HTMLElement;
}

test("a reload paints the stripe as the slider left it, before the page loads", () => {
  for (const n of [0, 3, 12]) {
    const painted = prepaint({ [NEW]: String(n) });
    html().className = "";
    html().removeAttribute("style");
    applyEffect("altRows", n, ctx);
    assert.equal(painted.classList.contains("alt-rows"), html().classList.contains("alt-rows"), `strength ${n}: the stripe`);
    assert.equal(painted.style.getPropertyValue("--chat-alt-rows"), n > 0 ? html().style.getPropertyValue("--chat-alt-rows") : "", `strength ${n}: its strength`);
  }
  // Vacuity: the script ran to its end (the emote button, on by default, marks itself on).
  assert.equal(prepaint({}).classList.contains("chat-emote-btn-on"), true);
});

test("the first reload after the update: an old ON still paints today's stripe", () => {
  const old = prepaint({ [OLD]: "1" });
  assert.equal(old.classList.contains("alt-rows"), true);
  assert.equal(old.style.getPropertyValue("--chat-alt-rows"), "0.03");
  assert.equal(prepaint({ [OLD]: "0" }).classList.contains("alt-rows"), false);
  assert.equal(prepaint({ [OLD]: "1", [NEW]: "0" }).classList.contains("alt-rows"), false, "the slider wins");
});
