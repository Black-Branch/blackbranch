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
// The chat's height comes from the scroller itself: every chat scroller writes its clientHeight
// into --chat-box-h (useAnchoredChat.ts, ChatOverlay.tsx). A container query would need the
// scroller to be a size container, which also makes it the containing block of every fixed-position
// child (the menus and toolbars inside the rows): a measured variable changes nothing else.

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

/** Write the scroller's visible height into CHAT_BOX_H_VAR, only when it changed (it is written from
 *  a ResizeObserver that also watches the content, which the new height resizes). The first write
 *  holds the grow transition off, with a style flush before letting it go: without the flush the
 *  browser sees one change and animates it. */
export function setChatBoxHeight(el: HTMLElement): void {
  const h = `${el.clientHeight}px`;
  const was = el.style.getPropertyValue(CHAT_BOX_H_VAR);
  if (was === h) return;
  if (was === "") el.setAttribute(FIRST_ATTR, "");
  el.style.setProperty(CHAT_BOX_H_VAR, h);
  if (was === "") {
    void el.offsetHeight;
    el.removeAttribute(FIRST_ATTR);
  }
}
