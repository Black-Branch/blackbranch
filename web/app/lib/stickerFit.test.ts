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

test("the chat's height is written on the scroller, and only when it changed; the first write never animates", () => {
  assert.ok(fit, "app/lib/stickerFit.ts exists");
  const log: string[] = [];
  const props = new Map<string, string>();
  const el = {
    clientHeight: 412,
    get offsetHeight() { log.push("flush"); return 412; },
    setAttribute: (k: string) => log.push(`+${k}`),
    removeAttribute: (k: string) => log.push(`-${k}`),
    style: {
      getPropertyValue: (k: string) => props.get(k) ?? "",
      setProperty: (k: string, v: string) => { log.push(`${k}=${v}`); props.set(k, v); },
    },
  } as unknown as HTMLElement;
  fit!.setChatBoxHeight(el);
  // The first measurement replaces the stand-in at once: the grow transition is held off around it,
  // with a style flush before it is let go (else the browser sees one change and animates it).
  assert.deepEqual(log, ["+data-chat-box-first", "--chat-box-h=412px", "flush", "-data-chat-box-first"]);
  fit!.setChatBoxHeight(el);
  assert.equal(log.length, 4, "no change, no write");
  (el as unknown as { clientHeight: number }).clientHeight = 300;
  fit!.setChatBoxHeight(el);
  assert.deepEqual(log.slice(4), ["--chat-box-h=300px"], "later changes are plain writes (a boost's grow keeps its animation)");
});

test("wiring: the chat row sizes its sticker by the rule; every chat scroller writes its height", () => {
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
  // The site's chat panel and the chat window (useAnchoredChat), and the OBS overlay.
  const anchored = read("app/lib/useAnchoredChat.ts", /\}\s*$/);
  assert.match(anchored, /const assertBottom = \(\) => \{\s*setChatBoxHeight\(el\);/);
  const overlay = read("app/features/chat/ChatOverlay.tsx", /\}\s*$/);
  assert.match(overlay, /const assertBottom = \(\) => \{ setChatBoxHeight\(el\); el\.scrollTop = el\.scrollHeight; \};/);
  // The grow animation runs on the width too (it ends at the bounded size: the transition's target
  // is the computed min()).
  const css = readFileSync(join(web, "app/globals.css"), "utf8");
  assert.match(css, /\n\[data-chat-box-first\] \.sticker-grow \{\s*transition: none;\s*\}/, "the hold the first measurement takes");
  assert.match(css, /\.sticker-grow \{[^}]*transition: height var\(--anim-slow\) cubic-bezier\(0\.34, 1\.56, 0\.64, 1\),\s*width var\(--anim-slow\) cubic-bezier\(0\.34, 1\.56, 0\.64, 1\);/);
});
