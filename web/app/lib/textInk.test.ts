// Task 86 item 1 — the owner: "some font colors on site ('Chat bot: off · Embed switches apply to viewers
// at their next page load. …') are unreadable depending on the background color, should have a smart
// logic for light and dark and middle tones".
// Why it was unreadable: the Stream tab sits directly on the PAGE background (Background 1 → 2, a
// viewer's colours), the text ladder was fixed for the untouched near-black page, and that line was in
// `faint` — the decorative rung (zinc-700). On the owner's page (#283645 → #3a4858) faint reads 1.1:1.
// The rule (textInk.ts): one ink per surface, every role held at its floor on every point of it.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/textInk.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { dom, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { stripComments, stripCssComments } from "./testSource.ts";
import { prepaintScript } from "./testPrepaint.ts";
import { inkProps, inkScript, INK_DESIGN, INK_SCOPES, type InkInput } from "./textInk.ts";
import { PAGE_DEFAULTS } from "./panelColours.ts";

const { DEFAULTS, applyEffect, readValues } = await import("./settingsRegistry.ts");

const web = process.cwd();
const read = (rel: string) => readFileSync(join(web, rel), "utf8");
const css = stripCssComments(read("app/globals.css"));
const html = () => dom.window.document.documentElement;
const ROLES = INK_DESIGN.roles;

// ── colour arithmetic, written here independently of textInk.ts ──────────────
type C = number[];
const rgb = (h: string): C => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c: C) => {
  const l = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
};
const contrast = (a: C, b: C) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (top: C, a: number, bot: C): C => top.map((v, i) => v * a + bot[i]! * (1 - a));
/** Every point of a gradient a → b (sRGB blend, as the browser paints it), sampled finely. */
const along = (a: C, b: C): C[] => Array.from({ length: 65 }, (_, k) => over(b, k / 64, a));
function oklchToRgb(L: number, Cc: number, H: number): C {
  const h = (H * Math.PI) / 180, A = Cc * Math.cos(h), B = Cc * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return lin.map((x) => { x = Math.max(0, Math.min(1, x)); return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)); });
}
/** A role's colour as the stylesheet declares it in @theme. */
function themeColour(role: string): C {
  const m = new RegExp(`--color-${role}:\\s*([^;]+);`).exec(css);
  assert.ok(m, `--color-${role} in @theme`);
  const v = m![1]!.trim();
  if (v.startsWith("#")) return rgb(v.length === 4 ? "#" + v[1]!.repeat(2) + v[2]!.repeat(2) + v[3]!.repeat(2) : v);
  if (v === "var(--accent)") return rgb(/--accent:\s*(#[0-9a-f]{6});/i.exec(css)![1]!);
  if (v === "var(--foreground)") return rgb(/--foreground:\s*(#[0-9a-f]{6});/i.exec(css)![1]!);
  const o = /oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/.exec(v)!;
  return oklchToRgb(Number(o[1]) / 100, Number(o[2]), Number(o[3]));
}

const BASE: InkInput = { bgStart: PAGE_DEFAULTS.bgStart, bgEnd: PAGE_DEFAULTS.bgEnd, panelTint: PAGE_DEFAULTS.panelTint, barAlpha: 1, bodyAlpha: 1, glassColor: DEFAULTS.glassColor, glassAlpha: DEFAULTS.glassOpacity, cardColor: "" };
const OWNER: InkInput = { ...BASE, bgStart: "#283645", bgEnd: "#3a4858", panelTint: "#000000", barAlpha: 0, bodyAlpha: 0.46 };

/** The points a scope's text can sit on, rebuilt from the input (the same model the stylesheet
 *  paints: the page gradient, tints over it, the 4 % card fill of the scope's own ink on top). */
function surfaces(i: InkInput, scope: string, ink: C): C[] {
  const a = rgb(i.bgStart), b = rgb(i.bgEnd), t = rgb(i.panelTint), g = rgb(i.glassColor);
  const base: C[] =
    scope === "page" ? along(a, b)
    : scope === "bar" ? along(a, b).map((p) => over([0, 0, 0], 0.22, over(t, i.barAlpha, p)))
    : scope === "panel" ? along(a, b).map((p) => over(t, i.bodyAlpha, p))
    : scope === "glass" ? along(a, b).map((p) => over(g, i.glassAlpha, p))
    : scope === "fixed" ? along(rgb("#09090b"), rgb("#18181b"))
    : scope === "raised" ? [rgb("#27272a")]
    : [rgb(i.cardColor)];
  return [...base, ...base.map((p) => over(ink, 0.04, p))];
}

// ── the defect ────────────────────────────────────────────────────────────────
test("the defect: on the owner's page the design's own ladder falls under its floors — faint is darker than the page", () => {
  const page = surfaces(OWNER, "page", [255, 255, 255]);
  const worst = (role: string) => Math.min(...page.map((p) => contrast(themeColour(role), p)));
  assert.ok(worst("faint") < 1.3, `faint ${worst("faint").toFixed(2)}:1`);
  assert.ok(worst("muted") < 2.5, `muted ${worst("muted").toFixed(2)}:1`);
  assert.ok(worst("secondary") < 4.5, `secondary ${worst("secondary").toFixed(2)}:1`);
  // The Stream tab is not painted by any panel: it sits on the page.
  const side = stripComments(read("app/features/chat/ChatSidebar.tsx"));
  assert.match(side, /const streamPaneEl = \(\s*<div className="flex flex-col flex-1 min-h-0 min-w-0">\s*<StreamTab /);
});

test("the quoted line and every other sentence read at a reading floor: faint is only ever decoration", () => {
  const plat = stripComments(read("app/features/stream/StreamPlatforms.tsx"));
  // Re-pinned by task 101: the line is only the chat bot's state now (its explainer went), still muted.
  assert.match(plat, /<p className="mt-2 text-2xs text-muted"><span data-bot>Chat bot:/);
  // Every `faint` left in the app is a mark, not words: an aria-hidden separator or a strike line.
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { if (n !== "node_modules") walk(p); continue; }
      if (!/\.(tsx|ts|css)$/.test(n) || /\.test\.ts$/.test(n) || n === "globals.css" || n === "textInk.ts") continue;
      const src = n.endsWith(".css") ? stripCssComments(readFileSync(p, "utf8")) : stripComments(readFileSync(p, "utf8"));
      for (const line of src.split("\n")) if (/faint/.test(line)) hits.push(`${p.slice(web.length + 1)}: ${line.trim()}`);
    }
  };
  walk(join(web, "app"));
  for (const h of hits) assert.match(h, /aria-hidden className="text-faint">·<|decoration-faint/, h);
  assert.ok(hits.length >= 3, "vacuity: the scan found the separators");
});

// ── the design table is the stylesheet's ──────────────────────────────────────
test("the design's colours, the card fill, the bar shade, the fixed fills and the defaults are the stylesheet's and the registry's", () => {
  ROLES.forEach((r, k) => {
    const want = themeColour(r), got = rgb(INK_DESIGN.dark[k]!);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(want[c]! - got[c]!) <= 1, `${r}: ${INK_DESIGN.dark[k]} vs the stylesheet`);
  });
  assert.equal(Number(/--color-surface-1:\s*rgb\(255 255 255 \/ ([\d.]+)\)/.exec(css)![1]), INK_DESIGN.cardFill);
  assert.equal(Number(/--panel-bar-shade:\s*rgb\(0 0 0 \/ ([\d.]+)\)/.exec(css)![1]), INK_DESIGN.barShade);
  assert.deepEqual(themeColour("canvas"), rgb(INK_DESIGN.fixed[0]!));
  assert.deepEqual(themeColour("panel"), rgb(INK_DESIGN.fixed[1]!));
  assert.deepEqual(themeColour("raised"), rgb(INK_DESIGN.raised));
  assert.deepEqual(INK_DESIGN.defaults, { bgStart: DEFAULTS.bgStart, bgEnd: DEFAULTS.bgEnd, panelTint: DEFAULTS.panelTint, glassColor: DEFAULTS.glassColor });
});

// ── the floor, on a grid of surfaces ──────────────────────────────────────────
const DARK = ["#000000", "#08080a", "#0c1020", "#141828", "#1b2a4a"];
const LIGHT = ["#ffffff", "#f5efe0", "#e0f2fe", "#fde68a", "#d4d4d8"];
const MID = ["#3a4858", "#5a6a7a", "#767676", "#777777", "#808080", "#2277d3", "#8a5a9a", "#b07040", "#4caf50", "#9e9e9e"];
const GRID: InkInput[] = [];
for (const set of [DARK, LIGHT, MID]) for (const c of set) {
  GRID.push({ ...BASE, bgStart: c, bgEnd: c, cardColor: c });
  // Translucent chat bodies and bars over this page, the owner's black tint and a light one.
  for (const [tint, al] of [["#000000", 0.46], ["#141828", 0.5], ["#ffffff", 0.3], ["#ffffff", 0.8], ["#141828", 0]] as const)
    GRID.push({ ...BASE, bgStart: c, bgEnd: c, panelTint: tint, bodyAlpha: al, barAlpha: al, glassColor: tint, glassAlpha: al });
}
// Gradients within one family, and the owner's own settings.
GRID.push({ ...BASE, bgStart: "#ffffff", bgEnd: "#d4d4d8" }, { ...BASE, bgStart: "#283645", bgEnd: "#3a4858" }, OWNER, BASE);

test("every role holds its floor on every point of every scope's surface — dark, light, mid tones, translucent bodies", () => {
  // On the bare surface the floor always holds: at the hardest mid-tone the better of black and white
  // still reads 4.58:1. Over the 4 % card fill (made of that same ink) the hardest mid-tones cannot
  // reach 4.5:1 with ANY colour; there the role IS the ink — the most any text can do — and the test
  // records how far under the floor that is.
  let checked = 0, closestBare = 99, worstFill = 99;
  for (const i of GRID) {
    const p = inkProps(i, INK_DESIGN);
    for (const scope of INK_SCOPES) {
      if (scope === "card" && !i.cardColor) { assert.equal(p["--ink-card"], undefined); continue; }
      const ink = rgb(p[`--ink-${scope}`]!);
      const all = surfaces(i, scope, ink), bare = all.slice(0, all.length / 2);
      const other = ink[0] === 255 ? [0, 0, 0] : [255, 255, 255];
      const otherAll = surfaces(i, scope, other);
      assert.ok(Math.min(...all.map((s) => contrast(ink, s))) >= Math.min(...otherAll.map((s) => contrast(other, s))) - 1e-9, `${scope}: the better ink`);
      ROLES.forEach((r, k) => {
        if (r === "on-accent") return;
        const hexv = p[`--ink-${scope}-${r}`]!, c = rgb(hexv);
        const wb = Math.min(...bare.map((s) => contrast(c, s)));
        assert.ok(wb >= INK_DESIGN.floor[k]! - 0.01, `${JSON.stringify(i)} ${scope} ${r}: ${wb.toFixed(2)}:1 on the bare surface`);
        const wf = Math.min(...all.map((s) => contrast(c, s)));
        if (wf < INK_DESIGN.floor[k]! - 0.01) assert.equal(c.join(), ink.join(), `${JSON.stringify(i)} ${scope} ${r}: under the floor (${wf.toFixed(2)}) and not the ink`);
        if (r === "body") { closestBare = Math.min(closestBare, wb); worstFill = Math.min(worstFill, wf); }
        checked++;
      });
      // The label on the filled accent and on the strong fill (a chosen chip).
      const on = rgb(p[`--ink-${scope}-on-accent`]!);
      for (const fill of ["accent", "strong"]) assert.ok(contrast(on, rgb(p[`--ink-${scope}-${fill}`]!)) >= 4.5, `${scope} on-accent on ${fill}`);
    }
  }
  assert.ok(checked > 3000, `vacuity: ${checked} checks`);
  assert.ok(closestBare < 4.7, `the mid tones were reached (closest body on a bare surface ${closestBare.toFixed(2)}:1)`);
  assert.ok(worstFill >= 4.2, `the hardest mid-tone over the card fill: ${worstFill.toFixed(2)}:1`);
});

test("light surfaces get dark text, dark surfaces light text; the rungs keep their order", () => {
  for (const c of LIGHT) assert.equal(inkProps({ ...BASE, bgStart: c, bgEnd: c }, INK_DESIGN)["--ink-page"], "#000000", c);
  for (const c of DARK) assert.equal(inkProps({ ...BASE, bgStart: c, bgEnd: c }, INK_DESIGN)["--ink-page"], "#ffffff", c);
  for (const c of [...LIGHT, ...DARK]) {
    const p = inkProps({ ...BASE, bgStart: c, bgEnd: c }, INK_DESIGN);
    const s = rgb(c);
    const ladder = ["strong", "heading", "body", "body-dim", "secondary", "muted", "faint"].map((r) => contrast(rgb(p[`--ink-page-${r}`]!), s));
    for (let k = 1; k < ladder.length; k++) assert.ok(ladder[k]! <= ladder[k - 1]! + 0.01, `${c}: rung ${k} brighter than the one above`);
  }
});

test("an untouched site keeps today's colours; only faint (decoration) rises to its 3:1 floor", () => {
  const p = inkProps(BASE, INK_DESIGN);
  for (const scope of ["page", "bar", "panel", "glass", "fixed", "raised"]) {
    assert.equal(p[`--ink-${scope}`], "#ffffff", scope);
    ROLES.forEach((r, k) => {
      if (r === "faint" || r === "muted") return;
      assert.equal(p[`--ink-${scope}-${r}`], INK_DESIGN.dark[k], `${scope} ${r}`);
    });
    // muted sits at 4.5:1 on the panel by design; over the 4 % card fill it lightens by a few levels.
    const m = rgb(p[`--ink-${scope}-muted`]!), d = rgb(INK_DESIGN.dark[5]!);
    // …except on the raised chip, where the design's muted read under AA (3.8:1) and rises to it.
    if (scope === "raised") { assert.ok(contrast(d, rgb(INK_DESIGN.raised)) < 4.5); continue; }
    assert.ok(m.every((v, c) => v - d[c]! >= 0 && v - d[c]! <= 10), `${scope} muted ${p[`--ink-${scope}-muted`]}`);
  }
  assert.notEqual(p["--ink-page-faint"], INK_DESIGN.dark[6], "faint is the one visible change");
});

// ── the stylesheet: one rule, six scopes ──────────────────────────────────────
test("the stylesheet: each scope re-declares every role and every fill/edge from its own properties", () => {
  const SEL: Record<string, string> = {
    page: "html.ink-on", bar: 'html.ink-on [data-ink="bar"]', panel: 'html.ink-on [data-ink="panel"]',
    glass: 'html.ink-on :is(.glass, .chrome-window-panel, [data-ink="glass"])',
    fixed: "html.ink-on :is(.bg-canvas, .bg-panel, .chrome-window-page, .chrome-window-sheet)",
    raised: "html.ink-on .bg-raised",
    card: "html.ink-on.card-custom :is(.bb-card, .bb-card .bg-canvas)",
  };
  for (const scope of INK_SCOPES) {
    const at = css.indexOf(SEL[scope]! + " {");
    assert.ok(at > 0, `${scope}: ${SEL[scope]}`);
    const rule = css.slice(at, css.indexOf("}", at));
    for (const r of ROLES) assert.ok(rule.includes(`--color-${r}: var(--ink-${scope}-${r});`), `${scope} ${r}`);
    for (const [n, a] of [["surface-1", 4], ["surface-2", 7], ["surface-3", 12], ["surface-4", 18], ["surface-5", 30], ["edge", 8], ["edge-strong", 22], ["edge-bright", 40]] as const)
      assert.ok(rule.includes(`--color-${n}: color-mix(in srgb, var(--ink-${scope}) ${a}%, transparent);`), `${scope} ${n}`);
  }
  // The surfaces are marked where they are painted.
  const bar = stripComments(read("app/components/chrome/Bar.tsx"));
  assert.match(bar, /data-ink=\{inkScope\(background\)\}/);
  const side = stripComments(read("app/features/chat/ChatSidebar.tsx"));
  assert.equal((side.match(/data-ink="panel"/g) ?? []).length, 2, "the message area and the Community pane");
  for (const f of ["app/components/StreamMetaBar.tsx", "app/components/StreamEmbedBar.tsx", "app/features/chat/ChatTabBar.tsx"])
    assert.match(stripComments(read(f)), /background=\{[^}]*"var\(--glass-bg\)" : "var\(--panel-(?:bar-bg|tint-bar)\)"\}/, f);
});

// ── the registry, the pre-paint, a reload, a retry, a drag ───────────────────
function ctxOf(): never {
  const v = readValues() as Record<string, unknown>;
  return { get: (k: string) => v[k] } as never;
}
const SET_KEYS = ["bgStart", "bgEnd", "panelTint", "barStrength", "bodyStrength", "transparencyOn", "glassColor", "glassOpacity", "cardColor"] as const;
function hydrate(stored: Record<string, string>) {
  resetStorage();
  html().removeAttribute("style"); html().className = "";
  for (const [k, v] of Object.entries(stored)) dom.window.localStorage.setItem(k, v);
  const ctx = ctxOf();
  const vals = readValues();
  for (const k of SET_KEYS) applyEffect(k, vals[k], ctx);
}
function prepaint(stored: Record<string, string>, path = "/"): HTMLElement {
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test" + path, runScripts: "outside-only" }).window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(prepaintScript());
  return w.document.documentElement as unknown as HTMLElement;
}
const inkOf = (el: HTMLElement) => Object.fromEntries(Array.from(el.style).filter((k) => k.startsWith("--ink-")).map((k) => [k, el.style.getPropertyValue(k)]));

test("the pre-paint's copy is the function itself: no storage, no backtick, nothing from outside", () => {
  const src = inkScript();
  assert.ok(src.startsWith("var _inkProps=(") && src.includes("_inkDesign="), src.slice(0, 40));
  for (const bad of ["`", "${", "localStorage", "getItem", "document", "window", "import"]) assert.ok(!src.includes(bad), bad);
  // It runs in a bare scope: nothing it names is defined outside it.
  const run = new Function(src + "return _inkProps({bgStart:'#ffffff',bgEnd:'#ffffff',panelTint:'#141828',barAlpha:1,bodyAlpha:1,glassColor:'#0c101c',glassAlpha:0.82,cardColor:''},_inkDesign);");
  assert.equal((run() as Record<string, string>)["--ink-page"], "#000000");
});

test("RESTART: a reload paints exactly the colours the hydrator computes, for every stored look", () => {
  const looks: Record<string, string>[] = [
    {},
    { theme_bgStart: "#283645", theme_bgEnd: "#3a4858", theme_panelTint: "#000000", theme_bodyStrength: "0.46", theme_barStrength: "0" },
    { theme_bgStart: "#ffffff", theme_bgEnd: "#f0f0f0", theme_panelTint: "#ffffff", theme_bodyStrength: "0.5" },
    { theme_bgStart: "#777777", theme_bgEnd: "#2277d3", theme_glassColor: "#f5efe0", theme_glassOpacity: "0.6", theme_cardColor: "#fde68a" },
    { theme_bgStart: "#ffffff", theme_bgEnd: "#ffffff", theme_transparencyOn: "0", theme_panelTint: "#141828", theme_bodyStrength: "0.2" },
  ];
  for (const look of looks) {
    const painted = prepaint(look);
    assert.equal(painted.classList.contains("ink-on"), true, JSON.stringify(look));
    hydrate(look);
    assert.equal(html().classList.contains("ink-on"), true);
    assert.deepEqual(inkOf(html()), inkOf(painted), JSON.stringify(look));
    assert.ok(Object.keys(inkOf(painted)).length >= 50, "vacuity: the first paint wrote the ladder");
  }
});

test("the /chat window and the OBS overlay keep the design's colours: no ink, the canvas stays see-through", () => {
  for (const path of ["/chat", "/overlay/chat"]) {
    const el = prepaint({ theme_bgStart: "#ffffff", theme_bgEnd: "#ffffff" }, path);
    assert.equal(el.classList.contains("ink-on"), false, path);
    assert.deepEqual(inkOf(el), {}, path);
    assert.equal(el.style.getPropertyValue("background"), "", "nothing paints a canvas");
  }
  dom.reconfigure({ url: "https://example.org/chat" });
  try {
    hydrate({ theme_bgStart: "#ffffff" });
    assert.equal(html().classList.contains("ink-on"), false);
    assert.deepEqual(inkOf(html()), {});
  } finally { dom.reconfigure({ url: "https://example.org/" }); }
});

test("RETRY: light, dark, back to the default — twice over, each lands on the same colours", () => {
  const seen: string[] = [];
  for (let round = 0; round < 2; round++) for (const c of ["#ffffff", "#000000", "#777777", ""]) {
    hydrate(c ? { theme_bgStart: c, theme_bgEnd: c } : {});
    seen.push(JSON.stringify(inkOf(html())));
  }
  assert.deepEqual(seen.slice(0, 4), seen.slice(4));
  assert.notEqual(seen[0], seen[1]);
  hydrate({});
  assert.equal(html().style.getPropertyValue("--ink-page-body"), INK_DESIGN.dark[2], "back to today's body text");
});

test("a colour drag writes only what changed — an ink property is never rewritten with the value it holds", () => {
  hydrate({});
  const style = html().style;
  const real = style.setProperty.bind(style);
  let writes = 0, rewrites = 0;
  style.setProperty = ((k: string, v: string, p?: string) => {
    if (k.startsWith("--ink-")) { writes++; if (style.getPropertyValue(k) === v) rewrites++; }
    real(k, v, p);
  }) as typeof style.setProperty;
  try {
    // Replaying every effect with nothing changed (a hydration, a settings re-open) writes nothing.
    for (const k of SET_KEYS) applyEffect(k, readValues()[k], ctxOf());
    assert.equal(writes, 0, "a replay wrote ink properties");
    // Drag Background 1 through 40 dark shades: the clamped rungs (muted, faint) follow the page, the
    // rest hold — and nothing is written twice with one value.
    for (let v = 0; v < 40; v++) {
      const c = "#" + [v, v, v + 8].map((n) => n.toString(16).padStart(2, "0")).join("");
      dom.window.localStorage.setItem("theme_bgStart", c);
      applyEffect("bgStart", c, ctxOf());
    }
    assert.equal(rewrites, 0);
    assert.ok(writes < 40 * 4, `${writes} ink writes over 40 drag frames (of ${(INK_SCOPES.length - 1) * 10} properties)`);
  } finally { style.setProperty = real; }
  // The solver itself is cheap enough to run on every input event.
  const t0 = performance.now();
  for (let k = 0; k < 200; k++) inkProps(OWNER, INK_DESIGN);
  assert.ok((performance.now() - t0) / 200 < 2, "under 2 ms a call");
  assert.ok(css.trim().endsWith("}"), "vacuity anchor: globals.css read to its end");
});
