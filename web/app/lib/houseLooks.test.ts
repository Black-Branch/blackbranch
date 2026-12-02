// House looks.
//
// Run: node --test app/lib/houseLooks.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { resolveSlot, slotTone } from "./houseLooks.ts";

// What a house look carries (no name colour, no Low power) is lookSides.test.ts: one rule for
// every saved look.

test("your own look wins; the house look fills only an EMPTY slot", () => {
  const own = { name: "Mine", settings: { a: "1" } };
  const house = { name: "House", settings: { a: "2" } };
  assert.deepEqual(resolveSlot(own, house),
    { kind: "own", name: "Mine", settings: { a: "1" }, houseBehind: true });
  assert.deepEqual(resolveSlot(null, house),
    { kind: "house", name: "House", settings: { a: "2" }, houseBehind: true });
  assert.deepEqual(resolveSlot(own, null),
    { kind: "own", name: "Mine", settings: { a: "1" }, houseBehind: false });
  assert.deepEqual(resolveSlot(null, null),
    { kind: "empty", name: null, settings: null, houseBehind: false });
});

test("selected, your own and a house look are three different colours", () => {
  // One colour for your OWN look, another for the SELECTED one.
  // Selected is a light fill — never the accent, which the viewer picks and
  // which "own" already uses.
  const own = slotTone("own", false, false);
  const house = slotTone("house", false, false);
  const sel = slotTone("own", true, false);
  assert.match(own, /bg-accent\//);
  assert.doesNotMatch(house, /(bg|border|ring)-accent/);
  assert.match(sel, /bg-strong/);
  assert.doesNotMatch(sel, /(bg|border|ring)-accent/, "selected must not use the accent hue");
  assert.equal(slotTone("house", true, false), sel, "selected looks the same whichever kind was picked");
  assert.match(slotTone("empty", false, false), /cursor-default/);
});

test("an edited pick keeps its own colour plus an outline — not the selected fill", () => {
  const edited = slotTone("own", false, true);
  assert.match(edited, /bg-accent\//);
  assert.match(edited, /ring-1 ring-strong/);
  assert.doesNotMatch(edited, /bg-strong/);
  assert.match(slotTone("house", false, true), /ring-1 ring-strong/);
});
