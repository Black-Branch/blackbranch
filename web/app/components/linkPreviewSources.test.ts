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
  return rowPreviewCards(previewUrls, { fromDiscord, htmlTree });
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

// A Discord person's reply to a post the bridge never copied (the FixTweet bot is kept out of the
// bridge): OOYE 3.8.3 (message-to-event.js, the repliedToUnknownEvent branch) puts the answered
// post in a <blockquote> ahead of the person's own words, with NO reply relation, and the same
// lines as "> " in the body. The owner saw the answered post's cards repeated under the reply.
const fixTweetQuote =
  `<blockquote>In reply to 2 minutes ago from Tweetbot:<br>`
  + `<a href="https://fxtwitter.com/someone/status/1111">Tweet ▸ @someone</a> `
  + `<a href="https://x.com/someone/status/1111">https://x.com/someone/status/1111</a> `
  + `https://fixupx.com/someone/status/1111 <a href="https://example.com/story">story</a></blockquote>`;
const fixTweetQuoteBody =
  "> In reply to 2 minutes ago:\n> Tweetbot: [Tweet ▸ @someone](https://fxtwitter.com/someone/status/1111) "
  + "https://x.com/someone/status/1111 https://fixupx.com/someone/status/1111 [story](https://example.com/story)\n\n";
const replyToUnbridged = (ownBody: string, ownHtml: string) => html("m.text", fixTweetQuoteBody + ownBody, fixTweetQuote + ownHtml);

test("a reply to an unbridged post: no card from the quote, one card per link the person wrote", () => {
  assert.ok(sanitizeMatrixHtml(fixTweetQuote).nodes.some((n) => n.t === "el" && n.tag === "blockquote"), "vacuity: parsed as markup");
  assert.deepEqual(cardsFor(replyToUnbridged("so true", "so true"), GHOST, true), []);
  assert.deepEqual(
    cardsFor(replyToUnbridged(
      "this one https://x.com/other/status/2222 https://fxtwitter.com/other/status/2222",
      `this one <a href="https://x.com/other/status/2222">https://x.com/other/status/2222</a> https://fxtwitter.com/other/status/2222`,
    ), GHOST, true),
    ["https://x.com/other/status/2222"], "the person's own tweet, written as two addresses: one card");
  // The same shape without formatted_body: the body's leading "> " lines are the quote.
  assert.deepEqual(cardsFor(text(fixTweetQuoteBody + "so true"), GHOST, true), []);
  assert.deepEqual(cardsFor(text(fixTweetQuoteBody + "see https://example.com/mine"), GHOST, true), ["https://example.com/mine"]);
});

test("a quote the message opens with is not the author's link, whoever sends it", () => {
  assert.deepEqual(
    cardsFor(html("m.text", "> https://example.com/page", `<blockquote><a href="https://example.com/page">https://example.com/page</a></blockquote>`), NATIVE, false),
    []);
  assert.deepEqual(
    cardsFor(html("m.text", "> https://example.com/page\n\nmine https://example.com/own", `<blockquote>https://example.com/page</blockquote>mine https://example.com/own`), NATIVE, false),
    ["https://example.com/own"]);
});

// OOYE 3.8.3 writes a Discord forward as its notice, then the forwarded message in a <blockquote>
// ("» " lines in the body): the forwarded link is what the person shares, so it keeps its card.
test("a quote later in the message keeps its cards: a bridged forward, a person quoting a link", () => {
  const forward = html("m.text", "[↷ Forwarded message]\n» https://example.com/shared",
    `↷ <em>Forwarded message</em><br><blockquote><a href="https://example.com/shared">https://example.com/shared</a></blockquote>`);
  assert.deepEqual(cardsFor(forward, GHOST, true), ["https://example.com/shared"]);
  assert.deepEqual(
    cardsFor(html("m.text", "look:\n> https://example.com/page", `look:<blockquote>https://example.com/page</blockquote>`), NATIVE, false),
    ["https://example.com/page"]);
});

test("a bare link in a message a mention pill forced into html still gets its card", async () => {
  const { buildMatrixMessage } = await import("../lib/buildMatrixMessage.ts");
  const c = buildMatrixMessage("@Casey look https://example.com/page", {}, undefined, [{ label: "Casey", userId: GHOST }]);
  assert.equal(c.format, "org.matrix.custom.html", "vacuity: the pill made it html");
  assert.deepEqual(cardsFor(c, NATIVE, false), ["https://example.com/page"], "the pill itself is no card");
});

test("one tweet is one card whatever its address; two tweets are two", () => {
  assert.deepEqual(
    cardsFor(text("https://x.com/someone/status/1111 https://fxtwitter.com/someone/status/1111 https://vxtwitter.com/i/status/1111"), NATIVE, false),
    ["https://x.com/someone/status/1111"]);
  assert.deepEqual(
    cardsFor(text("https://twitter.com/someone/status/1111 https://x.com/other/status/2222"), NATIVE, false),
    ["https://twitter.com/someone/status/1111", "https://x.com/other/status/2222"]);
  // Three addresses of one tweet do not use up the three-card limit: the link after them is a card.
  assert.deepEqual(
    cardsFor(text("https://x.com/someone/status/1111 https://twitter.com/someone/status/1111 https://fixupx.com/someone/status/1111 https://example.com/page"), NATIVE, false),
    ["https://x.com/someone/status/1111", "https://example.com/page"]);
});

test("at most three cards", () => {
  assert.deepEqual(
    cardsFor(text("https://a.example/1 https://a.example/2 https://a.example/3 https://a.example/4"), NATIVE, false),
    ["https://a.example/1", "https://a.example/2", "https://a.example/3"]);
});

test("mautrix's class-marked embed inside a message still switches the cards off", () => {
  const legacy = html("m.text", "https://example.com/page", `https://example.com/page <blockquote class="discord-embed"><a href="https://example.com/page">t</a> <a href="https://x.example/1">x</a></blockquote>`);
  assert.deepEqual(cardsFor(legacy, GHOST, true), []);
});

// Both rows (the Community timeline and DMs; the Forums tab) take their cards from this one part.
test("both message rows draw cards only through rowPreviewCards", () => {
  for (const file of ["app/components/MatrixMessageRow.tsx", "app/components/forum/ForumMessage.tsx"]) {
    const src = stripComments(readFileSync(file, "utf8"));
    assert.match(src, /const cards = rowPreviewCards\(previewUrls, \{ fromDiscord, htmlTree \}\);/, file);
    assert.doesNotMatch(src, /previewCandidates\(/, `${file}: no second rule`);
    assert.equal((src.match(/<LinkPreview /g) ?? []).length, 1, file);
  }
  const parts = stripComments(readFileSync("app/components/messageRowParts.tsx", "utf8"));
  assert.ok(parts.trimEnd().endsWith("}"), "END anchor");
});
