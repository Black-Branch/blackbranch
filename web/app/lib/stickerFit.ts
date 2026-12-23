// How big a sticker is drawn in a chat (task 109: "a boosted sticker never outgrows the chat"). Three
// bounds, the smallest wins: the boost's own size (STICKER_BASE_EM × stickerBoostScale em of the
// chat text), half the chat's visible height, and the row's width; the picture keeps its own
// proportions.
//
// Half, from the measurement (task-109 report): the shortest chat box measured is a phone on its side
// (844 × 390: a 270-px box at the largest text, 32 px, ~44-px lines). Half of it leaves 135 px, room
// for the sticker's own name line and the two newest lines under it; more than half left fewer than
// three. In a desktop column (688 px) half is 344 px, about what a fully boosted sticker already was
// at the default text (363 px).
//
// The chat's height comes from the scroller itself: every chat scroller is watched by watchChatBox
// (useAnchoredChat.ts, ChatOverlay.tsx), which measures its clientHeight and hands it to the stickers
// in it as --chat-box-h. A container query would need the scroller to be a size container, which also
// makes it the containing block of every fixed-position child (the menus and toolbars inside the
// rows): a measured variable changes nothing else.
//
// How the height reaches the stickers, and why in this order (a height change costs ONE layout of the
// list; before, it cost two or three):
// - The bottom is pinned (or the paused reader's place restored) FIRST: its scrollHeight read is the
//   one layout the frame needs. clientHeight is read after it, on a clean layout, for free.
// - The value is not an inherited property on the scroller (writing one restyles every row): it is the
//   declaration of one rule per scroller, `[data-chat-box="<id>"] .sticker-grow { --chat-box-h }`, in
//   one constructed stylesheet per document. Editing it restyles only the stickers (measured in
//   headless Chromium, 400 rows: 0.24 ms against 1.38 ms for the inherited write). It is written only
//   when the value changed, and the rule is removed when the scroller goes.
// - A sticker the new value resizes changes the content's size; the content is observed too and is
//   deeper than the scroller, so the ResizeObserver loop re-pins it in the same frame, before paint.

import type { CSSProperties } from "react";
import { STICKER_BASE_EM } from "./coins.ts";

/** The custom property each chat scroller carries: its visible height in px.
 *  @test-only exported so stickerFit.test.ts names the property the rule reads; setChatBoxHeight and
 *  stickerImgSize are its callers. */
export const CHAT_BOX_H_VAR = "--chat-box-h";
/** The most of the chat's visible height one sticker may take.
 *  @test-only exported so stickerFit.test.ts pins the measured share; stickerImgSize is its caller. */
export const STICKER_CHAT_SHARE = 0.5;

// Until the scroller has measured itself (a server-rendered sticker, painted before the page comes
// alive) the box stands at twice the unboosted sticker, so the share of it is the unboosted size: the
// first paint is never a boosted size the chat may not have room for (the window's height was: 450 px
// in a 270-px chat). Once measured, the first write replaces it with no animation (setChatBoxHeight).
const BOX_H = `var(${CHAT_BOX_H_VAR}, ${STICKER_BASE_EM / STICKER_CHAT_SHARE}em)`;
/** Held on a scroller for its first measurement only: globals.css turns the grow transition off under
 *  it, so a sticker going from its stand-in size to its measured one is not drawn as a boost. */
const FIRST_ATTR = "data-chat-box-first";

/** The sticker <img>'s size for a boost `scale` and the picture's width ÷ height (`ratio`; null until
 *  it has loaded). With the ratio, the WIDTH carries every bound and the height follows the picture,
 *  so a wide sticker narrows to its row without being squashed. Pure. */
export function stickerImgSize(scale: number, ratio: number | null): Pick<CSSProperties, "width" | "height" | "maxWidth" | "objectFit"> {
  if (ratio !== null && ratio > 0 && Number.isFinite(ratio)) {
    return { width: `min(${STICKER_BASE_EM * scale * ratio}em, calc(${BOX_H} * ${STICKER_CHAT_SHARE * ratio}), 100%)`, height: "auto", maxWidth: "100%", objectFit: "contain" };
  }
  // Until the proportions are known a wide picture may meet the row first: `contain` keeps it unsquashed.
  return { height: `min(${STICKER_BASE_EM * scale}em, calc(${BOX_H} * ${STICKER_CHAT_SHARE}))`, width: "auto", maxWidth: "100%", objectFit: "contain" };
}

/** The scroller's attribute its rule's selector names. */
const BOX_ATTR = "data-chat-box";

// One constructed sheet per document (a constructed sheet belongs to the document whose window made it).
const sheets = new WeakMap<Document, CSSStyleSheet>();
// rule is null where the browser has no constructable stylesheets (Safari before 16.4, still a declared
// target): there the height goes on the scroller inline, as it did before, and every row restyles.
const boxes = new WeakMap<HTMLElement, { rule: CSSStyleRule | null; h: string }>();
let lastId = 0;

function sheetFor(doc: Document): CSSStyleSheet | null {
  let sheet = sheets.get(doc);
  if (!sheet) {
    try { sheet = new doc.defaultView!.CSSStyleSheet(); } catch { return null; }
    doc.adoptedStyleSheets = [...(doc.adoptedStyleSheets ?? []), sheet];
    sheets.set(doc, sheet);
  }
  return sheet;
}

/** Hand the scroller's visible height to the stickers in it, only when it changed. Read it after the
 *  scroller is pinned (watchChatBox): the layout is clean then. The first write holds the grow
 *  transition off, with a style flush before letting it go: without the flush the browser sees one
 *  change and animates it. */
function setChatBoxHeight(el: HTMLElement): void {
  const h = `${el.clientHeight}px`;
  let box = boxes.get(el);
  if (box?.h === h) return;
  const first = !box;
  if (!box) {
    const sheet = sheetFor(el.ownerDocument);
    if (sheet) {
      const id = String(++lastId);
      const i = sheet.insertRule(`[${BOX_ATTR}="${id}"] .sticker-grow {}`, sheet.cssRules.length);
      box = { rule: sheet.cssRules[i] as CSSStyleRule, h: "" };
      el.setAttribute(BOX_ATTR, id);
    } else {
      box = { rule: null, h: "" };
    }
    boxes.set(el, box);
    el.setAttribute(FIRST_ATTR, "");
  }
  (box.rule ?? el).style.setProperty(CHAT_BOX_H_VAR, h);
  box.h = h;
  if (first) {
    void el.offsetHeight;
    el.removeAttribute(FIRST_ATTR);
  }
}

function releaseChatBox(el: HTMLElement): void {
  const box = boxes.get(el);
  if (!box) return;
  boxes.delete(el);
  el.removeAttribute(BOX_ATTR);
  if (!box.rule) { el.style.removeProperty(CHAT_BOX_H_VAR); return; }
  const sheet = box.rule.parentStyleSheet;
  if (!sheet) return;
  const i = Array.prototype.indexOf.call(sheet.cssRules, box.rule);
  if (i >= 0) sheet.deleteRule(i);
}

/** Watch a chat scroller and its content: on every resize of either (and of the visual viewport,
 *  where an overlaying phone keyboard announces itself), `pin` puts the list where it belongs (the
 *  bottom, or the paused reader's place), THEN the height is measured and handed to the stickers.
 *  Returns the cleanup, which also removes the scroller's rule. */
export function watchChatBox(el: HTMLElement, content: HTMLElement | null, pin: () => void): () => void {
  const onResize = () => {
    pin();
    setChatBoxHeight(el);
  };
  const ro = new ResizeObserver(onResize);
  ro.observe(el);
  if (content) ro.observe(content);
  const vv = el.ownerDocument.defaultView?.visualViewport;
  vv?.addEventListener("resize", onResize);
  return () => {
    ro.disconnect();
    vv?.removeEventListener("resize", onResize);
    releaseChatBox(el);
  };
}
