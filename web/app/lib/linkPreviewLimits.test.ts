// Which urls in a row become preview cards: the message's own links as uniqueUrls gives them
// (one per thing shown, the first three — textFormat.test.ts, and the row's real shapes in
// linkPreviewSources.test.ts), and none at all when the message already carries Discord's own
// unfurl (bridged as a discord-embed blockquote) — otherwise the row would fire one card per href
// INSIDE the embed on top of the embed itself.
//
// Run: node --test app/lib/linkPreviewLimits.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stripComments } from "./testSource.ts";
import { previewCandidates } from "./linkPreviewLimits.ts";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

const urls = ["https://a.example/1", "https://a.example/2", "https://a.example/3"];

test("without an embed, the message's preview links are the cards", () => {
  assert.deepEqual(previewCandidates(urls, false), urls);
  assert.deepEqual(previewCandidates([], false), []);
});

test("a message carrying a Discord embed gets no cards at all", () => {
  assert.deepEqual(previewCandidates(urls, true), []);
  assert.deepEqual(previewCandidates(urls.slice(0, 1), true), []);
});

test("the row renders cards ONLY through previewCandidates, on every body path", () => {
  const src = readFileSync(join(webRoot, "app/components/MatrixMessageRow.tsx"), "utf8");
  assert.match(src.slice(-300), /export const MatrixMessageRow = memo\(MatrixMessageRowImpl, rowPropsEqual\);\s*$/);
  const row = stripComments(src);
  // Task 100: the row's cards come from rowPreviewCards (messageRowParts.tsx), which feeds
  // previewCandidates; linkPreviewSources.test.ts runs it on the bridge's real shapes.
  assert.match(row, /const cards = rowPreviewCards\(previewUrls, \{ fromDiscord, htmlTree \}\);/);
  assert.match(row, /\{cards\.map\(\(url\) => <LinkPreview key=\{url\} url=\{url\} \/>\)\}/);
  assert.equal((row.match(/<LinkPreview /g) ?? []).length, 1, "one render site, fed by the capped list");
  assert.doesNotMatch(row, /previewUrls\.map\(/, "the uncapped list must never reach LinkPreview");
});

// Vacuity anchor at the END: the function discriminates on its embed input.
test("the embed input matters", () => {
  assert.notDeepEqual(previewCandidates(urls, false), previewCandidates(urls, true));
});
