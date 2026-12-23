// The live subtitles' CC control for an embed (Twitch, YouTube, Kick, the stream.place embed) is
// in the video panel's top bar, never over the embed's frame: an embedded Twitch player reads
// itself as covered when anything of ours sits over it, and the caption box is the one thing
// allowed there. The frame itself is checked in a headless browser (elementsFromPoint over the
// frame at 1440, 1400×790 theatre, chat folded and 390 px); this pins the bar's half.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/components/streamEmbedBarCaptions.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { React } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

const { renderToStaticMarkup } = await import("react-dom/server");
const { StreamEmbedBar } = await import("./StreamEmbedBar.tsx");
const { receiveCaptions } = await import("../lib/captions.ts");

function bar(captions: boolean, narrow: boolean) {
  return renderToStaticMarkup(React.createElement(StreamEmbedBar, {
    overlay: false, hidden: false, occluded: false, mode: "live",
    tones: { live: "live", community: "off" } as never, detail: null, onSelectMode: () => {},
    liveSource: "twitch", liveOn: ["twitch"], onSelectLiveSource: () => {},
    communityPlatforms: [], communityPlatform: null, onSelectCommunityPlatform: () => {},
    folded: false, onFold: () => {}, isMod: false, setShowEmbedMgr: () => {},
    narrow, panelMode: "normal", applyMode: () => {}, captions,
  }));
}

test("no caption feed seen on the page (an install with no transcriber): no CC control, even with the module on", () => {
  assert.doesNotMatch(bar(true, false), /aria-label="Subtitles"/);
});

for (const narrow of [false, true]) {
  test(`an embed playing live with the subtitles module on and its feed seen: the top bar holds the CC control (${narrow ? "phone" : "desktop"})`, () => {
    receiveCaptions({ type: "captions", now: 1, events: [] });
    const html = bar(true, narrow);
    assert.match(html, /<button[^>]*aria-label="Subtitles"/);
    assert.doesNotMatch(html, /Subtitles menu/, "the menu opens on a press, not by itself");
  });
}

test("no embed to caption (our own player, another tab, the module off): no CC control in the top bar", () => {
  assert.doesNotMatch(bar(false, false), /aria-label="Subtitles"/);
});
