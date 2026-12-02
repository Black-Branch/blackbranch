// Patreon perks are OFF by default (task 71): Patreon is a source of entitlement only once the client
// is set up AND the streamer mapped a Patreon tier to a site tier — read at call time, so clearing the
// map ends every patron's perks at once. Through the real settings reader (env layer).
import test from "node:test";
import assert from "node:assert/strict";

for (const k of ["PATREON_CLIENT_ID", "PATREON_CLIENT_SECRET", "PATREON_CREATOR_REFRESH_TOKEN", "PATREON_TIER_MAP"]) delete process.env[k];
const { patreonConfigured, patreonPerksOn, patreonTierMap } = await import("./patreonSettings.ts");
const { subscriptionSources } = await import("./entitlement.ts");

test("nothing set: not offered, no perks, Patreon is not a source", () => {
  assert.equal(patreonConfigured(), false);
  assert.equal(patreonPerksOn(), false);
  assert.ok(!subscriptionSources().includes("patreon"));
});

test("set up, no map (the default): patrons can link, still no perks", () => {
  process.env.PATREON_CLIENT_ID = "client-id-0123456789";
  process.env.PATREON_CLIENT_SECRET = "client-secret-0123456789";
  process.env.PATREON_CREATOR_REFRESH_TOKEN = "refresh-0123456789";
  assert.equal(patreonConfigured(), true);
  assert.equal(patreonPerksOn(), false);
  assert.ok(!subscriptionSources().includes("patreon"));
});

test("a mapped tier: perks on, Patreon counts; a map naming nothing real is still off", () => {
  process.env.PATREON_TIER_MAP = JSON.stringify({ "1001": "nothing", "abc": "supporter" });
  assert.deepEqual(patreonTierMap(), {});
  assert.equal(patreonPerksOn(), false);
  process.env.PATREON_TIER_MAP = JSON.stringify({ "1001": "supporter" });
  assert.equal(patreonPerksOn(), true);
  assert.ok(subscriptionSources().includes("patreon"));
  delete process.env.PATREON_TIER_MAP;
  assert.equal(patreonPerksOn(), false, "clearing the map ends Patreon perks at once");
});
