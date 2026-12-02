// The installed app is edge to edge on a phone: the phone's own bars (clock on top, gesture pill at
// the bottom) take the colour under them instead of a fixed one, and in the installed app the panel
// gap and frame are off by default.
//
// Defect (k's phone, installed from Chrome): both system bars were painted the manifest's fixed
// theme colour while the page was the viewer's own theme, so two strips of another colour framed the
// page, and the page sat inside a gapped, bordered card.
//
// What runs for real here: the colour function, the registry effects (jsdom <html> and <head>), the
// REAL pre-paint script from app/layout.tsx (a hard reload / the app's restart), and the generated
// manifest. What jsdom cannot do is evaluate a media query, so the queries are answered by a stub
// and the CSS rules are pinned on the stylesheet.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/statusBar.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { dom, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { stripComments, stripCssComments } from "./testSource.ts";
import { statusBarColour, PAGE_DEFAULTS, BG_DIRS } from "./panelColours.ts";
import { Q_STANDALONE, Q_PHONE_EDGE } from "./deviceQueries.ts";
import { prepaintScript } from "./testPrepaint.ts";

const { ENTRIES, DEFAULTS, applyEffect, readValues, settingSet } = await import("./settingsRegistry.ts");

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
const doc = () => dom.window.document;
const meta = () => doc().querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null;

type Media = { standalone: boolean; narrow: boolean };
const media: Media = { standalone: false, narrow: false };
let mediaListeners: Array<() => void> = [];
function stubMedia(w: { matchMedia?: unknown }, m: Media, listeners?: Array<() => void>) {
  w.matchMedia = (q: string) => ({
    matches: q === Q_STANDALONE ? m.standalone : q === Q_PHONE_EDGE ? m.narrow : false,
    media: q,
    addEventListener: (_t: string, cb: () => void) => { if (q === Q_PHONE_EDGE) listeners?.push(cb); },
    removeEventListener() {}, addListener() {}, removeListener() {},
  });
}

test.beforeEach(() => {
  resetStorage();
  doc().documentElement.removeAttribute("style");
  doc().documentElement.className = "";
  doc().querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
  media.standalone = false; media.narrow = false;
  mediaListeners = [];
  stubMedia(dom.window as never, media, mediaListeners);
});

const values = (over: Partial<typeof DEFAULTS> = {}) => ({ ...DEFAULTS, ...over });
const ctxOf = (v: typeof DEFAULTS) => ({ get: <K extends keyof typeof DEFAULTS>(k: K) => v[k] });
const colourOf = (v: typeof DEFAULTS, edge: boolean) => statusBarColour({
  bgStart: v.bgStart, bgEnd: v.bgEnd, bgDir: v.bgDir, panelTint: v.panelTint,
  barAlpha: v.transparencyOn ? v.barStrength : 1, edge,
});

// ── the colour ────────────────────────────────────────────────────────────────
test("untouched, in a browser tab: the status bar keeps today's colour (the page's top)", () => {
  assert.equal(colourOf(values(), false), "#0c1020");
});

test("edge to edge: the colour is the top bar's — its tint over the page, under the bar shade", () => {
  // #141828 at full strength under a 22 % black shade: (20,24,40) × 0.78 → (16,19,31).
  assert.equal(colourOf(values(), true), "#10131f");
  // A see-through bar lets the page through: half #000000 tint over #ffffff, then the shade.
  assert.equal(statusBarColour({ bgStart: "#ffffff", bgEnd: "#ffffff", bgDir: "glow", panelTint: "#000000", barAlpha: 0.5, edge: true }),
    "#636363");
});

test("the page's top-centre colour follows the gradient's direction", () => {
  const at = (bgDir: (typeof BG_DIRS)[number]) =>
    statusBarColour({ bgStart: "#000000", bgEnd: "#ffffff", bgDir, panelTint: "#000000", barAlpha: 1, edge: false });
  // glow is centred on the top edge and ↓ starts there: the first colour. → is halfway across.
  // ↘'s 50 % line runs through the top-right corner, so the top centre is a quarter in; ↗ three quarters.
  assert.deepEqual(BG_DIRS.map(at), ["#000000", "#000000", "#808080", "#404040", "#bfbfbf"]);
});

test("a colour that is not #rrggbb gives no answer (the bar keeps what it had)", () => {
  assert.equal(statusBarColour({ bgStart: "red", bgEnd: "#000000", bgDir: "glow", panelTint: "#000000", barAlpha: 1, edge: false }), null);
  assert.equal(statusBarColour({ bgStart: "#000000", bgEnd: "#000000", bgDir: "glow", panelTint: "#12345", barAlpha: 1, edge: true }), null);
});

test("the shade the colour assumes is the one the stylesheet paints", () => {
  const css = stripCssComments(read("app", "globals.css"));
  const m = /--panel-bar-shade:\s*rgb\(0 0 0 \/ ([0-9.]+)\);/.exec(css);
  assert.ok(m, "globals.css no longer declares --panel-bar-shade as rgb(0 0 0 / a)");
  // Pure white bar tint, opaque: what is left after the shade is 255 × (1 − shade).
  const white = statusBarColour({ bgStart: "#000000", bgEnd: "#000000", bgDir: "glow", panelTint: "#ffffff", barAlpha: 1, edge: true })!;
  assert.equal(parseInt(white.slice(1, 3), 16), Math.round(255 * (1 - Number(m[1]))));
  assert.match(css, new RegExp(`--bg-body-start: ${PAGE_DEFAULTS.bgStart};`));
  assert.match(css, new RegExp(`--bg-body-end: ${PAGE_DEFAULTS.bgEnd};`));
  assert.match(css, new RegExp(`--panel-tint-bar: ${PAGE_DEFAULTS.panelTint};`));
});

// ── the default: edge to edge in the installed app only ──────────────────────
test("installed app: edge to edge is the default; a browser tab keeps the gap and frame", () => {
  assert.equal(DEFAULTS.phoneEdgeToEdge, false, "the plain default is unchanged");
  assert.equal(readValues().phoneEdgeToEdge, false, "a browser tab: off");
  media.standalone = true;
  assert.equal(readValues().phoneEdgeToEdge, true, "the installed app: on");
});

test("installed app: a viewer who switched it off keeps it off; one who switched it on keeps it on in a tab", () => {
  media.standalone = true;
  settingSet(ENTRIES.phoneEdgeToEdge.ls, "0");
  assert.equal(readValues().phoneEdgeToEdge, false);
  media.standalone = false;
  settingSet(ENTRIES.phoneEdgeToEdge.ls, "1");
  assert.equal(readValues().phoneEdgeToEdge, true);
});

// ── the registry: every theme change repaints the bar ─────────────────────────
test("changing the page colour, the tint, the strength or the switch rewrites theme-color", () => {
  media.narrow = true;
  let v = values({ bgStart: "#050505", bgEnd: "#050505" });
  applyEffect("bgStart", v.bgStart, ctxOf(v));
  assert.equal(meta(), "#050505", "a near-black page: the bar follows it");
  v = values({ bgStart: "#050505", bgEnd: "#050505", phoneEdgeToEdge: true, panelTint: "#050505" });
  applyEffect("phoneEdgeToEdge", true, ctxOf(v));
  assert.equal(meta(), colourOf(v, true));
  for (const k of ["bgEnd", "bgDir", "panelTint", "barStrength", "transparencyOn"] as const) {
    v = values({ ...v, panelTint: k === "panelTint" ? "#203040" : v.panelTint, barStrength: k === "barStrength" ? 0.4 : v.barStrength,
      transparencyOn: k === "transparencyOn" ? false : v.transparencyOn, bgDir: k === "bgDir" ? "right" : v.bgDir,
      bgEnd: k === "bgEnd" ? "#406080" : v.bgEnd });
    applyEffect(k, v[k] as never, ctxOf(v));
    assert.equal(meta(), colourOf(v, true), `${k} did not repaint the bar`);
  }
  assert.equal(doc().querySelectorAll('meta[name="theme-color"]').length, 1, "one theme-color, never a second");
});

test("edge to edge counts only at phone width: wider, the bar is the page's colour", () => {
  const v = values({ phoneEdgeToEdge: true });
  media.narrow = false;
  applyEffect("phoneEdgeToEdge", true, ctxOf(v));
  assert.equal(meta(), "#0c1020");
});

test("retry: turning the phone across the width line repaints the bar each way, from one listener", () => {
  const v = values({ phoneEdgeToEdge: true });
  media.narrow = true;
  applyEffect("phoneEdgeToEdge", true, ctxOf(v));
  applyEffect("phoneEdgeToEdge", true, ctxOf(v));
  assert.equal(meta(), "#10131f");
  // The registry hooks the width query once per page; it may already be hooked from an earlier test.
  assert.ok(mediaListeners.length <= 1, "a listener per apply would pile up");
});

// ── the pre-paint (the app's restart / a hard reload) ─────────────────────────
const layout = read("app", "layout.tsx");
const script = prepaintScript();

function prepaint(stored: Record<string, string>, m: Media) {
  const w = new JSDOM('<!doctype html><html><head><meta name="theme-color" content="#0c1020"></head><body></body></html>',
    { url: "https://site.test/", runScripts: "outside-only" }).window;
  for (const [k, val] of Object.entries(stored)) w.localStorage.setItem(k, val);
  stubMedia(w as never, m);
  w.eval(script);
  const metas = w.document.querySelectorAll('meta[name="theme-color"]');
  return { cls: w.document.documentElement.classList, metas: metas.length, colour: metas[0]?.getAttribute("content") };
}

test("restart: the installed app opens edge to edge with the top bar's colour before first paint", () => {
  const r = prepaint({}, { standalone: true, narrow: true });
  assert.equal(r.cls.contains("phone-edge"), true);
  assert.equal(r.colour, "#10131f");
  assert.equal(r.metas, 1);
  // Vacuity: the script ran to its end (the emote button, on by default, marks itself on).
  assert.equal(r.cls.contains("chat-emote-btn-on"), true);
});

test("restart: a browser tab is exactly today's — no mark, the page's top colour", () => {
  const r = prepaint({}, { standalone: false, narrow: true });
  assert.equal(r.cls.contains("phone-edge"), false);
  assert.equal(r.colour, "#0c1020");
  const desk = prepaint({}, { standalone: false, narrow: false });
  assert.equal(desk.colour, "#0c1020");
});

test("restart: an explicit off in the installed app keeps the frame, and the bar is the page's colour", () => {
  const r = prepaint({ [ENTRIES.phoneEdgeToEdge.ls]: "0", [ENTRIES.bgStart.ls]: "#050505" }, { standalone: true, narrow: true });
  assert.equal(r.cls.contains("phone-edge"), false);
  assert.equal(r.colour, "#050505");
});

test("restart: the pre-paint's colour equals the registry's for every direction, strength and switch", () => {
  const cases: Array<Record<string, string>> = [];
  for (const dir of BG_DIRS) for (const tr of ["1", "0"]) for (const bs of ["1", "0.35"]) for (const pe of ["1", "0"]) {
    cases.push({ theme_bgStart: "#1a0b2e", theme_bgEnd: "#c0ffee", theme_bgDir: dir, theme_panelTint: "#336699",
      theme_transparencyOn: tr, theme_barStrength: bs, [ENTRIES.phoneEdgeToEdge.ls]: pe });
  }
  for (const c of cases) {
    const v = values({ bgStart: c.theme_bgStart, bgEnd: c.theme_bgEnd, bgDir: c.theme_bgDir as never, panelTint: c.theme_panelTint,
      transparencyOn: c.theme_transparencyOn === "1", barStrength: Number(c.theme_barStrength) });
    const r = prepaint(c, { standalone: false, narrow: true });
    assert.equal(r.colour, colourOf(v, c[ENTRIES.phoneEdgeToEdge.ls] === "1"), JSON.stringify(c));
  }
});

// ── the page itself ──────────────────────────────────────────────────────────
test("one theme-color, written by the layout and updated by the pre-paint; none from the viewport export", () => {
  const src = stripComments(layout);
  const vp = /export const viewport: Viewport = \{([\s\S]*?)\n\};/.exec(src)?.[1] ?? "";
  assert.match(vp, /viewportFit: "cover"/, "viewport export not found");
  assert.doesNotMatch(vp, /themeColor/, "Next would render a second theme-color meta");
  assert.match(src, /<meta name="theme-color" content=\{statusBarColour\(/);
});

test("the manifest's colours come from the default theme, not literals", async () => {
  process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Stream" });
  const m = (await import("../manifest.ts")).default() as unknown as Record<string, string>;
  // The splash and the first frame of the installed app: edge to edge on, untouched theme.
  assert.equal(m.theme_color, colourOf(values(), true));
  assert.equal(m.background_color, PAGE_DEFAULTS.bgEnd);
  assert.doesNotMatch(stripComments(read("app", "manifest.ts")), /#[0-9a-fA-F]{6}/, "a colour literal in the manifest");
});

test("installed app: the shell keeps clear of the clock and the gesture pill; a browser tab gets no inset", () => {
  const css = stripCssComments(read("app", "globals.css"));
  const rule = /@media \(display-mode: standalone\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(rule, /--inset-top:\s*env\(safe-area-inset-top\);/);
  assert.match(rule, /--inset-bottom:\s*env\(safe-area-inset-bottom\);/);
  assert.equal(css.split("--inset-top:").length - 1, 1, "--inset-top is set outside the installed-app rule");
  const view = stripComments(read("app", "components", "StreamView.tsx"));
  assert.match(view, /padding: "max\(var\(--panel-gap, 12px\), var\(--inset-top, 0px\)\) var\(--panel-gap, 12px\) max\(var\(--panel-gap, 12px\), var\(--inset-bottom, 0px\)\)"/);
  // Vacuity: the whole component was read (its last line is the on-demand Donate content).
  assert.match(view.trimEnd(), /const GuestSupportContent = dynamic\([^\n]*\);$/);
});

// ── the corners (task 32b) ───────────────────────────────────────────────────
// Defect (k's phone, installed app, 63566907): with gap and frame at zero the panels met the screen
// edge but kept their rounded corners (Rounded corners on), so a wedge of the page's own colour sat
// in each top corner under the clock. Edge to edge in the installed app is square.
const SQUARE_EDGE = /@media \(display-mode: standalone\) and \(max-width: 607px\) \{\s*([^{}]+)\{\s*border-radius:\s*0 !important;\s*\}\s*\}/;

function squareRule() {
  const css = stripCssComments(read("app", "globals.css"));
  const m = SQUARE_EDGE.exec(css);
  assert.ok(m, "globals.css has no installed-app, phone-width rule squaring the panels");
  return { css, selector: m[1]!.trim() };
}

test("installed app, edge to edge: the panels are square even with Rounded corners on", () => {
  const { selector } = squareRule();
  const w = new JSDOM('<!doctype html><html class="phone-edge"><body><div class="bb-panel bb-chat-panel rounded-bl-xl"></div><div class="bb-panel rounded-tl-xl"></div></body></html>').window;
  const panels = [...w.document.querySelectorAll(".bb-panel")];
  assert.equal(panels.length, 2);
  for (const p of panels) assert.ok(p.matches(selector), `${p.className} is not squared by "${selector}"`);
});

test("edge to edge off: the rule leaves the panels' own corners alone", () => {
  const { selector } = squareRule();
  const w = new JSDOM('<!doctype html><html><body><div class="bb-panel"></div></body></html>').window;
  assert.equal(w.document.querySelector(".bb-panel")!.matches(selector), false);
});

test("a browser tab and the desktop: the squaring lives only in the installed-app, phone-width rule", () => {
  const { css, selector } = squareRule();
  // The same selector nowhere else — outside the query it would square a browser tab too.
  assert.equal(css.split(selector).length - 1, 1, `"${selector}" appears outside the installed-app rule`);
});

test("restart: the installed app with Rounded corners on opens edge to edge, and the square rule matches it", () => {
  const r = prepaint({ theme_roundedCorners: "1" }, { standalone: true, narrow: true });
  assert.equal(r.cls.contains("phone-edge"), true);
  assert.equal(r.cls.contains("panels-square"), false, "rounding is on, so only the edge rule squares the corners");
  const { selector } = squareRule();
  const w = new JSDOM(`<!doctype html><html class="${[...r.cls].join(" ")}"><body><div class="bb-panel"></div></body></html>`).window;
  assert.ok(w.document.querySelector(".bb-panel")!.matches(selector));
});

test("retry: switching edge to edge off and on again takes the corners with it each time", () => {
  const { selector } = squareRule();
  const panel = doc().createElement("div");
  panel.className = "bb-panel";
  doc().body.appendChild(panel);
  try {
    media.narrow = true;
    for (const on of [false, true, false, true]) {
      applyEffect("phoneEdgeToEdge", on, ctxOf(values({ phoneEdgeToEdge: on, roundedCorners: true })));
      assert.equal(panel.matches(selector), on, `edge to edge ${on ? "on" : "off"}`);
    }
  } finally { panel.remove(); }
});
