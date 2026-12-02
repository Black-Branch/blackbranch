// Task 86 item 3 — the owner: "the sliding windows (non-floating) should have a setting for padding
// and shadow (like the floating windows have) and windows (floating and non-floating) should have
// border settings (line color, thickness, rounded corners)."
// Answer by looking: no window had a padding, shadow or border SETTING — a floating window's look was
// `.glass rounded-xl` (a 1 px white-10 % border, a fixed shadow, 12 px corners) and a sliding one's was
// chrome.css's fixed 1 px border and --sheet-shadow, flush to its pane. Now: Colours › Windows carries
// border colour + opacity, thickness, corners (both kinds), each kind's shadow strength, and a sliding
// window's padding — in Colours › Windows; every default today's look, restored before paint, carried by a look.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/windowLook.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { dom, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { stripComments, stripCssComments } from "./testSource.ts";
import { prepaintScript } from "./testPrepaint.ts";
import { hexToRgba } from "./colors.ts";

const { ENTRIES, DEFAULTS, LOOK_KEYS, applyEffect, readValues } = await import("./settingsRegistry.ts");
const { SECTIONS } = await import("./settingsMenu.ts");
const web = process.cwd();
const read = (rel: string) => readFileSync(join(web, rel), "utf8");
const css = stripCssComments(read("app/globals.css"));
const chrome = stripCssComments(read("app/components/chrome/chrome.css"));
const html = () => dom.window.document.documentElement;
const KEYS = ["winBorderColor", "winBorderOpacity", "winBorderWidth", "winRadius", "winFloatShadow", "winSlidePad", "winSlideShadow"] as const;

beforeEach(() => { resetStorage(); html().removeAttribute("style"); });

test("the settings: Colours › Windows, after the panels' Borders and Shape; restored before paint, part of a look", () => {
  // A look, so not Behavior › Windows (float or slide), whose groups are never part of a look.
  const g = SECTIONS.find((s) => s.title === "Windows" && s.tab === "colours");
  assert.deepEqual(g?.items.map((i) => i.key), [...KEYS]);
  const colours = SECTIONS.filter((s) => s.tab === "colours").map((s) => s.title);
  assert.equal(colours[colours.indexOf("Shape") + 1], "Windows");
  assert.deepEqual(SECTIONS.find((s) => s.title === "Windows" && s.tab === "behavior")?.items.map((i) => i.key), ["winDock", "winFrom"]);
  for (const k of KEYS) {
    const e = ENTRIES[k];
    assert.equal(e.prePaint, true, k);
    assert.ok(LOOK_KEYS.includes(k), `${k} travels with a look`);
    assert.ok(!e.behavior && !e.deviceLocal, k);
  }
  assert.deepEqual(KEYS.filter((k) => ENTRIES[k].phoneValue), ["winBorderWidth", "winRadius", "winSlidePad"], "the sizes keep a phone value");
});

test("every default is today's look: white at 10 %, 1 px, 12 px corners, each shadow at ×1, no padding", () => {
  const glassBorder = /--glass-border:\s*(rgba\([^)]*\));/.exec(css)![1]!.replace(/\s/g, "");
  assert.equal(hexToRgba(DEFAULTS.winBorderColor, DEFAULTS.winBorderOpacity).replace(/\s/g, ""), glassBorder);
  assert.match(css, /--win-border-color: var\(--glass-border\);/);
  assert.equal(DEFAULTS.winBorderWidth, 1);
  assert.match(css, /--win-border-width: 1px;/);
  assert.equal(DEFAULTS.winRadius, 12);
  assert.match(css, /--win-radius: 0\.75rem;/, "12 px = rounded-xl, what the windows wore");
  assert.equal(DEFAULTS.winSlidePad, 0);
  assert.match(css, /--win-slide-pad: 0px;/);
  assert.equal(DEFAULTS.winFloatShadow, 1);
  assert.equal(DEFAULTS.winSlideShadow, 1);
  // At k = 1 the floating shadow is the one it always had: .glass's 0 8px 32px at 0.75 (+ the inset
  // hairline). --sheet-shadow stays the fallback sheet's own.
  assert.match(css, /\.glass \{[^}]*box-shadow: 0 8px 32px rgba\(0, 0, 0, 0\.75\), 0 0 0 1px rgba\(255, 255, 255, 0\.05\) inset;/);
  assert.match(css, /--win-float-shadow: 0 8px calc\(32px \* max\(1, var\(--win-float-shadow-k\)\)\) rgb\(0 0 0 \/ min\(1, calc\(0\.75 \* var\(--win-float-shadow-k\)\)\)\), 0 0 0 1px rgba\(255, 255, 255, 0\.05\) inset;/);
  assert.match(css, /--sheet-shadow: 0 -8px 28px rgba\(0, 0, 0, 0\.55\);/);
  assert.doesNotMatch(css, /--win-slide-shadow:/, "a sliding window has no drop shadow any more (task 99)");
  assert.match(css, /--win-float-shadow-k: 1;/);
  assert.match(css, /--win-slide-dim-k: 1;/, "the sliding slider now darkens the chat behind (task 99; slidePad.test.ts)");
});

test("the stylesheet: floating windows and dialogs, sliding windows and their pane read the settings", () => {
  assert.match(css, /\.glass:is\(\.chrome-window-floating, \.chrome-window-dialog\) \{\s*border: var\(--win-border-width\) solid var\(--win-border-color\);\s*border-radius: var\(--win-radius\);\s*box-shadow: var\(--win-float-shadow\);\s*\}/);
  const panel = chrome.slice(chrome.indexOf("  .chrome-window-panel {"), chrome.indexOf("}", chrome.indexOf("  .chrome-window-panel {")));
  // Task 99: the side a window slides from is square and unpadded; the padding is the panel's
  // sides and its far side (through the ceiling); no drop shadow (slidePad.test.ts has the boxes).
  assert.match(panel, /border: var\(--win-border-width\) solid var\(--win-border-color\);/);
  assert.match(panel, /border-radius: var\(--win-radius\) var\(--win-radius\) 0 0;/);
  assert.match(panel, /left: var\(--win-slide-pad, 0px\); right: var\(--win-slide-pad, 0px\); bottom: 0;/);
  assert.doesNotMatch(panel, /box-shadow/);
  assert.match(chrome, /\.chrome-window-panel\[data-from="top"\] \{\s*border-radius: 0 0 var\(--win-radius\) var\(--win-radius\);/);
  assert.match(chrome, /\.chrome-window-layer \{\s*position: absolute;\s*inset: 0;/);
  assert.match(chrome, /\.chrome-window-layer::before \{[^}]*background: var\(--win-slide-dim\);/);
  // The corners are no longer a utility the setting could not reach.
  const win = stripComments(read("app/components/chrome/Window.tsx"));
  assert.match(win, /className="chrome-window chrome-window-floating glass"/);
  assert.match(win, /className="chrome-window chrome-window-dialog glass"/);
  assert.match(win, /className="chrome-window chrome-window-panel">/);
  assert.doesNotMatch(win, /chrome-window-(?:floating|dialog|panel)[^"`]*rounded/);
});

// ── the registry, a reload, a retry ───────────────────────────────────────────
const STORED: Record<string, string> = {
  theme_winBorderColor: "#ff8800", theme_winBorderOpacity: "0.6", theme_winBorderWidth: "3", theme_winRadius: "20",
  theme_winFloatShadow: "1.5", theme_winSlidePad: "8", theme_winSlideShadow: "0",
};
const PROPS = ["--win-border-color", "--win-border-width", "--win-radius", "--win-float-shadow-k", "--win-slide-pad", "--win-slide-dim-k"];
function hydrate(stored: Record<string, string>) {
  resetStorage(); html().removeAttribute("style");
  for (const [k, v] of Object.entries(stored)) dom.window.localStorage.setItem(k, v);
  const vals = readValues() as Record<string, unknown>;
  const ctx = { get: (k: string) => vals[k] } as never;
  for (const k of KEYS) applyEffect(k, vals[k] as never, ctx);
}
function prepaint(stored: Record<string, string>): HTMLElement {
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(prepaintScript());
  return w.document.documentElement as unknown as HTMLElement;
}
const propsOf = (el: HTMLElement) => Object.fromEntries(PROPS.map((p) => [p, el.style.getPropertyValue(p)]));

test("RESTART: a reload paints the window look the hydrator applies; nothing stored paints nothing (today's look)", () => {
  const painted = prepaint(STORED);
  hydrate(STORED);
  assert.deepEqual(propsOf(painted), propsOf(html()));
  assert.equal(painted.style.getPropertyValue("--win-border-color"), "rgba(255,136,0,0.60)");
  assert.equal(painted.style.getPropertyValue("--win-slide-pad"), "8px");
  assert.equal(painted.style.getPropertyValue("--win-slide-dim-k"), "0");
  assert.deepEqual(propsOf(prepaint({})), Object.fromEntries(PROPS.map((p) => [p, ""])), "untouched: the stylesheet's defaults stand");
  // Junk is refused the same way on both sides.
  const junk = { theme_winBorderColor: "red", theme_winBorderOpacity: "7", theme_winRadius: "-4", theme_winSlidePad: "999" };
  const pj = prepaint(junk);
  hydrate(junk);
  assert.equal(pj.style.getPropertyValue("--win-border-color"), "rgba(255,255,255,0.10)");
  assert.equal(html().style.getPropertyValue("--win-border-color"), "rgba(255,255,255,0.10)");
  assert.equal(pj.style.getPropertyValue("--win-radius"), "");
  assert.equal(html().style.getPropertyValue("--win-radius"), "12px", "the hydrator writes the default");
});

test("RETRY: setting, changing and resetting a window's look lands each time", () => {
  for (const round of [1, 2]) {
    hydrate(STORED);
    assert.equal(html().style.getPropertyValue("--win-radius"), "20px", `round ${round}`);
    hydrate({ theme_winRadius: "0", theme_winSlidePad: "16" });
    assert.equal(html().style.getPropertyValue("--win-radius"), "0px");
    assert.equal(html().style.getPropertyValue("--win-slide-pad"), "16px");
    hydrate({});
    assert.equal(html().style.getPropertyValue("--win-radius"), "12px");
    assert.equal(html().style.getPropertyValue("--win-slide-pad"), "0px");
    assert.equal(html().style.getPropertyValue("--win-border-color"), "rgba(255,255,255,0.10)");
  }
  assert.ok(css.trim().endsWith("}"), "vacuity anchor: globals.css read to its end");
});
