// A chat line's hover bar overhangs the line above it; on the top line there is nothing above and
// the bar (with the moderator's ⋯) was cut off by the scroller's edge (task 111). It hangs below
// the line when the line sits within the bar's reach of the scroller's top.
// Run: node --test app/lib/chatBarPlace.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { barHangsBelow, barReach } from "./chatBarPlace.ts";

test("the bar's reach comes from its own terms: a chat button's line and padding, the bar's padding and border", () => {
  assert.equal(barReach(16), 0.75 * (1.5 * 16 + 4 + 4 + 2));
});

test("a line at the scroller's top hangs its bar below; a line further down keeps it above", () => {
  assert.equal(barHangsBelow(58, 50, 16), true, "the first line's bar was left above the edge");
  assert.equal(barHangsBelow(50 + barReach(16) + 1, 50, 16), false);
});
