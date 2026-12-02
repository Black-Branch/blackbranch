// The Admin Panel's re-read keeps only the newest answer and never stacks reads (task 101, fourth review).
// Run: node --test app/lib/latestRead.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { createLatestRead } from "./latestRead.ts";

test("a slower earlier answer is dropped; the newest read's answer is kept", () => {
  const r = createLatestRead();
  const a = r.start();
  const b = r.start();
  r.done(); // b answers first
  assert.equal(r.isLatest(b), true);
  r.done(); // a answers late
  assert.equal(r.isLatest(a), false, "the earlier read, answering after a newer one, is not shown");
});

test("busy while any read is out, so a periodic re-read starts none", () => {
  const r = createLatestRead();
  assert.equal(r.busy(), false);
  r.start();
  assert.equal(r.busy(), true);
  r.done();
  assert.equal(r.busy(), false);
  r.done();
  assert.equal(r.busy(), false, "never below zero");
});
