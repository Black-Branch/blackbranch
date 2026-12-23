// The "Counts as" table (instance setting money.countsAs) is what economics.takeHome prices a
// subscription bought elsewhere at: read through the settings layer at call time, every field
// missing or invalid falling to its platform default, its shares covering subscriptions only.
// And the carry from the old environment (countsAsFromLegacyEnv): for made-up legacy values, one
// event of each kind is worth exactly what the old code made of it.
// Run: node --test counts-as.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./economics');
const { instanceConfig } = require('./instance-config');
const { oldTakeHome, subscriptionEvents } = require('./testlib/legacy-economics.js');

const quietly = (fn) => {
  const saved = { warn: console.warn, error: console.error, log: console.log };
  console.warn = () => {}; console.error = () => {}; console.log = () => {};
  try { return fn(); } finally { Object.assign(console, saved); }
};

test('unset: every price and share is the platform\'s own', () => {
  const r = E.resolveCountsAs(null);
  assert.deepEqual(r.twitch, { share: 0.5, usd: { tier1: 4.99, tier2: 9.99, tier3: 24.99, prime: 4.99 } });
  assert.deepEqual(r.kick, { share: 0.95, usd: { sub: 4.99 } });
  assert.equal(r.youtube.share, 0.7);
  assert.equal(r.youtube.base, 4.99);
  assert.equal(r.patreon.share, 0.85);
  assert.deepEqual(r.refused, []);
});

test('a field missing or invalid falls to its default alone; the rest of the table holds', () => {
  const r = E.resolveCountsAs(JSON.stringify({
    twitch: { share: 1.5, levels: { tier1: { usd: 5.99, tier: null }, tier2: { usd: -1 }, prime: { usd: 'x' } } },
    kick: { share: 0.9 },
    youtube: { share: 0.65, levels: { ' Bronze Club ': { usd: 2.5, tier: null }, 'Gold Club': { usd: 10 }, Broken: { usd: 0 } } },
    patreon: 'nonsense',
  }));
  assert.deepEqual(r.twitch, { share: 0.5, usd: { tier1: 5.99, tier2: 9.99, tier3: 24.99, prime: 4.99 } });
  assert.deepEqual(r.kick, { share: 0.9, usd: { sub: 4.99 } });
  assert.equal(r.youtube.share, 0.65);
  assert.deepEqual([...r.youtube.levels], [['bronze club', 2.5], ['gold club', 10]]);
  assert.equal(r.youtube.base, 2.5, 'an unnamed level takes the lowest named price');
  assert.equal(r.patreon.share, 0.85);
  assert.deepEqual(r.refused.sort(), ['twitch.levels.prime.usd', 'twitch.levels.tier2.usd', 'twitch.share', 'youtube.levels.(a level)'].sort());
  for (const junk of ['not json', '[1,2]', '42']) {
    const j = E.resolveCountsAs(junk);
    assert.equal(j.twitch.usd.tier3, 24.99, junk);
    assert.ok(j.refused.length > 0, junk);
  }
});

test('the table\'s prices and shares price subscriptions; Super Chat, Bits and Kicks keep their own figures', () => {
  const rates = E.resolveCountsAs({
    twitch: { share: 0.6, levels: { tier3: { usd: 20 } } },
    kick: { share: 0.8, levels: { sub: { usd: 6 } } },
    youtube: { share: 0.5, levels: { 'Gold Club': { usd: 10 } } },
    patreon: { share: 0.9 },
  });
  assert.equal(E.takeHome('twitch', 'sub', { tier: 'tier 3', months: 2 }, rates), 24);
  assert.equal(E.takeHome('twitch', 'giftbomb', { tier: 'tier 1', count: 2 }, rates), 5.99);
  assert.equal(E.takeHome('twitch', 'sub', { tier: 'constructor' }, rates), 2.99, 'an unknown tier is a Tier 1, never a prototype key');
  assert.equal(E.takeHome('kick', 'sub', {}, rates), 4.8);
  assert.equal(E.takeHome('kick', 'giftsub', { count: 3 }, rates), 14.4);
  assert.equal(E.takeHome('youtube', 'membership-new', { level: 'gold club' }, rates), 5);
  assert.equal(E.takeHome('patreon', 'pledge-create', { cents: 1000 }, rates), 9);
  // Not subscriptions: unchanged by the table.
  assert.equal(E.takeHome('youtube', 'superchat', { amount: 10, currency: 'USD' }, rates), 7);
  assert.equal(E.takeHome('kick', 'kicks', { kicks: 100 }, rates), 0.95);
  assert.equal(E.takeHome('twitch', 'bits', { bits: 500 }, rates), 5);
});

test('takeHome reads the setting at call time: a saved table applies to the next event, no restart', async () => {
  // The real settings layer over a stand-in pool (the database half is counts-as.db.test.js).
  let value = null;
  const pool = {
    query: async (sql) => (/FROM site\.instance_config/.test(sql)
      ? { rows: value === null ? [] : [{ key: 'money.countsAs', value, updated_by: 'test', updated_at: new Date() }] }
      : { rows: [] }),
  };
  await quietly(() => instanceConfig.init({ pool }));
  await instanceConfig.ready;
  assert.equal(E.takeHome('kick', 'sub', {}), 4.74, 'unset: Kick\'s own $4.99 × 95%');
  value = JSON.stringify({ kick: { levels: { sub: { usd: 7, tier: null } } }, youtube: { share: 0.5, levels: { 'Silver Club': { usd: 3 } } } });
  await instanceConfig.load();
  assert.equal(E.takeHome('kick', 'sub', {}), 6.65, '$7 × 95%');
  assert.equal(quietly(() => E.takeHome('youtube', 'membership-new', { level: 'Some Other Level' })), 1.5, 'unnamed → the lowest named price × the share');
  value = null;
  await instanceConfig.load();
  assert.equal(E.takeHome('kick', 'sub', {}), 4.74, 'cleared: back to the default');
});

// ── The carry from the old environment ─────────────────────────────────────────
// Made-up level names; the old code is testlib/legacy-economics.js.
const EVENTS = subscriptionEvents(['Bronze Club', 'Gold Club']);

for (const [name, env] of [
  ['made-up levels, a Kick price and the base at the lowest level', {
    YOUTUBE_MEMBERSHIP_USD: '3.5', YOUTUBE_MEMBERSHIP_TIERS: '{"Bronze Club": 3.5, "Gold Club": 12}', KICK_SUB_USD: '5.49' }],
  ['nothing set', {}],
]) {
  test(`carry from the environment (${name}): every event is worth what it was`, () => {
    const { value, notes } = E.countsAsFromLegacyEnv(env);
    assert.deepEqual(notes, []);
    // Through the stored form: the carry writes JSON text, the settings layer hands it back.
    const rates = E.resolveCountsAs(value === null ? null : JSON.stringify(value));
    assert.deepEqual(rates.refused, []);
    for (const [platform, eventType, params] of EVENTS) {
      const after = quietly(() => E.takeHome(platform, eventType, params, rates));
      assert.equal(after, oldTakeHome(env, platform, eventType, params), `${platform}/${eventType} ${JSON.stringify(params)}`);
    }
  });
}

test('carry from the environment says what it cannot carry exactly', () => {
  const a = E.countsAsFromLegacyEnv({ YOUTUBE_MEMBERSHIP_USD: '2', YOUTUBE_MEMBERSHIP_TIERS: '{"Gold Club": 12}' });
  assert.deepEqual(a.value, { youtube: { levels: { 'Gold Club': { usd: 12, tier: null } } } });
  assert.equal(a.notes.length, 1, 'the base was below every named level: an unnamed level now takes $12');
  assert.equal(E.countsAsFromLegacyEnv({ YOUTUBE_MEMBERSHIP_USD: '3' }).notes.length, 1, 'a base with no level map has no place in the table');
  assert.equal(E.countsAsFromLegacyEnv({ KICK_USD_PER_KICK: '0.02' }).notes.length, 1, 'Kicks are a fixed rate now');
  assert.equal(E.countsAsFromLegacyEnv({ YOUTUBE_MEMBERSHIP_TIERS: 'not json' }).notes.length, 1);
});

test('start-up: an old price env name still set with the table unset is said once, naming what is set', () => {
  const line = E.legacyCountsAsEnvWarning({ KICK_SUB_USD: '6.5', YOUTUBE_MEMBERSHIP_USD: '3.49', OTHER: 'x' }, null);
  assert.match(line, /YOUTUBE_MEMBERSHIP_USD, KICK_SUB_USD are set but no longer read/);
  assert.match(line, /platforms' own figures/);
  assert.equal(E.legacyCountsAsEnvWarning({ KICK_SUB_USD: '6.5' }, '{"kick":{}}'), null, 'the table is set: nothing to say');
  assert.equal(E.legacyCountsAsEnvWarning({ KICK_SUB_USD: ' ' }, null), null, 'an empty line is not set');
  assert.equal(E.legacyCountsAsEnvWarning({}, null), null);
});
