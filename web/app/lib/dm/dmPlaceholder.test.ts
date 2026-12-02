// The chat box while a DM window holds it says who the line goes to: "Message <name>", one line at
// 390 px — a long name is cut in code, never by the field wrapping.
// Run: node --test app/lib/dm/dmPlaceholder.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dmPlaceholder, composerPlaceholder, HELP_DESK_PLACEHOLDER } from "./dmPlaceholder.ts";

test("short label", () => {
  assert.equal(dmPlaceholder("casey"), "Message casey");
});

test("a 24-character label is kept whole", () => {
  const l = "a".repeat(24);
  assert.equal(dmPlaceholder(l), `Message ${l}`);
});

test("a 32-character label → exactly \"Message \" + 23 chars + \"…\"", () => {
  const l = "abcdefghijklmnopqrstuvwxyz012345";
  assert.equal(l.length, 32);
  assert.equal(dmPlaceholder(l), "Message " + l.slice(0, 23) + "…");
});

// Task 62: while the help desk holds the box (its greeting, /support), the box said "Send a
// message…" though the next line went to the help desk, not to chat.
test("the chat box says where the line goes: chat, a DM window, or the help desk", () => {
  assert.equal(composerPlaceholder({ dmLabel: null, helpDesk: false }), "Send a message…");
  assert.equal(composerPlaceholder({ dmLabel: "casey", helpDesk: false }), "Message casey");
  assert.equal(composerPlaceholder({ dmLabel: null, helpDesk: true }), HELP_DESK_PLACEHOLDER);
  assert.equal(HELP_DESK_PLACEHOLDER, "Ask for help");
  // A DM window binding the box wins: the line goes to it (ChatInput sends to the binding first).
  assert.equal(composerPlaceholder({ dmLabel: "casey", helpDesk: true }), "Message casey");
});
