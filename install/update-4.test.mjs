// The update's cases (install/update.test.cases.mjs), shard 4 of 4: every fourth case, from the fourth on.
// Run: node --test install/ (CI job `install`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";

globalThis.BB_UPDATE_SHARD = 3;
const { registered, UPDATE_SHARDS } = await import("./update.test.cases.mjs");

test("vacuity: this shard took its share of the update's cases, and every shard has its file", () => {
  assert.ok(registered.all >= 130, `the cases file was read whole (${registered.all} cases)`);
  assert.equal(registered.mine, Math.floor((registered.all - 3 + UPDATE_SHARDS - 1) / UPDATE_SHARDS));
  const shards = readdirSync(import.meta.dirname).filter((f) => /^update-\d+\.test\.mjs$/.test(f)).sort();
  assert.deepEqual(shards, Array.from({ length: UPDATE_SHARDS }, (_, n) => `update-${n + 1}.test.mjs`));
});
