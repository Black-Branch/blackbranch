// Community density, slice 2 (ROADMAP 24a, task 42; yardstick: the owner's Discord side-by-side,
// kept with the design baseline): the channel list on the shared density scale.
//
// - A row is one line of the reading size plus the list gap — Discord's 32 px pitch at 16 px — on
//   touch too (no 44 px floor: edge-to-edge rows, Discord's own are ~32). Rows read the scale's
//   tokens and nothing else sizes them; the category label is the scale's label step.
// - Unread = a semibold name and the dot (the count where the list already shows one); muted
//   (bell Off, the push-rule mute) = dimmed, with only a mention still marked, as Discord does.
// - The community's member count sits under its banner.
// - A filter box over the list finds channels by name, on this device.
//
// jsdom has no layout and applies no @media rule: this mounts the REAL column and asserts the terms
// the boxes are built from; the pixels are the Look (look/42-list-header.mjs on the pair).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/community/channelList.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { EventEmitter } from "node:events";
import { dom, React, act } from "../../lib/testDom.ts";
import { stripComments, stripCssComments } from "../../lib/testSource.ts";
import "../../lib/testTsx.ts";

// The column reaches the client (for the push rules) through useMatrixClient(); that one hook is
// swapped for a fixed context by resolving the context module to a shim re-exporting the real one.
const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const REAL_CTX = pathToFileURL(path.join(WEB, "app", "lib", "MatrixClientContext.tsx")).href;
const SHIM = "data:text/javascript," + encodeURIComponent(
  `export * from ${JSON.stringify(REAL_CTX)};\n` +
  `export function useMatrixClient() { return globalThis.__channelListCtx ?? { client: null }; }\n`,
);
type Hooks = { resolve(s: string, c: unknown, next: (s: string, c: unknown) => unknown): unknown };
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("file:") && /(^|\/)MatrixClientContext(\.tsx)?$/.test(specifier)) return { url: SHIM, shortCircuit: true };
    return next(specifier, context);
  },
});
const g = globalThis as unknown as { __channelListCtx?: unknown };

const { ChannelColumn } = await import("./ChannelColumn.tsx");
const { createRoot } = await import("react-dom/client");

const srcRaw = readFileSync(new URL("./ChannelColumn.tsx", import.meta.url), "utf8");
const src = stripComments(srcRaw);
const rawCss = readFileSync(new URL("../../globals.css", import.meta.url), "utf8");
const css = stripCssComments(rawCss);

/** A channel as the column reads it: a name, its unread counts, its (empty) state. */
function room(id: string, name: string, unread = { total: 0, highlight: 0 }) {
  return Object.assign(new EventEmitter(), {
    roomId: `!${id}:example.test`,
    name,
    getUnreadNotificationCount: (kind: string) => (kind === "highlight" ? unread.highlight : unread.total),
    currentState: { getStateEvents: () => null },
    getJoinedMemberCount: () => 0,
  });
}
type FakeRoom = ReturnType<typeof room>;
const node = (sp: FakeRoom, channels: FakeRoom[], subSpaces: unknown[] = []) => ({ space: sp, channels, subSpaces });

/** The client's push rules with `muted` rooms on the override mute, as pushRules.ts reads them. */
function client(muted: string[]) {
  return Object.assign(new EventEmitter(), {
    pushRules: { global: { override: muted.map((id) => ({ rule_id: id, enabled: true, actions: [], conditions: [{ kind: "event_match", key: "room_id", pattern: id }] })) } },
  });
}

const hub = Object.assign(room("hub", "Example Community"), { getJoinedMemberCount: () => 1234 });
const general = room("general", "general");
const politics = room("politics", "politics", { total: 3, highlight: 0 });
const tech = room("tech", "tech", { total: 2, highlight: 1 });
const offTopic = room("offtopic", "off-topic", { total: 4, highlight: 0 });
const pinged = room("pinged", "announcements", { total: 1, highlight: 1 });
const stream = node(room("stream", "Stream"), [room("alerts", "alerts"), room("ideas", "content-ideas")]);
const discord = node(room("discord", "Discord"), [general, politics, tech, offTopic, pinged]);
const server = { id: hub.roomId, name: "Example Community", room: hub, channels: [room("rules", "rules")], subSpaces: [stream, discord] };

async function mount(props: Record<string, unknown> = {}) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  const base = {
    mode: "space", server, conversations: [], onOpenConversation: () => {}, pinned: [], invites: [], selected: null,
    myUserId: "@me:example.test", onSelect: () => {}, onAcceptInvite: async () => {}, onRejectInvite: async () => {}, serverRooms: [],
  };
  const render = async (p: Record<string, unknown>) => { await act(async () => { root.render(React.createElement(ChannelColumn as never, { ...base, ...p })); }); };
  await render(props);
  return { el, render, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}
const rowOf = (el: Element, name: string) =>
  [...el.querySelectorAll("button")].find((b) => b.querySelector("[data-channel-name]")?.textContent === name) as HTMLButtonElement | undefined;
const nameOf = (b: Element) => b.querySelector("[data-channel-name]") as HTMLElement;
const markOf = (b: Element) => b.querySelector(".rounded-full") as HTMLElement | null;
// What a person can see: a folded category keeps its rows mounted once opened, but inert and at
// zero height (the one fold, chrome Fold.tsx), so a row under an [inert] region is not listed.
const listed = (el: Element) => [...el.querySelectorAll("[data-channel-name]")].filter((n) => !n.closest("[inert]")).map((n) => n.textContent);
const setStore = (k: string, v: string | null) => {
  if (v === null) dom.window.localStorage.removeItem(k); else dom.window.localStorage.setItem(k, v);
  dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: k }));
};

// ── the scale ───────────────────────────────────────────────────────────────
test("a channel row is sized by the scale alone: the row class, no inline size, no padding utility", async () => {
  const m = await mount();
  try {
    const row = rowOf(m.el, "general")!;
    assert.ok(row, "the row rendered");
    assert.match(row.className, /\bmx-channel-row\b/);
    assert.doesNotMatch(row.className, /\b(py|pt|pb|h|min-h)-/, "no height or padding utility to disagree with the scale");
    for (const n of [row, ...row.querySelectorAll("span")]) {
      assert.equal((n as HTMLElement).style.fontSize, "", "no inline font size: the row's text size is the token's");
    }
  } finally { await m.done(); }
  const rowSrc = src.slice(src.indexOf("function ChannelRow("), src.indexOf("function DMRow("));
  assert.ok(rowSrc.length > 500, "the row's source was found");
  assert.doesNotMatch(rowSrc, /CHAT_FONT|--text-chat-/, "the row no longer reads the chat scale");
});

test("the row and category terms: one line + the list gap, on touch too (Discord's pitch); the label step", () => {
  const rowRule = /\.mx-channel-row \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(rowRule, /font-size: var\(--text-row-body\);/);
  assert.match(rowRule, /line-height: 1\.25;/, "Discord's 20 px line at 16 px");
  assert.match(rowRule, /padding-block: calc\(var\(--gap-row\) \/ 2\);/, "the pitch is the line plus --gap-row: 32 px at 16");
  const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]!).filter((b) => b.includes(".mx-channel-"));
  assert.equal(coarse.length, 1, "the list's one touch block was found");
  assert.match(coarse[0]!, /\.mx-channel-filter \{ height: 2\.75rem; \}/, "the filter box keeps its 44 px on touch");
  assert.equal(css.match(/\.mx-channel-row \{/g)?.length, 1, "one rule sizes the row, the same on touch: Discord's 32 px pitch, no 44 px floor");
  assert.doesNotMatch(rowRule, /(?<!line-)(?<![\w-])(min-|max-)?height:/, "no height of its own: the line and the gap make the pitch");
  assert.match(/\.mx-channel-cat \{([^}]*)\}/.exec(css)?.[1] ?? "", /font-size: var\(--text-row-label\);/);
});

test("the label step is on the scale, in the theme and the community's phone scope alike", () => {
  const decls = css.match(/^\s*--text-row-label: calc\(var\(--chat-font-size, 0\.875rem\) \* 0\.75\);$/gm) ?? [];
  assert.equal(decls.length, 2, "declared at :root and again in the phone scope (12 px at 16)");
  assert.equal(css.match(/--text-row-label:/g)?.length, 2, "and nowhere else");
});

test("category labels use the label step, never the chat scale", async () => {
  const m = await mount();
  try {
    const cat = [...m.el.querySelectorAll("button")].find((b) => b.textContent === "Discord")!;
    assert.ok(cat, "the category rendered");
    assert.match(cat.className, /\bmx-channel-cat\b/);
    assert.equal(cat.style.fontSize, "", "no inline size");
  } finally { await m.done(); }
});

// ── unread and muted, from the list's own data ──────────────────────────────
test("unread: a semibold name and the dot; read: neither; a mention keeps its number", async () => {
  setStore("chatStyle_mxUnread", "mentions");
  const m = await mount();
  try {
    const read = rowOf(m.el, "general")!;
    assert.doesNotMatch(nameOf(read).className, /font-(semibold|bold|medium)/);
    assert.equal(markOf(read), null);
    assert.equal(read.hasAttribute("data-unread"), false);
    const unread = rowOf(m.el, "politics")!;
    assert.match(nameOf(unread).className, /\bfont-semibold\b/, "bold name");
    assert.equal(unread.hasAttribute("data-unread"), true);
    assert.equal(markOf(unread)?.textContent, "", "a plain unread: the dot");
    const mention = rowOf(m.el, "tech")!;
    assert.match(nameOf(mention).className, /\bfont-semibold\b/);
    assert.equal(markOf(mention)?.textContent, "1", "the mention count the list already showed");
  } finally { await m.done(); setStore("chatStyle_mxUnread", null); }
});

test("muted (bell Off): dimmed, no bold and no plain dot; a mention is still marked", async () => {
  g.__channelListCtx = { client: client([offTopic.roomId, pinged.roomId]) };
  setStore("chatStyle_mxUnread", "mentions");
  const m = await mount();
  try {
    const muted = rowOf(m.el, "off-topic")!;
    assert.equal(muted.hasAttribute("data-muted"), true);
    assert.match(nameOf(muted).className, /\bopacity-50\b/, "dimmed");
    assert.doesNotMatch(nameOf(muted).className, /font-semibold/, "its unread lines do not light it");
    assert.equal(markOf(muted), null, "no plain dot");
    const mutedPing = rowOf(m.el, "announcements")!;
    assert.equal(mutedPing.hasAttribute("data-muted"), true);
    assert.equal(markOf(mutedPing)?.textContent, "1", "a mention is about you: still marked");
    assert.doesNotMatch(markOf(mutedPing)!.className, /opacity/, "and its number is not dimmed");
    assert.doesNotMatch(nameOf(rowOf(m.el, "politics")!).className, /opacity/, "an unmuted name is not dimmed");
    assert.equal(rowOf(m.el, "politics")!.hasAttribute("data-muted"), false, "an unmuted channel is not dimmed");
  } finally { await m.done(); g.__channelListCtx = undefined; setStore("chatStyle_mxUnread", null); }
});

test("a mute made elsewhere dims the row on the account-data echo, without a remount (RETRY: and un-mutes back)", async () => {
  const c = client([]);
  g.__channelListCtx = { client: c };
  const m = await mount();
  try {
    assert.equal(rowOf(m.el, "off-topic")!.hasAttribute("data-muted"), false);
    c.pushRules = client([offTopic.roomId]).pushRules;
    await act(async () => { c.emit("accountData", { getType: () => "m.push_rules" }); });
    assert.equal(rowOf(m.el, "off-topic")!.hasAttribute("data-muted"), true, "muted on the echo");
    c.pushRules = client([]).pushRules;
    await act(async () => { c.emit("accountData", { getType: () => "m.push_rules" }); });
    assert.equal(rowOf(m.el, "off-topic")!.hasAttribute("data-muted"), false, "and back");
  } finally { await m.done(); g.__channelListCtx = undefined; }
  assert.equal(c.listenerCount("accountData"), 0, "the listener goes with the column");
});

test("RESTART: a column mounted fresh reads the mute and the unread state from the room and the rules at once", async () => {
  g.__channelListCtx = { client: client([offTopic.roomId]) };
  try {
    for (let i = 0; i < 2; i++) {
      const m = await mount();
      try {
        assert.equal(rowOf(m.el, "off-topic")!.hasAttribute("data-muted"), true, `mount ${i + 1}: muted`);
        assert.equal(rowOf(m.el, "politics")!.hasAttribute("data-unread"), true, `mount ${i + 1}: unread`);
      } finally { await m.done(); }
    }
  } finally { g.__channelListCtx = undefined; }
});

// ── member count ────────────────────────────────────────────────────────────
test("the member count sits under the community's header; none for Direct Messages or a space-less list", async () => {
  const m = await mount();
  try { assert.equal(m.el.querySelector("[data-member-count]")?.textContent, "1,234 members"); } finally { await m.done(); }
  const one = await mount({ server: { ...server, room: Object.assign(room("solo", "Solo"), { getJoinedMemberCount: () => 1 }) } });
  try { assert.equal(one.el.querySelector("[data-member-count]")?.textContent, "1 member"); } finally { await one.done(); }
  const dm = await mount({ mode: "home" });
  try { assert.equal(dm.el.querySelector("[data-member-count]"), null); } finally { await dm.done(); }
  const orphan = await mount({ server: { ...server, room: null } });
  try { assert.equal(orphan.el.querySelector("[data-member-count]"), null); } finally { await orphan.done(); }
});

// ── the filter ──────────────────────────────────────────────────────────────
test("the filter box finds channels by name, any case, with their categories; clearing it brings the list back", async () => {
  const m = await mount();
  try {
    const input = m.el.querySelector("input[data-channel-filter]") as HTMLInputElement;
    assert.ok(input, "a filter box over the list");
    assert.equal(input.getAttribute("aria-label"), "Find a channel");
    const all = listed(m.el);
    assert.deepEqual(all, ["rules", "alerts", "content-ideas", "general", "politics", "tech", "off-topic", "announcements"]);
    const type = async (v: string) => {
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
        set.call(input, v);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    };
    await type("TIC");
    assert.deepEqual(listed(m.el), ["politics"], "only the match");
    assert.ok([...m.el.querySelectorAll("button")].some((b) => b.textContent === "Discord"), "its category stays");
    assert.equal([...m.el.querySelectorAll("button")].some((b) => b.textContent === "Stream"), false, "a category with no match goes");
    await type("zzz");
    assert.deepEqual(listed(m.el), []);
    assert.match(m.el.textContent ?? "", /No channels match/);
    await type("");
    assert.deepEqual(listed(m.el), all, "cleared: everything back");
  } finally { await m.done(); }
});

test("the filter shows a collapsed category's matches; the category stays collapsed once cleared", async () => {
  dom.window.localStorage.setItem(`mx-space:${discord.space.roomId}`, "1");
  const m = await mount();
  try {
    assert.equal(listed(m.el).includes("tech"), false, "collapsed");
    const input = m.el.querySelector("input[data-channel-filter]") as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { set.call(input, "tech"); input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    assert.deepEqual(listed(m.el), ["tech"]);
    await act(async () => { set.call(input, ""); input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    assert.equal(listed(m.el).includes("tech"), false, "still collapsed");
  } finally { await m.done(); dom.window.localStorage.removeItem(`mx-space:${discord.space.roomId}`); }
});

test("no filter box on Direct Messages", async () => {
  const m = await mount({ mode: "home" });
  try { assert.equal(m.el.querySelector("input[data-channel-filter]"), null); } finally { await m.done(); }
});

// ── vacuity anchors: each scanned source was read to its end ────────────────
test("vacuity anchors", () => {
  assert.match(srcRaw, /\n {6}\)\}\n {4}<\/div>\n {2}\);\n\}\n$/, "ChannelColumn.tsx read to its end");
  assert.match(rawCss, /@keyframes timer-delta-fade \{ 0%, 80% \{ opacity: 1; \} 100% \{ opacity: 0; \} \}\s*\}\s*$/, "globals.css read to its end");
});
