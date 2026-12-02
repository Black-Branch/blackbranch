// #233 "pfp outline is off-center and/or does not scale correctly": the platform ring around a
// live chat avatar (Chat rows › Avatars › Platform ring).
//
// The defect: the ring was an OUTER box-shadow on a picture whose size is fractional (21.63px ×
// the slider). Firefox snaps a box-shadow to whole device pixels but draws the picture at its
// fractional place, so the 1px ring came out thicker on one side than the other — measured on the
// reporter's own settings (1px ring, Avatar size 1.4×) in Firefox at 1× zoom: left 0.66, right
// 0.54, top 1.00, bottom 1.00 of a pixel. Its width was a fixed px while the picture scaled, and
// it sat OUTSIDE the box, so a right-margin term had to make room for it on one side only.
//
// Then: one rule draws the ring on the picture's own box (an outline, not a shadow) on a box snapped
// to whole pixels, and the width is × the same slider as the picture.
// Real-browser execution (Chromium + Firefox, 1× and 2×, sizes 1×/1.4×/2×): every side within
// 0.05px of the others — the look script in the report.
//
// Task 33 (k, 2026-11-08) "the pfp sometimes bleeds past the new platform-coloured border": with the
// ring's OUTER edge exactly on the picture's edge, both edges are anti-aliased in the same device
// pixels, so the picture shows through the ring's soft outer edge. Measured (the look script
// the look harness script `33-ring.mjs` (the briefs cache, outside the repo), pure-red picture, pure-green ring, blue page;
// Chromium + Firefox at 390 DPR 2/3 and 1280 DPR 1/1.25/1.5/2; every scale step, ring 1–5px, the
// Avatar-size slider 0.5–3.0, four sub-pixel placements): the picture reached past the ring in all
// 14,880 drawn avatars, up to 86% picture colour in the ring's outermost pixel (Firefox), 29% at the
// reporter's own settings. Clipping the picture inside the ring (a border, padding, or the picture
// inset) stopped the bleed but brought #233's lopsided ring back at 125%/150% scaling (up to 1.1px,
// Firefox): the inner box is snapped to device pixels on its own. So the ring stays ONE outline on
// the picture's own box (concentric by construction) and moves out by one pixel: its outer edge sits
// 1px past the picture, so the picture's soft edge lies under the ring, never past it.
//
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/avatarRing.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act } from "./testDom.ts";
import { stripCssComments } from "./testSource.ts";
import { installResizeObserverStub, installRafStub } from "./testTsx.ts";

installResizeObserverStub();
installRafStub();
for (const k of ["HTMLElement", "Node", "Element"] as const) {
  (globalThis as Record<string, unknown>)[k] ??= dom.window[k];
}
const { default: ChatMessage } = await import("../features/chat/ChatMessage.tsx");
const { applyEffect, DEFAULTS } = await import("./settingsRegistry.ts");
const { createRoot } = await import("react-dom/client");

const css = stripCssComments(readFileSync(new URL("../globals.css", import.meta.url), "utf8"));
const layout = readFileSync(new URL("../layout.tsx", import.meta.url), "utf8");
const html = dom.window.document.documentElement;

type Props = Parameters<typeof ChatMessage>[0];
type Msg = Props["msg"];
const line = (id: number, extra: Partial<Msg> = {}) =>
  ({ id, platform: "twitch", username: "Robin", message: "hello", ts: id, ...extra }) as unknown as Msg;

async function pfpOf(msg: Msg) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(ChatMessage, { emotes: {}, msg })); });
  const slot = host.querySelector(".chat-pfp") as HTMLElement;
  assert.ok(slot, "the row has its avatar slot");
  return { slot, pic: slot.firstElementChild as HTMLElement, unmount: () => act(async () => { root.unmount(); host.remove(); }) };
}

const ringRule = () => /\.chat-pfp-ring-on \.chat-pfp-ring-el \{([^}]*)\}/.exec(css)?.[1] ?? "";

// ── The defect, reproduced at the source ─────────────────────────────────────

test("the ring is ONE outline on the picture's own box (concentric by construction), its outer edge 1px past the picture", () => {
  const rule = ringRule();
  assert.ok(rule, "one rule draws the ring");
  assert.match(rule, /outline: var\(--avatar-ring-w\) solid var\(--ring-c\);/);
  assert.match(rule, /outline-offset: calc\(1px - var\(--avatar-ring-w\)\);/,
    "task 33: the outer edge 1px outside the picture, so the picture's anti-aliased edge lies under the ring");
  assert.doesNotMatch(rule, /outline-offset: calc\(-1 \* var\(--avatar-ring-w\)\)/, "the edge-on-edge offset (the bleed) is gone");
  // The measured alternatives that brought #233's lopsided ring back: the picture must not be inset.
  assert.doesNotMatch(rule, /\b(padding|border|clip-path|box-shadow)\s*:/, "no inset picture, no second ring geometry");
});

// Task 33, constructed (not scanned): evaluate the offset for every width the setting × slider can make.
function ringEdges(widthPx: number) {
  const offset = /outline-offset: calc\((-?\d+(?:\.\d+)?)px - var\(--avatar-ring-w\)\);/.exec(ringRule());
  assert.ok(offset, "the offset is a px allowance minus the ring width");
  const inner = Number(offset[1]) - widthPx; // outline-offset: where the ring starts, relative to the box edge
  return { inner, outer: inner + widthPx };
}

test("task 33: at every ring width the picture's edge pixel is covered — the ring starts inside the box and ends 1px outside it", () => {
  for (let setting = 1; setting <= 5; setting++) {
    for (let tenths = 5; tenths <= 30; tenths++) {
      const w = Math.max(1, Math.round((setting * tenths) / 10)); // the rule's max(1px, round(setting × slider, 1px))
      const e = ringEdges(w);
      assert.equal(e.outer, 1, `ring ${w}px: its outer edge is exactly 1px past the picture`);
      assert.ok(e.inner <= 0, `ring ${w}px: it starts at or inside the picture's edge (${e.inner}px)`);
    }
  }
});

test("the ring's width follows the picture's size: × the same Avatar-size slider, whole pixels, never under 1px", () => {
  assert.match(ringRule(), /--avatar-ring-w: max\(1px, round\(calc\(var\(--chat-pfp-ring-w, 2px\) \* var\(--chat-pfp-scale, 1\)\), 1px\)\);/);
});

for (const [what, msg] of [["a picture", line(1, { avatarUrl: "https://cdn.example.tv/a.png" } as Partial<Msg>)], ["a letter (no picture)", line(2)]] as const) {
  test(`${what}: the live chat avatar is a scale step × the slider, wears the ring, and carries no outer shadow`, async () => {
    const m = await pfpOf(msg);
    assert.ok(m.pic.classList.contains("avatar"), "the picture is sized by the one scale");
    assert.ok(m.pic.classList.contains("chat-pfp-ring-el"), "the picture is what the ring rule draws on");
    assert.equal(m.pic.style.getPropertyValue("--avatar-size"), "calc(var(--avatar-line) * var(--chat-pfp-scale, 1))");
    assert.equal(m.pic.style.boxShadow, "", "no outer box-shadow ring (the off-centre one)");
    assert.doesNotMatch(m.pic.getAttribute("style") ?? "", /(^|;\s*)(width|height):/, "the box comes from the scale's class, not inline");
    // The ring takes no room, so both sides of the slot are the row's own gaps — no one-sided ring term.
    assert.equal(m.slot.style.marginRight, "var(--chat-pi-gap, 11px)");
    await m.unmount();
  });
}

// ── Restart and retry ────────────────────────────────────────────────────────

test("restart: the prepaint script restores exactly what the ring rule reads (ring mode + its width)", () => {
  assert.match(layout, /localStorage\.getItem\('chatStyle_pfpRing'\) === '1'\) document\.documentElement\.classList\.add\('chat-pfp-ring-on'\)/);
  assert.match(layout, /setProperty\('--chat-pfp-ring-w', _prw \+ 'px'\)/);
  assert.match(layout, /setProperty\('--chat-pfp-scale', String\(_psc\)\)/);
  // …and the ring reads those names, not another spelling.
  assert.match(ringRule(), /var\(--chat-pfp-ring-w, 2px\)/);
  assert.match(ringRule(), /var\(--chat-pfp-scale, 1\)/);
});

test("retry: ring off then on again draws the same ring at the new width", () => {
  const ctx = { get: <K extends keyof typeof DEFAULTS>(k: K) => DEFAULTS[k] };
  applyEffect("pfpRing", true, ctx);
  applyEffect("pfpRingWidth", 3, ctx);
  assert.ok(html.classList.contains("chat-pfp-ring-on"));
  assert.equal(html.style.getPropertyValue("--chat-pfp-ring-w"), "3px");
  applyEffect("pfpRing", false, ctx);
  assert.ok(!html.classList.contains("chat-pfp-ring-on"), "off: the rule no longer matches, so no ring paints");
  applyEffect("pfpRingWidth", 1, ctx);
  applyEffect("pfpRing", true, ctx);
  assert.ok(html.classList.contains("chat-pfp-ring-on"), "on again");
  assert.equal(html.style.getPropertyValue("--chat-pfp-ring-w"), "1px", "the width the ring reads is the last one chosen");
  applyEffect("pfpRing", false, ctx);
});

test("task 33 retry: changing the ring width (1 → 3 → 1px) keeps the same 1px allowance outside the picture", () => {
  const ctx = { get: <K extends keyof typeof DEFAULTS>(k: K) => DEFAULTS[k] };
  applyEffect("pfpRing", true, ctx);
  for (const w of [1, 3, 1]) {
    applyEffect("pfpRingWidth", w, ctx);
    const px = Number.parseFloat(html.style.getPropertyValue("--chat-pfp-ring-w"));
    assert.equal(px, w, "the width the rule reads is the one just chosen");
    assert.equal(ringEdges(px).outer, 1, `ring ${w}px: still 1px past the picture`);
  }
  applyEffect("pfpRing", false, ctx);
});

// ── Vacuity anchor (last in the file) ────────────────────────────────────────

test("vacuity: the ring rule sits after the .avatar rule it draws on, the old ring variable is gone, and this file ran to its end", () => {
  const avatarAt = css.indexOf(".avatar {");
  const ringAt = css.indexOf(".chat-pfp-ring-on .chat-pfp-ring-el {");
  assert.ok(avatarAt > 0 && ringAt > avatarAt, `.avatar at ${avatarAt}, the ring at ${ringAt}`);
  assert.doesNotMatch(css, /--chat-pfp-ring:/, "the outer-ring variable (and its margin term) is retired");
  assert.ok(ringRule().length > 40, "the ring rule the scans read is the real one, not an empty match");
});
