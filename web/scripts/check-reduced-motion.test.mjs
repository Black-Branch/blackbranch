import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeReducedMotion } from "./check-reduced-motion.mjs";

// Made-up readings, in the shape the browser run produces.
const lifted = "matrix(1.12, 0, 0, 1.12, 0, 0)";

test("reduced motion: a button that still dips, or an icon that still lifts, fails by name", () => {
  const fails = judgeReducedMotion({ presses: [{ name: "Donate", ratio: 0.92 }], lifts: [{ name: "Live", transform: lifted }] }, true);
  assert.equal(fails.length, 2);
  assert.match(fails[0], /"Donate" dips to 0\.92/);
  assert.match(fails[1], /"Live" icon lifts/);
});

test("reduced motion: no dip and no lift pass", () => {
  assert.deepEqual(judgeReducedMotion({ presses: [{ name: "Donate", ratio: 1 }], lifts: [{ name: "Live", transform: "none" }] }, true), []);
});

test("motion allowed must show the dip and the lift, or the reduced run proves nothing", () => {
  assert.deepEqual(judgeReducedMotion({ presses: [{ name: "Donate", ratio: 0.92 }], lifts: [{ name: "Live", transform: lifted }] }, false), []);
  assert.equal(judgeReducedMotion({ presses: [{ name: "Donate", ratio: 1 }], lifts: [{ name: "Live", transform: "none" }] }, false).length, 2);
});

test("a page with nothing to check fails instead of passing empty", () => {
  assert.deepEqual(judgeReducedMotion({ presses: [], lifts: [] }, true), ["no pressable button was found", "no rail tab was found"]);
});
