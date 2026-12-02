// The site's twin window (web/app/lib/forumMirror/mirror.ts LOST_TWIN_S) against the relay's own
// limits (install/ooye/forum.js TIMING and WINDOW, install/ooye/forum-media.js file limits), computed
// here from the relay's values (task 113a round 3): an account deletion removes a copy the relay found
// only when no other person's send was alive within LOST_TWIN_S of that send's life, so the window
// must reach as far as the relay can place a copy — or a raised file limit, a longer wait or a slower
// upload floor would silently let another person's message be removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { TIMING, WINDOW } = require("./ooye/forum.js");
const media = require("./ooye/forum-media.js");
const WEB = path.join(import.meta.dirname, "..", "web", "app", "lib", "forumMirror");
const literal = (file, name) => {
  const m = new RegExp(`const ${name} = ([0-9_]+);`).exec(readFileSync(path.join(WEB, file), "utf8"));
  assert.ok(m, `${name} in ${file}`);
  return Number(m[1].replaceAll("_", ""));
};
/** How far the site's clock and the relay's may differ (they run on different machines, both synced):
 *  the window must leave at least this much beyond what the relay's limits need. */
const CLOCK_DRIFT_MS = 120_000;

test("twin window: LOST_TWIN_S covers the farthest the relay can place a copy, with room for the clocks", () => {
  const twinMs = literal("mirror.ts", "LOST_TWIN_S") * 1000;
  // The longest wait the site believes a relay about (mirror.ts RELAY_SITE_WAIT_MS); this relay's own.
  const siteWait = literal("mirror.ts", "RELAY_SITE_WAIT_MS");
  assert.ok(TIMING.siteWaitMs <= siteWait, "this relay waits longer than the site believes any relay about");
  // One send's call: the relay's own deadline for the most bytes a send can carry.
  const deadline = WINDOW.callDeadlineMs(media.FILES_MAX * media.FILE_MAX);
  // A call's tries, with the longest wait between them (its pad included).
  const call = WINDOW.callTries * deadline + (WINDOW.callTries - 1) * WINDOW.retryWaitMaxMs;
  // A fit of this send: up to the relay's search window past a call made at most siteWaitMs after the
  // site last asked (inside this send's life); a copy of another send: its own call that late.
  const fitAfter = siteWait + WINDOW.lostAfterMs(deadline);
  const twinBefore = WINDOW.lostBeforeMs + siteWait + call;
  const needed = Math.max(fitAfter, twinBefore);
  assert.ok(needed + CLOCK_DRIFT_MS <= twinMs, `the relay can place a copy ${needed / 1000} s out; the window is ${twinMs / 1000} s with ${CLOCK_DRIFT_MS / 1000} s for the clocks`);
  // Vacuity: the relay's values were read (381 s needed at the time of writing).
  assert.ok(Number.isFinite(needed) && needed > siteWait + deadline, `needed ${needed}`);
});

test("twin window: the relay never sends after the site stopped waiting (siteWaitMs is at most the site's SEND_MS)", () => {
  assert.ok(TIMING.siteWaitMs <= literal("mirrorDoor.ts", "SEND_MS"));
});
