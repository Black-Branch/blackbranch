// A boosted sticker stays inside its chat (task 109): never wider than its row, never taller than
// half the chat's visible height, proportions kept, the grow animation ending at that size. The
// pixels are measured in a browser (task-109 report); this file holds the rule and its wiring.
//
// Run: node --test app/lib/stickerFit.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";
import { STICKER_BASE_EM } from "./coins.ts";
import { dom, mountHook } from "./testDom.ts";
import { installResizeObserverStub } from "./testTsx.ts";
import { useAnchoredChat } from "./useAnchoredChat.ts";

// The scrollers are watched by a ResizeObserver; jsdom has none (module scope, before any mount).
const ro = installResizeObserverStub();
const fit = await import("./stickerFit.ts").catch(() => null);
const web = join(import.meta.dirname, "..", "..");
const read = (rel: string, end: RegExp) => {
  const src = readFileSync(join(web, rel), "utf8");
  assert.match(src.slice(-300), end, `${rel} was not read to its end`);
  return stripComments(src);
};

test("the size: three bounds — the boost, half the chat's height, the row's width — with the picture's own proportions", () => {
  assert.ok(fit, "app/lib/stickerFit.ts exists");
  const { stickerImgSize, STICKER_CHAT_SHARE, CHAT_BOX_H_VAR } = fit!;
  assert.equal(STICKER_CHAT_SHARE, 0.5);
  assert.equal(CHAT_BOX_H_VAR, "--chat-box-h");
  // Proportions known (the picture loaded): the width carries all three bounds, the height follows it.
  const wide = stickerImgSize(4, 3);
  assert.equal(wide.height, "auto");
  assert.equal(wide.width, `min(${STICKER_BASE_EM * 4 * 3}em, calc(var(--chat-box-h, ${STICKER_BASE_EM / 0.5}em) * 1.5), 100%)`);
  assert.equal(wide.maxWidth, "100%");
  const tall = stickerImgSize(2, 0.5);
  assert.equal(tall.width, `min(${STICKER_BASE_EM * 2 * 0.5}em, calc(var(--chat-box-h, ${STICKER_BASE_EM / 0.5}em) * 0.25), 100%)`);
  // Before it loads: the height bounds alone, and never past the row.
  const unknown = stickerImgSize(4, null);
  assert.equal(unknown.height, `min(${STICKER_BASE_EM * 4}em, calc(var(--chat-box-h, ${STICKER_BASE_EM / 0.5}em) * 0.5))`);
  assert.equal(unknown.width, "auto");
  assert.equal(unknown.maxWidth, "100%");
  assert.equal(unknown.objectFit, "contain", "never squashed while the proportions are unknown");
});

// Before the chat has measured itself (a server-rendered sticker, painted before the page comes alive)
// the box stands at twice the unboosted sticker: half of it is the unboosted size, so the first paint is
// never a boosted size the box may not have room for (fix round, L1).
test("before the chat is measured, a sticker is drawn no larger than unboosted", () => {
  const { stickerImgSize, STICKER_CHAT_SHARE } = fit!;
  const h = stickerImgSize(4, null).height as string;
  const fallback = Number(/var\(--chat-box-h, ([\d.]+)em\)/.exec(h)?.[1]);
  assert.equal(fallback * STICKER_CHAT_SHARE, STICKER_BASE_EM, "half the stand-in box is the unboosted sticker");
  assert.doesNotMatch(h, /vh/, "never the window's height: a chat is often far shorter");
});

/** A jsdom scroller whose reads and writes land in `log`, in order. */
function scroller(log: string[], height: number) {
  const el = dom.window.document.createElement("div");
  let h = height;
  Object.defineProperty(el, "clientHeight", { get() { log.push("read clientHeight"); return h; } });
  Object.defineProperty(el, "scrollHeight", { get() { log.push("read scrollHeight"); return 2000; } });
  Object.defineProperty(el, "offsetHeight", { get() { log.push("flush"); return h; } });
  const set = el.setAttribute.bind(el);
  el.setAttribute = (k: string, v: string) => { log.push(`+${k}`); set(k, v); };
  const remove = el.removeAttribute.bind(el);
  el.removeAttribute = (k: string) => { log.push(`-${k}`); remove(k); };
  return { el, resize: (to: number) => { h = to; } };
}

/** The value the stickers inside `el` read, from the rule that names it ("" if there is none). */
function ruleHeight(el: HTMLElement): string {
  const id = el.getAttribute("data-chat-box");
  const sheets = (dom.window.document as unknown as { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? [];
  for (const sheet of sheets) {
    for (const rule of Array.from(sheet.cssRules) as CSSStyleRule[]) {
      if (id && rule.selectorText === `[data-chat-box="${id}"] .sticker-grow`) return rule.style.getPropertyValue("--chat-box-h");
    }
  }
  return "";
}

// A height change costs one layout of the list: the scroller is pinned first (its scrollHeight read is
// the frame's one layout), the height is read after it on a clean layout, and the value reaches only
// the stickers, through one rule per scroller, never as an inherited property on the scroller that
// restyles every row. The rule goes with the scroller.
test("a height change pins first, then hands the height to that scroller's stickers only; the first never animates", () => {
  const log: string[] = [];
  const a = scroller(log, 412);
  const b = scroller([], 270);
  const stopA = fit!.watchChatBox(a.el, null, () => { a.el.scrollTop = a.el.scrollHeight; });
  const stopB = fit!.watchChatBox(b.el, null, () => {});
  ro.fire();
  // The first measurement replaces the stand-in at once: the grow transition is held off around it,
  // with a style flush before it is let go (else the browser sees one change and animates it).
  assert.deepEqual(log, ["read scrollHeight", "read clientHeight", "+data-chat-box", "+data-chat-box-first", "flush", "-data-chat-box-first"]);
  assert.equal(ruleHeight(a.el), "412px");
  assert.equal(ruleHeight(b.el), "270px", "each scroller has its own rule");
  assert.equal(a.el.style.getPropertyValue("--chat-box-h"), "", "never the scroller's own inherited property");
  log.length = 0;
  ro.fire();
  assert.deepEqual(log, ["read scrollHeight", "read clientHeight"], "no change, no write");
  a.resize(300);
  ro.fire();
  assert.deepEqual(log.slice(2), ["read scrollHeight", "read clientHeight"], "later changes are plain writes (a boost's grow keeps its animation)");
  assert.equal(ruleHeight(a.el), "300px");
  assert.equal(ruleHeight(b.el), "270px");
  stopA();
  assert.equal(a.el.getAttribute("data-chat-box"), null);
  const left = (dom.window.document as unknown as { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets.flatMap((s) => Array.from(s.cssRules));
  assert.equal(left.length, 1, "the gone scroller's rule is removed; the other stays");
  stopB();
});

// Safari before 16.4 (a declared target) has no constructable stylesheets: the height goes on the
// scroller inline there, as before, so boosted stickers still grow.
test("without constructable stylesheets the height is written on the scroller, and removed with it", () => {
  const log: string[] = [];
  const a = scroller(log, 412);
  const old = { CSSStyleSheet: function () { throw new TypeError("Illegal constructor"); } };
  Object.defineProperty(a.el, "ownerDocument", { value: { defaultView: old } });
  const stop = fit!.watchChatBox(a.el, null, () => { a.el.scrollTop = a.el.scrollHeight; });
  ro.fire();
  assert.equal(a.el.style.getPropertyValue("--chat-box-h"), "412px");
  assert.deepEqual(log, ["read scrollHeight", "read clientHeight", "+data-chat-box-first", "flush", "-data-chat-box-first"]);
  a.resize(300);
  ro.fire();
  assert.equal(a.el.style.getPropertyValue("--chat-box-h"), "300px");
  stop();
  assert.equal(a.el.style.getPropertyValue("--chat-box-h"), "");
});

test("the live chat's scroller (useAnchoredChat) hands its height to its stickers, and drops its rule on unmount", async () => {
  const el = dom.window.document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 512, configurable: true });
  Object.defineProperty(el, "scrollHeight", { value: 2000, configurable: true });
  const items = ["a"];
  const h = await mountHook(() => {
    const r = useAnchoredChat<string>({ items, getKey: (s) => s });
    if (!r.scrollRef.current) r.scrollRef.current = el;
    return r;
  });
  await h.act(() => { ro.fire(); });
  assert.equal(ruleHeight(el), "512px");
  assert.equal(el.style.getPropertyValue("--chat-box-h"), "");
  await h.unmount();
  assert.equal(ruleHeight(el), "");
});

test("wiring: the chat row sizes its sticker by the rule", () => {
  const msg = read("app/features/chat/ChatMessage.tsx", /\}\);\s*$/);
  const sticker = msg.slice(msg.indexOf('className="sticker-grow"'));
  const style = sticker.slice(0, sticker.indexOf("/>"));
  assert.match(style, /\.\.\.stickerImgSize\(stickerScale, stickerRatio\)/);
  assert.match(style, /onLoad=\{onStickerLoad\}/);
  assert.doesNotMatch(style, /maxWidth: "none"|min\(70vh, 600px\)|height: `\$\{STICKER_BASE_EM/, "the old, unbounded size");
  const grow = read("app/lib/useStickerGrow.ts", /\}\s*$/);
  assert.match(grow, /naturalWidth \/ img\.naturalHeight/, "the proportions come from the picture itself");
  assert.match(grow, /if \(img\?\.complete\) readRatio\(img\);/, "a picture loaded before hydration is read from the element");
  assert.match(grow, /return \{ rowRef, stickerImgRef, stickerScale, stickerRatio, onStickerLoad \};/);
  // The grow animation runs on the width too (it ends at the bounded size: the transition's target
  // is the computed min()).
  const css = readFileSync(join(web, "app/globals.css"), "utf8");
  assert.match(css, /\n\[data-chat-box-first\] \.sticker-grow \{\s*transition: none;\s*\}/, "the hold the first measurement takes");
  assert.match(css, /\.sticker-grow \{[^}]*transition: height var\(--anim-slow\) cubic-bezier\(0\.34, 1\.56, 0\.64, 1\),\s*width var\(--anim-slow\) cubic-bezier\(0\.34, 1\.56, 0\.64, 1\);/);
});
