// Task 86 item 2 — the owner: "some of the things in the cards on the stream tab, for example, have
// 'open' instead of a fold and unfold, we should universalize folds and the clean fold animations."
// ONE fold (chrome Fold / FoldRegion): a real button with aria-expanded naming its region, the
// region inert while closed, one motion (the player fold's 0fr ⇄ 1fr row), state kept where it was.
// Mounted for real in jsdom; the motion is the stylesheet's (read here) and the look run's.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/chrome/fold.render.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { stripComments, stripCssComments, cssAtRuleBodies } from "../../lib/testSource.ts";
import "../../lib/testTsx.ts";

const { Fold, FoldRegion } = await import("./Fold.tsx");
type FoldProps = import("./Fold.tsx").FoldProps;
type FoldRegionProps = import("./Fold.tsx").FoldRegionProps;
const { createRoot } = await import("react-dom/client");
const web = process.cwd();
const read = (rel: string) => readFileSync(join(web, rel), "utf8");
const css = stripCssComments(read("app/components/chrome/chrome.css"));

beforeEach(() => resetStorage());

async function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return {
    host,
    rerender: (next: React.ReactElement) => act(async () => { root.render(next); }),
    done: () => act(async () => { root.unmount(); host.remove(); }),
  };
}
const btn = (h: Element) => h.querySelector(".chrome-fold-summary") as HTMLButtonElement;
const region = (h: Element) => h.querySelector(".chrome-fold-region") as HTMLElement;
const click = (b: HTMLElement) => act(async () => { b.click(); });

// ── the defect ────────────────────────────────────────────────────────────────
test("the defect: the Stream tab's cards open in place with the one fold — no 'Open' button, no hand-made Close", () => {
  const info = stripComments(read("app/features/stream/StreamInfoCard.tsx"));
  assert.doesNotMatch(info, />Open<\/button>/);
  assert.match(info, /<Fold open=\{open\} onOpenChange=\{openCard\} lazy size="xs"/);
  const plat = stripComments(read("app/features/stream/StreamPlatforms.tsx"));
  assert.doesNotMatch(plat, /data-change-open|>Close<\/button>/);
  assert.match(plat, /<Fold open=\{open\} onOpenChange=/);
});

test("every one-off fold is the one fold: <details> is left only where the brief says why", () => {
  const left: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!n.endsWith(".tsx")) continue;
      if (/<details\b/.test(stripComments(readFileSync(p, "utf8")))) left.push(p.slice(web.length + 1));
    }
  };
  walk(join(web, "app"));
  // The sign-in page works before the script loads (a <details> opens without it); the Admin
  // Panel's row Details fold (parts.tsx) is task 88's; Card's as="details" is the one folded card
  // (KeyCards' data-folded-card).
  assert.deepEqual(left.sort(), ["app/(main)/auth/signin/SignInForm.tsx", "app/components/chrome/Card.tsx", "app/features/instance/parts.tsx"]);
  for (const f of ["components/NotificationsPerson.tsx", "features/instance/DiscordImportStep.tsx",
    "features/instance/SetupGuides.tsx", "features/instance/WebhooksPanel.tsx", "features/moderation/sections/SupportSection.tsx",
    "features/moderation/sections/WordListSection.tsx", "features/stream/StreamInfoCard.tsx", "features/stream/StreamPlatforms.tsx"])
    assert.match(stripComments(read(`app/${f}`)), /<Fold\b/, f);
  for (const f of ["features/community/ChannelColumn.tsx", "features/community/MemberList.tsx"])
    assert.match(stripComments(read(`app/${f}`)), /<FoldRegion\b/, f);
});

// ── the component ─────────────────────────────────────────────────────────────
test("a button with aria-expanded names its region; closed, the region is inert; a click opens and closes it", async () => {
  const m = await mount(React.createElement(Fold, { summary: "Conversation (3)" } as FoldProps, React.createElement("p", { id: "inside" }, "words")));
  try {
    const b = btn(m.host), r = region(m.host);
    assert.equal(b.tagName, "BUTTON");
    assert.equal(b.type, "button");
    assert.equal(b.getAttribute("aria-expanded"), "false");
    assert.equal(b.getAttribute("aria-controls"), r.id);
    assert.equal(r.getAttribute("role"), "region");
    assert.equal(r.getAttribute("aria-labelledby"), b.id);
    assert.equal(r.hasAttribute("inert"), true, "closed: out of the tab order and the accessibility tree");
    assert.equal(r.hasAttribute("data-fold-open"), false);
    assert.equal(b.textContent, "Conversation (3)");
    await click(b);
    assert.equal(b.getAttribute("aria-expanded"), "true");
    assert.equal(r.hasAttribute("inert"), false);
    assert.equal(r.hasAttribute("data-fold-open"), true);
    assert.ok(m.host.querySelector("#inside"));
    await click(b);
    assert.equal(b.getAttribute("aria-expanded"), "false");
    assert.equal(r.hasAttribute("inert"), true);
  } finally { await m.done(); }
});

test("controlled: the host owns the state; lazy content mounts on first open and stays for the close", async () => {
  const seen: boolean[] = [];
  const el = (open: boolean) => React.createElement(Fold, { summary: "Stream info", open, onOpenChange: (o: boolean) => { seen.push(o); }, lazy: true } as FoldProps, React.createElement("p", { id: "lazy" }, "form"));
  const m = await mount(el(false));
  try {
    assert.equal(m.host.querySelector("#lazy"), null, "nothing mounted before the first open");
    await click(btn(m.host));
    assert.deepEqual(seen, [true]);
    assert.equal(btn(m.host).getAttribute("aria-expanded"), "false", "the host has not opened it yet");
    await m.rerender(el(true));
    assert.ok(m.host.querySelector("#lazy"));
    await m.rerender(el(false));
    assert.ok(m.host.querySelector("#lazy"), "kept mounted so the close can move");
    assert.equal(region(m.host).hasAttribute("inert"), true);
  } finally { await m.done(); }
});

test("RESTART: a remembered fold opens again after a reload; RETRY: open, close, open lands each time", async () => {
  const el = () => React.createElement(Fold, { summary: "Details", remember: { key: "bb_test_folds", id: "a" } } as FoldProps, "x");
  let m = await mount(el());
  await click(btn(m.host));
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem("bb_test_folds")!), ["a"]);
  await m.done();
  m = await mount(el());
  assert.equal(btn(m.host).getAttribute("aria-expanded"), "true", "a reload keeps it open");
  for (const want of ["false", "true", "false"]) {
    await click(btn(m.host));
    assert.equal(btn(m.host).getAttribute("aria-expanded"), want);
  }
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem("bb_test_folds")!), []);
  await m.done();
});

test("FoldRegion: a host's own trigger, the same region and motion", async () => {
  const el = (open: boolean) => React.createElement(FoldRegion, { open, id: "grp", label: "Inactive", lazy: true } as FoldRegionProps, React.createElement("p", { id: "rows" }, "rows"));
  const m = await mount(el(false));
  try {
    const r = m.host.querySelector("#grp") as HTMLElement;
    assert.equal(r.className, "chrome-fold-region");
    assert.equal(r.getAttribute("aria-label"), "Inactive");
    assert.equal(r.hasAttribute("inert"), true);
    await m.rerender(el(true));
    assert.equal(r.hasAttribute("inert"), false);
    assert.ok(m.host.querySelector("#rows"));
  } finally { await m.done(); }
});

// ── the motion ────────────────────────────────────────────────────────────────
test("the motion: a 0fr ⇄ 1fr row (no measured height), enter at the default token, exit at the shorter one", () => {
  const layer = cssAtRuleBodies(css, "@layer components").join("\n");
  const rule = (sel: string) => { const at = layer.indexOf(sel + " {"); assert.ok(at >= 0, sel); return layer.slice(at, layer.indexOf("}", at)); };
  const base = rule(".chrome-fold-region");
  assert.match(base, /display: grid;/);
  assert.match(base, /grid-template-rows: 0fr;/);
  assert.match(base, /transition: grid-template-rows var\(--anim-fast\) var\(--anim-ease\);/, "exit: the shorter token");
  assert.match(rule(".chrome-fold-region[data-fold-open]"), /grid-template-rows: 1fr; transition-duration: var\(--anim-default\);/, "enter: the default token");
  assert.match(rule(".chrome-fold-inner"), /overflow: hidden;/, "the clip that lets a 0fr row reach zero");
  assert.match(rule(".chrome-fold-region[data-fold-open][data-settled] > .chrome-fold-inner"), /overflow: visible;/, "open and still: nothing clipped");
  // The caret turns by transform (the compositor's), never by a layout property.
  assert.match(rule('.chrome-fold-summary[aria-expanded="true"] .chrome-fold-caret'), /transform: rotate\(90deg\);/);
  // Reduced motion, and the phone keyboard path: no layout transition at all.
  assert.match(layer, /html\.kb-open \.chrome-fold-region \{ transition: none; \}/);
  const reduced = cssAtRuleBodies(layer, "@media (prefers-reduced-motion: reduce)").join("\n");
  assert.match(reduced, /\.chrome-fold-region, \.chrome-fold-caret, \.chrome-fold-summary \{ transition: none; \}/);
  // No height is ever written from script: the row does the work.
  const src = stripComments(read("app/components/chrome/Fold.tsx"));
  assert.doesNotMatch(src, /style=|scrollHeight|offsetHeight|getBoundingClientRect/);
  assert.match(src, /\}\s*$/, "vacuity anchor: Fold.tsx read to its end");
});
