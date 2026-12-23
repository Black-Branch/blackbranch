// Where a past stream opens, and the device's short list of places (replayResume.ts).
// Run: node --test app/lib/replayResume.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { KEPT, NEAR_END_S, startFor, withPosition } from "./replayResume.ts";

const LENGTH = 3600;

test("?t= in the address wins over a remembered place", () => {
  const raw = withPosition(null, "s-1", 1200);
  assert.equal(startFor(raw, "s-1", LENGTH, 75), 75);
  assert.equal(startFor(raw, "s-1", LENGTH, 0), 0, "a copied link at 0 is still the address's");
});

test("without ?t=, the same stream opens where it was left", () => {
  assert.equal(startFor(withPosition(null, "s-1", 1200.4), "s-1", LENGTH, null), 1200);
});

test("a place within the last half minute starts from the beginning", () => {
  assert.equal(NEAR_END_S, 30);
  assert.equal(startFor(withPosition(null, "s-1", LENGTH - 10), "s-1", LENGTH, null), 0);
  assert.equal(startFor(withPosition(null, "s-1", LENGTH - 31), "s-1", LENGTH, null), LENGTH - 31);
});

test("another stream starts at its own place, or 0", () => {
  let raw = withPosition(null, "s-1", 1200);
  assert.equal(startFor(raw, "s-2", LENGTH, null), 0);
  raw = withPosition(raw, "s-2", 300);
  assert.equal(startFor(raw, "s-2", LENGTH, null), 300);
  assert.equal(startFor(raw, "s-1", LENGTH, null), 1200);
});

test("the list keeps the 20 streams watched last; the oldest is dropped, a stream watched again moves to the front", () => {
  assert.equal(KEPT, 20);
  let raw: string | null = null;
  for (let i = 0; i < 21; i++) raw = withPosition(raw, `s-${i}`, 100 + i);
  assert.equal(JSON.parse(raw!).length, 20);
  assert.equal(startFor(raw, "s-0", LENGTH, null), 0, "the oldest was dropped");
  assert.equal(startFor(raw, "s-1", LENGTH, null), 101);
  raw = withPosition(raw, "s-1", 500);
  raw = withPosition(raw, "s-new", 50);
  assert.equal(startFor(raw, "s-1", LENGTH, null), 500, "watched again: kept, at its new place");
  assert.equal(startFor(raw, "s-2", LENGTH, null), 0, "the next oldest went instead");
});

test("a corrupt list is no list, never a throw", () => {
  for (const raw of ["{", "{}", "[[1,2]]", '[["s-1","x"]]']) {
    assert.equal(startFor(raw, "s-1", LENGTH, null), 0, raw);
    assert.deepEqual(JSON.parse(withPosition(raw, "s-1", 9)), [["s-1", 9]], raw);
  }
});
