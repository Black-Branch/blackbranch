// Task 105 (the words diet, follow-up C): the last explainer text a person meets, MOUNTED where it can
// be. Each case pins both sides: the paragraph gone, and what stands in its place (a value, a state
// label, a row) — or, for the lines that stay (what a payment shows, what an action also does), that
// the one short line is still there.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/lib/wordsDietRemainder.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dom, React, act } from "./testDom.ts";
import "./testTsx.ts";
const { createRoot } = await import("react-dom/client");
const { default: DiscordLinksPage } = await import("../features/instance/DiscordLinksPage.tsx");
const { PostList } = await import("../components/forum/PostList.tsx");
const { youtubeCostWords } = await import("./streamInfo.ts");
const { conversationStart } = await import("./dm/dmPlaceholder.ts");

const APP = join(import.meta.dirname, "..");
const src = (rel: string) => readFileSync(join(APP, rel), "utf8");

let replies: Record<string, unknown> = {};
globalThis.fetch = (async (url: string) => {
  const path = String(url).split("?")[0]!;
  const body = replies[path];
  return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { host, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}
const labels = (host: Element) => [...host.querySelectorAll("[data-state-label]")].map((e) => e.textContent);

const ROOM = (id: number, name: string, o: Record<string, unknown> = {}) => ({ id, name, see: "everyone", post: "everyone", archived: false, made: true, channelId: null, bridged: false, importedFrom: null, ...o });
const VIEW = { bridge: { state: "on", words: "running" }, canCall: true, guildId: "100000000000000001", linksAt: new Date().toISOString(), linksKnown: true, unrecorded: 0,
  restricted: [] as string[], remote: false, rooms: [ROOM(1, "general", { channelId: "200000000000000001", bridged: true }), ROOM(2, "staff-room", { see: "members" })] };
const OLD_DISCORD = /Known limits|A linked room shows|Developer Mode|Its name and picture follow|steps 1 and 2 are not on this page|so the table shows only what this site asked for|The community has no rooms yet/;

test("Discord links, linked: the server is a row with its state label; no paragraphs; a closed room's chip is a state", async () => {
  replies = { "/api/admin/community/discord": VIEW };
  const m = await mount(React.createElement(DiscordLinksPage, { note: () => {}, guide: null }));
  const t = m.host.textContent ?? "";
  assert.doesNotMatch(t, OLD_DISCORD);
  assert.ok(labels(m.host).includes("Linked"), labels(m.host).join(" | "));
  const server = m.host.querySelector('[aria-label="Discord server"] [data-row-line]');
  assert.ok(server, "the linked server is one row");
  assert.match(server!.textContent ?? "", /100000000000000001/);
  assert.match(server!.textContent ?? "", /Unlink the server/);
  assert.match(t, /Not open to everyone/);
  assert.doesNotMatch(t, /Only rooms everyone can see and post in/);
  await m.done();
});

test("Discord links, the bridge's links unread: one state label beside Check again, no paragraph", async () => {
  replies = { "/api/admin/community/discord": { ...VIEW, linksKnown: false } };
  const m = await mount(React.createElement(DiscordLinksPage, { note: () => {}, guide: null }));
  assert.ok(labels(m.host).includes("Not read from the bridge"), labels(m.host).join(" | "));
  assert.doesNotMatch(m.host.textContent ?? "", /Press Check again|cannot read what the bridge/);
  await m.done();
});

test("Discord links, a room linked on the bridge but not open to everyone: one line naming it and what to do", async () => {
  replies = { "/api/admin/community/discord": { ...VIEW, restricted: ["mods-only"] } };
  const m = await mount(React.createElement(DiscordLinksPage, { note: () => {}, guide: null }));
  const line = m.host.querySelector("[data-discord-restricted]")?.textContent ?? "";
  assert.equal(line, "#mods-only: linked on the bridge, not open to everyone. Open it to everyone in Community, or unlink it on the bridge.");
  await m.done();
});

test("Discord links, no bridge reachable: a Not reachable label and one what-to-do line true on any install", async () => {
  replies = { "/api/admin/community/discord": { ...VIEW, canCall: false, guildId: null, bridge: { state: "off", words: "not checked" }, rooms: [] } };
  const m = await mount(React.createElement(DiscordLinksPage, { note: () => {}, guide: null }));
  const t = m.host.textContent ?? "";
  assert.ok(labels(m.host).includes("Not reachable"), labels(m.host).join(" | "));
  assert.match(t, /A bridge on another machine: set its address and key in the Bridge card below\./);
  assert.doesNotMatch(t, /so nothing can be linked from here/);
  assert.match(t, /No rooms yet/);
  assert.doesNotMatch(t, OLD_DISCORD);
  await m.done();
});

test("Discord links, a bridge on another machine: steps 1–2 are a titled row with a label, no sentence", async () => {
  replies = { "/api/admin/community/discord": { ...VIEW, remote: true } };
  const m = await mount(React.createElement(DiscordLinksPage, { note: () => {}, guide: null }));
  const remote = m.host.querySelector("[data-discord-remote]");
  assert.ok(remote, "the remote card");
  assert.deepEqual(labels(remote!), ["On the bridge's machine"]);
  assert.doesNotMatch(remote!.textContent ?? "", /set up there/);
  await m.done();
});

test("the forum's empty list is a value beside the toolbar's New post", () => {
  const html = renderToStaticMarkup(createElement(PostList, { posts: [], query: "", showRoom: true, myUserId: null, isAdmin: false, votesLoaded: true, userColors: {}, onOpen: () => {}, onTogglePin: () => {}, onVote: () => {} }));
  assert.match(html, />No posts yet</);
  assert.doesNotMatch(html, /Be the first/);
});

test("the YouTube cost line is a value and the allowance it shares with chat copies", () => {
  assert.equal(youtubeCostWords(0, null, 0), "No YouTube units");
  assert.equal(youtubeCostWords(51, null, 0), "51 of YouTube's 10,000 daily units · about 3 chat copies");
  assert.doesNotMatch(youtubeCostWords(51, null, 0), /The site can't see/);
});

test("a DM's first open: the start line comes from one source, and the request explainer is gone from both drafts", () => {
  assert.equal(conversationStart("casey"), "No messages with casey yet");
  for (const rel of ["features/dm/DmWindow.tsx", "features/community/DmDraftPane.tsx"]) {
    const s = src(rel);
    assert.match(s, /\{conversationStart\(name\)\}/, `${rel} prints the shared start line`);
    assert.doesNotMatch(s, /This is the start of your conversation/, `${rel} keeps no copy of its own`);
    assert.doesNotMatch(s, /Type below to send them|Nothing is sent until you write/, `${rel}: the request explainer is gone`);
  }
  assert.doesNotMatch(src("features/dm/DmConversation.tsx"), /type in the chat box below/);
});

test("Devices & Security opens on its sections: the four-step Matrix tour is gone", () => {
  assert.ok(!existsSync(join(APP, "components/MatrixOnboarding.tsx")), "the tour card's file");
  assert.doesNotMatch(src("components/MatrixSettings.tsx"), /MatrixOnboarding/);
});

test("the Store, the poll composer and Edit profile: the helper lines are gone, the consequences stay in the prompts", () => {
  const store = src("features/store/StoreSpend.tsx");
  assert.doesNotMatch(store, /rendered against this|Custom gradient blends|title="Set the store price/);
  assert.match(store, /Every price moves with it, at most 10% per change\./, "the earn rate's one consequence");
  assert.match(store, /\(1 = 1¢; empty or 0 takes it off sale\)/, "the badge price prompt says what an empty box and 0 do");
  assert.doesNotMatch(src("features/store/StoreContent.tsx"), /by watching and chatting/);
  assert.doesNotMatch(src("components/PollComposer.tsx"), /Everyone can vote/);
  const editor = src("components/ProfileEditor.tsx");
  assert.doesNotMatch(editor, /Click to change your avatar|You don’t own any styles yet|One line, up to 200 characters/);
  assert.match(editor, /aria-label="Change avatar"/, "the avatar button keeps a name");
  const slots = src("components/BadgeSlots.tsx");
  assert.doesNotMatch(slots, /Subscribe to unlock a badge slot|click to select this slot/);
  assert.match(slots, /role="img"\s+aria-label="Locked slot, for Supporters"/, "a locked slot is named, with who gets it, not explained on hover");
  assert.doesNotMatch(store, /equip in your profile/);
});

test("the money forms keep what a payer decides on: the anonymous line, the name line, the fee line; the intro is gone", () => {
  const tip = src("features/support/TipForm.tsx");
  assert.match(tip, /Hides your name from public alerts and chat\. The payment provider and site operator still have payment records\./);
  assert.match(tip, /Blank or your own name shows as you; any other name shows plain, not linked to you\./);
  assert.doesNotMatch(tip, /type : for emotes|HIDE_STYLING_HINT/);
  const donate = src("donate/DonateClient.tsx");
  assert.doesNotMatch(donate, /Chip in a one-off tip/);
  assert.match(donate, /Outside the US\? Switch the payment box to US dollars to skip the conversion fee\./);
  // Vacuity anchor: the scans read the real files (each ends where a component file ends).
  assert.match(tip.trimEnd(), /\n\}$/);
  assert.match(donate.trimEnd(), /\n\}$/);
});
