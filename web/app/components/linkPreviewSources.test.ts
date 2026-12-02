// Task 100 (k, 2026-11-20): "link embeds have a tendency to create multiple previews because of
// links within the previews." Which links in a message become preview cards, run through the
// row's own extractor (messageBody → rowPreviewCards) on the shapes the rooms really carry.
//
// The bridge (OOYE, since 2026-11-07) sends Discord's unfurl of a link as its OWN event: an
// m.notice from the Discord person's ghost whose formatted body is one plain <blockquote> (no
// class) — title link, description, fields, footer. Measured on the community rooms 2026-11-20:
// 57 such notices, 23 of them with 2+ links inside. The old guard only knew mautrix's
// `class="discord-embed"` (inside the person's own message), which this bridge never sends, so
// every link INSIDE the unfurl became a card of its own under it. The texts below are written for
// this test; none is a real message.
//
// Run: node --test app/components/linkPreviewSources.test.ts

import { dom } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../lib/testSource.ts";
const { messageBody, rowPreviewCards } = await import("./messageRowParts.tsx");
const { sanitizeMatrixHtml } = await import("../lib/matrixHtml.ts");

// The sanitizer parses with the browser's DOMParser; without one it reads the markup as text.
(globalThis as unknown as { DOMParser: unknown }).DOMParser = dom.window.DOMParser;

const GHOST = "@_ooye_someone:site.test";
const NATIVE = "@someone:site.test";

/** The cards a row draws for one event, through the row's own parts. */
function cardsFor(content: Record<string, unknown>, sender: string, fromDiscord: boolean): string[] {
  const html = content.format === "org.matrix.custom.html" && typeof content.formatted_body === "string" ? content.formatted_body : null;
  const htmlTree = html === null ? null : sanitizeMatrixHtml(html);
  const { previewUrls } = messageBody({
    evType: "m.room.message", content, dc: content, senderId: sender, senderLabel: "someone", shownLabel: "someone",
    fromDiscord, stripReply: false, htmlTree, emotes: {},
  });
  return rowPreviewCards(previewUrls, { fromDiscord, msgtype: content.msgtype, htmlTree });
}

const text = (body: string) => ({ msgtype: "m.text", body });
const html = (msgtype: string, body: string, formatted_body: string) => ({ msgtype, body, format: "org.matrix.custom.html", formatted_body });

// The bridge's unfurl notice, in the shapes measured (title only; title + description links;
// title + fields + footer; an unfurl quoting another unfurl).
const unfurls = [
  html("m.notice", "| ## [A page](https://example.com/page)\n| A description.",
    `<blockquote><p><strong><a href="https://example.com/page">A page</a></strong></p><p>A description.</p></blockquote>`),
  html("m.notice", "| ## [A page](https://example.com/page)\n| See [one](https://one.example/x) and [two](https://two.example/y)",
    `<blockquote><p><strong><a href="https://example.com/page">A page</a></strong></p><p>See <a href="https://one.example/x">one</a> and <a href="https://two.example/y">two</a> and https://three.example/z</p><p><sub>example.com</sub></p></blockquote>`),
  html("m.notice", "| ## [Author](https://example.com/author)",
    `<blockquote><p><strong><a href="https://example.com/author">Author</a></strong></p><p><strong><a href="https://example.com/post">A post</a></strong></p><p><a href="https://a.example/1">1</a> <a href="https://a.example/2">2</a> <a href="https://a.example/3">3</a></p><p><sub><a href="https://example.com">site</a></sub></p></blockquote>`),
  html("m.notice", "| ## [Outer](https://example.com/outer)",
    `<blockquote><p><strong><a href="https://example.com/outer">Outer</a></strong></p><blockquote><strong><a href="https://example.com/inner">Inner</a></strong> <a href="https://b.example/1">x</a></blockquote><p><a href="https://b.example/2">y</a></p></blockquote><p></p>`),
];

test("the bridge's unfurl of a link is the preview: no link inside it becomes a card, at any depth", () => {
  for (const u of unfurls) {
    const tree = sanitizeMatrixHtml(u.formatted_body).nodes;
    assert.ok(tree.some((n) => n.t === "el" && n.tag === "blockquote"), "vacuity: parsed as markup, not text");
    assert.deepEqual(cardsFor(u, GHOST, true), [], u.body);
  }
});

test("the person's own message still gets one card per link they wrote; the same link twice is one card", () => {
  assert.deepEqual(cardsFor(text("look https://example.com/page"), GHOST, true), ["https://example.com/page"], "from Discord");
  assert.deepEqual(cardsFor(text("look https://example.com/page"), NATIVE, false), ["https://example.com/page"], "from the site");
  assert.deepEqual(cardsFor(text("https://example.com/page and again https://example.com/page/"), NATIVE, false), ["https://example.com/page"]);
  assert.deepEqual(
    cardsFor(html("m.text", "[a](https://example.com/page) https://example.com/page", `<a href="https://example.com/page">a</a> https://example.com/page`), NATIVE, false),
    ["https://example.com/page"], "an anchor and the same bare link: one card");
});

test("the cap holds: three cards per message", () => {
  const many = "https://a.example/1 https://a.example/2 https://a.example/3 https://a.example/4 https://a.example/5 https://a.example/6";
  assert.deepEqual(cardsFor(text(many), NATIVE, false), ["https://a.example/1", "https://a.example/2", "https://a.example/3"]);
});

test("only the bridge can say 'this is an unfurl': a site account's notice of the same shape keeps its cards", () => {
  assert.deepEqual(cardsFor(unfurls[0]!, NATIVE, false), ["https://example.com/page"]);
  // A Discord person's quote in a normal message is their words, not an unfurl.
  assert.deepEqual(
    cardsFor(html("m.text", "> https://example.com/page", `<blockquote><a href="https://example.com/page">https://example.com/page</a></blockquote>`), GHOST, true),
    ["https://example.com/page"]);
});

test("mautrix's class-marked embed inside a message still switches the cards off", () => {
  const legacy = html("m.text", "https://example.com/page", `https://example.com/page <blockquote class="discord-embed"><a href="https://example.com/page">t</a> <a href="https://x.example/1">x</a></blockquote>`);
  assert.deepEqual(cardsFor(legacy, GHOST, true), []);
});

// Both rows (the Community timeline and DMs; the Forums tab) take their cards from this one part.
test("both message rows draw cards only through rowPreviewCards", () => {
  for (const file of ["app/components/MatrixMessageRow.tsx", "app/components/forum/ForumMessage.tsx"]) {
    const src = stripComments(readFileSync(file, "utf8"));
    assert.match(src, /const cards = rowPreviewCards\(previewUrls, \{ fromDiscord, msgtype: [a-z]+\.msgtype, htmlTree \}\);/, file);
    assert.doesNotMatch(src, /previewCandidates\(/, `${file}: no second rule`);
    assert.equal((src.match(/<LinkPreview /g) ?? []).length, 1, file);
  }
  const parts = stripComments(readFileSync("app/components/messageRowParts.tsx", "utf8"));
  assert.ok(parts.trimEnd().endsWith("}"), "END anchor");
});
