// Ticket #256 (task 64, ROADMAP 35): "some fonts have no customization or scaling options".
// Every text surface belongs to one scale. Chat text and Community text existed; two join them:
//   • Pages (Text › Pages): Home, Forums, News, VODs and the Stream tab — a Font and a Text size in %,
//     100 % = today's look on every page (Home and the Stream tab drew fixed sizes no setting reached;
//     News, VODs and Forums follow the message text and now also take the page %).
//     The Community's own lists and panels (member list, threads, pins, search) are on the page scale
//     too; its messages keep the chat's scale.
//   • Windows & menus (Text › Windows & menus): every chrome Window (Settings, Mod, Admin, profile
//     cards, DM windows, …), every menu, and the cards and popovers drawn outside a window (the member
//     card, the composer's popovers, the small pickers) — a Font and a Text size in %. The messages
//     inside a window keep the chat's own scale.
// Mechanism (one rule, no per-file sizes): inside a scope, Tailwind's text steps are re-declared as
// their base × the scope's factor (--ui-k), so every `text-xs`… under it follows. The bases are
// DERIVED here from Tailwind's own theme and the site's @theme, never retyped.
// The registry effects and the REAL pre-paint script both run here (jsdom); what jsdom cannot do is
// lay text out, which the look run measures (task-64-shots).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/textScales.test.ts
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
const { SECTIONS, OVERLAY_KEYS, WINDOW_ONLY_KEYS } = await import("./settingsMenu.ts");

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
test("the defect: every page's root is in the page scope, so a setting reaches its fixed sizes", () => {
  const roots: [string, RegExp][] = [
    ["app/features/home/HomeView.tsx", /className=\{?[`"][^`"]*\bpage-text-scope\b/],
    ["app/features/stream/StreamTab.tsx", /className="[^"]*\bpage-text-scope\b[^"]*" data-stream-tab/],
    ["app/components/FeedPanel/index.tsx", /className="h-full flex flex-col overflow-hidden page-text-scope"/],
    ["app/components/VodList.tsx", /className="absolute inset-0 overflow-y-auto no-scrollbar page-text-scope"/],
    ["app/features/forums/ForumsTab.tsx", /className="h-full min-h-0 mx-scope page-text-scope"/],
    ["app/features/community/MatrixView.tsx", /" matrix-entrance mx-scope"/],
  ];
  for (const [f, re] of roots) {
    const src = stripComments(read(f));
    assert.match(src, re, `${f}: the page's root does not carry .page-text-scope`);
    assert.match(src, /\}\s*$/, `${f}: vacuity anchor`);
  }
});

test("the defect: the cards and popovers drawn outside a window are in the window scope", () => {
  const roots: [string, RegExp][] = [
    ["app/components/MemberCard.tsx", /createPortal\(\s*<div ref=\{cardRef\} className="window-text-scope fixed /],
    ["app/components/ComposerPopover.tsx", /createPortal\(\s*<div\s+ref=\{innerRef\}\s+className=\{`window-text-scope fixed /],
    ["app/components/FloatingPicker.tsx", /createPortal\(\s*<div\s+ref=\{menuRef\}\s+className="window-text-scope fixed /],
  ];
  for (const [f, re] of roots) {
    const src = stripComments(read(f));
    assert.match(src, re, `${f}: the portal root does not carry .window-text-scope`);
    assert.match(src, /\}\s*$/, `${f}: vacuity anchor`);
  }
});

// ── the registry ──────────────────────────────────────────────────────────────
test("four settings, each today's look by default, all restored before paint and carried by looks", () => {
  const want = {
    pageFont: ["shell_pageFont", "inherit", "font"],
    pageSize: ["shell_pageSize", 1, "slider"],
    windowFont: ["shell_windowFont", "inherit", "font"],
    windowSize: ["shell_windowSize", 1, "slider"],
  } as const;
  for (const [k, [ls, def, kind]] of Object.entries(want)) {
    const key = k as keyof typeof want;
    assert.equal(ENTRIES[key].ls, ls, key);
    assert.equal(DEFAULTS[key], def, `${key}: the default is today's look`);
    assert.equal(ENTRIES[key].control.kind, kind, key);
    assert.equal(ENTRIES[key].prePaint, true, `${key}: restored before paint, or a reload flashes the usual size`);
    assert.ok(LOOK_KEYS.includes(key), `${key}: saved looks, house looks and Reset carry it`);
    assert.ok(!OVERLAY_KEYS.has(key) && !WINDOW_ONLY_KEYS.has(key), `${key}: the /chat window has no pages or windows`);
  }
  // Percent of the usual, like the other site sizes (task 61's units): 80 %–200 % pages, 80 %–150 % windows
  // (a window has a fixed width; past 150 % its labels only truncate).
  const pg = ENTRIES.pageSize.control, wn = ENTRIES.windowSize.control;
  assert.ok(pg.kind === "slider" && wn.kind === "slider");
  assert.deepEqual([pg.min, pg.max, pg.display(1), pg.display(1.5)], [8, 20, "100%", "150%"]);
  assert.deepEqual([wn.min, wn.max, wn.display(1), wn.display(0.8)], [8, 15, "100%", "80%"]);
  assert.equal(pg.label, "Text size");
  assert.equal(wn.label, "Text size");
});

test("the controls: Text › Pages and Text › Windows & menus, after Site text", () => {
  const text = SECTIONS.filter((s) => s.tab === "text");
  assert.deepEqual(text.map((s) => s.title), ["Message text", "Names", "Site text", "Pages", "Windows & menus", "Timestamps"]);
  const keys = (t: string) => text.find((s) => s.title === t)!.items.map((i) => i.key);
  assert.deepEqual(keys("Pages"), ["pageFont", "pageSize"]);
  assert.deepEqual(keys("Windows & menus"), ["windowFont", "windowSize"]);
  // Re-pinned by task 101: no hint lines under the groups (no explainer text in the product).
  for (const t of ["Pages", "Windows & menus"]) assert.ok(!("hint" in text.find((s) => s.title === t)!), `${t}: no hint line`);
});

test("the effects: a size writes its factor; a font writes the family and marks <html>; Default removes both", () => {
  applyEffect("pageSize", 1.5, ctx);
  applyEffect("windowSize", 0.8, ctx);
  assert.equal(html().style.getPropertyValue("--page-scale"), "1.5");
  assert.equal(html().style.getPropertyValue("--window-scale"), "0.8");
  applyEffect("pageFont", "var(--font-inter)", ctx);
  applyEffect("windowFont", "var(--font-bitter)", ctx);
  assert.equal(html().style.getPropertyValue("--page-font"), "var(--font-inter)");
  assert.equal(html().style.getPropertyValue("--window-font"), "var(--font-bitter)");
  assert.equal(html().classList.contains("page-font-on"), true);
  assert.equal(html().classList.contains("window-font-on"), true);
  applyEffect("pageFont", "inherit", ctx);
  applyEffect("windowFont", "inherit", ctx);
  assert.equal(html().style.getPropertyValue("--page-font"), "");
  assert.equal(html().classList.contains("page-font-on"), false, "Default: the pages keep the fonts they had");
  assert.equal(html().classList.contains("window-font-on"), false);
});

// ── the stylesheet ────────────────────────────────────────────────────────────
// Tailwind's own steps (node_modules) and the site's two small ones (@theme in globals.css).
const tw = readFileSync(join(web, "node_modules/tailwindcss/theme.css"), "utf8");
const base = (step: string) => {
  const m = new RegExp(`--text-${step}:\\s*([\\d.]+(?:px|rem));`).exec(step.endsWith("xs") && /^[23]/.test(step) ? css : tw);
  assert.ok(m, `no base for text-${step}`);
  return m![1]!;
};
const STEPS = ["3xs", "2xs", "xs", "sm", "base", "lg", "xl", "2xl", "3xl"];

test("one rule re-declares every text step as its base × the scope's factor, for pages, windows and menus", () => {
  const rule = /\.mx-scope,\s*\.page-text-scope,\s*\.chrome-window,\s*\[role="menu"\],\s*\.window-text-scope\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(rule, "no shared scope rule");
  for (const s of STEPS) {
    assert.match(rule, new RegExp(`--text-${s}: calc\\(${base(s).replace(".", "\\.")} \\* var\\(--ui-k\\)\\);`), `text-${s}`);
  }
  // Every step the product uses is on the list (a step left off would stay fixed inside a scope).
  assert.equal((rule.match(/--text-[\w]+:/g) ?? []).length, STEPS.length);
  // The two factors: pages (and the Community's lists) from Pages › Text size, windows, menus and
  // popovers from Windows › Text size.
  assert.match(css, /\.page-text-scope \{[^}]*--page-k: var\(--page-scale, 1\);[^}]*--ui-k: var\(--page-k\);/);
  assert.match(css, /\.mx-scope \{ --ui-k: var\(--page-scale, 1\); \}/);
  assert.match(css, /\.chrome-window,\s*\[role="menu"\],\s*\.window-text-scope \{ --ui-k: var\(--window-scale, 1\); \}/);
  // The Community's messages are NOT page-sized: --page-k (the chat-size factor) lives on pages only.
  assert.equal((css.match(/--page-k:/g) ?? []).length, 1);
});

test("the pages' chat-sized text (News, VODs) takes the page factor on top of the message text; the Forums' does not", () => {
  // :root captures the chat size, so the scope can multiply it without referring to itself.
  assert.match(css, /:root \{ --site-chat-size: var\(--chat-font-size\);/);
  assert.match(css, /\.page-text-scope \{[^}]*--chat-font-size: calc\(var\(--site-chat-size\) \* var\(--page-k\)\);/);
  // The Forums tab is both, and its posts are Community messages: the Community's size, never × the
  // page factor (task 84) — the chat size on a computer, Community text (16 px) on a phone.
  const phone = /@media \(max-width: 607px\) \{\s*\.mx-scope \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(phone, /--chat-font-size: var\(--mx-font-size\);/);
  assert.match(css, /\n\.mx-scope\.page-text-scope \{ --chat-font-size: var\(--site-chat-size\); \}/);
  // The forum rule comes AFTER the page rule, so on the Forums root (both classes) it is the one that holds.
  assert.ok(css.indexOf(".page-text-scope {") < css.indexOf(".mx-scope.page-text-scope {"), "rule order");
});

test("the chat scale is declared again ONCE for every scope that re-points the chat size", () => {
  // A custom property resolves where it is DECLARED: wherever --chat-font-size changes, the steps that
  // hang off it are declared again — in one rule for both scopes, the same lines as the theme's.
  const shared = /\.mx-scope,\s*\.page-text-scope \{([^}]*)\}/.exec(css)?.[1] ?? "";
  const theme = [...css.matchAll(/^\s*(--text-chat-(?:xs|sm|md|lg): [^;]+;)/gm)].map((m) => m[1]);
  assert.equal(theme.length, 8, "the four steps, in the theme and in the shared rule");
  assert.deepEqual(theme.slice(4), theme.slice(0, 4));
  for (const l of theme.slice(0, 4)) assert.ok(shared.includes(l!), `the shared rule lacks ${l}`);
  assert.match(shared, /--chat-ts-size: calc\(var\(--chat-font-size, 0\.875rem\) \* var\(--chat-ts-scale\)\);/);
});

test("a font applies only when one is picked: no rule names a family while the class is off", () => {
  assert.match(css, /html\.page-font-on \.page-text-scope \{ font-family: var\(--page-font\); --chat-font-family: var\(--page-font\); \}/);
  // The Community's lists take the page font, and a window its own; the messages in both keep the message
  // font. A row reads var(--chat-font-family, inherit): with Message text › Font at Default that var is unset
  // and the row would inherit the scope's font (the real-browser check caught it), so these scopes name the
  // message font outright — the viewer's own, captured on :root, or the body's own stack.
  assert.match(css, /:root \{ --site-chat-size: var\(--chat-font-size\); --site-chat-font: var\(--chat-font-family\);\s*--site-name-font: var\(--chat-username-font\); --site-ts-font: var\(--chat-ts-font\); \}/);
  // Every font var a message part reads with an `inherit` fallback is pinned (the pair showed a NAME taking
  // the Pages font: Names › Font at Default is var(--chat-username-font, inherit)). The scan is the list.
  const src = ["app/components/MatrixMessageRow.tsx", "app/features/chat/ChatMessage.tsx", "app/components/forum/PostCard.tsx"].map(read).join("\n");
  const inheritVars = [...new Set([...src.matchAll(/var\((--chat-[a-z-]*font[a-z-]*), inherit\)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(inheritVars, ["--chat-font-family", "--chat-ts-font", "--chat-username-font"]);
  const body = /^body \{[^}]*font-family: ([^;]+);/m.exec(css)?.[1];
  assert.equal(body, "var(--font-geist-sans), Arial, Helvetica, sans-serif", "the body's stack the fallback copies");
  const keep = `--chat-font-family: var\\(--site-chat-font, ${body!.replace(/[()]/g, "\\$&")}\\); `
    + `--chat-username-font: var\\(--site-name-font, var\\(--chat-font-family\\)\\); `
    + `--chat-ts-font: var\\(--site-ts-font, var\\(--chat-font-family\\)\\);`;
  assert.match(css, new RegExp(`html\\.page-font-on \\.mx-scope:not\\(\\.page-text-scope\\) \\{ font-family: var\\(--page-font\\); ${keep} \\}`));
  assert.match(css, new RegExp(`html\\.window-font-on \\.chrome-window,\\s*html\\.window-font-on \\[role="menu"\\],\\s*html\\.window-font-on \\.window-text-scope \\{ font-family: var\\(--window-font\\); ${keep} \\}`));
  // Nothing else reads the two family vars.
  assert.equal((css.match(/var\(--page-font\)/g) ?? []).length, 3);
  assert.equal((css.match(/var\(--window-font\)/g) ?? []).length, 1);
  assert.ok(css.trim().endsWith("}"), "vacuity anchor: globals.css read to its end");
});

test("a window's own title and its rail's headings are text steps, so Windows › Text size reaches them", () => {
  // The look at 150 % showed them fixed while the body grew. The rail's items are tabs (Tab size).
  const chrome = stripCssComments(read("app/components/chrome/chrome.css"));
  assert.match(chrome, /\.chrome-window-title \{\s*font-size: var\(--text-xs, \.75rem\);/);
  assert.match(chrome, /\.chrome-rail-group \{[^}]*font-size: var\(--text-2xs, \.6875rem\);/);
  assert.match(chrome, /\.chrome-rail-caret \{ font-size: var\(--text-3xs, \.625rem\); \}/);
  assert.match(chrome, /\.chrome-rail-compact-heading \{[^}]*font-size: var\(--text-sm, \.875rem\);/);
  assert.ok(chrome.trim().endsWith("}"), "vacuity anchor: chrome.css read to its end");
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
const STORED = { shell_pageSize: "1.4", shell_windowSize: "1.2", shell_pageFont: "var(--font-inter)", shell_windowFont: "var(--font-bitter)" };
const PROPS = ["--page-scale", "--window-scale", "--page-font", "--window-font"];

test("restart: a reload restores sizes and fonts before first paint; an untouched browser paints nothing new", () => {
  const on = prepaint(STORED);
  assert.deepEqual(PROPS.map((p) => on.style.getPropertyValue(p)), ["1.4", "1.2", "var(--font-inter)", "var(--font-bitter)"]);
  assert.equal(on.classList.contains("page-font-on"), true);
  assert.equal(on.classList.contains("window-font-on"), true);
  const off = prepaint({});
  assert.deepEqual(PROPS.map((p) => off.style.getPropertyValue(p)), ["", "", "", ""]);
  assert.equal(off.classList.contains("page-font-on") || off.classList.contains("window-font-on"), false);
  assert.equal(off.classList.contains("chat-emote-btn-on"), true, "vacuity: the script ran to its end");
  const def = prepaint({ shell_pageFont: "inherit", shell_windowFont: "inherit", shell_pageSize: "junk" });
  assert.equal(def.classList.contains("page-font-on") || def.classList.contains("window-font-on"), false, "a stored Default paints Default");
  assert.equal(def.style.getPropertyValue("--page-scale"), "");
});

test("RESTART: the first paint and the hydrator write the same values, so a reload never jumps", () => {
  const painted = prepaint(STORED);
  for (const [k, v] of Object.entries(STORED)) dom.window.localStorage.setItem(k, v);
  const vals = readValues();
  for (const k of ["pageSize", "windowSize", "pageFont", "windowFont"] as const) applyEffect(k, vals[k], ctx);
  for (const p of PROPS) assert.equal(html().style.getPropertyValue(p), painted.style.getPropertyValue(p), p);
  assert.equal(html().classList.contains("page-font-on"), painted.classList.contains("page-font-on"));
  assert.equal(html().classList.contains("window-font-on"), painted.classList.contains("window-font-on"));
});

test("RETRY: bigger, back to 100 %, a font, back to Default — twice over, each lands where it says", () => {
  for (const round of [1, 2]) {
    applyEffect("pageSize", 1.6, ctx);
    assert.equal(html().style.getPropertyValue("--page-scale"), "1.6", `round ${round}`);
    applyEffect("pageSize", 1, ctx);
    assert.equal(html().style.getPropertyValue("--page-scale"), "1", `round ${round}: 100 % is × 1, the usual look`);
    applyEffect("pageFont", "var(--font-barlow)", ctx);
    assert.equal(html().classList.contains("page-font-on"), true, `round ${round}`);
    applyEffect("pageFont", "inherit", ctx);
    assert.equal(html().classList.contains("page-font-on"), false, `round ${round}`);
    assert.equal(html().style.getPropertyValue("--page-font"), "", `round ${round}`);
  }
});
