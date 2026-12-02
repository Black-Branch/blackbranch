// Task 65 follow-up 2: the first reload after a fresh visit jumped ~0.2 on prod. Measured: holding the
// emote and badge images back makes EVERY reload jump the same way (0.14–0.15), with no service
// worker involved — an image that is still loading is sized by its ALT TEXT (a `width: auto` box with
// `aspect-ratio` keeps the automatic minimum = the alt text's width: nyanCat 84 px, loaded 77 px; a
// badge's name wider than its 24 px). The worker only made the images late on that one reload. Now
// an image whose shape is known has an explicit width, so a loading one already has its loaded box.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/pendingImageBox.render.test.ts
import "./testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import "./testTsx.ts";

const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { renderText } = await import("./renderText.tsx");
const { BadgeImg } = await import("../features/chat/BadgeImg.tsx");

const html = (node: React.ReactNode) => renderToStaticMarkup(React.createElement(React.Fragment, null, node));
const styleOf = (markup: string, alt: string) => new RegExp(`<img[^>]*alt="${alt}"[^>]*style="([^"]*)"`).exec(markup)?.[1] ?? new RegExp(`<img[^>]*style="([^"]*)"[^>]*alt="${alt}"`).exec(markup)?.[1] ?? "";

test("an emote of known shape has an explicit width = its height × its ratio (no alt-text minimum)", () => {
  const out = html(renderText("hi nyanCat", { nyanCat: { url: "https://cdn.7tv.app/emote/x/2x.webp", zeroWidth: false, ar: 2.536 } }));
  const s = styleOf(out, "nyanCat");
  assert.match(s, /width:calc\(var\(--chat-emote-size, 1\.4em\) \* 2\.536\)/, s);
  assert.doesNotMatch(s, /width:auto/);
  assert.match(s, /height:var\(--chat-emote-size, 1\.4em\)/);
});

test("an emote of unknown shape keeps today's box (width from the image, a one-emote minimum while loading)", () => {
  const out = html(renderText("hi Odd", { Odd: { url: "https://cdn.betterttv.net/emote/y/3x.png", zeroWidth: false } }));
  const s = styleOf(out, "Odd");
  assert.match(s, /width:auto/);
});

test("a badge of known shape has an explicit width = its height × its ratio; unknown keeps width auto", () => {
  const known = styleOf(html(React.createElement(BadgeImg, { badge: { name: "Long badge name", imageUrl: "/b.png", ar: 1.156 }, still: false })), "Long badge name");
  assert.match(known, /width:calc\(var\(--chat-row-basis, 1\.352rem\) \* 1\.10 \* var\(--chat-badge-scale, 1\) \* 1\.156\)/, known);
  assert.match(known, /height:calc\(var\(--chat-row-basis, 1\.352rem\) \* 1\.10 \* var\(--chat-badge-scale, 1\)\)/, "the same height term the width is built from");
  assert.doesNotMatch(known, /width:auto/);
  const unknown = styleOf(html(React.createElement(BadgeImg, { badge: { name: "Outside", imageUrl: "https://x/b.png" }, still: false })), "Outside");
  assert.match(unknown, /width:auto/);
});
