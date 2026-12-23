// A sub or membership that arrives before stream-api's first read of its settings is priced from
// this install's "Counts as" table (money.countsAs), never at the built-in defaults: the event waits
// for the read, and past the wait's bound it fails like a ledger write nobody could record.
// The real settings layer (instance-config.js) over a pool whose first read is held open.
// Run: node --test alert-startup-price.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAlert, LedgerWriteError } = require('./alert');
const { createReplayGuard } = require('./webhooks.js');
const { instanceConfig } = require('./instance-config');
const economics = require('./economics');

const TABLE = { youtube: { share: 0.7, levels: { Gadget: { usd: 20, tier: null } } }, kick: { share: 0.95, levels: { sub: { usd: 8, tier: null } } } };
const MEMBER = { platform: 'youtube', eventType: 'membership-new', username: 'casey', level: 'Gadget', eventId: 'yt-1' };

let answer; // lets the settings' first read land
const gate = new Promise((r) => { answer = r; });
const pool = { query: async (sql) => {
  await gate;
  return { rows: /site\.instance_config/.test(sql) ? [{ key: 'money.countsAs', value: JSON.stringify(TABLE), updated_by: 'x', updated_at: new Date() }] : [] };
} };

function rig(extra = {}) {
  const rows = [];
  const fired = [];
  const seen = new Set();
  const alert = createAlert({
    settingsLoaded: instanceConfig.loaded,
    broadcast: (m) => fired.push(m.type), bufferPush: () => {}, obs: null, tts: null,
    supportBar: { add: () => ({ deltaSeconds: 1 }) }, persistCard: async () => null,
    logSupport: async (row) => {
      if (seen.has(row.eventId)) return { duplicate: true };
      seen.add(row.eventId); rows.push(row);
      return { duplicate: false, canonicalId: 'c1' };
    },
    ...extra,
  });
  return { alert, rows, fired };
}
const tick = () => new Promise((r) => setTimeout(r, 30));
async function errorsOf(fn) {
  const said = [];
  const saved = { error: console.error, warn: console.warn, log: console.log };
  console.error = (...a) => said.push(require('node:util').format(...a)); console.warn = () => {}; console.log = () => {};
  try { return { said, out: await fn() }; } finally { Object.assign(console, saved); }
}

test('before the settings are read', async (t) => {
  const env = process.env.INSTANCE_MASTER_KEY;
  t.after(() => { if (env === undefined) delete process.env.INSTANCE_MASTER_KEY; else process.env.INSTANCE_MASTER_KEY = env; });
  process.env.INSTANCE_MASTER_KEY = 'a'.repeat(64);
  await errorsOf(async () => { instanceConfig.init({ pool }); });

  await t.test('a wait past its bound fires nothing, writes nothing, and is said with the event id', async () => {
    const { alert, rows, fired } = rig({ ledgerRetryMs: [5], ledgerMaxAttempts: 3 });
    const { said, out } = await errorsOf(() => alert.dispatch({ ...MEMBER, eventId: 'yt-late' }).catch((e) => e));
    assert.ok(out instanceof LedgerWriteError, 'the caller must be answered with the ledger error');
    assert.equal(out.recorded, false);
    assert.deepEqual([rows, fired], [[], []]);
    assert.ok(said.some((l) => /UNRECORDED payment/.test(l) && l.includes('yt-late')), said.join('\n'));
  });

  await t.test('what the table does not price is not held up', async () => {
    const { alert, rows } = rig();
    await alert.dispatch({ platform: 'kofi', eventType: 'donation', username: 'casey', amount: 10, currency: 'USD', eventId: 'k-1' });
    await alert.fireStreamEffects({ platform: 'native', eventType: 'sub', username: 'casey', takeHomeUSD: 5, eventId: 'n-1' });
    assert.deepEqual(rows.map((r) => r.amountUsd), [9.5, 5]);
  });

  await t.test('a restart and redeliveries: held, then one row at the table\'s price; a front door closed meanwhile refuses it', async () => {
    let closed = false;
    const held = rig({ holding: () => closed });
    const p = held.alert.dispatch({ ...MEMBER, eventId: 'yt-door' }).catch((e) => e);
    // Two deliveries of one event during the wait (the sender's 8 s deadline passed): one joins the other.
    const { alert, rows, fired } = rig();
    const guard = createReplayGuard();
    const first = guard.run('youtube:yt-1', () => alert.dispatch(MEMBER));
    const second = guard.run('youtube:yt-1', () => alert.dispatch(MEMBER));
    // ...and one that came by another way meets the ledger's own dedup.
    const third = alert.dispatch(MEMBER);
    await tick();
    assert.deepEqual([rows, fired], [[], []], 'priced or celebrated before the settings were read');
    closed = true;
    await errorsOf(async () => { answer(); await Promise.all([first, second, third, p]); });
    assert.deepEqual(rows.map((r) => r.amountUsd), [14], 'one row, at the table\'s price (20 x 70%)');
    assert.equal(fired.filter((x) => x === 'showAlert').length, 1);
    assert.ok((await p) instanceof LedgerWriteError);
    assert.deepEqual([held.rows, held.fired], [[], []]);
  });

  await t.test('once read, an event is priced at once', async () => {
    const { alert, rows } = rig({ ledgerRetryMs: [0], ledgerMaxAttempts: 1 });
    await alert.dispatch({ platform: 'kick', eventType: 'sub', username: 'casey', eventId: 'kick-1' });
    assert.deepEqual(rows.map((r) => r.amountUsd), [7.6]);
  });
});

test('pricedFromTable names exactly the events whose take-home moves with the table', () => {
  const dear = economics.resolveCountsAs({ twitch: { share: 1 }, kick: { share: 1 }, youtube: { share: 1 }, patreon: { share: 1 } });
  const cheap = economics.resolveCountsAs({ twitch: { share: 0.1 }, kick: { share: 0.1 }, youtube: { share: 0.1 }, patreon: { share: 0.1 } });
  const params = { tier: 'tier 1', months: 1, count: 1, bits: 100, kicks: 100, amount: 10, cents: 1000, currency: 'USD' };
  const types = ['sub', 'giftsub', 'giftbomb', 'bits', 'resub', 'gift-paid-upgrade', 'pay-it-forward', 'prime-upgrade', 'raid',
    'superchat', 'supersticker', 'membership-new', 'membership-gift', 'membership-milestone', 'membership-upgrade', 'kicks',
    'donation', 'membership', 'shop-order', 'commission', 'pledge-create'];
  for (const p of ['twitch', 'youtube', 'kick', 'kofi', 'patreon', 'streamlabs', 'other']) {
    for (const e of types) {
      const moves = economics.takeHome(p, e, params, dear) !== economics.takeHome(p, e, params, cheap);
      assert.equal(economics.pricedFromTable(p, e), moves, `${p}/${e}`);
    }
  }
});
