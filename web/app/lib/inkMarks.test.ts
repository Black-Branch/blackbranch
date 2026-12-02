// Task 86 item 4 — the lead, from the light-page look: the platform marks beside Twitch / YouTube /
// Kick were near-white on a light surface and the green "Reading" a pale tint. The cause: the page's
// own text colour — what a line with no text class and every currentColor icon inherits — was the
// fixed --foreground #ededed (globals.css body), and the status words are Tailwind's light shades
// (emerald-300, amber-300, red-400 …), fixed for the dark site.
// The same rule as item 1 (textInk.ts): a foreground role per surface; platform marks keep their
// colour where it holds 3:1, else the surface's ink; each status shade keeps its hue and moves toward
// the ink until it holds (words 4.5:1, a 500 dot 3:1).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/inkMarks.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { dom, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { stripCssComments } from "./testSource.ts";
import { prepaintScript } from "./testPrepaint.ts";
import { inkProps, INK_DESIGN, INK_SCOPES, type InkInput } from "./textInk.ts";
import { PLATFORM_COLORS, BRAND_PLATFORM_COLORS } from "./platformColors.ts";

const { DEFAULTS, applyEffect, readValues } = await import("./settingsRegistry.ts");
const web = process.cwd();
const read = (rel: string) => readFileSync(join(web, rel), "utf8");
const css = stripCssComments(read("app/globals.css"));
const theme = read("node_modules/tailwindcss/theme.css");
const html = () => dom.window.document.documentElement;
beforeEach(() => { resetStorage(); html().removeAttribute("style"); html().className = ""; });

type C = number[];
const rgb = (h: string): C => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c: C) => { const l = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }); return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!; };
const contrast = (a: C, b: C) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (top: C, a: number, bot: C): C => top.map((v, i) => v * a + bot[i]! * (1 - a));
const along = (a: C, b: C): C[] => Array.from({ length: 33 }, (_, k) => over(b, k / 32, a));
function surfaces(i: InkInput, scope: string, ink: C): C[] {
  const a = rgb(i.bgStart), b = rgb(i.bgEnd), t = rgb(i.panelTint), g = rgb(i.glassColor);
  const base: C[] = scope === "page" ? along(a, b) : scope === "bar" ? along(a, b).map((p) => over([0, 0, 0], 0.22, over(t, i.barAlpha, p)))
    : scope === "panel" ? along(a, b).map((p) => over(t, i.bodyAlpha, p)) : scope === "glass" ? along(a, b).map((p) => over(g, i.glassAlpha, p))
    : scope === "fixed" ? along(rgb("#09090b"), rgb("#18181b")) : scope === "raised" ? [rgb("#27272a")] : [rgb(i.cardColor)];
  return [...base, ...base.map((p) => over(ink, 0.04, p))];
}
const BASE: InkInput = { bgStart: DEFAULTS.bgStart, bgEnd: DEFAULTS.bgEnd, panelTint: DEFAULTS.panelTint, barAlpha: 1, bodyAlpha: 1, glassColor: DEFAULTS.glassColor, glassAlpha: DEFAULTS.glassOpacity, cardColor: "" };
const LIGHT: InkInput = { ...BASE, bgStart: "#f7f7f5", bgEnd: "#e9e9e6", panelTint: "#ffffff", barAlpha: 0.6, bodyAlpha: 0.6, glassColor: "#ffffff", glassAlpha: 0.9 };
const STATUS = Object.keys(INK_DESIGN.status);

// ── the defect ────────────────────────────────────────────────────────────────
test("the defect: on a light page the inherited text colour and the status words were the dark site's", () => {
  const page = surfaces(LIGHT, "page", [0, 0, 0]);
  const worst = (hex: string) => Math.min(...page.map((s) => contrast(rgb(hex), s)));
  assert.ok(worst("#ededed") < 1.3, "the old fixed foreground: what the platform marks inherited");
  assert.ok(worst(INK_DESIGN.status["emerald-300"]!) < 1.7, "the green Reading");
  assert.ok(worst(INK_DESIGN.status["amber-300"]!) < 1.6, "the amber warnings");
  assert.ok(worst(PLATFORM_COLORS.kick!) < 1.8, "the site's own Kick mark");
  // The page's own colour now comes from the rule.
  assert.match(css, /\nbody \{[^}]*color: var\(--color-foreground\);/);
  assert.match(css, /--color-foreground: var\(--foreground\);/, "untouched: the same #ededed");
});

// ── the tables are the sources' ───────────────────────────────────────────────
test("the palettes and the status shades are lib/platformColors.ts's and Tailwind's own", () => {
  for (const [k, v] of Object.entries(INK_DESIGN.marks)) assert.equal(v.toLowerCase(), PLATFORM_COLORS[k]!.toLowerCase(), k);
  assert.deepEqual(INK_DESIGN.brandMarks, BRAND_PLATFORM_COLORS);
  // Each status hex is Tailwind's oklch through the sRGB transfer; every scope's fallback is the oklch itself.
  for (const k of STATUS) {
    const m = new RegExp(`--color-${k}: (oklch\\([^)]+\\));`).exec(theme);
    assert.ok(m, k);
    for (const scope of INK_SCOPES) assert.ok(css.includes(`--color-${k}: var(--ink-${scope}-${k}, ${m![1]});`), `${scope} ${k}`);
  }
  for (const scope of INK_SCOPES) for (const p of Object.keys(INK_DESIGN.marks)) assert.ok(css.includes(`--pc-${p}: var(--ink-${scope}-pc-${p});`), `${scope} ${p}`);
  // A scope's root re-states the inherited colour from its own foreground, below the text utilities.
  assert.match(css, /@layer base \{\s*html\.ink-on :is\(\[data-ink\], \.glass, \.chrome-window-panel, \.bg-canvas, \.bg-panel, \.bg-raised, \.chrome-window-page, \.chrome-window-sheet\),\s*html\.ink-on\.card-custom \.bb-card \{ color: var\(--color-foreground\); \}/);
});

// ── the floors on the grid ────────────────────────────────────────────────────
const GRID: InkInput[] = [];
for (const c of ["#000000", "#0c1020", "#141828", "#ffffff", "#f7f7f5", "#fde68a", "#e0f2fe", "#3a4858", "#5a6a7a", "#767676", "#777777", "#808080", "#2277d3", "#b07040", "#9e9e9e"]) {
  GRID.push({ ...BASE, bgStart: c, bgEnd: c, cardColor: c }, { ...BASE, bgStart: c, bgEnd: c, palette: "brand" });
  for (const [tint, al] of [["#000000", 0.46], ["#ffffff", 0.6], ["#141828", 0]] as const)
    GRID.push({ ...BASE, bgStart: c, bgEnd: c, panelTint: tint, bodyAlpha: al, barAlpha: al, glassColor: tint, glassAlpha: al });
}
GRID.push({ ...BASE, bgStart: "#283645", bgEnd: "#3a4858", panelTint: "#000000", barAlpha: 0, bodyAlpha: 0.46 }, LIGHT, BASE);

test("on every surface: marks hold 3:1 or take the ink; status words hold 4.5:1 and 500 dots 3:1, hue kept", () => {
  let checked = 0, moved = 0;
  for (const i of GRID) {
    const p = inkProps(i, INK_DESIGN);
    const palette = i.palette === "brand" ? { ...INK_DESIGN.marks, ...INK_DESIGN.brandMarks } : INK_DESIGN.marks;
    for (const scope of INK_SCOPES) {
      if (scope === "card" && !i.cardColor) continue;
      const ink = rgb(p[`--ink-${scope}`]!), pts = surfaces(i, scope, ink);
      const worst = (c: C) => Math.min(...pts.map((s) => contrast(c, s)));
      for (const [k, own] of Object.entries(palette)) {
        const v = p[`--ink-${scope}-pc-${k}`]!;
        if (v === own.toLowerCase()) assert.ok(worst(rgb(v)) >= 3 - 0.01, `${scope} ${k} kept at ${worst(rgb(v)).toFixed(2)}`);
        else assert.equal(v, p[`--ink-${scope}`], `${scope} ${k}: under 3:1, so the ink`);
        checked++;
      }
      for (const k of STATUS) {
        const design = INK_DESIGN.status[k]!, floor = /-500$/.test(k) ? 3 : 4.5;
        const v = p[`--ink-${scope}-${k}`] ?? design;
        const w = worst(rgb(v));
        if (w < floor - 0.01) assert.equal(v, p[`--ink-${scope}`], `${JSON.stringify(i)} ${scope} ${k}: ${w.toFixed(2)} and not the ink`);
        if (p[`--ink-${scope}-${k}`]) {
          moved++;
          assert.ok(worst(rgb(design)) < floor, `${scope} ${k}: written although Tailwind's own held`);
          // Darkened toward black, the hue is the shade's own: every channel scaled by one factor.
          if (ink[0] === 0 && v !== "#000000") {
            const d = rgb(design), c = rgb(v), top = d.indexOf(Math.max(...d));
            const f = c[top]! / d[top]!;
            for (let ch = 0; ch < 3; ch++) assert.ok(Math.abs(c[ch]! - d[ch]! * f) <= 2, `${scope} ${k}: the hue moved (${design} → ${v})`);
          }
        }
        checked++;
      }
    }
  }
  assert.ok(checked > 10000 && moved > 500, `vacuity: ${checked} checks, ${moved} moved`);
});

test("the untouched dark site: no status shade moves; only marks under 3:1 on the raised chip take the ink", () => {
  for (const palette of ["native", "brand"]) {
    const p = inkProps({ ...BASE, palette }, INK_DESIGN);
    const status = Object.keys(p).filter((k) => STATUS.some((s) => k.endsWith(`-${s}`)));
    assert.deepEqual(status, [], `${palette}: nothing written, Tailwind's own everywhere`);
    const own = palette === "brand" ? { ...INK_DESIGN.marks, ...INK_DESIGN.brandMarks } : INK_DESIGN.marks;
    const changed = Object.entries(p).filter(([k, v]) => k.includes("-pc-") && v !== own[k.split("-pc-")[1]!]!.toLowerCase()).map(([k]) => k).sort();
    assert.deepEqual(changed, palette === "brand" ? ["--ink-raised-pc-discord", "--ink-raised-pc-twitch"] : ["--ink-raised-pc-discord"]);
    assert.equal(p["--ink-page-foreground"], "#ededed", "the page's own colour is today's");
  }
});

// ── the registry, a reload, a retry ───────────────────────────────────────────
function hydrate(stored: Record<string, string>) {
  resetStorage(); html().removeAttribute("style"); html().className = "";
  for (const [k, v] of Object.entries(stored)) dom.window.localStorage.setItem(k, v);
  const vals = readValues() as Record<string, unknown>;
  const ctx = { get: (k: string) => vals[k] } as never;
  for (const k of ["bgStart", "bgEnd", "panelTint", "barStrength", "bodyStrength", "glassColor", "glassOpacity", "cardColor", "platformPalette"] as const) applyEffect(k, vals[k] as never, ctx);
}
function prepaint(stored: Record<string, string>): HTMLElement {
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(prepaintScript());
  return w.document.documentElement as unknown as HTMLElement;
}
const inkOf = (el: HTMLElement) => Object.fromEntries(Array.from(el.style).filter((k) => k.startsWith("--ink-")).map((k) => [k, el.style.getPropertyValue(k)]));
const LIGHT_LS = { theme_bgStart: "#f7f7f5", theme_bgEnd: "#e9e9e6", theme_panelTint: "#ffffff", theme_bodyStrength: "0.6", theme_barStrength: "0.6" };

test("RESTART: a reload paints the marks and status shades the hydrator computes, the palette included", () => {
  for (const look of [LIGHT_LS, { ...LIGHT_LS, chatStyle_platformPalette: "brand" }, { theme_bgStart: "#777777", theme_bgEnd: "#808080" }]) {
    const painted = prepaint(look);
    hydrate(look);
    assert.deepEqual(inkOf(html()), inkOf(painted), JSON.stringify(look));
    assert.ok(painted.style.getPropertyValue("--ink-page-emerald-300"), "vacuity: a moved status shade was painted");
  }
  assert.equal(prepaint({ ...LIGHT_LS, chatStyle_platformPalette: "brand" }).style.getPropertyValue("--ink-page-pc-discord"), "#5865f2");
});

test("RETRY: switching the palette and the page back and forth lands each time", () => {
  for (let round = 0; round < 2; round++) {
    hydrate({ ...LIGHT_LS, chatStyle_platformPalette: "brand" });
    assert.equal(html().style.getPropertyValue("--ink-page-pc-youtube"), "#ff0000", "red YouTube holds 3:1 on near-white");
    hydrate(LIGHT_LS);
    assert.equal(html().style.getPropertyValue("--ink-page-pc-youtube"), "#c06060");
    hydrate({});
    assert.equal(html().style.getPropertyValue("--ink-page-emerald-300"), "", "the dark site: Tailwind's own");
    assert.equal(html().style.getPropertyValue("--ink-page-foreground"), "#ededed");
  }
  assert.ok(css.trim().endsWith("}"), "vacuity anchor: globals.css read to its end");
});
