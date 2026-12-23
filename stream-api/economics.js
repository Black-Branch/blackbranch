// Monetization economics for the unified alert system (stream-api).
//
// `takeHome` is the single source of $ truth: a wrong constant here corrupts BOTH
// the support bar AND logged revenue in `support_events`. Take-home is net to the
// operator after platform + payment-processing fees; the display amount is what the
// alert overlay shows.
//
// The tier tables were ported from an earlier normalizer, which is why they read the
// way they do; this file is the definition, so change it on evidence.
//
// The prices and shares of subscriptions bought somewhere else (Twitch subs, Kick subs, YouTube
// memberships, Patreon pledges) are this install's: the instance setting `money.countsAs`, edited
// in the Admin Panel's "Counts as" table and read at CALL time (a change applies to the next
// event, no restart). Everything else here is a fixed figure. Every function takes the resolved
// rates as an optional last argument, so tests inject them; production reads the setting.
// Unit-tested in `economics.test.js`; the accounting model is pinned by `money-policy.test.js`.

'use strict';

// ── What `money.countsAs` falls back to, field by field ─────────────────────
// Platform facts, not an install's values: a field missing or invalid in the setting is this.
// Twitch: Prime is billed as a Tier 1; the creator's share is 50% (subs, gifts, upgrades).
// Kick: a sub is $4.99 and the creator keeps 95% ($4.74 take-home, confirmed from the dashboard).
// YouTube: memberships carry NO scraped price, so a new or gifted member is credited at the
// price the table names for its level (stream-ingest reads the level off the banner); a level
// the table does not name, or none at all, at the lowest named price, else $4.99. 70% is
// Google's share rule. Renewals are silent (no chat event) and cannot be caught.
// Patreon: 8% + ~7% processing ≈ 15%.
const COUNTS_AS_DEFAULTS = Object.freeze({
  twitch: { share: 0.5, levels: { tier1: 4.99, tier2: 9.99, tier3: 24.99, prime: 4.99 } },
  kick: { share: 0.95, levels: { sub: 4.99 } },
  youtube: { share: 0.7, base: 4.99 },
  patreon: { share: 0.85 },
});

// ── Fixed shares and rates (not in the table) ──────────────────────────────
const SHARE = {
  bitsPerBit: 0.01,  // $0.01 per bit (flat)
  youtubeSuper: 0.70, // Google takes 30% on Super Chat / Super Sticker
  kofi: 0.95,        // Ko-fi: no platform fee, ~5% processing
  kicks: 0.95,       // Kick's creator split on Kicks (its tipping currency)
};
// "Kicks" ≈ $0.01 each — Kick's own rate, the same for every channel.
const KICK_USD_PER_KICK = 0.01;
// Streamlabs (PayPal): 2.9% + $0.30 fixed → max(0, usd*0.971 - 0.30)
const STREAMLABS_PCT = 0.971;
const STREAMLABS_FIXED = 0.30;

const validUsd = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const validShare = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1 ? v : null);
const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);

/**
 * The `money.countsAs` value (JSON text, an object, or null) resolved to the rates the take-home
 * math uses. Every field missing or invalid is its platform default; what was refused is listed
 * in `refused` (field paths, never a value) so the caller can say so once.
 * `{"twitch":{"share":0.5,"levels":{"tier1":{"usd":4.99,"tier":null},…,"prime":{…}}},
 *   "kick":{"share":0.95,"levels":{"sub":{"usd":4.99,"tier":null}}},
 *   "youtube":{"share":0.7,"levels":{"<level name>":{"usd":4.99,"tier":null}}},"patreon":{"share":0.85}}`
 * (`tier` is what the level counts as on the site: stored and shown, not read here.)
 */
function resolveCountsAs(raw) {
  const refused = [];
  let obj = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) obj = null;
    else { try { obj = JSON.parse(raw); } catch { obj = null; refused.push('(not JSON)'); } }
  }
  if (obj != null && !plainObject(obj)) { refused.push('(not an object)'); obj = null; }
  const root = obj || {};
  const share = (p) => {
    const v = plainObject(root[p])?.share;
    if (v === undefined) return COUNTS_AS_DEFAULTS[p].share;
    const ok = validShare(v);
    if (ok === null) refused.push(`${p}.share`);
    return ok ?? COUNTS_AS_DEFAULTS[p].share;
  };
  const levelsOf = (p) => plainObject(plainObject(root[p])?.levels) || {};
  const fixedLevels = (p) => {
    const given = levelsOf(p);
    const out = {};
    for (const [name, def] of Object.entries(COUNTS_AS_DEFAULTS[p].levels)) {
      const v = plainObject(given[name])?.usd;
      const ok = v === undefined ? def : validUsd(v);
      if (ok === null) refused.push(`${p}.levels.${name}.usd`);
      out[name] = ok ?? def;
    }
    return out;
  };
  const yt = new Map();
  for (const [name, row] of Object.entries(levelsOf('youtube'))) {
    const key = String(name).trim().toLowerCase();
    const usd = validUsd(plainObject(row)?.usd);
    if (key && usd !== null) yt.set(key, usd);
    else refused.push('youtube.levels.(a level)');
  }
  return {
    twitch: { share: share('twitch'), usd: fixedLevels('twitch') },
    kick: { share: share('kick'), usd: fixedLevels('kick') },
    youtube: { share: share('youtube'), levels: yt, base: yt.size ? Math.min(...yt.values()) : COUNTS_AS_DEFAULTS.youtube.base },
    patreon: { share: share('patreon') },
    refused,
  };
}

// The setting, resolved once per distinct value; what it refused is said once per value.
let cachedRaw;
let cachedRates = null;
function currentRates() {
  let raw = null;
  try {
    // Required here, not at the top: this file stays loadable without the settings layer (tools,
    // tests), and instance-config.js never requires it back.
    raw = require('./instance-config.js').instanceConfig.get('money.countsAs');
  } catch (e) {
    console.error('[economics] money.countsAs could not be read — the platform defaults apply: %s', e.message);
  }
  const key = raw == null ? null : typeof raw === 'string' ? raw : JSON.stringify(raw);
  if (cachedRates && key === cachedRaw) return cachedRates;
  cachedRates = resolveCountsAs(raw);
  cachedRaw = key;
  if (cachedRates.refused.length) {
    console.error('[economics] money.countsAs: %s not usable — the platform default applies there', cachedRates.refused.join(', '));
  }
  return cachedRates;
}

/**
 * The legacy environment (YOUTUBE_MEMBERSHIP_USD, YOUTUBE_MEMBERSHIP_TIERS, KICK_SUB_USD,
 * KICK_USD_PER_KICK — read by this file until the "Counts as" table) as a `money.countsAs` value
 * that prices every event the same. `value` is null when the environment set none of them;
 * `notes` lists what cannot be carried exactly (an unnamed YouTube level now takes the lowest
 * named price, Kicks a fixed rate). Pure: the one-shot carry (owner/carry-counts-as.js) calls it.
 */
const LEGACY_COUNTS_AS_ENV = ['YOUTUBE_MEMBERSHIP_USD', 'YOUTUBE_MEMBERSHIP_TIERS', 'KICK_SUB_USD', 'KICK_USD_PER_KICK'];

/** The one start-up line for an install whose environment still sets the old price names while the
 *  "Counts as" table is unset: those names are no longer read, so its figures are the platforms'.
 *  Null when there is nothing to say. Pure: index.js logs it after the settings' first load. */
function legacyCountsAsEnvWarning(env, countsAs) {
  if (countsAs != null && String(countsAs).trim() !== '') return null;
  const set = LEGACY_COUNTS_AS_ENV.filter((k) => env[k] != null && String(env[k]).trim() !== '');
  if (!set.length) return null;
  return `[economics] ${set.join(', ')} ${set.length === 1 ? 'is' : 'are'} set but no longer read: the Counts as table (money.countsAs) is unset, so subscriptions and memberships are at the platforms' own figures`;
}

function countsAsFromLegacyEnv(env) {
  const notes = [];
  const out = {};
  const num = (v) => (v == null || String(v).trim() === '' ? null : Number(v));
  const base = num(env.YOUTUBE_MEMBERSHIP_USD);
  const levels = {};
  const rawTiers = env.YOUTUBE_MEMBERSHIP_TIERS;
  if (rawTiers && String(rawTiers).trim()) {
    let obj = null;
    try { obj = JSON.parse(rawTiers); } catch { notes.push('YOUTUBE_MEMBERSHIP_TIERS is not JSON: the old code priced every level at the base price'); }
    if (obj && !plainObject(obj)) { notes.push('YOUTUBE_MEMBERSHIP_TIERS is not an object: ignored'); obj = null; }
    for (const [name, usd] of Object.entries(obj || {})) {
      const n = Number(usd);
      if (String(name).trim() && Number.isFinite(n) && n > 0) levels[String(name).trim()] = { usd: n, tier: null };
    }
  }
  const named = Object.values(levels).map((l) => l.usd);
  const oldBase = base !== null && Number.isFinite(base) ? base : COUNTS_AS_DEFAULTS.youtube.base;
  const newBase = named.length ? Math.min(...named) : COUNTS_AS_DEFAULTS.youtube.base;
  if (oldBase !== newBase) notes.push(`a YouTube level the table does not name was credited at $${oldBase}; it will be at $${newBase}`);
  if (named.length) out.youtube = { levels };
  const kick = num(env.KICK_SUB_USD);
  if (kick !== null) {
    if (validUsd(kick) !== null) out.kick = { levels: { sub: { usd: kick, tier: null } } };
    else notes.push('KICK_SUB_USD is not a price: the old code credited nothing for a Kick sub');
  }
  const perKick = num(env.KICK_USD_PER_KICK);
  if (perKick !== null && perKick !== KICK_USD_PER_KICK) notes.push(`Kicks were credited at $${perKick} each; they will be at $${KICK_USD_PER_KICK}`);
  return { value: Object.keys(out).length ? out : null, notes };
}

/**
 * The gross USD price of one YouTube membership at `level`: the table's price for it, else the
 * lowest named price, else $4.99.
 */
// Said once per level name per process: a gift runs this once per event, and every gift at an
// unnamed level would otherwise repeat the same line. Bounded: past the cap, nothing new
// is remembered and the line is simply said again.
const warnedLevels = new Set();
const WARNED_LEVELS_MAX = 200;
function youtubeMembershipUsd(level, rates = currentRates()) {
  const key = typeof level === 'string' ? level.trim().toLowerCase() : '';
  const { levels, base } = rates.youtube;
  if (key && levels.has(key)) return levels.get(key);
  if (!warnedLevels.has(key)) {
    if (warnedLevels.size < WARNED_LEVELS_MAX) warnedLevels.add(key);
    console.warn('[economics] YouTube membership level %s is not in the Counts as table — credited at $%s (said once per level)',
      key ? JSON.stringify(key) : '(none on the banner)', base);
  }
  return base;
}

// Ko-fi event types that are a PURCHASE (a shop sale, a commission), not support: they are
// celebrated but never credited — no ledger row, no bar, no timer.
const KOFI_PURCHASES = new Set(['shop-order', 'commission']);

// ── Static FX → USD ─────────────────────────────────────────────────────────
// Approximate USD-per-unit rates. These are a static heuristic, not a live feed —
// they drift, and a few points of FX error on the support bar is acceptable. What
// is NOT acceptable is an unknown code being treated as USD, so anything missing
// here credits $0 and logs loudly (see toUSD). Extend the table when that fires.
const CURRENCY_RATES = {
  USD: 1, EUR: 1.08, GBP: 1.27, CAD: 0.73, AUD: 0.64, NZD: 0.60, JPY: 0.0066,
  KRW: 0.00072, INR: 0.012, BRL: 0.18, MXN: 0.05, CHF: 1.13, SEK: 0.095,
  NOK: 0.092, DKK: 0.145, HKD: 0.13, SGD: 0.74, PLN: 0.25, RUB: 0.011,
  TRY: 0.031, THB: 0.028,
  // The rest of the currencies Ko-fi / PayPal / YouTube commonly settle in;
  // without an entry each one would credit $0 (see toUSD).
  CZK: 0.043, HUF: 0.0026, RON: 0.22, BGN: 0.55, ISK: 0.0072, UAH: 0.024,
  RSD: 0.0092, ZAR: 0.055, ILS: 0.27, AED: 0.27, SAR: 0.267, QAR: 0.275,
  EGP: 0.020, MAD: 0.10, NGN: 0.00065, KES: 0.0077,
  CNY: 0.14, TWD: 0.031, PHP: 0.017, IDR: 0.000061, VND: 0.000039, MYR: 0.22,
  PKR: 0.0036, BDT: 0.0084, LKR: 0.0034, NPR: 0.0075,
  CLP: 0.001, COP: 0.00024, ARS: 0.001, PEN: 0.27, UYU: 0.025,
};

// Round to cents, half-up. The 1e-9 nudge lifts exact .xx5 midpoints that binary
// floats under-represent (e.g. 12.495 stored as 12.49499999…) so they round up
// deterministically; it is far too small to disturb any real cent boundary.
// Conventional half-up on doubles, not banker's rounding: differences are ≤1¢ on
// rare exact-midpoint values — immaterial to the support bar and the display amount.
function round2(n) {
  return Math.round((Number(n) + 1e-9) * 100) / 100;
}

// A Twitch tier as stream-ingest sends it ('tier 1' … 'tier 3', 'prime') → its gross USD; anything
// else is a Tier 1.
function tierAmount(tier, rates = currentRates()) {
  const key = String(tier || '').toLowerCase().replace(/\s+/g, '');
  return Object.hasOwn(rates.twitch.usd, key) ? rates.twitch.usd[key] : rates.twitch.usd.tier1;
}

// Convert a gross amount in `currency` to USD. Rounds to cents.
//
// An unknown currency returns 0 — deliberately NOT a passthrough.
//
// A passthrough would treat an unknown code as if it were USD, which silently multiplies the support bar by the inverse
// of the real rate. Most currencies missing from this table are LOW-value per unit,
// so the error is enormous and always in the wrong direction: ₫100,000 (~$4) would
// credit $100,000.
//
// Returning 0 degrades safely instead. The alert still broadcasts (alert.js only
// gates the bar/timer credit and the "$" label on takeHome > 0), so the viewer's
// event is still celebrated — it just does not move the money totals until the
// currency is added below. Under-crediting is recoverable; over-crediting corrupts
// the support bar, the timer, and stream.support_events with no audit trail.
function toUSD(amount, currency) {
  const amt = Number(amount) || 0;
  const code = String(currency || 'USD').toUpperCase().trim();
  if (code === 'USD') return round2(amt);
  const rate = CURRENCY_RATES[code];
  if (rate == null) {
    console.error(
      '[economics] UNKNOWN CURRENCY %s (amount %s) — crediting $0. Add it to CURRENCY_RATES.',
      code, amt
    );
    return 0;
  }
  return round2(amt * rate);
}

function formatUSD(v) {
  return '$' + (Number(v) || 0).toFixed(2);
}

// ── Per-event take-home (USD, number) ───────────────────────────────────────
// Twitch new sub / gift sub: tier × months × the table's share (50%).
function twitchSubTakeHome({ tier, months = 1 } = {}, rates = currentRates()) {
  return round2(tierAmount(tier, rates) * Math.max(1, Number(months) || 1) * rates.twitch.share);
}
// Twitch single-tier events: resub, gift-paid-upgrade, pay-it-forward, prime-upgrade.
function twitchFlatTakeHome({ tier } = {}, rates = currentRates()) {
  return round2(tierAmount(tier, rates) * rates.twitch.share);
}
// Twitch gift bomb: tier × count × the table's share.
function twitchGiftbombTakeHome({ tier, count = 1 } = {}, rates = currentRates()) {
  return round2(tierAmount(tier, rates) * Math.max(1, Number(count) || 1) * rates.twitch.share);
}
// Twitch cheer: $0.01 per bit.
function twitchBitsTakeHome({ bits = 0 } = {}) {
  return round2((Number(bits) || 0) * SHARE.bitsPerBit);
}
// YouTube Super Chat / Super Sticker: usd × 70%.
function youtubeSuperTakeHome({ amount, currency } = {}) {
  return round2(toUSD(amount, currency) * SHARE.youtubeSuper);
}
// Ko-fi donation / membership: usd × 95%.
function kofiTakeHome({ amount, currency } = {}) {
  return round2(toUSD(amount, currency) * SHARE.kofi);
}
// Patreon pledge (amount arrives as integer cents): (cents/100) × rate × the table's share (85%).
function patreonTakeHome({ cents, currency } = {}, rates = currentRates()) {
  const usd = toUSD((Number(cents) || 0) / 100, currency);
  return round2(usd * rates.patreon.share);
}
// Streamlabs (PayPal tip): max(0, usd × 0.971 − $0.30).
function streamlabsTakeHome({ amount, currency } = {}) {
  const usd = toUSD(amount, currency);
  return round2(Math.max(0, usd * STREAMLABS_PCT - STREAMLABS_FIXED));
}
// Native Stripe (subs / donations / gift subs): 2.9% + $0.30, identical to the
// PayPal/Streamlabs fee. Input is GROSS USD (a number); returns net take-home USD.
// Single home for the Stripe-fee math used by /chat/event (sub/gift/donation).
function stripeNet(usdGross) {
  return round2(Math.max(0, (Number(usdGross) || 0) * STREAMLABS_PCT - STREAMLABS_FIXED));
}

// The events takeHome prices from the "Counts as" table; every other one has a fixed rate, or none.
// alert.js holds these until the setting has been read (a restart is in progress), so none is
// credited at the platform defaults. Held equal to takeHome by alert-startup-price.test.js.
const TABLE_PRICED = {
  twitch: new Set(['sub', 'giftsub', 'giftbomb', 'resub', 'gift-paid-upgrade', 'pay-it-forward', 'prime-upgrade']),
  youtube: new Set(['membership-new', 'membership-gift']),
  kick: new Set(['sub', 'giftsub']),
};
function pricedFromTable(platform, eventType) {
  const p = String(platform || '').toLowerCase();
  if (p === 'patreon') return true;
  return Object.hasOwn(TABLE_PRICED, p) && TABLE_PRICED[p].has(String(eventType || '').toLowerCase());
}

// Dispatcher keyed on the catalog (platform, eventType). Returns take-home USD
// (number). Unknown pairs → 0. `rates` (the resolved "Counts as" table) is read from the
// setting at call time unless a test hands it in.
function takeHome(platform, eventType, params = {}, rates = currentRates()) {
  const p = String(platform || '').toLowerCase();
  const e = String(eventType || '').toLowerCase();
  if (p === 'twitch') {
    switch (e) {
      case 'sub':
      case 'giftsub': return twitchSubTakeHome(params, rates);
      case 'giftbomb': return twitchGiftbombTakeHome(params, rates);
      case 'bits': return twitchBitsTakeHome(params);
      case 'resub':
      case 'gift-paid-upgrade':
      case 'pay-it-forward':
      case 'prime-upgrade': return twitchFlatTakeHome(params, rates);
      default: return 0;
    }
  }
  if (p === 'youtube') {
    if (e === 'superchat' || e === 'supersticker') return youtubeSuperTakeHome(params);
    // A NEW signup or a GIFT is a real payment (the level's price × the table's share); a
    // milestone is just a loyalty post (the monthly renewal is silent) → 0.
    if (e === 'membership-new') return round2(youtubeMembershipUsd(params.level, rates) * rates.youtube.share);
    if (e === 'membership-gift') return round2(youtubeMembershipUsd(params.level, rates) * rates.youtube.share * Math.max(1, Number(params.count) || 1));
    return 0; // membership-milestone / -upgrade: no fresh payment
  }
  if (p === 'kick') {
    // Subs + gifted subs at the table's price × share (gifts scale by count);
    // Kicks tipping at Kick's per-Kick rate × 95%.
    if (e === 'sub') return round2(rates.kick.usd.sub * rates.kick.share);
    if (e === 'giftsub') return round2(rates.kick.usd.sub * rates.kick.share * Math.max(1, Number(params.count) || 1));
    if (e === 'kicks') return round2((Number(params.kicks) || 0) * KICK_USD_PER_KICK * SHARE.kicks);
    return 0;
  }
  if (p === 'kofi') return KOFI_PURCHASES.has(e) ? 0 : kofiTakeHome(params);
  if (p === 'patreon') return patreonTakeHome(params, rates);
  if (p === 'streamlabs') return streamlabsTakeHome(params);
  return 0;
}

// The native amount of a payment this module could NOT price, or null.
//
// takeHome() returns 0 for very different reasons — a milestone that is no
// payment, a tip smaller than Streamlabs' fixed fee, and a currency with no
// rate in CURRENCY_RATES — and only the last one is money that arrived and was
// not counted. alert.js asks this to tell them apart, and keeps such an event
// in stream.unpriced_support for a person to reconcile instead of dropping it.
// Covers exactly the take-home branches above that go through toUSD.
function unpricedNative(platform, eventType, params = {}) {
  const p = String(platform || '').toLowerCase();
  const e = String(eventType || '').toLowerCase();
  let amount;
  if (p === 'youtube' && (e === 'superchat' || e === 'supersticker')) amount = Number(params.amount);
  else if (p === 'kofi' && KOFI_PURCHASES.has(e)) return null; // a purchase: priced or not, never support
  else if (p === 'kofi' || p === 'streamlabs') amount = Number(params.amount);
  else if (p === 'patreon') amount = (Number(params.cents) || 0) / 100;
  else return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const currency = String(params.currency || 'USD').toUpperCase().trim();
  if (currency === 'USD' || CURRENCY_RATES[currency] != null) return null;
  return { amount, currency };
}

// The RATE TABLES are deliberately not exported: COUNTS_AS_DEFAULTS, SHARE and
// CURRENCY_RATES are the inputs this module exists to apply, and nothing
// outside it read them. A second reader of a rate table is a second place the
// split can be computed, which is the shape `no_column_for_a_derivable_invariant`
// warns about — one writer cannot drift from itself. Ask this module for a
// take-home; do not do the arithmetic again elsewhere.
module.exports = {
  round2,
  tierAmount,
  toUSD,
  formatUSD,
  twitchSubTakeHome,
  twitchFlatTakeHome,
  twitchGiftbombTakeHome,
  twitchBitsTakeHome,
  youtubeSuperTakeHome,
  kofiTakeHome,
  patreonTakeHome,
  streamlabsTakeHome,
  stripeNet,
  takeHome,
  pricedFromTable,
  unpricedNative,
  youtubeMembershipUsd,
  resolveCountsAs,
  countsAsFromLegacyEnv,
  legacyCountsAsEnvWarning,
};
