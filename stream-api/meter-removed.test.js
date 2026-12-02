// The support meter was an owner plugin's module; it is REMOVED, not switched off (ADR 0152) — and
// with it the `meter` module from the product's manifest (config/modules.mjs), its OBS page
// (/overlay/meter) and its price floor under Fund the Night. An install that ran it still holds the
// row that switched it on (`modules.meter = true` in site.instance_config); nothing deletes it. That
// stored value must be IGNORED — one warning naming the key, never an error, never a refusal to
// load — at the first load, at every restart, and on a retry after a failed load.
// The whole-process execution (every paid kind before and after) is money-replay.db.test.js.
// Run: node --test meter-removed.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createInstanceConfig } = require('./instance-config');
const { MODULES, instanceEntry } = require('./instanceSchema.generated.js');
const { loadOwnerPlugin } = require('./plugins');
const { createMoney } = require('./money');

/** A pool holding what an install that ran the meter holds in site.instance_config for the meter, plus one live key. */
function poolWithMeterRow({ failFirst = false } = {}) {
  let calls = 0;
  return {
    query: async (sql) => {
      if (/FROM site\.instance_config/.test(sql)) {
        calls += 1;
        if (failFirst && calls === 1) throw new Error('connection reset');
        return { rows: [
          { key: 'modules.meter', value: true, updated_by: 'admin', updated_at: new Date(0) },
          { key: 'modules.obs', value: true, updated_by: 'admin', updated_at: new Date(0) },
        ] };
      }
      return { rows: [] };
    },
    connect: async () => { throw new Error('no writes in this test'); },
  };
}

function recorder() {
  const lines = { warn: [], error: [], log: [] };
  return { lines, log: { log: (m) => lines.log.push(m), warn: (m) => lines.warn.push(m), error: (m) => lines.error.push(m) } };
}

const IGNORED = '[instance-config] ignoring stored key modules.meter (not an instance-tier key in this schema)';

test('the product manifest has no meter module, and no meter key is in the schema', () => {
  assert.ok(MODULES.length >= 4, `vacuity: only ${MODULES.length} manifests read`);
  assert.equal(MODULES.find((m) => m.id === 'meter'), undefined);
  assert.equal(instanceEntry('modules.meter'), null, 'modules.meter is still a schema key');
  assert.ok(instanceEntry('modules.obs'), 'the check reads a real key');
});

test('the owner plugin starts no meter, sets no night price, and the meter files are gone', () => {
  for (const f of ['overlay-meter.html', 'meter.js']) {
    assert.equal(fs.existsSync(path.join(__dirname, f)), false, `${f} exists in the product`);
  }
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'migrations', 'external')), false, 'the finance-table stub came back');
  const plugin = loadOwnerPlugin();
  if (!plugin) return; // the public cut: no owner folder, nothing to start
  assert.deepEqual(Object.keys(plugin.moduleStarters({})).sort(), []);
  assert.equal('requiredCentsPerDay' in plugin, false, 'the owner plugin prices the night again');
  for (const f of ['meter.js', 'meter.test.js', 'money-bus-meter.test.js']) {
    assert.equal(fs.existsSync(path.join(__dirname, 'owner', f)), false, `owner/${f} exists again`);
  }
});

test('/overlay/meter is not served', () => {
  const routes = [];
  require('./overlays').registerOverlayRoutes({ get: (p) => routes.push(p) });
  assert.ok(routes.includes('/overlay/alert'), `vacuity: read ${routes.join(', ')}`);
  assert.equal(routes.includes('/overlay/meter'), false);
});

test('Fund the Night is priced with no daily-need floor: the product rule, or the typed target', async () => {
  const calls = [];
  const timer = {
    snapshot: () => ({ night: { active: false } }),
    startNight: (opts) => { calls.push(opts); return { type: 'timerState', night: { active: true } }; },
  };
  const money = createMoney({
    pool: { query: async () => ({ rows: [] }) }, economics: {}, alert: {}, supportBar: {}, timer,
    tts: {}, sounds: {}, cleanForTTS: (s) => s, persistEventCard: async () => {}, maskBlacklist: (s) => s,
    broadcast() {}, bufferPush() {}, bufferReplace() {}, ttsEnabled: () => false,
    sponsors: { reset: async () => {} }, recordSupport: async () => {}, getStreamId: async () => null,
  });
  const routes = {};
  money.registerMoneyRoutes({ get() {}, post: (p, _mw, h) => { routes[p] = h; } }, { requireInternal() {}, requireSecret() {}, wrap: (fn) => fn });
  for (const body of [{ action: 'start', end: '4am' }, { action: 'start', end: '4am', priceCents: 20000, force: true }]) {
    const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
    await routes['/timer/night']({ body }, res);
    assert.equal(res.code, 200, JSON.stringify(res.body));
  }
  assert.equal(calls.length, 2);
  // startNight's own default (0) is the floor's input; the typed price passes through untouched.
  assert.equal(calls[0].requiredCentsPerDay, undefined);
  assert.equal(calls[0].priceCents, undefined);
  assert.equal(calls[1].priceCents, 20000);
});

test('restart: the stored modules.meter row is ignored with one warning, at every load', async () => {
  for (const boot of [1, 2]) {
    const { lines, log } = recorder();
    const cfg = createInstanceConfig({ env: {}, log, exit: () => { throw new Error('exited'); } });
    await cfg.init({ pool: poolWithMeterRow(), sendInternal: () => 0 });
    const snap = cfg.snapshot();
    assert.equal(snap.state.loaded, true, `boot ${boot}: the layer did not load`);
    assert.equal('modules.meter' in snap.values, false, `boot ${boot}: the meter's row reached the values`);
    assert.equal(snap.values['modules.obs'], true, `boot ${boot}: a live row next to it was lost`);
    assert.deepEqual(lines.warn.filter((l) => /modules\.meter/.test(l)), [IGNORED]);
    assert.deepEqual(lines.error, [], `boot ${boot}: an error was logged`);
  }
});

test('retry: a first load that fails, then succeeds, ignores the meter row the same way', async () => {
  const { lines, log } = recorder();
  const cfg = createInstanceConfig({ env: {}, log, exit: () => { throw new Error('exited'); } });
  await cfg.init({ pool: poolWithMeterRow({ failFirst: true }), sendInternal: () => 0 });
  assert.equal(cfg.snapshot().state.loaded, false, 'the first load was meant to fail');
  // What the retry timer runs (scheduleRetry → load).
  assert.equal(await cfg.load(), true, 'the retry did not load');
  assert.equal('modules.meter' in cfg.snapshot().values, false);
  assert.equal(cfg.snapshot().values['modules.obs'], true);
  assert.deepEqual(lines.warn.filter((l) => /modules\.meter/.test(l)), [IGNORED]);
  // POST /config/reload refuses the removed key: it is not a known setting name.
  const routes = {};
  cfg.registerConfigRoutes({ get() {}, put() {}, delete() {}, post: (p, _mw, h) => { routes[p] = h; } }, { requireSecret: () => {}, wrap: (fn) => fn });
  const res = { code: 0, body: null, set() { return this; }, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  await routes['/config/reload']({ body: { keys: ['modules.meter'] } }, res);
  assert.equal(res.code, 400, JSON.stringify(res.body));
});

// vacuity anchor: the runner read this file to its end.
test('anchor: read to the end', () => {
  assert.ok(fs.readFileSync(__filename, 'utf8').trimEnd().endsWith('// end: meter removed (ADR 0152)'));
});
// end: meter removed (ADR 0152)
