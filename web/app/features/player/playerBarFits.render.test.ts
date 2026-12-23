// The site's player's control bar on a phone (task 92 follow-up). At 390 px the bar was wider than
// the screen and its last control, the way back to the embed, ended off the right edge (measured
// in headless Chromium: Embed's right edge at 408 in a 376 px bar). The fix is derived from the
// bar's own tokens, so this test does the sum from them, on the rendered markup:
//  · on a narrow bar (below the `@max-[30rem]/player:` container width) every control still
//    shown is a 44 × 44 box (w-11 h-11, or min-w-11 for the one text label) — a fingertip's
//    tap area that meets its neighbour without overlapping (gap 0);
//  · those boxes plus the bar's narrow padding fit the player box at 360 and 390 px;
//  · nothing is lost: every control hidden from the narrow row is in the options menu.
// Layout itself is measured in a real browser (look/92-bar-measure.mjs); jsdom has none.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/player/playerBarFits.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { React, dom } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const { renderToStaticMarkup } = await import("react-dom/server");
const { default: StreamplaceThinPlayer } = await import("@/app/features/player/StreamplaceThinPlayer");
const { receiveCaptions } = await import("@/app/lib/captions");

const N = "@max-[30rem]/player:"; // the narrow-bar variant
const W = "@min-[30rem]/player:"; // the wide-bar variant
const REM = 16;
// The player box is the viewport minus 14 px a side (measured on the pair at 390: a 362 px box).
const BOX = { 360: 360 - 28, 390: 390 - 28 };
// Tailwind's spacing scale (0.25rem a step): the only steps this bar uses.
const STEP: Record<string, number> = { "0": 0, "0.5": 2, "1": 4, "2": 8, "11": 44 };

function render(captions = false) {
  Object.defineProperty(dom.window.document, "pictureInPictureEnabled", { value: true, configurable: true });
  try {
    const host = dom.window.document.createElement("div");
    host.innerHTML = renderToStaticMarkup(React.createElement(StreamplaceThinPlayer, { startMuted: true, channel: "x", onFallback: () => {}, captions }));
    return host;
  } finally {
    delete (dom.window.document as unknown as Record<string, unknown>).pictureInPictureEnabled;
  }
}
const classes = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/);
const narrowValue = (el: Element, prop: string) => {
  const c = classes(el).find((k) => k.startsWith(`${N}${prop}-`));
  return c ? STEP[c.slice(`${N}${prop}-`.length)] : undefined;
};
const hiddenWhenNarrow = (el: Element | null): boolean => {
  for (let n = el; n; n = n.parentElement) if (classes(n).includes(`${N}hidden`)) return true;
  return false;
};

test("the narrow bar: every control left is a 44 × 44 tap box, and the row fits the player at 360 and 390", () => {
  const host = render();
  const root = host.firstElementChild!;
  assert.ok(classes(root).includes("@container/player"), "the player box is the size container the bar's variants query");
  const bar = [...host.querySelectorAll("div")].find((d) => classes(d).includes("bottom-0") && classes(d).includes("inset-x-0"))!;
  assert.ok(bar, "the control bar");
  const shown = [...bar.querySelectorAll("button, input")].filter((e) => !hiddenWhenNarrow(e) && !e.closest('[aria-label="Player options menu"]'));
  assert.ok(shown.length >= 5, `found ${shown.length} controls`);
  for (const c of shown) {
    const name = c.getAttribute("title") ?? c.tagName;
    const w = narrowValue(c, "w") ?? narrowValue(c, "min-w");
    assert.equal(w, 44, `${name}: 44 px wide on a narrow bar`);
    assert.equal(narrowValue(c, "h"), 44, `${name}: 44 px tall on a narrow bar`);
  }
  const pad = narrowValue(bar, "px");
  const gap = narrowValue(bar, "gap");
  assert.equal(gap, 0, "neighbouring tap boxes meet, they never overlap and never leave a dead gap");
  assert.ok(pad !== undefined, "the narrow bar states its own padding");
  // The cluster on the right holds its own gap too.
  const cluster = [...bar.children].find((d) => classes(d).includes("ml-auto"));
  assert.equal(cluster ? narrowValue(cluster, "gap") : 0, 0);
  const row = shown.length * 44 + 2 * pad!;
  for (const [vw, box] of Object.entries(BOX)) assert.ok(row <= box, `${vw} px: the row needs ${row} px of ${box}`);
  // The narrow width is where the full row stops fitting: the wide row at its own sizes.
  assert.ok(30 * REM >= 468, "below 30rem the wide row (468 px, measured) no longer fits");
});

test("nothing is lost on a narrow bar: what leaves the row is in the options menu, and the slider leaves for the phone's own keys", () => {
  const host = render();
  const bar = [...host.querySelectorAll("div")].find((d) => classes(d).includes("bottom-0") && classes(d).includes("inset-x-0"))!;
  const hidden = [...bar.querySelectorAll("button, input")].filter((e) => hiddenWhenNarrow(e)).map((e) => e.getAttribute("title") ?? e.getAttribute("aria-label"));
  assert.deepEqual(hidden.sort(), ["Connection stats", "Switch to HLS (compatibility mode)", "Volume"].sort(),
    "the volume slider (Mute stays; a phone has volume keys), the transport switch and the stats");
  const opts = host.querySelector('button[title="Quality"]')!;
  assert.ok(opts, "the options button");
  assert.ok(!hiddenWhenNarrow(opts), "on the narrow row");
  assert.equal(opts.querySelector(`[class*="${N}hidden"]`)?.textContent?.trim(), "Source", "its label collapses to an icon only on a narrow bar");
  const icon = [...opts.querySelectorAll("span")].find((e) => classes(e).includes("hidden") && classes(e).includes(`${N}flex`));
  assert.ok(icon?.querySelector("svg"), "the icon it collapses to, shown only on a narrow bar");
  // The menu itself (open state) is run in streamplaceReconnect.render.test.ts; here: the desktop row is untouched.
  for (const e of bar.querySelectorAll("button, input")) assert.equal(classes(e).some((k) => k.startsWith(W) && !k.endsWith("hidden")), false, "no wide-only size: the desktop bar is as it was");
});

test("with live subtitles on the site: a CC button on the wide bar once the feed is seen, and the narrow row keeps the same controls", () => {
  const barOf = (host: Element) => [...host.querySelectorAll("div")].find((d) => classes(d).includes("bottom-0") && classes(d).includes("inset-x-0"))!;
  const shownNarrow = (host: Element) => [...barOf(host).querySelectorAll("button, input")].filter((e) => !hiddenWhenNarrow(e)).map((e) => e.getAttribute("title"));
  assert.equal(render(true).querySelector('button[title="Subtitles"]'), null, "no feed seen (no transcriber): no CC");
  receiveCaptions({ type: "captions", now: 1, events: [] });
  const host = render(true);
  const cc = barOf(host).querySelector('button[title="Subtitles"]');
  assert.ok(cc, "the CC button is in the bar");
  assert.ok(hiddenWhenNarrow(cc), "it leaves a narrow bar (its rows are in the options menu there)");
  assert.deepEqual(shownNarrow(host), shownNarrow(render(false)), "the narrow row is unchanged, so it still fits");
  assert.equal(render(false).querySelector('button[title="Subtitles"]'), null, "no CC where the module does not run");
});
