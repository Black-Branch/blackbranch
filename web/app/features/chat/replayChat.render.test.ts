// The chat panel's Replay tab, mounted:
//   • the tab's lines (the real ReplayChat over a fake /api/streams/<id>/chat): at moment t it shows
//     the lines up to t and not the next one, each with its time into the stream and no Report; a
//     seek back drops the later lines; a seek forward, outside the window held, reads the window
//     there and shows the lines up to the new moment; its foot goes back to Live;
//   • its rows draw a line's GIF under the live chat's rule (the room's mode and Show GIFs);
//   • the tab in the bar (the real ChatTabBar and useChatSplitView, with the bar's keys built as
//     ChatSidebar builds them, over a panel wide enough to split): it is there only while a replay
//     plays and a replay starting changes no tab; it takes a half (Open beside, Split), and closing
//     the past stream ends that split, leaves the other half on screen, and the next one starts apart.
// Run: env -u DATABASE_URL node --test app/features/chat/replayChat.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";
import type { ChatMsg } from "../../lib/chatMsg.ts";
import type { PastStream } from "../../lib/pastStreams.ts";
import type { ContentKey } from "../../lib/tabLayout.ts";
import type { PollState } from "../../lib/pollState.ts";

installResizeObserverStub();
installRafStub();
for (const k of ["HTMLElement", "Node", "Element", "MutationObserver"] as const) {
  (globalThis as Record<string, unknown>)[k] ??= dom.window[k];
}
// The side panel (the aside) is wide enough to split (SPLIT_AT is 640); every other element as jsdom has it.
const rect = dom.window.HTMLElement.prototype.getBoundingClientRect;
dom.window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
  if (this.tagName !== "ASIDE") return rect.call(this);
  return { top: 0, left: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect;
};
const { ReplayChat } = await import("./ReplayChat.tsx");
const { ChatTabBar } = await import("./ChatTabBar.tsx");
const { setReplayNow } = await import("../../lib/replayState.ts");
const { useChatSplitView } = await import("../../lib/useChatSplitView.ts");
const { withReplay, REPLAY_TAB } = await import("../../lib/tabLayout.ts");
const { isSiteTabKey } = await import("../../lib/tabRegistry.ts");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;

const ZERO = Date.parse("2026-03-17T04:13:00.000Z");
const STREAM: PastStream = {
  streamId: "s-replay", title: "A made-up stream", startedAt: new Date(ZERO).toISOString(), zero: ZERO, length: 7200,
  recordings: [], pieces: [], chapters: [], transcriptLangs: [],
};
let nextId = 1;
const lineAt = (s: number, message: string): ChatMsg => ({
  id: nextId++, platform: "twitch", username: "casey", message, ts: ZERO + s * 1000,
} as ChatMsg);
// The stream's chat, by moment: two lines early on, one an hour in.
const CHAT = [lineAt(60, "early one"), lineAt(65, "early two"), lineAt(3605, "an hour in")];
// A second stream, for what the viewer has hidden and a replayed poll: dana is hidden (Behavior).
const ZERO2 = ZERO + 86_400_000;
const STREAM2: PastStream = { ...STREAM, streamId: "s-hidden", zero: ZERO2 };
const line2 = (s: number, m: Partial<ChatMsg>): ChatMsg => ({
  id: nextId++, platform: "twitch", username: "casey", message: "", ts: ZERO2 + s * 1000, ...m,
} as ChatMsg);
const POLL: PollState = {
  pollId: 7, question: "Which made-up topic next?", options: [{ n: 1, text: "Trains" }, { n: 2, text: "Bridges" }],
  startedAt: ZERO2, endsAt: ZERO2 + 60_000, status: "ended", tallies: { 1: 3, 2: 1 }, total: 4, winner: 1,
};
const CHAT2 = [
  line2(10, { username: "dana", publicId: "pub-dana", message: "a line from a hidden person" }),
  line2(11, { username: "casey", publicId: "pub-casey", message: "what the fuck" }),
  line2(12, { platform: "native", system: "poll", poll: POLL, message: "" }),
];
// A third stream, for a GIF: one line carrying one (the history's own shape: the placeholder in the text).
const ZERO3 = ZERO2 + 86_400_000;
const STREAM3: PastStream = { ...STREAM, streamId: "s-gif", zero: ZERO3 };
const GIF_TEXT = "[Wave GIF by Made Up Studio]";
const GIF_URL = "https://media1.giphy.com/media/abc123/giphy.gif";
const CHAT3 = [{
  id: nextId++, platform: "twitch", username: "casey", message: `hello ${GIF_TEXT}`, ts: ZERO3 + 10_000,
  gifs: { [GIF_TEXT]: { id: "abc123", url: GIF_URL, w: 480, h: 270 } },
} as unknown as ChatMsg];
const asked: string[] = [];
globalThis.fetch = (async (url: string) => {
  const u = new URL(url, "http://site.test");
  // The room's GIF mode, as the live chat reads it.
  if (u.pathname === "/api/mod/slowmode") return Response.json({ slowModeSeconds: 0, gifMode: "everyone" });
  if (u.pathname.includes("s-gif")) return Response.json({ messages: CHAT3 });
  if (u.pathname === "/api/me/behavior") {
    return new Response(JSON.stringify({ lists: { hidden: [{ id: "pub-dana", name: "dana" }], words: [] } }), { status: 200 });
  }
  if (u.pathname.includes("s-hidden")) {
    const from = Number(u.searchParams.get("from")), to = Number(u.searchParams.get("to"));
    const messages = CHAT2.filter((m) => { const s = (Number(m.ts) - ZERO2) / 1000; return s >= from && s < to; });
    return new Response(JSON.stringify({ messages }), { status: 200 });
  }
  asked.push(`${u.searchParams.get("from")}-${u.searchParams.get("to")}`);
  const from = Number(u.searchParams.get("from")), to = Number(u.searchParams.get("to"));
  const messages = CHAT.filter((m) => { const s = (Number(m.ts) - ZERO) / 1000; return s >= from && s < to; });
  return new Response(JSON.stringify({ messages }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 320)); });
const at = (t: number) => act(async () => { setReplayNow(t, "twitch"); });

async function mount(el: React.ReactElement) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return { host, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("the Replay tab's lines follow the replay both ways, each at its time into the stream, read-only", async () => {
  let toLive = 0;
  await at(64);
  const m = await mount(React.createElement(ReplayChat, { stream: STREAM, emotes: {}, onLiveChat: () => { toLive++; } }));
  await settle();
  const texts = () => [...m.host.querySelectorAll(".chat-msg-body")].map((b) => b.textContent ?? "");
  assert.equal(texts().length, 1, `at 1:04 only the line at 1:00: ${JSON.stringify(texts())}`);
  assert.match(texts()[0]!, /^1:00.*early one/);
  assert.match(m.host.querySelector("[data-replay-chat-t]")!.textContent ?? "", /^1:04$/);
  // Read-only: no control on the lines but the name (which opens nothing here): no reply, vote, pin,
  // report or moderation.
  const controls = [...m.host.querySelectorAll('[role="log"] button, [role="log"] [role="button"]')].filter((b) => !b.textContent?.includes("casey"));
  assert.equal(controls.length, 0, controls.map((b) => b.outerHTML.slice(0, 80)).join(" | "));

  await at(66);
  assert.deepEqual(texts().map((x) => x.slice(0, 4)), ["1:00", "1:05"], "the next line arrives at its moment");

  await at(62);
  assert.equal(texts().length, 1, "a seek back drops the later line");

  // A seek an hour on: outside the window held, so the window there is read.
  await at(3610);
  await settle();
  assert.ok(asked.some((w) => Number(w.split("-")[0]) > 3000), `no read near the new moment: ${asked.join(", ")}`);
  assert.equal(texts().length, 1);
  assert.match(texts()[0]!, /^1:00:05.*an hour in/);

  const live = [...m.host.querySelectorAll("button")].find((b) => b.textContent === "Live chat")!;
  await act(async () => { live.click(); });
  assert.equal(toLive, 1);
  await m.unmount();
});

test("the Replay tab hides what the viewer hid and masks swears with the filter on, as live chat does", async () => {
  dom.window.localStorage.setItem("chatStyle_profanityFilter", "1");
  await at(20);
  const m = await mount(React.createElement(ReplayChat, { stream: STREAM2, emotes: {}, onLiveChat: () => {} }));
  await settle();
  const text = m.host.querySelector('[role="log"]')!.textContent ?? "";
  assert.doesNotMatch(text, /hidden person/, "a hidden person's line was drawn");
  assert.match(text, /casey/, "another person's line is drawn");
  assert.match(text, /what the \*\*\*\*/, "the swear is not masked");
  assert.doesNotMatch(text, /fuck/);
  await m.unmount();
  dom.window.localStorage.removeItem("chatStyle_profanityFilter");
});

test("a poll replayed in the Replay tab shows its results with no vote buttons; in live chat the card keeps them", async () => {
  await at(20);
  const m = await mount(React.createElement(ReplayChat, { stream: STREAM2, emotes: {}, onLiveChat: () => {} }));
  await settle();
  const log = m.host.querySelector('[role="log"]')!;
  assert.match(log.textContent ?? "", /Which made-up topic next\?[^]*Trains[^]*75%[^]*Bridges[^]*25%/, "the poll's results are not shown");
  const pollButtons = [...log.querySelectorAll("button")].filter((b) => /Trains|Bridges/.test(b.textContent ?? ""));
  assert.equal(pollButtons.length, 0, "the replayed poll draws vote buttons");
  await m.unmount();
  // Live chat's row, unchanged: the same card draws its options as buttons.
  const { default: ChatMessage } = await import("./ChatMessage.tsx");
  const live = await mount(React.createElement(ChatMessage, { msg: CHAT2[2]!, emotes: {} }));
  assert.equal([...live.host.querySelectorAll("button")].filter((b) => /Trains|Bridges/.test(b.textContent ?? "")).length, 2);
  await live.unmount();
});

function TabHarness({ replayId }: { replayId: string | null }) {
  // As ChatSidebar builds them: the layout's row with the Replay tab after Live while a replay plays.
  const rowKeys = withReplay(["live", "matrix", "news"], replayId !== null);
  const [contentTab, setContentTab] = React.useState<ContentKey | null>(null);
  const shownContent = rowKeys.filter((k): k is ContentKey => k === REPLAY_TAB || isSiteTabKey(k));
  if (contentTab !== null && !shownContent.includes(contentTab)) setContentTab(null);
  const v = useChatSplitView(rowKeys, contentTab, setContentTab);
  const selectPane = (k: (typeof rowKeys)[number]) => {
    if (k === "live" || k === "matrix") { setContentTab(null); v.setTab(k); return; }
    setContentTab(k);
  };
  const arrange = {
    zone: "side", accepts: () => false, onDrop: () => {},
    menu: (k: (typeof rowKeys)[number]) => { const b = v.besideItem(k, selectPane); return b ? [b] : []; },
  };
  return React.createElement("aside", { ref: v.asideRef, "data-active": contentTab ?? v.tab, "data-on-screen": v.onScreen.join(",") },
    React.createElement(ChatTabBar, {
      compactOverlay: false, split: v.split, setSplitPref: v.setSplitPref, tab: v.tab, setTab: v.setTab,
      liveUnseen: false, matrixUnseen: false, setMatrixOpened: v.setMatrixOpened, rowKeys, arrange,
      contentTab, setContentTab, unarmedTabs: [], onArmTab: () => {}, onCloseContentTab: () => {},
      splitAvailable: v.splitAvailable, splitPair: v.splitPair, splitNames: v.splitNames, pairReturn: v.pairReturn,
      selectPane, mobileHidden: false,
    }));
}

async function mountTabs() {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const render = (replayId: string | null) => act(async () => { root.render(React.createElement(TabHarness, { replayId })); });
  const tabEls = () => [...host.querySelectorAll<HTMLElement>('[data-bar="chat-top"] [role="tab"]')];
  const tabs = () => tabEls().map((t) => t.querySelector(".chrome-tab-label")?.getAttribute("data-l"));
  const aside = () => host.querySelector("aside")!;
  const active = () => aside().getAttribute("data-active");
  const onScreen = () => aside().getAttribute("data-on-screen");
  const tab = (label: string) => tabEls().find((t) => t.textContent?.replace(/\s+/g, " ").trim() === label)!;
  const stored = () => JSON.parse(dom.window.localStorage.getItem("chat_split") ?? "null") as { pair: unknown } | null;
  const menuItem = async (label: string, item: RegExp) => {
    await act(async () => {
      tab(label).dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
    });
    return [...doc.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((b) => item.test(b.textContent ?? ""));
  };
  const unmount = async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    doc.querySelectorAll('[role="menu"]').forEach((m) => m.remove());
  };
  return { host, render, tabs, active, onScreen, tab, stored, menuItem, unmount };
}

test("a past stream starting changes no tab: the Replay tab is there to pick, and leaving it shows Live", async () => {
  resetStorage();
  dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: null }));
  const m = await mountTabs();
  await m.render(null);
  assert.deepEqual(m.tabs(), ["Live", "Community", "News"]);
  // The viewer looks at Community, then a past stream starts playing.
  await act(async () => { m.tab("Community").click(); });
  assert.equal(m.active(), "matrix");
  await m.render("s-replay");
  assert.deepEqual(m.tabs(), ["Live", "Replay", "Community", "News"]);
  assert.equal(m.active(), "matrix", "the past stream starting moved the viewer's tab");
  assert.equal(m.tab("Replay").getAttribute("aria-selected"), "false");
  assert.equal(m.tab("Replay").querySelector('[aria-label^="Close"]'), null, "the Replay tab has no close");
  // Another past stream: still no change.
  await m.render("s-other");
  assert.equal(m.active(), "matrix");
  // Closing it while another tab is looked at leaves that tab alone.
  await m.render(null);
  assert.deepEqual(m.tabs(), ["Live", "Community", "News"]);
  assert.equal(m.active(), "matrix");
  // The viewer picks Replay; closing the past stream then shows Live.
  await m.render("s-replay");
  await act(async () => { m.tab("Replay").click(); });
  assert.equal(m.active(), "replay");
  await m.render(null);
  assert.equal(m.active(), "live");
  await m.unmount();
});

test("Replay takes a half by Open beside; closing the past stream ends the split, the other half stays, the next starts apart", async () => {
  resetStorage();
  dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: null }));
  const m = await mountTabs();
  await m.render("s-replay");
  await act(async () => { m.tab("Community").click(); });
  const beside = await m.menuItem("Replay", /^Open beside /);
  assert.ok(beside, "the Replay tab's menu has no Open beside");
  assert.equal(beside.textContent, "Open beside Community");
  await act(async () => { beside.click(); });
  assert.equal(m.onScreen(), "replay,matrix", "Replay and Community are not side by side");
  assert.deepEqual(m.stored()?.pair, { left: "replay", right: "matrix" });
  // The past stream closes: the split ends, and Community stays on screen as the one tab.
  await m.render(null);
  assert.equal(m.onScreen(), "matrix");
  assert.equal(m.active(), "matrix");
  assert.equal(m.stored()?.pair, null, "the pair holding Replay is still stored");
  // The next past stream does not bring the split back.
  await m.render("s-other");
  assert.equal(m.onScreen(), "matrix");
  await m.unmount();
});

test("Replay split with Live by the Split button: closing the past stream leaves Live; a pair off screen just ends", async () => {
  resetStorage();
  dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: null }));
  const m = await mountTabs();
  await m.render("s-replay");
  // Live, then Replay: the Split button joins Replay with the tab looked at before it.
  await act(async () => { m.tab("Live").click(); });
  await act(async () => { m.tab("Replay").click(); });
  const split = [...m.host.querySelectorAll("button")].find((b) => /^Split view/.test(b.getAttribute("aria-label") ?? ""));
  assert.ok(split, "no Split button while Replay is looked at");
  await act(async () => { split.click(); });
  assert.equal(m.onScreen(), "live,replay");
  assert.equal(m.active(), "replay");
  // Closed while Replay was the half last touched: Live stays, alone.
  await m.render(null);
  assert.equal(m.onScreen(), "live");
  assert.equal(m.active(), "live");
  assert.equal(m.stored()?.pair, null);
  // A split holding Replay while another tab is looked at: closing ends the pair and leaves that tab.
  await m.render("s-replay");
  await act(async () => { m.tab("Replay").click(); });
  await act(async () => { [...m.host.querySelectorAll("button")].find((b) => /^Split view/.test(b.getAttribute("aria-label") ?? ""))!.click(); });
  assert.equal(m.onScreen(), "live,replay");
  await act(async () => { m.tab("News").click(); });
  assert.equal(m.onScreen(), "news");
  await m.render(null);
  assert.equal(m.active(), "news");
  assert.equal(m.stored()?.pair, null);
  await m.unmount();
});

test("a second window with no past stream (another site tab, the pop-out) leaves a Replay split alone", async () => {
  resetStorage();
  dom.window.localStorage.setItem("chat_split", JSON.stringify({ v: 1, pair: null }));
  const a = await mountTabs();
  const b = await mountTabs();
  await a.render("s-replay");
  await b.render(null);
  await act(async () => { a.tab("Community").click(); });
  const beside = await a.menuItem("Replay", /^Open beside /);
  assert.ok(beside, "the Replay tab's menu has no Open beside");
  await act(async () => { beside.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  assert.deepEqual(a.stored()?.pair, { left: "replay", right: "matrix" }, "the other window ended the stored pair");
  assert.equal(a.onScreen(), "replay,matrix", "the other window ended the split on screen");
  await b.unmount();
  await a.unmount();
});

test("a line's GIF shows in the Replay tab under the live chat's rule, and Show GIFs off leaves its text", async () => {
  resetStorage();
  await at(20);
  const m = await mount(React.createElement(ReplayChat, { stream: STREAM3, emotes: {}, onLiveChat: () => {} }));
  await settle();
  const img = m.host.querySelector<HTMLImageElement>("[data-chat-gif] img");
  assert.ok(img, "the GIF is not drawn");
  assert.equal(img.getAttribute("src"), GIF_URL);
  dom.window.localStorage.setItem("chatStyle_gifs", "0");
  await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: "chatStyle_gifs" })); });
  assert.equal(m.host.querySelector("[data-chat-gif]"), null, "a GIF was drawn with Show GIFs off");
  assert.match(m.host.querySelector('[role="log"]')!.textContent ?? "", /Wave GIF by Made Up Studio/);
  await m.unmount();
  dom.window.localStorage.removeItem("chatStyle_gifs");
});
