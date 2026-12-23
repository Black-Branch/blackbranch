// Ticket #256 (task 64, ROADMAP 35): "the home tab / forum card background color has no customization
// options". Colours › Cards › Card colour paints Home's cards and the forum's posts (the decided "one
// card style": widgets + forum posts share a fill, settings-reorg round 4). Empty = today's look (each
// keeps its translucent fill). A picked colour is the card's fill, and the text on it is the card scope
// of the readable-text rule (textInk.ts; its own grid lives in textInk.test.ts): here, that the card
// wires into it, that every rung reads on a run of cards, and that a reload paints what the hydrator does.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/cardColour.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { dom, resetStorage } from "./testDom.ts";
import "./testTsx.ts";
import { stripComments, stripCssComments } from "./testSource.ts";
import { prepaintScript } from "./testPrepaint.ts";

const { ENTRIES, DEFAULTS, applyEffect, readValues, LOOK_KEYS } = await import("./settingsRegistry.ts");
const { SECTIONS, OVERLAY_KEYS } = await import("./settingsMenu.ts");

const web = process.cwd();
const read = (rel: string) => readFileSync(join(web, rel), "utf8");
const html = () => dom.window.document.documentElement;
const ctx = { get: <K extends keyof typeof DEFAULTS>(k: K) => DEFAULTS[k] };
const css = stripCssComments(read("app/globals.css"));

test.beforeEach(() => {
  resetStorage();
  html().removeAttribute("style");
  html().className = "";
});

// ── the defect ────────────────────────────────────────────────────────────────
test("the defect: Home's cards and the forum's posts are cards a setting can paint", async () => {
  // A Home card, rendered: its look is a Card (bb-card), the own card's open state included.
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { Widget } = await import("../features/home/widgets/Widget.tsx");
  const places = ["1 / 1 / span 2 / span 1", "1 / 1 / span 2 / span 1", "1 / 1 / span 2 / span 1", "1 / 1 / span 2 / span 1"] as const;
  for (const bare of [false, true]) {
    const card = renderToStaticMarkup(createElement(Widget, { id: "news", title: "News", name: "News", places, bare } as Parameters<typeof Widget>[0], "body"));
    assert.match(card, /^<section data-widget="news"[^>]*><section class="chrome-card bb-card"/, bare ? "the own card" : "the Home card");
  }
  const post = stripComments(read("app/components/forum/PostCard.tsx"));
  assert.match(post, /className=\{`bb-card group\/post /, "the forum post in the list");
  // The opened post (ThreadView) is a Card: every Card wears bb-card (cards.render.test.ts).
  assert.match(post, /\}\s*$/, "vacuity anchor");
});

// ── the registry ──────────────────────────────────────────────────────────────
const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");
test("Card colour: empty by default, restored before paint, a look key; Default shows today's card", () => {
  assert.equal(ENTRIES.cardColor.ls, "theme_cardColor");
  assert.equal(DEFAULTS.cardColor, "");
  assert.equal(ENTRIES.cardColor.prePaint, true);
  assert.ok(LOOK_KEYS.includes("cardColor"));
  assert.ok(!OVERLAY_KEYS.has("cardColor"), "the /chat window has no cards");
  const c = ENTRIES.cardColor.control;
  assert.ok(c.kind === "color");
  assert.equal(c.label, "Card color");
  // The swatch shown while it is empty: the Home card's own fill (white at surface-2) over the page's
  // first background colour — derived from the two tokens, not picked by eye.
  const a = Number(/--color-surface-2:\s*rgb\(255 255 255 \/ ([\d.]+)\);/.exec(css)![1]);
  const bg = /--bg-body-start:\s*#([0-9a-f]{6});/i.exec(css)![1]!;
  const over = [0, 2, 4].map((i) => 255 * a + parseInt(bg.slice(i, i + 2), 16) * (1 - a));
  assert.equal(c.defaultHex, "#" + over.map(hex).join(""));
  const g = SECTIONS.find((s) => s.title === "Cards");
  assert.equal(g?.tab, "colours");
  assert.deepEqual(g?.items.map((i) => i.key), ["cardColor"]);
  // Re-pinned by task 101: the group carries no hint line (no explainer text in the product).
  assert.ok(!("hint" in (g ?? {})), "no hint line");
  const order = SECTIONS.filter((s) => s.tab === "colours").map((s) => s.title);
  assert.equal(order[order.indexOf("Panel colors") + 1], "Cards");
});

test("the effect: a colour writes the fill, marks <html> and gives the card its own text; empty or junk is today's card", () => {
  applyEffect("cardColor", "#f5efe0", ctx);
  assert.equal(html().style.getPropertyValue("--card-bg"), "#f5efe0");
  assert.equal(html().classList.contains("card-custom"), true);
  assert.equal(html().style.getPropertyValue("--ink-card"), "#000000", "a light card reads with dark text");
  assert.equal(html().style.getPropertyValue("--ink-card-on-accent").length, 7, "the label on a selected (ink) fill");
  applyEffect("cardColor", "#1b2a4a", ctx);
  assert.equal(html().style.getPropertyValue("--ink-card"), "#ffffff", "a dark card reads with light text");
  for (const v of ["", "rgb(1,2,3)", "#12"]) {
    applyEffect("cardColor", "#1b2a4a", ctx);
    applyEffect("cardColor", v, ctx);
    assert.equal(html().classList.contains("card-custom"), false, `${JSON.stringify(v)}: today's card`);
    assert.equal(html().style.getPropertyValue("--card-bg"), "");
    assert.equal(html().style.getPropertyValue("--ink-card"), "", "no card scope without a card colour");
  }
});

// ── the stylesheet: the ladder inside a painted card ─────────────────────────
const fill = /html\.card-custom \.bb-card \{([^}]*)\}/.exec(css)?.[1] ?? "";
const rule = /html\.ink-on\.card-custom :is\(\.bb-card, \.bb-card \.bg-canvas\) \{([^}]*)\}/.exec(css)?.[1] ?? "";
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c: number[]) => {
  const l = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
};
const contrast = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

test("the fill and the ladder: the card is its colour; its text is the card scope of the one readable-text rule", () => {
  assert.match(fill, /background-color: var\(--card-bg\);/);
  for (const r of ["strong", "heading", "body", "body-dim", "secondary", "muted", "faint", "accent", "on-accent"])
    assert.match(rule, new RegExp(`--color-${r}: var\\(--ink-card-${r}\\);`), r);
  // The canvas colour is the label on the Leaderboard's chosen chip (bg-strong + text-canvas) and the
  // cutout ring round a status dot: inside a card it is the card's own fill.
  assert.match(rule, /--color-canvas: var\(--card-bg\);/);
  const boards = stripComments(read("app/features/home/widgets/BoardsWidget.tsx"));
  assert.match(boards, /bg-strong text-canvas/, "the chip this guards is still drawn this way");
  for (const [n, a] of [["surface-1", 4], ["surface-2", 7], ["surface-3", 12], ["surface-4", 18], ["surface-5", 30], ["edge", 8], ["edge-strong", 22], ["edge-bright", 40]] as const) {
    assert.match(rule, new RegExp(`--color-${n}: color-mix\\(in srgb, var\\(--ink-card\\) ${a}%, transparent\\);`), n);
    const site = new RegExp(`--color-${n}:\\s*rgb\\(255 255 255 / 0?\\.${String(a).padStart(2, "0")}\\);`);
    assert.match(css, site, `${n}: the site's own alpha is ${a}%`);
  }
});

test("contrast: on light, dark and mid-tone cards every reading rung clears 4.5:1, faint 3:1, and the chip label reads", () => {
  for (const card of ["#f5efe0", "#ffffff", "#fde68a", "#e0f2fe", "#1b2a4a", "#000000", "#3b0764", "#14532d", "#7f1d1d", "#0c4a6e", "#a7f3d0", "#fbcfe8", "#777777", "#2277d3", "#808080"]) {
    applyEffect("cardColor", card, ctx);
    const v = (r: string) => rgb(html().style.getPropertyValue(`--ink-card-${r}`));
    for (const r of ["strong", "heading", "body", "body-dim", "secondary", "muted", "accent"]) {
      const c = contrast(v(r), rgb(card));
      assert.ok(c >= 4.5, `${card}: ${r} at ${c.toFixed(2)}:1`);
    }
    assert.ok(contrast(v("faint"), rgb(card)) >= 3, `${card}: faint`);
    assert.ok(contrast(v("on-accent"), v("strong")) >= 4.5, `${card}: the chosen chip's label`);
  }
});

// ── the pre-paint restore (a reload) ──────────────────────────────────────────
const script = prepaintScript();
function prepaint(stored: Record<string, string>): HTMLElement {
  const w = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://site.test/", runScripts: "outside-only" }).window;
  for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, v);
  w.matchMedia = (() => ({ matches: false, media: "", addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  w.eval(script);
  return w.document.documentElement as unknown as HTMLElement;
}

test("restart: a reload paints the card colour and its ink before first paint; nothing stored paints today's card", () => {
  const on = prepaint({ theme_cardColor: "#f5efe0" });
  assert.equal(on.style.getPropertyValue("--card-bg"), "#f5efe0");
  assert.equal(on.style.getPropertyValue("--ink-card"), "#000000");
  assert.equal(on.classList.contains("card-custom"), true);
  for (const stored of [{} as Record<string, string>, { theme_cardColor: "" }, { theme_cardColor: "rgb(1,2,3)" }, { theme_cardColor: "#zzzzzz" }]) {
    const off = prepaint(stored);
    assert.equal(off.classList.contains("card-custom"), false, JSON.stringify(stored));
    assert.equal(off.style.getPropertyValue("--card-bg"), "");
  }
  assert.equal(prepaint({}).classList.contains("chat-emote-btn-on"), true, "vacuity: the script ran to its end");
});

test("RESTART: the first paint and the hydrator agree on every colour, so a reload never flips the ink", () => {
  for (let v = 0; v <= 255; v += 15) for (const tone of [[v, v, v], [v, 255 - v, 128], [255, v, 0]]) {
    const c = "#" + tone.map(hex).join("");
    const painted = prepaint({ theme_cardColor: c });
    html().removeAttribute("style"); html().className = "";
    dom.window.localStorage.setItem("theme_cardColor", c);
    applyEffect("cardColor", readValues().cardColor, ctx);
    for (const r of ["", "-strong", "-muted", "-faint", "-on-accent"])
      assert.equal(html().style.getPropertyValue(`--ink-card${r}`), painted.style.getPropertyValue(`--ink-card${r}`), c + r);
    assert.ok(painted.style.getPropertyValue("--ink-card-muted"), "vacuity: the first paint wrote the card's text");
    assert.equal(html().classList.contains("card-custom"), painted.classList.contains("card-custom"), c);
  }
});

test("RETRY: light, dark, back to today's card — twice over, each lands where it says", () => {
  for (const round of [1, 2]) {
    applyEffect("cardColor", "#ffffff", ctx);
    assert.equal(html().style.getPropertyValue("--ink-card"), "#000000", `round ${round}`);
    applyEffect("cardColor", "#000000", ctx);
    assert.equal(html().style.getPropertyValue("--ink-card"), "#ffffff", `round ${round}`);
    applyEffect("cardColor", "", ctx);
    assert.equal(html().classList.contains("card-custom"), false, `round ${round}`);
  }
  assert.ok(css.trim().endsWith("}"), "vacuity anchor: globals.css read to its end");
});
