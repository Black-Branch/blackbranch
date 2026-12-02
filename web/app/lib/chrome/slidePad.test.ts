// Task 99 (k, 2026-11-20): "sliding windows padding should probably not include the side they are
// sliding from" … "that includes corners as well. and the shadow for floating is one thing, but for
// sliding the thing i was talking about is darkening the layer behind it".
//
// Before: Colours › Windows "Sliding window padding" inset the whole window LAYER on all four sides,
// so a window from the composer floated above it with a gap and rounded its seam corners once the
// padding was above 0 (`--win-seam-r`); a window from the top was held off the top the same way. The
// "Sliding window shadow" was a drop shadow drawn above the window.
// After: the side a window slides from is flush and square at every padding and every corner setting;
// the other three sides are padded (the far side's padding comes off the room the window may take,
// through the ceiling); and the same slider darkens the chat BEHIND a sliding window instead.
//
// The boxes here are DERIVED from the real stylesheet: each rule's declarations are read out of
// chrome.css and evaluated (calc/max/min/clamp/var over px and %) for a pane of a given size, so a
// change to the CSS changes these numbers. Headless Chromium measured the same boxes on the real
// stylesheet before and after (round8/task-99-report.md); this is the in-suite pin.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=4G node --test app/lib/chrome/slidePad.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { stripCssComments, stripComments } from "../testSource.ts";
import { prepaintScript } from "../testPrepaint.ts";
import { dom } from "../testDom.ts";
import "../testTsx.ts";

const { ENTRIES } = await import("../settingsRegistry.ts");
const { SECTIONS, filterMenuSections } = await import("../settingsMenu.ts");
const chrome = stripCssComments(readFileSync("app/components/chrome/chrome.css", "utf8"));
const OLD = stripCssComments(readFileSync("app/lib/chrome/fixtures/chrome.6edd2a62.css.txt", "utf8"));
const globals = stripCssComments(readFileSync("app/globals.css", "utf8"));

// ── a small evaluator for the stylesheet's length arithmetic ─────────────────────────────────────
type Vars = Record<string, string>;
/** A length expression in px, `%` resolved against `pct` (the containing block's height). */
function evalLen(src: string, vars: Vars, pct: number): number {
  let i = 0;
  const s = src.trim();
  const ws = () => { while (s[i] === " " || s[i] === "\n") i++; };
  const ident = () => { const m = /^[-a-zA-Z0-9_]+/.exec(s.slice(i)); if (!m) throw new Error(`ident at ${i} in ${s}`); i += m[0].length; return m[0]; };
  const args = (): string[] => {
    // raw comma-separated arguments up to the matching ')'
    const out: string[] = []; let depth = 0; let start = i;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === "(") depth++;
      else if (c === ")") { if (depth === 0) { out.push(s.slice(start, i)); i++; return out; } depth--; }
      else if (c === "," && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
    }
    throw new Error(`unclosed ( in ${s}`);
  };
  const primary = (): number => {
    ws();
    if (s[i] === "(") { i++; const v = sum(); ws(); if (s[i] !== ")") throw new Error(`) expected in ${s}`); i++; return v; }
    if (s[i] === "-" && !/[0-9.]/.test(s[i + 1] ?? "")) { i++; return -primary(); }
    const num = /^-?[0-9]*\.?[0-9]+(px|%)?/.exec(s.slice(i));
    if (num) { i += num[0].length; const n = parseFloat(num[0]); return num[1] === "%" ? (n / 100) * pct : n; }
    const name = ident();
    if (s[i] !== "(") throw new Error(`function expected after ${name} in ${s}`);
    i++;
    const a = args();
    if (name === "var") {
      const v = vars[a[0]!.trim()];
      if (v !== undefined) return evalLen(v, vars, pct);
      if (a[1] !== undefined) return evalLen(a.slice(1).join(","), vars, pct);
      throw new Error(`unset ${a[0]} in ${s}`);
    }
    const n = a.map((x) => evalLen(x, vars, pct));
    if (name === "calc") return n[0]!;
    if (name === "max") return Math.max(...n);
    if (name === "min") return Math.min(...n);
    if (name === "clamp") return Math.max(n[0]!, Math.min(n[1]!, n[2]!));
    throw new Error(`unknown function ${name}`);
  };
  const product = (): number => {
    let v = primary();
    for (;;) { ws(); if (s[i] === "*") { i++; v *= primary(); } else if (s[i] === "/") { i++; v /= primary(); } else return v; }
  };
  const sum = (): number => {
    let v = product();
    for (;;) { ws(); if (s[i] === "+" && s[i + 1] === " ") { i++; v += product(); } else if (s[i] === "-" && s[i + 1] === " ") { i++; v -= product(); } else return v; }
  };
  const v = sum();
  ws();
  if (i !== s.length) throw new Error(`trailing input at ${i} in ${s}`);
  return v;
}

/** The declarations of ONE rule, by its exact selector text (a block or a one-line rule). */
function rule(selector: string, css: string = chrome): Record<string, string> {
  const at = css.indexOf(`  ${selector} {`);
  assert.ok(at >= 0, `chrome.css has no rule \`${selector}\``);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  const out: Record<string, string> = {};
  for (const d of body.split(";")) {
    const c = d.indexOf(":");
    if (c > 0) out[d.slice(0, c).trim()] = d.slice(c + 1).trim();
  }
  return out;
}

const PANEL = ".chrome-window-panel";
const TOP = '.chrome-window-panel[data-from="top"]';
/** Each window state's rules, in cascade order (later wins: the stylesheet's own order, pinned
 *  by windowFromTop / slideBothWays). */
const STATES = {
  "bottom fit": [PANEL],
  "bottom task": [PANEL, '.chrome-window-panel[data-kind="task"]'],
  "bottom cap": [PANEL, '.chrome-window-panel[data-detent="cap"]'],
  "bottom parked": [PANEL, '.chrome-window-panel[data-detent="free"]'],
  "bottom lifting": [PANEL, '.chrome-window-panel[data-kind="task"]', ".chrome-window-panel[data-lifting]"],
  "top fit": [PANEL, TOP],
  "top task": [PANEL, TOP, '.chrome-window-panel[data-from="top"][data-kind="task"]'],
  "top cap": [PANEL, TOP, '.chrome-window-panel[data-from="top"]:is([data-pull], [data-size])', '.chrome-window-panel[data-from="top"][data-size="cap"]'],
  "top fill": [PANEL, TOP, '.chrome-window-panel[data-from="top"][data-kind="task"]', '.chrome-window-panel[data-from="top"][data-fill]', '.chrome-window-panel[data-from="top"][data-kind="task"][data-fill]'],
} as const;
type State = keyof typeof STATES;

type Box = { l: number; t: number; r: number; b: number };
type Pane = { w: number; h: number; pad: number; kb?: number; above?: number; content?: number };

/** The layer's box in the pane (its `inset`), and the ceiling it declares. */
function layerOf(p: Pane, css: string = chrome) {
  const vars: Vars = { "--win-slide-pad": `${p.pad}px`, "--kb-lift": `${p.kb ?? 0}px`, "--pane-ceiling-rise": "0px", "--pane-chrome-above": `${p.above ?? 0}px` };
  const L = rule(".chrome-window-layer", css);
  const parts = splitTop(L.inset!).map((x) => evalLen(x, vars, 0));
  const [t, r, b, l] = parts.length === 1 ? [parts[0]!, parts[0]!, parts[0]!, parts[0]!]
    : parts.length === 2 ? [parts[0]!, parts[1]!, parts[0]!, parts[1]!]
    : parts.length === 3 ? [parts[0]!, parts[1]!, parts[2]!, parts[1]!] : parts as [number, number, number, number];
  const box: Box = { l, t, r: p.w - r, b: p.h - b };
  const ceiling = evalLen(L["--pane-ceiling"]!, vars, 0);
  return { box, ceiling, vars: { ...vars, "--pane-ceiling": `${ceiling}px` } };
}
/** Split a shorthand on spaces at depth 0. */
function splitTop(v: string): string[] {
  const out: string[] = []; let depth = 0; let cur = "";
  for (const c of v) {
    if (c === "(") depth++; if (c === ")") depth--;
    if (c === " " && depth === 0) { if (cur) out.push(cur); cur = ""; } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

/** The panel's box in the PANE, for one state, with `content` px of content (its natural height). */
function panelBox(state: State, p: Pane, css: string = chrome): { box: Box; radius: string; decls: Record<string, string> } {
  const { box: L, vars } = layerOf(p, css);
  const d: Record<string, string> = {};
  for (const sel of STATES[state]) Object.assign(d, rule(sel, css));
  const lh = L.b - L.t, lw = L.r - L.l;
  const v: Vars = { ...vars };
  for (const [k, x] of Object.entries(d)) if (k.startsWith("--")) v[k] = x;
  const len = (k: string) => (d[k] === undefined || d[k] === "auto" || d[k] === "none" ? null : evalLen(d[k]!, v, lh));
  const lenX = (k: string) => (d[k] === undefined || d[k] === "auto" ? null : evalLen(d[k]!, v, lw));
  const maxH = len("max-height") ?? Infinity;
  const h = Math.min(maxH, len("height") ?? p.content ?? 200);
  const top = len("top");
  const bottom = len("bottom");
  const t = top !== null ? top : lh - (bottom ?? 0) - h;
  const left = lenX("left") ?? 0, right = lenX("right") ?? 0;
  return { box: { l: L.l + left, t: L.t + t, r: L.l + lw - right, b: L.t + t + h }, radius: d["border-radius"] ?? "", decls: d };
}

const PHONE = { w: 390, h: 600 };
const KB = { kb: 300, above: 50 }; // a 300px keyboard under a 50px tab bar: a raw ceiling of 250
const PADS = [0, 12, 32];

// ── the boxes ─────────────────────────────────────────────────────────────────────────────────────

test("the layer is the whole pane at every padding: its clip edges are the composer seam and the pane's top", () => {
  for (const pad of PADS) {
    const { box } = layerOf({ ...PHONE, pad });
    assert.deepEqual(box, { l: 0, t: 0, r: 390, b: 600 }, `pad ${pad}`);
  }
});

test("a window from the composer MEETS it at every padding, and is padded on the other three sides", () => {
  for (const pad of PADS) for (const lift of [{}, KB]) {
    const p = { ...PHONE, pad, ...lift };
    const raw = (lift as { kb?: number }).kb ? 250 : 0;
    for (const s of ["bottom fit", "bottom task", "bottom cap", "bottom parked"] as const) {
      const { box } = panelBox(s, p);
      assert.equal(box.b, 600, `${s} pad ${pad}: flush on the composer`);
      assert.equal(box.l, pad, `${s} pad ${pad}: left padded`);
      assert.equal(box.r, 390 - pad, `${s} pad ${pad}: right padded`);
    }
    for (const s of ["bottom task", "bottom cap", "bottom parked"] as const)
      assert.equal(panelBox(s, p).box.t, raw + pad, `${s} pad ${pad}: the far side sits the padding under the ceiling`);
    const tall = panelBox("bottom fit", { ...p, content: 3000 }).box;
    assert.equal(tall.t, raw + pad, `a tall content-fit window stops the padding under the ceiling (pad ${pad})`);
    assert.equal(panelBox("bottom fit", { ...p, content: 200 }).box.t, 400, "a short one is its content tall");
  }
});

test("a window from the top MEETS the edge it drops from, and is padded left, right and at the far (bottom) side", () => {
  for (const pad of PADS) for (const lift of [{}, KB]) {
    const p = { ...PHONE, pad, ...lift };
    const raw = (lift as { kb?: number }).kb ? 250 : 0;
    for (const s of ["top fit", "top task", "top cap", "top fill"] as const) {
      const { box } = panelBox(s, p);
      assert.equal(box.t, raw, `${s} pad ${pad}: flush on the edge it drops from (the ceiling)`);
      assert.equal(box.l, pad, `${s} pad ${pad}`);
      assert.equal(box.r, 390 - pad, `${s} pad ${pad}`);
    }
    assert.equal(panelBox("top cap", p).box.b, 600 - pad, `pulled to the full pane it stops the padding above the composer (pad ${pad})`);
    assert.equal(panelBox("top fill", p).box.b, 600 - pad, `filled, the same (pad ${pad})`);
    // The clear strip at rest: 30 % of the visible room, clamped to [96, 240]; the far padding comes off that room.
    const room = 600 - raw - pad;
    const strip = Math.max(96, Math.min(room * 0.3, 240));
    assert.equal(panelBox("top fit", { ...p, content: 3000 }).box.b, 600 - pad - strip, `a tall top window stops at the clear strip (pad ${pad})`);
    assert.ok(Math.abs(panelBox("top task", p).box.b - (raw + (room - strip) / 2)) < 1e-9, `a top task opens at half (pad ${pad})`);
  }
});

test("the keyboard hold keeps the box at the ceiling plus the padding, as tall as the pane, overhanging the composer", () => {
  for (const pad of PADS) {
    const { box } = panelBox("bottom lifting", { ...PHONE, pad, ...KB });
    assert.equal(box.t, 250 + pad);
    assert.ok(box.b >= 600, "the held box still reaches the composer — no seam gap while it eases");
  }
});

test("padding 0 is today's geometry, to the pixel: every state against 6edd2a62's own stylesheet", () => {
  // fixtures/chrome.6edd2a62.css.txt is `git show 6edd2a62:web/app/components/chrome/chrome.css`, byte
  // for byte — the stylesheet before task 99. The same evaluator reads both, so a difference here is a
  // difference in the CSS. (Headless Chromium on the real stylesheets agreed: 44 cases, 0 differences.)
  let cases = 0;
  for (const s of Object.keys(STATES) as State[]) for (const lift of [{}, KB]) for (const content of [202, 3000]) for (const pane of [PHONE, { w: 360, h: 820 }]) {
    const p = { ...pane, pad: 0, content, ...lift };
    assert.deepEqual(panelBox(s, p).box, panelBox(s, p, OLD).box, `${s} ${JSON.stringify(p)}`);
    cases++;
  }
  assert.deepEqual(layerOf({ ...PHONE, pad: 0 }).box, layerOf({ ...PHONE, pad: 0 }, OLD).box);
  assert.equal(layerOf({ ...PHONE, pad: 0, ...KB }).ceiling, layerOf({ ...PHONE, pad: 0, ...KB }, OLD).ceiling);
  assert.equal(cases, 9 * 2 * 2 * 2, "vacuity: every state ran");
  // The fixture really is the old rule, not a copy of the new one.
  assert.match(OLD, /inset: var\(--win-slide-pad, 0px\);/);
  assert.match(OLD, /--win-seam-r/);
});

test("the ceiling arithmetic: the raw ceiling (floored at 0) plus the padding, read by paneCap as the room a window may take", () => {
  for (const pad of PADS) {
    assert.equal(layerOf({ ...PHONE, pad }).ceiling, pad, "no keyboard: just the padding");
    assert.equal(layerOf({ ...PHONE, pad, ...KB }).ceiling, 250 + pad);
    assert.equal(layerOf({ ...PHONE, pad, kb: 20, above: 50 }).ceiling, pad, "a keyboard smaller than the bar above: floored at 0, then the padding");
  }
  // paneCap (panelFollow.ts) = the layer's height − --pane-ceiling, which is the room both pulls travel.
  const follow = stripComments(readFileSync("app/lib/chrome/panelFollow.ts", "utf8"));
  assert.match(follow, /return layer\.getBoundingClientRect\(\)\.height - ceiling;/);
});

// ── the corners ───────────────────────────────────────────────────────────────────────────────────

test("the side a window slides from is square at every padding and every corners setting; the far side follows the setting", () => {
  assert.equal(panelBox("bottom fit", { ...PHONE, pad: 32 }).radius, "var(--win-radius) var(--win-radius) 0 0");
  assert.equal(panelBox("top fit", { ...PHONE, pad: 32 }).radius, "0 0 var(--win-radius) var(--win-radius)");
  assert.doesNotMatch(chrome, /--win-seam-r/, "no seam radius that padding could switch on");
});

// ── the darkening behind (k: "for sliding … darkening the layer behind it") ─────────────────────

test("the darkening covers only what the pane itself shows: the layer's own box, occluded with the pane by the chrome above a lifted pane", () => {
  // Review finding 1 (task 99) expected the darkening to wash the video column's lower bar with the
  // keyboard up, because the layer reaches above the visible pane by the ceiling. Forced on the pair
  // (kb-open + the lift's own transform and --kb-lift, the darkening painted opaque red): the red stops
  // at the video column's bottom edge. The darkening is inside the lifted chat panel, which is ONE
  // stacking context while lifted, below the column's z-index 12 and its opaque backing — so it is
  // hidden exactly where the pane's own messages are hidden. Starting it at the ceiling instead was
  // measured too: the ceiling jumps at the keyboard commit while the lift eases over --anim-default, so
  // every keyboard open showed an UNDARKENED strip of messages (~136 px at 60 ms) under the column.
  const dim = rule(".chrome-window-layer::before");
  assert.equal(dim.inset, "0", "the layer's own box: every pixel of it that shows is the pane's own content");
  assert.equal(dim.top, undefined, "no ceiling-tracking top: it would open a strip on every keyboard open");
  assert.equal(dim.transform, undefined);
  const col = globals.search(/\.bb-video-col \{\s*position: relative;\s*z-index: 12;\s*background: var\(--bg-page\);/);
  assert.ok(col > 0, "the column above a lifted chat panel is opaque and above it — what hides the panel's top, the darkening included");
  assert.ok(globals.lastIndexOf("@media (max-width: 767px)", col) > globals.lastIndexOf("}\n}", col), "…in the phone block");
});

test("the darkening sits UNDER every window, never over one", () => {
  // ::before is painted before the layer's children; with no z-index of its own it stays below every
  // positioned window in the same layer (tree order), and the window sets none that could go under it.
  assert.ok(!/::after/.test(chrome.slice(chrome.indexOf(".chrome-window-layer::"), chrome.indexOf(".chrome-window-layer::") + 40)));
  assert.equal(rule(".chrome-window-layer::before")["z-index"], undefined);
  assert.equal(rule(PANEL)["z-index"], undefined);
  assert.equal(rule(PANEL).position, "absolute");
  // :has() looks at the layer's DIRECT children, and a window is portalled straight into the layer.
  assert.ok(chrome.includes(".chrome-window-layer:has(> .chrome-window-panel:not([data-closing]))::before"), "direct-child :has()");
  const win = stripComments(readFileSync("app/components/chrome/Window.tsx", "utf8"));
  const portal = win.slice(win.lastIndexOf("return createPortal(\n    <div ref={setPanel}"));
  const body = portal.slice(0, portal.indexOf("\n}\n"));
  assert.ok(body.startsWith("return createPortal(\n    <div ref={setPanel}"), "the portal's root element is the window");
  assert.ok(/className="([^"]*)"/.exec(body)?.[1] === "chrome-window chrome-window-panel", "…the panel itself (its first className)");
  assert.ok(body.endsWith("</div>,\n    target\n  );"), "…portalled into `target`, the layer, as its direct child");
});

test("slider at 0: no darkening box exists at all — nothing to paint, composite or transition", () => {
  const off = rule("html.win-dim-off .chrome-window-layer::before");
  assert.equal(off.content, "none", "no pseudo-element is generated");
  const e = ENTRIES.winSlideShadow;
  const html = dom.window.document.documentElement;
  const ctx = { get: () => undefined } as never;
  e.effect!(0 as never, ctx);
  assert.ok(html.classList.contains("win-dim-off"), "0 turns it off");
  e.effect!(1 as never, ctx);
  assert.ok(!html.classList.contains("win-dim-off"), "anything above 0 turns it back on");
  e.effect!(0.01 as never, ctx);
  assert.ok(!html.classList.contains("win-dim-off"));
  // Before paint, too.
  for (const [stored, off] of [["0", true], ["1", false], [null, false]] as const) {
    const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
    if (stored !== null) w.localStorage.setItem("theme_winSlideShadow", stored);
    w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
    w.eval(prepaintScript());
    assert.equal(w.document.documentElement.classList.contains("win-dim-off"), off, `pre-paint, stored ${stored}`);
  }
});

test("a sliding window has no drop shadow; floating windows keep theirs", () => {
  const panel = rule(PANEL);
  assert.equal(panel["box-shadow"], undefined, "the old drop shadow of a sliding window is gone");
  assert.doesNotMatch(globals, /--win-slide-shadow:/);
  assert.match(globals, /\.glass:is\(\.chrome-window-floating, \.chrome-window-dialog\) \{[^}]*box-shadow: var\(--win-float-shadow\);/);
});

test("the chat behind a sliding window darkens: ONE layer per pane, opacity only, behind the window, never catching a press", () => {
  const layer = rule(".chrome-window-layer");
  assert.equal(layer["pointer-events"], "none", "the layer (and so its ::before, which inherits) never takes a press");
  const dim = rule(".chrome-window-layer::before");
  assert.equal(dim.content, '""');
  assert.equal(dim.position, "absolute");
  assert.equal(dim.inset, "0", "side to side and down to the seam — never the composer, which is outside the layer");
  assert.equal(dim.background, "var(--win-slide-dim)");
  assert.equal(dim.opacity, "0", "nothing open: nothing darkened");
  assert.equal(dim.transition, "opacity var(--anim-default) var(--anim-ease)", "it fades with the window, on the window's own tokens");
  assert.equal(dim["pointer-events"], undefined, "it does not turn presses back on");
  assert.ok(!/backdrop-filter|filter:/.test(Object.keys(dim).join(" ")), "no blur of its own");
  // On while a window is open in THIS layer, off as soon as it starts closing.
  assert.equal(rule(".chrome-window-layer:has(> .chrome-window-panel:not([data-closing]))::before").opacity, "1");
  // Reduced motion: no fade.
  const rm = chrome.slice(chrome.lastIndexOf("@media (prefers-reduced-motion: reduce)", chrome.indexOf(".chrome-window-layer::before { transition: none; }")));
  assert.ok(rm.startsWith("@media (prefers-reduced-motion: reduce)") && rm.includes(".chrome-window-layer::before { transition: none; }"));
  // The strength: the slider's k times a base alpha, capped at 1; k = 0 is no darkening at all.
  const m = /--win-slide-dim: rgb\(0 0 0 \/ min\(1, calc\(([0-9.]+) \* var\(--win-slide-dim-k\)\)\)\);/.exec(globals);
  assert.ok(m, "the darkness token");
  const base = parseFloat(m[1]!);
  assert.ok(base > 0 && base * 2 <= 1, "the slider's 200 % stays a darkening, not a black-out");
  assert.match(globals, /--win-slide-dim-k: 1;/);
});

test("the setting: same key, same slider, now the darkness; its words say so; the pre-paint restores it", () => {
  const e = ENTRIES.winSlideShadow;
  assert.equal(e.ls, "theme_winSlideShadow", "the stored key does not change");
  const c = e.control as { label: string; min: number; max: number };
  assert.equal(c.min, 0);
  assert.equal(c.max, 200);
  assert.doesNotMatch(c.label, /shadow/i, "it is not a shadow any more");
  assert.match(c.label, /dim|dark/i);
  assert.doesNotMatch((ENTRIES.winFloatShadow.control as { label: string }).label, /dim|dark/i, "the floating one keeps its words");
  // Re-pinned by task 101: the Windows group's hint line is gone (no explainer text in the product);
  // the slider's label says what it does.
  assert.ok(!("hint" in (SECTIONS.find((s) => s.title === "Windows" && s.tab === "colours") ?? {})), "no hint line");
  // Searching Settings for the old word still finds it (a search word, not the label).
  const found = filterMenuSections(SECTIONS, "shadow", (k) => (ENTRIES[k].control as { label: string }).label, () => true)
    .flatMap((sec) => sec.items.map((it) => it.key));
  assert.ok(found.includes("winSlideShadow"), `"shadow" finds the dim slider: ${found.join(",")}`);
  assert.ok(found.includes("winFloatShadow"));
  // The pre-paint and the hydrator write the same property.
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
  w.localStorage.setItem("theme_winSlideShadow", "0");
  w.localStorage.setItem("theme_winSlidePad", "12");
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(prepaintScript());
  const el = w.document.documentElement;
  assert.equal(el.style.getPropertyValue("--win-slide-dim-k"), "0", "restored before paint: no darkening");
  assert.equal(el.style.getPropertyValue("--win-slide-pad"), "12px");
  // …and the restored padding gives the padded box from the first frame.
  const pad = parseFloat(el.style.getPropertyValue("--win-slide-pad"));
  assert.deepEqual(panelBox("bottom task", { ...PHONE, pad }).box, { l: 12, t: 12, r: 378, b: 600 });
});

test("vacuity anchor: the stylesheet was read to its end", () => {
  assert.ok(chrome.trimEnd().endsWith("}"));
  assert.ok(evalLen("calc(100% - max(0px, calc(10px - 4px)) - 2px)", {}, 100) === 92, "the evaluator itself");
});
