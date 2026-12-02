// Admin Panel › Site › Discord › Forum, mounted (task 103, the words diet's follow-up A): the card
// keeps the one consequence of switching the mirror on, beside its switch; what the mirror does and
// the privacy fine print are the wiki's; what was not mirrored is a log behind one control that
// opens it; a moderator's pause and the mirror's state are labels.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/instance/discordForumCard.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: DiscordForumCard } = await import("./DiscordForumCard.tsx");
const { createRoot } = await import("react-dom/client");

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const VIEW = {
  available: true, enabled: true, guildId: "1", channelId: "c1", roomRowId: 1, tagMap: [], pairedAt: ago(86_400_000), pausedAt: null as string | null,
  forums: [{ id: 1, name: "Forum", ok: true, why: null }], channels: [{ id: "c1", name: "forum", tags: [{ id: "t1", name: "Clips" }] }],
  relay: { state: "ok", words: "answering" }, carries: { features: ["files", "emoji"], fileMax: 25 * 1024 * 1024, filesMax: 10, emojiTable: "ok" },
  janitor: null, reactionsStopped: 0,
  files: { carry: true, hourMb: 500, authorHourMb: 50, removalsWaiting: 0, removalNotes: [], byHand: [] },
  lastToDiscord: ago(7_200_000), lastToSite: ago(3_600_000), waiting: 0, removalsWaiting: 0, removalsRefused: 0, removalNotes: [], removals: [],
  problems: [
    { at: ago(5_000_000), what: "comment", side: "to Discord", title: "A post", reason: "the word filter held it" },
    { at: ago(9_000_000), what: "post", side: "to the site", title: "Another post", reason: "the author is banned on the site" },
  ],
};
let served: Record<string, unknown> = {};
globalThis.fetch = (async () => Response.json({ ...VIEW, ...served })) as typeof fetch;

async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(DiscordForumCard as never, { note: () => {} })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}
const text = (n: Element | null | undefined) => (n?.textContent ?? "").replace(/\s+/g, " ").trim();

test("what was not mirrored is a log: behind one control that opens it, closed at first, its summary counting it", async () => {
  const { el, done } = await mount();
  try {
    const box = el.querySelector('[aria-label="Not mirrored"]');
    assert.ok(box, "vacuity: the card drew its problems");
    const fold = box!.querySelector("details");
    assert.ok(fold, "the list sits in a fold");
    assert.equal(fold!.open, false, "closed at first");
    assert.equal(text(fold!.querySelector("summary")), "Not mirrored (2)");
    assert.equal(fold!.querySelectorAll("li").length, 2, "every entry is inside the fold");
  } finally { await done(); }
});

test("one consequence beside the switch; no paragraph on what the mirror does, no fine print", async () => {
  const { el, done } = await mount();
  try {
    assert.equal(text(el.querySelector("[data-forum-public]")), "Discord posts and their files become public on the site.");
    const all = text(el);
    assert.doesNotMatch(all, /Mirror one forum both ways|Before you turn it on|Discord checks its own copy|On by default, as in the channels|Past either, a file stays|The site tag each Discord tag becomes/);
    assert.ok(el.querySelector('[aria-label="Before you turn it on"]') === null);
    assert.match(all, /Mirror new posts both ways/, "vacuity: the switch was drawn");
  } finally { await done(); }
});

test("the mirror's state and a moderator's pause are labels in the title row", async () => {
  served = { pausedAt: ago(600_000) };
  const { el, done } = await mount();
  try {
    const labels = [...el.querySelectorAll("[data-state-label]")].map(text);
    assert.ok(labels.includes("Mirroring"), labels.join(" | "));
    assert.ok(labels.some((l) => /^Paused /.test(l)), labels.join(" | "));
    assert.doesNotMatch(text(el), /Paused by a moderator|nothing crosses until/);
  } finally { served = {}; await done(); }
});

// Task 113a round 4: an older bridge (it states no wait for the site) is one label on the card.
test("an older bridge: one label, \"Bridge update needed\"; none for a bridge that states its wait", async () => {
  const labels = (el: Element) => [...el.querySelectorAll("[data-state-label]")].map(text);
  served = { bridgeUpdate: true };
  let m = await mount();
  assert.ok(labels(m.el).includes("Bridge update needed"), labels(m.el).join(" | "));
  await m.done();
  served = { bridgeUpdate: false };
  m = await mount();
  assert.ok(!labels(m.el).includes("Bridge update needed"), labels(m.el).join(" | "));
  assert.ok(labels(m.el).includes("Mirroring"), "vacuity: the title row's labels were read");
  await m.done();
  served = {};
});
