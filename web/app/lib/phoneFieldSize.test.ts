// Task 89 items 4 + 3b, from a viewer with limited hand use who leans on voice-to-text.
//   4 (ticket #264, "the page zoom constantly adjusts itself to over zoomed"): iOS zooms the page
//     into a focused field whose text is under 16 px and does not zoom back. Measured at 390 px on
//     the throwaway pair: the chat box at the smallest Text size (10.4 px), the emote search, the
//     custom status, the channel search, Settings' search and number boxes (12–14 px). Fix at the
//     source: on a phone (Q_DEVICE_MOBILE) every text field is at least 16 px — one token,
//     `--field-text-min` (0 elsewhere, so a computer looks exactly as before); a field sized by a
//     class takes it from one unlayered rule, a field sized inline by the chat text size takes it
//     through FIELD_CHAT_FONT. Pinch zoom is NOT disabled: the viewport sets no maximum-scale and
//     no user-scalable, and no script of ours changes the viewport.
//   3b: the chat box's own controls stay DRAWN at their `--composer-ctl` diameter, as before (37 px at
//     the default text size, 23 px at the smallest: the typing width matters more than the drawn
//     size — the lead, after a first build drew them at 44 and took ~28 px from the box). On a touch
//     screen each borrows an invisible TAP area (`.composer-hit::after`): 44 px tall, and as wide as
//     44 px allows without crossing half the gap to its neighbour — two tap areas never overlap and
//     none reaches the text box. The reply banner's ✕ (10 × 26) borrows tap-hit-44.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/phoneFieldSize.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments, stripCssComments } from "./testSource.ts";
import { Q_DEVICE_MOBILE } from "./deviceQueries.ts";

const web = process.cwd();
const rawCss = readFileSync(join(web, "app/globals.css"), "utf8");
const css = stripCssComments(rawCss);
const src = (rel: string) => stripComments(readFileSync(join(web, rel), "utf8"));

/** The bodies of every `@media <Q_DEVICE_MOBILE> { … }` block (one level of nesting). */
function phoneBlocks(): string[] {
  const out: string[] = [];
  let at = 0;
  const head = `@media ${Q_DEVICE_MOBILE} {`;
  while ((at = css.indexOf(head, at)) >= 0) {
    let depth = 0, i = at + head.length - 1;
    for (; i < css.length; i++) { if (css[i] === "{") depth++; else if (css[i] === "}" && --depth === 0) break; }
    out.push(css.slice(at + head.length, i));
    at = i;
  }
  return out;
}

test("the field floor is 0 everywhere and 16 px only on a phone; the controls' drawn size has NO phone floor", () => {
  assert.match(css, /:root\s*\{\s*--field-text-min:\s*0px;\s*\}/, "the computer's value: no floor");
  const phone = phoneBlocks().join("\n");
  assert.match(phone, /:root\s*\{\s*--field-text-min:\s*16px;\s*\}/);
  assert.doesNotMatch(css, /--composer-ctl-min/, "the drawn controls are not grown on a phone");
});

test("on a phone every class-sized text field takes the floor, from ONE unlayered rule", () => {
  const phone = phoneBlocks().join("\n");
  const rule = /input:not\(\[type=checkbox\]\):not\(\[type=radio\]\):not\(\[type=range\]\):not\(\[type=color\]\):not\(\[type=file\]\):not\(\[type=button\]\):not\(\[type=submit\]\):not\(\[type=reset\]\):not\(\[type=image\]\),\s*textarea,\s*select\s*\{\s*font-size:\s*var\(--field-text-min\);\s*\}/;
  assert.match(phone, rule);
  // Unlayered on purpose: it must beat a field's text-xs utility. Not inside @layer.
  const at = rawCss.indexOf("font-size: var(--field-text-min);");
  const before = rawCss.slice(0, at);
  assert.ok((before.match(/@layer[^{]*\{/g) ?? []).length === 0 || before.lastIndexOf("@layer") < before.lastIndexOf("}"), "the rule sits outside any @layer");
});

test("a field sized by the chat text size keeps its size but never under the floor", () => {
  assert.match(src("app/lib/chatFont.ts"), /export const FIELD_CHAT_FONT = "max\(var\(--field-text-min, 0px\), var\(--chat-font-size, 0\.875rem\)\)";/);
  assert.match(src("app/lib/chatFont.ts"), /export function fieldFont\(size: string\): string \{\s*return `max\(var\(--field-text-min, 0px\), \$\{size\}\)`;/);
  const field = src("app/components/ChatComposerField.tsx");
  assert.equal((field.match(/fontSize: FIELD_CHAT_FONT,/g) ?? []).length, 2, "the chat box and its placeholder overlay, alike");
  assert.match(field, /maxHeight: expanded \? `calc\(\$\{FIELD_CHAT_FONT\} \* 7\)` : CTL_SIZE/);
  assert.match(src("app/components/FeedPanel/index.tsx"), /style=\{\{ fontSize: fieldFont\(FONT\) \}\}/);
  assert.match(src("app/components/forum/ForumToolbar.tsx"), /style=\{\{ fontSize: FIELD_CHAT_FONT \}\}/);
  const post = src("app/features/community/NewPostModal.tsx");
  assert.match(post, /fontSize: fieldFont\("var\(--text-chat-lg\)"\)/);
  assert.match(post, /fontSize: FIELD_CHAT_FONT, fontFamily/);
  assert.match(post, /fontSize: fieldFont\("var\(--text-chat-md\)"\)/);
});

test("no text field is sized inline by the chat scale WITHOUT the floor", () => {
  for (const rel of ["app/components/ChatComposerField.tsx", "app/components/FeedPanel/index.tsx", "app/components/forum/ForumToolbar.tsx", "app/features/community/NewPostModal.tsx"]) {
    const s = src(rel);
    for (const m of s.matchAll(/<(input|textarea)\b[\s\S]*?\/?>/g)) {
      const fs = /fontSize: ([^,}]+)/.exec(m[0]);
      if (fs) assert.match(fs[1]!, /FIELD_CHAT_FONT|fieldFont\(/, `${rel}: a field sized ${fs[1]} with no floor`);
    }
  }
});

test("the controls' diameter is the chat line's, as before; the field's padding centres the FIELD's own line in it", () => {
  // Exactly main's terms (37 px at the default size, 23 px at the smallest).
  assert.match(css, /--composer-line: calc\(var\(--chat-font-size, 0\.875rem\) \* 1\.25\);\s*--composer-ctl: {2}calc\(var\(--composer-line\) \+ 0\.5rem \+ 2px\);/);
  // The field's line is its own font's (the 16 px floor); its padding is what is left, never negative.
  assert.match(css, /--composer-field-font:\s*max\(var\(--field-text-min, 0px\), var\(--chat-font-size, 0\.875rem\)\);\s*--composer-field-line:\s*calc\(var\(--composer-field-font\) \* 1\.25\);\s*--composer-field-pad:\s*max\(0px, calc\(\(var\(--composer-ctl\) - var\(--composer-field-line\) - 2px\) \/ 2\)\);/);
  // At the smallest size the 16 px field line (20 px) + its 2 px border still fits the 23 px control.
  const c = 0.65 * 16, f = Math.max(16, c);
  assert.ok((c * 1.25 + 8 + 2) - (f * 1.25) - 2 >= 0, "the field's line fits the drawn control at the smallest text size");
});

test("tap areas: 44 px tall, as wide as 44 px allows up to half the gap; on a touch screen only", () => {
  const out: string[] = []; let at = 0; const head = "@media (pointer: coarse) {";
  while ((at = css.indexOf(head, at)) >= 0) { let d = 0, i = at + head.length - 1; for (; i < css.length; i++) { if (css[i] === "{") d++; else if (css[i] === "}" && --d === 0) break; } out.push(css.slice(at, i)); at = i; }
  const coarse = out.join("\n");
  assert.match(coarse, /\.composer-hit\s*\{[^}]*--hit-x:\s*max\(0px, calc\(\(44px - var\(--composer-ctl\)\) \/ 2\)\);/);
  assert.match(coarse, /\.composer-hit::after\s*\{[^}]*left:\s*calc\(-1 \* var\(--hit-l\) - var\(--hit-border, 0px\)\);[^}]*right:\s*calc\(-1 \* var\(--hit-r\) - var\(--hit-border, 0px\)\);[^}]*top:\s*calc\(-1 \* var\(--hit-x\) - var\(--hit-border, 0px\)\);[^}]*bottom:\s*calc\(-1 \* var\(--hit-x\) - var\(--hit-border, 0px\)\);/);
  assert.match(coarse, /\.composer-hit\[class~="border"\]\s*\{\s*--hit-border:\s*1px;\s*\}/, "an outlined control's tap area is measured from its outer edge");
  assert.match(coarse, /\.composer-hit\[data-hit-l="gap"\]\s*\{\s*--hit-l:\s*min\(var\(--hit-x\), calc\(var\(--composer-gap\) \/ 2\)\);/);
  assert.match(coarse, /\.composer-hit\[data-hit-r="gap"\]\s*\{\s*--hit-r:\s*min\(var\(--hit-x\), calc\(var\(--composer-gap\) \/ 2\)\);/);
  assert.match(coarse, /\.composer-hit\[data-hit-l="gap-mr1"\]\s*\{\s*--hit-l:\s*min\(var\(--hit-x\), calc\(\(var\(--composer-gap\) \+ 0\.25rem\) \/ 2\)\);/);
  assert.match(coarse, /\.composer-hit\[data-hit-r="gap-mr1"\]\s*\{\s*--hit-r:\s*min\(var\(--hit-x\), calc\(\(var\(--composer-gap\) \+ 0\.25rem\) \/ 2\)\);/);
  // An open collapsible control must not clip its own tap area; a folded one still clips (and takes no taps).
  assert.match(coarse, /\.composer-collapsible\[data-collapsed="false"\]\s*\{[^}]*overflow:\s*visible;/);
});

test("each control carries its tap area, with the side facing each neighbour named", () => {
  assert.match(src("app/components/UserMenu.tsx"), /className="composer-hit relative shrink-0 mr-1"\s*data-hit-r="gap-mr1"/, "the avatar: the bar's edge on its left, Send to beyond its mr-1 on its right");
  assert.match(src("app/components/SendToButton.tsx"), /className=\{`composer-hit relative \$\{ctlClass\(!!forcedDest\)\} mx-0 chat-sendto-btn`\}\s*data-hit-l="gap-mr1" data-hit-r="gap"/);
  assert.match(src("app/components/ComposerToolsPopover.tsx"), /className=\{`composer-hit relative composer-collapsible chat-tools-btn \$\{ctlClass\(showTools \|\| spendMode !== null\)\}`\}\s*data-hit-l="gap" data-hit-r="gap"/);
  assert.match(src("app/features/chat/ChatInput.tsx"), /className="composer-hit relative tap-press chat-send-btn [^"]*"\s*data-hit-l="gap"/, "Send: a neighbour on its left, the bar's edge on its right");
});

test("the reply banner's ✕ borrows a 44 × 44 hit area on a touch screen", () => {
  assert.match(src("app/features/chat/ChatInput.tsx"), /aria-label="Cancel reply" className="tap-hit-44 shrink-0/);
});

test("pinch zoom is kept: no maximum-scale, no user-scalable, no script setting the viewport", () => {
  const layout = src("app/layout.tsx");
  const vp = layout.slice(layout.indexOf("export const viewport"), layout.indexOf("};", layout.indexOf("export const viewport")));
  assert.ok(vp.length > 40, "the viewport export was found");
  assert.doesNotMatch(vp, /maximumScale|userScalable|minimumScale/);
});

test("globals.css is whole — vacuity anchor", () => {
  assert.ok(phoneBlocks().length >= 2, "the phone blocks were found");
  assert.ok(rawCss.trimEnd().endsWith("}"), "globals.css truncated");
});
