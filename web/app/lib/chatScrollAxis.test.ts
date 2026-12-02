// The chat scrollers scroll on ONE axis, and it is the vertical one: a large
// sticker must not let the conversation slide sideways.
//
// Per spec, `overflow-y: auto` with `overflow-x` left at `visible` computes the
// used `overflow-x` to `auto`, so a scroller that declares only the vertical
// axis is a horizontal scroller too — and a hidden scrollbar (`no-scrollbar`)
// hides that until a swipe moves the column.
//
// What overflowed: a boosted sticker (bounded to its row since task 109, see
// stickerFit.ts) and oversized emotes, which take `max-width: none` in renderText.
//
// The fix is the container: clipping it crops anything wider at the column edge
// instead of dragging the column along.
//
// `clip`, not `hidden`. `hidden` makes the element a scroll container in its
// own right (programmatically scrollable, and a containing block for fixed
// descendants) — which is the thing being removed. `clip` just clips.
//
// Run: node --test app/lib/chatScrollAxis.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stripComments } from "./testSource.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => stripComments(readFileSync(join(here, rel), "utf8"));

/** The three elements that own a chat message list and scroll it. */
const SCROLLERS: Array<{ file: string; anchor: string; what: string }> = [
  {
    file: "../features/chat/ChatSidebar.tsx",
    anchor: "chat-scroll-layer",
    what: "the site's chat panel",
  },
  {
    file: "../features/chat/ChatOverlay.tsx",
    anchor: "h-screen w-screen overflow-y-auto",
    what: "the OBS browser-source overlay",
  },
  {
    file: "../features/chat/ChatWindow.tsx",
    anchor: "chat-scroll-layer",
    what: "the chat window (/chat)",
  },
];

test("every chat scroller clips horizontally instead of scrolling sideways", () => {
  for (const { file, anchor, what } of SCROLLERS) {
    const src = read(file);
    const at = src.indexOf(anchor);
    assert.ok(at !== -1, `anchor lost in ${file} — cannot locate ${what}'s scroll container`);
    // The class list is one string literal; read to the end of it rather than a
    // fixed character window, which would silently pass if classes were added.
    const quote = src.lastIndexOf("`", at) !== -1 && src.lastIndexOf("`", at) > src.lastIndexOf('"', at)
      ? "`"
      : '"';
    const end = src.indexOf(quote, at);
    const classes = src.slice(src.lastIndexOf(quote, at) + 1, end === -1 ? at + 200 : end);

    assert.match(classes, /overflow-y-auto/, `${what} no longer scrolls vertically at all`);
    assert.match(
      classes,
      /overflow-x-clip/,
      `${what} has no overflow-x, so it is a HORIZONTAL scroller too — one boosted ` +
      `sticker drags the whole conversation sideways`
    );
    assert.doesNotMatch(
      classes,
      /overflow-x-(auto|scroll|visible)/,
      `${what} explicitly re-enables horizontal scrolling`
    );
  }
});

test("the sticker fits its row: its width is bounded by the row, not left to the clip", () => {
  // Task 109 (k, 2026-11-24): a boosted sticker never outgrows the chat. The clip above stays (it
  // is what keeps anything else from sliding the column), and the sticker itself is bounded to its
  // row with its proportions kept (stickerFit.ts, stickerFit.test.ts).
  const msg = read("../features/chat/ChatMessage.tsx");
  const sticker = msg.slice(msg.indexOf("sticker-grow"));
  const tag = sticker.slice(0, sticker.indexOf("/>"));
  assert.match(tag, /\.\.\.stickerImgSize\(/, "the sticker's size comes from the bounded rule");
  assert.doesNotMatch(tag, /maxWidth: "none"/, "the unbounded width is back: a boosted sticker runs past its row");
});
