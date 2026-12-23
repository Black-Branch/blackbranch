// The reaction picker on a Community message is the site's one picker (EmotePicker), not a grid of
// its own: the Emote and Emoji tabs and no Gif (a GIF is not a reaction); the Emote tab's sections
// in the composer's order with the site's emotes only (a person's own Twitch emotes do not carry
// into a reaction); wide emotes at their own width; a pick reacts once, counts as a use and closes.
// Also the pill's bridged custom emoji: it loads the download (animated), never a thumbnail.
// Run: systemd-run --user --scope -p MemoryMax=4G env -u DATABASE_URL node --test app/components/reactionPickerOne.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import { installResizeObserverStub, installRafStub, installIntersectionObserverStub } from "../lib/testTsx.ts";

installResizeObserverStub();
installRafStub();
installIntersectionObserverStub();
(globalThis as unknown as { fetch: unknown }).fetch = async () => Response.json({});
const { ReactionPicker, ReactionKey } = await import("./ReactionPicker.tsx");
const { createRoot } = await import("react-dom/client");
test.after(() => resetStorage());

const EMOTES = {
  wideOne: { url: "https://cdn.7tv.app/emote/w/2x.webp", zeroWidth: false, ar: 2.5 },
  chanOne: { url: "https://static-cdn.jtvnw.net/emoticons/v2/9/static/dark/3.0", zeroWidth: false, ar: 1 },
  bttvOne: { url: "https://cdn.betterttv.net/emote/c/2x", zeroWidth: false, ar: 1 },
};

async function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  return { host, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}
const doc = () => dom.window.document;
const tabNames = () => [...doc().querySelectorAll('[role="tab"]')].map((t) => t.textContent);

test("a message's reaction picker: Emote | Emoji, the composer's sections, wide emotes at their width; a pick reacts once and closes", async () => {
  resetStorage();
  const picked: string[] = [];
  let closed = 0;
  const m = await mount(React.createElement(ReactionPicker, {
    x: 200, y: 500, emotes: EMOTES, onPick: (k: string) => picked.push(k), onClose: () => { closed++; },
  }));
  assert.deepEqual(tabNames(), ["Emote", "Emoji"]);
  assert.deepEqual([...doc().querySelectorAll("[data-section]")].map((s) => s.getAttribute("data-section")),
    ["twitch-channel", "7tv", "bttv"]);
  const wide = doc().querySelector<HTMLImageElement>('img[alt="wideOne"]')!;
  assert.equal(wide.style.width, "80px", "a wide emote is not at its own width");
  assert.notEqual(doc().activeElement?.getAttribute("aria-label"), "Search emotes", "opening a reaction took the keyboard");

  const tile = doc().querySelector<HTMLButtonElement>('button[title="bttvOne"]')!;
  await act(async () => { tile.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
  assert.deepEqual(picked, ["bttvOne"]);
  assert.equal(closed, 1);
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem("bb_reaction_uses") ?? "[]"), [["bttvOne", 1]], "the use was not counted");

  const emojiTab = [...doc().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Emoji")!;
  await act(async () => { emojiTab.click(); });
  const heart = doc().querySelector<HTMLButtonElement>('button[data-emoji="❤️"]')!;
  assert.ok(heart, "no emoji grid");
  await act(async () => { heart.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
  assert.deepEqual(picked, ["bttvOne", "❤️"]);
  await m.done();
});

test("a bridged custom emoji in a pill loads the download, never a thumbnail", async () => {
  const m = await mount(React.createElement(ReactionKey, { k: ":partyblob:", mxc: "mxc://discord.test/abc123" }));
  assert.equal(m.host.querySelector("img")!.getAttribute("src"), "/api/matrix/media/download/discord.test/abc123");
  await m.done();
});
