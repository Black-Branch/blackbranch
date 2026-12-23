// Run: node --test app/lib/emotePickerSections.test.ts
//
// Pins the Emote tab's one list, top to bottom: Frequent, the channel's own emotes, the emotes the
// person carries from their linked Twitch (one section per channel, then unresolved owners), 7TV,
// BTTV, FFZ, Twitch's default emotes last. No source selector: the sources are these sections.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPickerData } from "./emotePickerSections.ts";
import type { EmoteMap } from "./emoteMap.ts";

const G: EmoteMap = {
  chan7tv: { url: "https://cdn.7tv.app/emote/a/2x.webp", zeroWidth: false },
  zz7tv: { url: "https://cdn.7tv.app/emote/b/2x.webp", zeroWidth: false },
  bttvOne: { url: "https://cdn.betterttv.net/emote/c/2x", zeroWidth: false },
  ffzOne: { url: "https://cdn.frankerfacez.com/emote/d/2", zeroWidth: false },
  chanTw: { url: "https://static-cdn.jtvnw.net/emoticons/v2/9/static/dark/3.0", zeroWidth: false, ar: 1 },
};
const P: EmoteMap = {
  zebraSub: { url: "https://static-cdn.jtvnw.net/emoticons/v2/1/static/dark/3.0", zeroWidth: false, ar: 1, ch: "zebra" },
  aardSub: { url: "https://static-cdn.jtvnw.net/emoticons/v2/2/static/dark/3.0", zeroWidth: false, ar: 1, ch: "aardvark" },
  Kappa: { url: "https://static-cdn.jtvnw.net/emoticons/v2/3/static/dark/3.0", zeroWidth: false, ar: 1, ch: null },
  chan7tv: { url: "https://static-cdn.jtvnw.net/emoticons/v2/4/static/dark/3.0", zeroWidth: false, ar: 1, ch: "aardvark" }, // collides → excluded
};

type Args = Parameters<typeof buildPickerData>[0];
const args = (over: Partial<Args> = {}): Args => ({
  emotes: G, personal: P, recent: [], search: "", channelLabel: "hostchannel", ...over,
});
const labels = (a: Args) => buildPickerData(a).map((s) => s.label);
const names = (a: Args, label: string) => buildPickerData(a).find((s) => s.label === label)?.items.map(([n]) => n);

test("the order: channel, the person's Twitch channels, 7TV, BTTV, FFZ, Twitch defaults last", () => {
  assert.deepEqual(labels(args()), ["hostchannel", "aardvark", "zebra", "7TV", "BTTV", "FFZ", "Twitch globals"]);
  assert.deepEqual(names(args(), "hostchannel"), ["chanTw"]);
  assert.deepEqual(names(args(), "aardvark"), ["aardSub"]); // the colliding name stays the catalog's
  assert.deepEqual(names(args(), "7TV"), ["chan7tv", "zz7tv"]);
  assert.deepEqual(names(args(), "BTTV"), ["bttvOne"]);
  assert.deepEqual(names(args(), "FFZ"), ["ffzOne"]);
  assert.deepEqual(names(args(), "Twitch globals"), ["Kappa"]);
});

test("Frequent leads, and what it holds leaves the sections below; an emptied section is omitted", () => {
  assert.deepEqual(labels(args({ recent: ["chanTw", "aardSub", "bttvOne"] })),
    ["Frequent", "zebra", "7TV", "FFZ", "Twitch globals"]);
  assert.deepEqual(names(args({ recent: ["chanTw", "aardSub", "bttvOne"] }), "Frequent"), ["chanTw", "aardSub", "bttvOne"]);
});

test("a personal emote owned by the SITE channel joins the channel's section", () => {
  const p: EmoteMap = { mySiteSub: { url: "u1", zeroWidth: false, ch: "hostchannel" } };
  assert.deepEqual(names(args({ personal: p }), "hostchannel"), ["chanTw", "mySiteSub"]);
  assert.deepEqual(labels(args({ personal: p })), ["hostchannel", "7TV", "BTTV", "FFZ"]);
});

test('no channel name: "Channel emotes", never a hardcoded owner name', () => {
  assert.equal(labels(args({ channelLabel: null }))[0], "Channel emotes");
});

test("unresolved owners sit after the named channels, before 7TV", () => {
  const p: EmoteMap = { ghost: { url: "u", zeroWidth: false, ch: "" }, Kappa: P.Kappa! };
  assert.deepEqual(labels(args({ personal: p })), ["hostchannel", "Other channels", "7TV", "BTTV", "FFZ", "Twitch globals"]);
});

test("a search filters every section in the same order and drops Frequent", () => {
  const a = args({ search: "sub", recent: ["aardSub"] });
  assert.deepEqual(labels(a), ["aardvark", "zebra"]);
  assert.deepEqual(labels(args({ search: "7tv" })), ["7TV"]);
});

test("no personal set: the catalog's sections alone", () => {
  assert.deepEqual(labels(args({ personal: {} })), ["hostchannel", "7TV", "BTTV", "FFZ"]);
});
