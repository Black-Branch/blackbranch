import { test } from "node:test";
import assert from "node:assert";
import {
  SITE_TABS, isSiteTabKey, readArmed, clampOpen, openAfterClose, DOCK_DEFAULT_ARMED, CHATBAR_DEFAULT_ARMED,
  armFlagKey, isPinnedTab,
} from "./tabRegistry.ts";
import { defaultLayout, shownIn, unarmedIn, armOnceIn, readLayout } from "./tabLayout.ts";

test("registry keys — Home leads, the admin-only Stream tab last", () => {
  assert.deepStrictEqual(SITE_TABS.map((t) => t.key), ["home", "forums", "news", "vods", "stream"]);
  assert.equal(SITE_TABS[0]!.leading, true);
  assert.deepStrictEqual(DOCK_DEFAULT_ARMED, ["home", "forums", "news", "vods", "stream"]);
  assert.deepStrictEqual(CHATBAR_DEFAULT_ARMED, ["home", "news", "stream"]);
});

test("the one-time arm flag is per key and per host", () => {
  assert.equal(armFlagKey("home", "dock"), "home_armed_v1:dock");
  assert.equal(armFlagKey("home", "chat"), "home_armed_v1:chat");
  assert.equal(armFlagKey("forums", "dock"), "forums_armed_v1:dock");
});

test("a stored open choice for an unshown Home degrades to the first shown tab", () => {
  assert.equal(clampOpen("home", ["news", "vods"]), "news");
});

test("readArmed (the old lists): nothing stored → fallback (plus the pinned Home in front)", () => {
  assert.deepStrictEqual(readArmed(null, ["news"]), ["home", "news"]);
});

test("readArmed: invalid JSON → fallback (plus the pinned Home in front)", () => {
  assert.deepStrictEqual(readArmed("not json", ["news", "vods"]), ["home", "news", "vods"]);
});

test("readArmed: unknown keys dropped, dupes collapsed, order kept", () => {
  assert.deepStrictEqual(readArmed('["vods","zeta","vods","news"]', ["news"]), ["home", "vods", "news"]);
});

test("readArmed: an EMPTY stored list is a valid choice, not a fallback case — only the pinned Home remains", () => {
  assert.deepStrictEqual(readArmed("[]", ["news"]), ["home"]);
});

test("readArmed keeps keys the host cannot currently show (persistence ≠ display)", () => {
  assert.deepStrictEqual(readArmed('["news","vods"]', []), ["home", "news", "vods"]);
});

test("Home is pinned: readArmed puts it back IN FRONT, a stored Home keeps its place", () => {
  assert.deepStrictEqual(readArmed('["news","vods"]', []), ["home", "news", "vods"], "a device that closed Home gets it back");
  assert.deepStrictEqual(readArmed('["news","home"]', []), ["news", "home"], "a stored Home keeps the user's order");
  assert.equal(isPinnedTab("home"), true);
  assert.equal(isPinnedTab("news"), false);
});

test("isSiteTabKey is the one narrowing point for untrusted strings", () => {
  assert.ok(isSiteTabKey("news"));
  assert.ok(!isSiteTabKey("schedule"), "a key not in SITE_TABS is not a tab key");
  for (const v of [null, undefined, 7, {}, ["news"]]) {
    assert.ok(!isSiteTabKey(v), `${JSON.stringify(v)} is not a tab key`);
  }
});

test("the Stream tab is never drawn, offered or kept open for a host that is not an admin's", () => {
  const notAdmin = { home: true, forums: true, news: true, vods: true, stream: false };
  const d = defaultLayout();
  const shown = shownIn(d, "under", notAdmin);
  assert.ok(!shown.includes("stream"), "drawn for a non-admin");
  assert.ok(!unarmedIn(readLayout(null, "[]", "[]"), "desk", notAdmin).some((t) => t.key === "stream"), "offered by + to a non-admin");
  assert.equal(clampOpen("stream", shown.filter(isSiteTabKey)), shown[0], "a stored open Stream falls to a shown tab");
  assert.ok(shownIn(d, "under", { ...notAdmin, stream: true }).includes("stream"), "an admin's dock draws it by default");
  assert.deepStrictEqual(armOnceIn(readLayout(null, null, '["home","news"]'), true, null, "phone", "stream")?.phone,
    ["home", "live", "matrix", "news", "stream"], "an existing admin device gets it once");
});

test("both hosts answer Stream's readiness with is_admin, arm it once only for an admin, and mount it only for one", () => {
  const dock = readSrc("app/components/BottomDock/index.tsx");
  const chat = readSrc("app/features/chat/ChatSidebar.tsx");
  assert.match(dock, /stream: isAdmin,/);
  assert.match(chat, /stream: isAdmin && !isPopout,/);
  for (const src of [dock, chat]) {
    assert.match(src, /if \(!isAdmin \|\| streamArmFlag === "1"\) return;/, "the one-time arm runs for a non-admin");
    assert.match(src, /armOnceIn\(layout, hadStored, streamArmFlag, "(desk|phone)", "stream"\)/);
  }
  assert.match(dock, /shownTab === "stream" && isAdmin && \(/);
  assert.match(chat, /k === "stream" && paneMounted\("stream"\) && isAdmin && streamPaneEl/);
  assert.match(chat, /\{k === "stream" && isAdmin && streamPaneEl\}/);
  assert.match(readSrc("app/components/StreamView.tsx"), /<BottomDock[\s\S]{0,400}isAdmin=\{isAdmin\}/);
});

test("clampOpen", () => {
  assert.strictEqual(clampOpen("news", ["news", "vods"]), "news");
  assert.strictEqual(clampOpen("news", ["vods"]), "vods"); // open tab no longer shown → first shown
  assert.strictEqual(clampOpen("news", []), null);
  assert.strictEqual(clampOpen(null, ["news"]), null);     // collapsed stays collapsed
});

test("openAfterClose", () => {
  assert.strictEqual(openAfterClose("news", "news", ["vods"]), "vods");
  assert.strictEqual(openAfterClose("news", "vods", ["news"]), "news");
  assert.strictEqual(openAfterClose("news", "news", []), null);
  assert.strictEqual(openAfterClose(null, "news", ["vods"]), null);
});

// ── Host scans (cycle 6b guard tests) ────────────────────────────────────────
import fs from "node:fs";
import path from "node:path";
import { stripComments } from "./testSource.ts";

const readSrc = (rel: string) =>
  stripComments(fs.readFileSync(path.join(process.cwd(), rel), "utf8"));

test("every registry key is guard-rendered by BOTH hosts (add a tab → add its guards)", () => {
  // The chat host has TWO render paths (the computer/split branch — page tabs in
  // the row by key from the on-screen list since task 95 — and the phone pager),
  // and the census enumerates BOTH — a second path is a second
  // corner a new key could be forgotten in. The pager row's guard is the
  // WIDENED half — active OR within one pane of a live motion — which is why
  // it carries `paneMounted("key")`. BottomDock has one path, one guard.
  const dock = readSrc("app/components/BottomDock/index.tsx");
  const chat = readSrc("app/features/chat/ChatSidebar.tsx");
  for (const { key } of SITE_TABS) {
    assert.ok(dock.includes(`shownTab === "${key}" &&`), `dock lacks a literal unmount guard for ${key}`);
    assert.ok(chat.includes(`{k === "${key}" && ${key === "stream" ? "isAdmin && " : ""}${key}PaneEl}`), `chat bar lacks a literal unmount guard for ${key}`);
    assert.ok(chat.includes(`k === "${key}" && paneMounted("${key}") &&`),
      `the chat pager row lacks a literal approach-mount guard for ${key}`);
  }
});

test("hosts derive their row through the tab layout, never by re-filtering SITE_TABS", () => {
  // Two hosts each carrying their own filters over SITE_TABS is two spellings
  // of one availability rule, and they drift. `shownIn` / `unarmedIn` are the
  // single spelling, and their readiness argument is exhaustive over
  // SiteTabKey, so a new tab cannot be silently treated as always-available.
  for (const rel of ["app/components/BottomDock/index.tsx", "app/features/chat/ChatSidebar.tsx"]) {
    const src = readSrc(rel);
    assert.ok(/from "@\/app\/lib\/useTabLayout"/.test(src), `${rel} must read the one tab layout`);
    assert.ok(src.includes("shownIn(layout, "), `${rel} must draw its row via shownIn`);
    assert.ok(src.includes("unarmedIn(layout, "), `${rel} must offer its + via unarmedIn`);
    assert.ok(!src.includes("SITE_TABS"),
      `${rel} re-filters SITE_TABS by hand again — that is the drift shownIn replaced`);
    assert.ok(!/useLocalStorageString\("(dock|chat)_armed"\)/.test(src), `${rel} reads an old armed list directly`);
  }
});

test("nothing outside the registry widens a tab key back to string", () => {
  for (const rel of [
    "app/lib/dockState.ts",
    "app/components/BottomDock/index.tsx",
    "app/features/chat/ChatSidebar.tsx",
    "app/features/chat/ChatTabBar.tsx",
  ]) {
    const src = readSrc(rel);
    assert.ok(!/\bas SiteTabKey\b/.test(src), `${rel} casts to SiteTabKey — type the source instead`);
    assert.ok(!/\bas TabKey\b/.test(src), `${rel} casts to TabKey — narrow with isTabKey`);
    assert.ok(!/\bDockTabKey\b/.test(src), `${rel} revived DockTabKey; keys are the registry's`);
  }
});

test("the in-player vods tab is gone", () => {
  const sv = readSrc("app/components/StreamView.tsx");
  assert.ok(/useState<PlayerState\["tab"\]>/.test(sv), "the player tab is no longer the player model's tab type");
  assert.ok(/tab: "live" \| "community" \| "replay" \| FallbackId;/.test(readSrc("app/lib/playerSource.ts")), "player tab union shrank");
  assert.ok(!sv.includes('setTab("vods")'), "no path re-enters an in-player vods tab");
});

test("layouts persist through the layout helpers (no hand-rolled JSON)", () => {
  const hook = readSrc("app/lib/useTabLayout.ts");
  assert.match(hook, /setRaw\(writeLayout\(fn\(readStoredLayout\(\)\)\)\)/, "updates read-modify-write against storage");
  for (const rel of ["app/components/BottomDock/index.tsx", "app/features/chat/ChatSidebar.tsx"]) {
    assert.ok(!readSrc(rel).includes("JSON.stringify"), `${rel} writes a layout by hand`);
  }
});

test("the pop-out /chat window does not arrange tabs (its Live · Matrix pair is unchanged); both real hosts do", () => {
  const chat = readSrc("app/features/chat/ChatSidebar.tsx");
  assert.match(chat, /arrange=\{isPopout \? undefined : tabArrange\}/);
  assert.match(readSrc("app/components/BottomDock/index.tsx"), /arrange=\{\{\s*zone: "under",/);
});

test("neither host draws a ✕ on a fixed tab — every closable is computed, never the literal true", () => {
  const dock = readSrc("app/components/BottomDock/index.tsx");
  const bar = readSrc("app/features/chat/ChatTabBar.tsx");
  assert.match(dock, /closable: !isPinnedTab\(k\)/);
  assert.match(bar, /closable: !isFixedTab\(k\)/);
  assert.doesNotMatch(dock, /closable: true/);
  assert.doesNotMatch(bar, /closable: true/);
  assert.match(bar, /\}\s*$/); // END anchor
  assert.match(dock, /\}\s*$/); // END anchor
});
