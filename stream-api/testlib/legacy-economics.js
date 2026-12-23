// The old economics.js, as it priced a subscription bought elsewhere from its environment
// (YOUTUBE_MEMBERSHIP_USD, YOUTUBE_MEMBERSHIP_TIERS, KICK_SUB_USD, KICK_USD_PER_KICK) before the
// "Counts as" table: the "before" the carry (economics.countsAsFromLegacyEnv) is held equal to,
// in counts-as.test.js (made-up values) and owner/counts-as-owner.test.js (this install's).
'use strict';

const E = require('../economics');

function oldTakeHome(env, platform, eventType, p) {
  const n = (v) => Math.max(1, Number(v) || 1);
  const twitch = { 'tier 1': 4.99, 'tier 2': 9.99, 'tier 3': 24.99, prime: 4.99 };
  const tierUsd = (t) => twitch[String(t || '').toLowerCase().trim()] ?? twitch['tier 1'];
  const kickUsd = Number(env.KICK_SUB_USD || 4.99);
  const ytBase = Number(env.YOUTUBE_MEMBERSHIP_USD || 4.99);
  const ytMap = new Map(Object.entries(JSON.parse(env.YOUTUBE_MEMBERSHIP_TIERS || '{}')).map(([k, v]) => [k.trim().toLowerCase(), Number(v)]));
  const ytUsd = (l) => { const k = typeof l === 'string' ? l.trim().toLowerCase() : ''; return k && ytMap.has(k) ? ytMap.get(k) : ytBase; };
  const r = E.round2;
  if (platform === 'twitch' && (eventType === 'sub' || eventType === 'giftsub')) return r(tierUsd(p.tier) * n(p.months) * 0.5);
  if (platform === 'twitch' && eventType === 'giftbomb') return r(tierUsd(p.tier) * n(p.count) * 0.5);
  if (platform === 'twitch') return r(tierUsd(p.tier) * 0.5);
  if (platform === 'kick' && eventType === 'sub') return r(kickUsd * 0.95);
  if (platform === 'kick' && eventType === 'giftsub') return r(kickUsd * 0.95 * n(p.count));
  if (platform === 'kick' && eventType === 'kicks') return r((Number(p.kicks) || 0) * Number(env.KICK_USD_PER_KICK || 0.01) * 0.95);
  if (platform === 'youtube' && eventType === 'membership-new') return r(ytUsd(p.level) * 0.7);
  if (platform === 'youtube' && eventType === 'membership-gift') return r(ytUsd(p.level) * 0.7 * n(p.count));
  if (platform === 'patreon') return r(E.toUSD((Number(p.cents) || 0) / 100, p.currency) * 0.85);
  throw new Error(`no old price for ${platform}/${eventType}`);
}

/** One event of each kind a subscription bought elsewhere arrives as; `levels` are YouTube level
 *  names to price a new member and a gift at (an unnamed one is added). */
function subscriptionEvents(levels) {
  const yt = [...levels, 'A Level Not In The Table'].flatMap((level) => [
    ['youtube', 'membership-new', { level }],
    ['youtube', 'membership-new', { level: ` ${level.toLowerCase()} ` }],
    ['youtube', 'membership-gift', { level, count: 4 }],
  ]);
  return [
    ['twitch', 'sub', { tier: 'tier 1' }], ['twitch', 'sub', { tier: 'tier 2', months: 3 }],
    ['twitch', 'sub', { tier: 'tier 3' }], ['twitch', 'sub', { tier: 'prime' }],
    ['twitch', 'resub', { tier: 'tier 2' }], ['twitch', 'giftsub', { tier: 'tier 3' }],
    ['twitch', 'giftbomb', { tier: 'tier 1', count: 5 }], ['twitch', 'prime-upgrade', { tier: 'tier 1' }],
    ['kick', 'sub', {}], ['kick', 'giftsub', { count: 3 }], ['kick', 'kicks', { kicks: 250 }],
    ...yt,
    ['youtube', 'membership-new', {}],
    ['patreon', 'pledge-create', { cents: 500 }], ['patreon', 'pledge-create', { cents: 1000, currency: 'EUR' }],
  ];
}

module.exports = { oldTakeHome, subscriptionEvents };
