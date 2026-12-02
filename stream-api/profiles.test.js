'use strict';
// /user/lookup carries the site plugin's own fields (profileExtras) and, without a plugin,
// nothing but the product's. Run: node --test profiles.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { mountLookup } = require('./testlib/profile-lookup');

test('without a plugin the profile is the product fields only', async () => {
  const body = await mountLookup(null)({ canonicalId: 'c1' });
  assert.equal(body.canonicalId, 'c1');
  assert.equal(body.name, 'ann');
  assert.deepEqual(Object.keys(body).filter((k) => /impression/i.test(k)), []);
});

test("a plugin's fields are added, and a failing one costs the profile nothing", async () => {
  const added = await mountLookup(async ({ canonicalId }) => ({ extraField: `for ${canonicalId}` }))({ canonicalId: 'c1' });
  assert.equal(added.extraField, 'for c1');
  assert.equal(added.name, 'ann');
  const failing = await mountLookup(async () => { throw new Error('boom'); })({ canonicalId: 'c1' });
  assert.equal(failing.name, 'ann');
  assert.equal(failing.extraField, undefined);
});

// Task 81 (k, 2026-11-11): no lifetime support total and no support tier in a person's profile.
// The row below is what a database still holding the old columns answers to `us.*` (the code
// ships before the migration that drops them), so the lookup must not forward them either way.
test('the merged profile carries no lifetime support total and no support tier, even from a row that still has them', async () => {
  const oldRow = { name: 'ann', karma: '0.6', activity: '30', streams: '4', is_member: true, sub_tier: '1000',
    support: '123.45', support_tier: 'Blessing' };
  const body = await mountLookup(null, null, oldRow)({ canonicalId: 'c1' });
  assert.equal(body.name, 'ann', 'the lookup answered');
  assert.equal(body.isMember, true, 'membership (a present fact from the platform) is kept');
  const text = JSON.stringify(body);
  for (const leak of ['123.45', 'Blessing', '"support"', 'supportTier']) {
    assert.ok(!text.includes(leak), `the profile still carries ${leak}`);
  }
});
