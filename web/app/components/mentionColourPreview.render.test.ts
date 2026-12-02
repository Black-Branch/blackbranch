// Settings › Colours › Mentions & highlights (task 85, item 3): the sample sits on the surface the
// colours are really seen on — the chat's own message-area background, the ONE token the chat reads
// (ChatSidebar's message area: `var(--panel-tint-body)`) — not on the settings window's glass, where
// an 8% tint reads as a different, darker box than it does in chat.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/mentionColourPreview.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../lib/testTsx.ts";
const { default: MentionColourPreview } = await import("./MentionColourPreview.tsx");

test("the sample's background is the chat message area's own token, read from the chat itself", () => {
  const chat = readFileSync(join(process.cwd(), "app", "features", "chat", "ChatSidebar.tsx"), "utf8");
  const token = /className=\{`chat-msg-area[^`]*`\}[\s\S]{0,1200}?background: "(var\(--[a-z-]+\))"/.exec(chat)?.[1];
  assert.equal(token, "var(--panel-tint-body)", "vacuity: the message area's background was found where the chat sets it");
  const html = renderToStaticMarkup(createElement(MentionColourPreview));
  const box = /<div[^>]*aria-label="Preview"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(box, "the sample");
  assert.match(box, new RegExp(`style="background:${token.replace(/[()]/g, "\\$&")}"`), "the same token, no colour of its own");
  // Its rows are still the chat's own rows (the colours arrive through the classes the chat uses).
  assert.match(html, /class="chat-msg-row chat-row-mention/);
  assert.match(html, /class="chat-msg-row chat-row-word/);
});
