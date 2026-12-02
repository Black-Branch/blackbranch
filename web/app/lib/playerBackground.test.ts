// The in-house player when the page is put away (ticket #265): the rules that decide what
// happens, run as functions. What the BROWSER does on hide is not ours and cannot be run here
// (a desktop jsdom is not a phone); the render test (streamplaceReconnect.render.test.ts) runs
// the mounted player against these.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./testDom.ts";
import "./testTsx.ts"; // the registry's own imports are extensionless
import {
  attemptWasHidden, resumeOnReturn, autoPipOn, backgroundPlayHint, mediaMetadataFor,
} from "./playerBackground.ts";
import { siteName } from "./siteName.ts";

test("an attempt was hidden when the page is hidden now, or a hidden edge came after it started", () => {
  assert.equal(attemptWasHidden({ hiddenNow: true, lastHiddenEdgeAt: null, startedAt: 100 }), true);
  assert.equal(attemptWasHidden({ hiddenNow: false, lastHiddenEdgeAt: 150, startedAt: 100 }), true, "hidden and back again during the attempt");
  assert.equal(attemptWasHidden({ hiddenNow: false, lastHiddenEdgeAt: 100, startedAt: 100 }), false, "a window that starts where the page came back");
  assert.equal(attemptWasHidden({ hiddenNow: false, lastHiddenEdgeAt: 99, startedAt: 100 }), false, "an earlier hide is not this attempt's");
  assert.equal(attemptWasHidden({ hiddenNow: false, lastHiddenEdgeAt: null, startedAt: 100 }), false);
});

test("on return the player starts again only after a pause the viewer did not make", () => {
  assert.equal(resumeOnReturn({ paused: true, pausedWhileHidden: true, viewerPaused: false }), true, "the browser paused it in the background");
  assert.equal(resumeOnReturn({ paused: true, pausedWhileHidden: true, viewerPaused: true }), false, "the lock screen's pause is the viewer's");
  assert.equal(resumeOnReturn({ paused: true, pausedWhileHidden: false, viewerPaused: false }), false, "paused before the page was left");
  assert.equal(resumeOnReturn({ paused: false, pausedWhileHidden: true, viewerPaused: false }), false, "it already plays");
});

test("auto picture in picture: a stored choice wins on every device; nothing stored takes the device's default", () => {
  assert.equal(autoPipOn("1", false), true);
  assert.equal(autoPipOn("0", true), false, "a phone viewer who switched it off");
  assert.equal(autoPipOn(null, true), true, "an untouched phone");
  assert.equal(autoPipOn(null, false), false, "an untouched computer");
  assert.equal(autoPipOn("junk", true), true, "an unreadable value is absent");
});

test("the Live menu's line: only on an embed, only when the site's player is offered", () => {
  const on = ["native", "streamplace", "youtube", "twitch", "kick"] as const;
  const row = `${siteName()} player`; // the site's player row, named the same
  assert.equal(backgroundPlayHint("twitch", on, false), `Keeps playing when you leave the page: ${row}`);
  assert.equal(backgroundPlayHint("streamplace", on, false), `Keeps playing when you leave the page: ${row}`);
  assert.equal(backgroundPlayHint("youtube", on, true), `Keeps playing in Picture in Picture: ${row}`,
    "an iPhone pauses every video with sound when Safari is left — only Picture in Picture keeps it");
  assert.equal(backgroundPlayHint("native", on, false), null, "already on the site's player");
  assert.equal(backgroundPlayHint("twitch", ["twitch", "youtube"], false), null, "the site's player is switched off here");
});

test("the lock screen names the stream from its own data, and falls back to the site", () => {
  const m = mediaMetadataFor({ streamTitle: "  Late show  ", streamerName: "Casey", streamerAvatar: "https://cdn.example/a.png", site: "Example", icon: "/icon.png" });
  assert.equal(m.title, "Late show");
  assert.equal(m.artist, "Casey");
  assert.deepEqual(m.artwork.map((a) => a.src), ["https://cdn.example/a.png", "/icon.png"], "the streamer's picture first, the site icon behind it");
  const bare = mediaMetadataFor({ streamTitle: "", streamerName: "", streamerAvatar: null, site: "Example", icon: "/icon.png" });
  assert.equal(bare.title, "Example — Live");
  assert.equal(bare.artist, "Example");
  assert.deepEqual(bare.artwork, [{ src: "/icon.png", sizes: "512x512", type: "image/png" }]);
});

test("the switch: per device, in Settings › Player, off on a computer and on on a phone", async () => {
  const { ENTRIES, DEFAULTS, defaultFor } = await import("./settingsRegistry.ts");
  const { SECTIONS } = await import("./settingsMenu.ts");
  const e = ENTRIES.playerAutoPip;
  assert.ok(e, "playerAutoPip is a setting");
  assert.equal(e.ls, "chatStyle_playerAutoPip", "the key the player reads");
  assert.equal(DEFAULTS.playerAutoPip, false, "a computer: a tab switch never pops a window unasked");
  assert.equal(e.prePaint, false);
  assert.equal(e.deviceLocal, true, "a phone's choice stays on the phone");
  assert.deepEqual(e.control, { kind: "toggle", label: "Picture in picture" }, "short: a longer label is cut on a phone (look run, 390)");
  const w = window as unknown as Record<string, unknown>;
  const had = w.matchMedia;
  w.matchMedia = (q: string) => ({ matches: q.includes("pointer: coarse") });
  try { assert.equal(defaultFor("playerAutoPip"), true, "an untouched phone has it on"); }
  finally { w.matchMedia = had; }
  const player = SECTIONS.find((s) => s.title === "Player");
  assert.ok(player?.items.some((i) => (i as { key?: string }).key === "playerAutoPip"), "listed under Player");
});
