// The account-age lever names what it holds: only the platforms whose account age can be checked
// (stream-api /lockdown/checkable), as a state label beside the lever ("Holds Twitch and YouTube"),
// and the others in one label ("Not held: Kick and Streamplace"). It never says it holds Kick, and
// never names a platform it does not hold (task 104: labels, not sentences).
// Run: node --test app/features/moderation/lockdownAge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ageLeverText } from "./lockdownAge.ts";

const checkable = { twitch: true, kick: false, youtube: true, streamplace: false, native: true };

test("with checkable platforms: holds those; the uncheckable ones are one 'Not held' label", () => {
  const t = ageLeverText(checkable);
  assert.equal(t.held, "Holds Twitch and YouTube");
  assert.equal(t.notHeld, "Not held: Kick and Streamplace");
  assert.equal(t.armed(7), "Holding Twitch and YouTube accounts under 7 days.");
});

test("off: the same labels (what it would hold)", () => {
  const t = ageLeverText(checkable);
  assert.equal(t.held, "Holds Twitch and YouTube");
  assert.equal(t.notHeld, "Not held: Kick and Streamplace");
});

test("Twitch without app keys, YouTube without an API key: only what is checkable is named", () => {
  const t = ageLeverText({ twitch: false, youtube: true, kick: false, streamplace: false });
  assert.equal(t.held, "Holds YouTube");
  assert.equal(t.notHeld, "Not held: Twitch, Kick and Streamplace");
});

test("nothing checkable: the lever says it holds nothing from platform chat — never a whole audience", () => {
  const t = ageLeverText({ twitch: false, youtube: false, kick: false, streamplace: false });
  assert.equal(t.held, "Holds no platform");
  assert.match(t.notHeld, /^Not held: Twitch, YouTube, Kick and Streamplace$/);
  assert.match(t.armed(7), /nothing is held/);
});

test("the answer could not be read: no platform is named either way, and Kick is never said to be held", () => {
  for (const c of [null, undefined]) {
    const on = ageLeverText(c);
    assert.equal(on.held, "Where age is known");
    assert.equal(on.notHeld, "");
    for (const s of [on.held, ageLeverText(c).held, on.armed(7)]) assert.doesNotMatch(s, /Kick|Twitch|YouTube/);
  }
});

test("no label is a sentence (task 104: a state is a label, not a line of text)", () => {
  for (const t of [ageLeverText(checkable), ageLeverText(null), ageLeverText({ twitch: false })]) {
    for (const s of [t.held, t.notHeld]) assert.doesNotMatch(s, /[.!?]$/);
  }
});
