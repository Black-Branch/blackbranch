import { test } from "node:test";
import assert from "node:assert/strict";
import { moduleKeyInstalled } from "./moduleKeys.ts";
import { MODULES as PRODUCT } from "../instanceSchema.generated.mjs";

// The product ships no owner module now (the room lights left, ADR 0147); an install's plugin may
// bring one, so a made-up one stands in for it.
const MODULES: readonly { id: string; kind: string }[] = [...PRODUCT, { id: "gadget", kind: "owner" }];

test("an owner module's keys show only when a plugin implements it", () => {
  const owner = MODULES.filter((m) => m.kind === "owner");
  assert.equal(PRODUCT.filter((m) => m.kind === "owner").length, 0, "the product ships no owner module");
  assert.ok(owner.length >= 1, "the test list has an owner module to test against");
  for (const m of owner) {
    assert.equal(moduleKeyInstalled(m.id, MODULES, null), false, `${m.id} without a plugin`);
    assert.equal(moduleKeyInstalled(m.id, MODULES, { id: "x", ownerModules: [] }), false);
    assert.equal(moduleKeyInstalled(m.id, MODULES, { id: "x", ownerModules: [m.id] }), true);
  }
});

test("product modules and core keys are always installed", () => {
  const product = MODULES.filter((m) => m.kind !== "owner");
  assert.ok(product.length >= 1);
  for (const m of product) assert.equal(moduleKeyInstalled(m.id, MODULES, null), true);
  assert.equal(moduleKeyInstalled(null, MODULES, null), true);
  assert.equal(moduleKeyInstalled("core", MODULES, null), true);
});
