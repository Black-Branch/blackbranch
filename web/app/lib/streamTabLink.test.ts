// "Open the Stream tab" (the Admin Panel's Announcements page points there): one claimable event,
// answered by the host that owns the Stream tab for this viewport — the dock on a computer, the chat
// panel's row on a phone — which arms the tab if it was closed and opens it. Same handshake as the
// forum-thread deep link (forumLinks.ts). Nobody claims it on a page without either host.
// Run: node --test app/lib/streamTabLink.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom } from "./testDom.ts";
import { stripComments } from "./testSource.ts";
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;
const { OPEN_STREAM_TAB_EVENT, openStreamTab } = await import("./streamTabLink.ts");

test("no host: not claimed (the caller says where the tab is); a host that claims it: true", () => {
  assert.equal(OPEN_STREAM_TAB_EVENT, "bb:open-stream-tab");
  assert.equal(openStreamTab(), false);
  const host = (e: Event) => { e.preventDefault(); };
  dom.window.addEventListener(OPEN_STREAM_TAB_EVENT, host);
  try { assert.equal(openStreamTab(), true); } finally { dom.window.removeEventListener(OPEN_STREAM_TAB_EVENT, host); }
});

/** The file with comments stripped, after proving the read reached its LAST line. */
function read(rel: string): string {
  const raw = readFileSync(join(process.cwd(), rel), "utf8");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  const src = stripComments(raw);
  assert.ok(src.trimEnd().endsWith(last), `${rel}: the read lost the end of the file (vacuity anchor)`);
  return src;
}

test("the host that holds the Stream tab claims it (a phone: the chat panel; a computer: wherever the layout keeps it); each only for an admin, each arms a closed tab", () => {
  const dock = read("app/components/BottomDock/index.tsx");
  const on = dock.slice(dock.indexOf("const onStreamTab = (e: Event) => {"));
  assert.ok(dock.includes("const onStreamTab = (e: Event) => {"), "the dock's listener");
  assert.match(on, /^const onStreamTab = \(e: Event\) => \{\s*if \(tabHostFor\("stream"\) !== "dock" \|\| !isAdminRef\.current\) return;\s*claimEvent\(e\);\s*openStreamRef\.current\(\);/);
  assert.match(dock, /openStreamRef\.current = \(\) => \(armed\.includes\("stream"\) \? setOpenTab\("stream"\) : onArm\("stream"\)\);/);
  assert.match(dock, /window\.addEventListener\(OPEN_STREAM_TAB_EVENT, onStreamTab\);/);
  const side = read("app/features/chat/ChatSidebar.tsx");
  const son = side.slice(side.indexOf("const onStreamTab = (e: Event) => {"));
  assert.ok(side.includes("const onStreamTab = (e: Event) => {"), "the chat panel's listener");
  assert.match(son, /^const onStreamTab = \(e: Event\) => \{\s*if \(tabHostFor\("stream"\) !== "chat" \|\| !streamAllowedRef\.current\) return;\s*claimEvent\(e\);\s*openStreamRef\.current\(\);/);
  assert.match(side, /openStreamRef\.current = \(\) => \(armed\.includes\("stream"\) \? selectPane\("stream"\) : onArmTab\("stream"\)\);/);
  assert.match(side, /window\.addEventListener\(OPEN_STREAM_TAB_EVENT, onStreamTab\);/);
});
