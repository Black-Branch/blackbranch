// Slow mode says it is copied to Twitch only on an install that has a Twitch channel.
// Run: node --test app/lib/slowModeCopy.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { slowModeMirrors, slowModeNote } from "./slowModeCopy.ts";

test("an install without Twitch never mentions Twitch", () => {
  const mirrors = slowModeMirrors({ twitchBroadcasterId: null });
  assert.deepEqual(mirrors, []);
  assert.equal(slowModeNote(30, mirrors), "Slow mode set to 30s.");
  assert.equal(slowModeNote(0, mirrors), "Slow mode off.");
});

test("an install with a Twitch channel the note says the setting is copied there", () => {
  const mirrors = slowModeMirrors({ twitchBroadcasterId: "12345" });
  assert.equal(slowModeNote(30, mirrors), "Slow mode set to 30s (copied to Twitch).");
  assert.equal(slowModeNote(0, mirrors), "Slow mode off (copied to Twitch).");
});

test("the route reports the mirrors; the section shows each as a label, never a line under the presets", () => {
  const route = readFileSync(join(import.meta.dirname, "..", "api", "mod", "slowmode", "route.ts"), "utf8");
  assert.match(route, /mirrorsTo: slowModeMirrors\(\{ twitchBroadcasterId: twitchBroadcasterId\(\) \}\)/);
  const section = readFileSync(join(import.meta.dirname, "..", "features", "moderation", "sections", "SlowModeSection.tsx"), "utf8");
  assert.match(section, /note\(slowModeNote\(seconds, mirrors\)\);/);
  assert.match(section, /\{mirrors\.map\(\(m\) => <StateLabel key=\{m\}>\{`Also on \$\{m\}`\}<\/StateLabel>\)\}/);
  assert.doesNotMatch(section, /Applies to .* chat for non-mods/);
  assert.doesNotMatch(section, /mirrored to Twitch|mirrors to Twitch/);
  assert.match(section, /\n\}\n$/, "END anchor");
});
