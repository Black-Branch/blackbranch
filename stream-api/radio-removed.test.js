// The radio was an owner plugin's module; it is REMOVED, not switched off — and with it the `radio`
// module from the product's manifest (config/modules.mjs). An install that ran it still holds the
// row that switched it on (`modules.radio = true` in site.instance_config); nothing deletes it. That stored value must be IGNORED — one warning naming the key, never an error, never a
// refusal to load — at the first load, at every restart, and on a retry after a failed load.
// The boot-level execution of the same thing is modules-boot.db.test.js §(b).
// Run: node --test radio-removed.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createInstanceConfig } = require('./instance-config');
const { MODULES, instanceEntry } = require('./instanceSchema.generated.js');
const { loadOwnerPlugin } = require('./plugins');

/** A pool holding what such an install's site.instance_config holds for the radio, plus one live key. */
function poolWithRadioRow({ failFirst = false } = {}) {
  let calls = 0;
  return {
    query: async (sql) => {
      if (/FROM site\.instance_config/.test(sql)) {
        calls += 1;
        if (failFirst && calls === 1) throw new Error('connection reset');
        return { rows: [
          { key: 'modules.radio', value: true, updated_by: 'admin', updated_at: new Date(0) },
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

test('the product manifest has no radio module, and no radio key is in the schema', () => {
  assert.ok(MODULES.length >= 4, `vacuity: only ${MODULES.length} manifests read`);
  assert.equal(MODULES.find((m) => m.id === 'radio'), undefined);
  assert.equal(instanceEntry('modules.radio'), null, 'modules.radio is still a schema key');
  assert.ok(instanceEntry('modules.obs'), 'the check reads a real key');
});

test('the owner plugin starts no radio, and its files are gone', () => {
  const plugin = loadOwnerPlugin();
  if (!plugin) return; // the public cut: no owner folder, nothing to start
  const starters = plugin.moduleStarters({});
  assert.deepEqual(Object.keys(starters).sort(), []);
  for (const f of ['radio.js', 'radio-dj.js', 'radio-art.js', 'radio-zip.js']) {
    assert.equal(fs.existsSync(path.join(__dirname, 'owner', f)), false, `owner/${f} exists again`);
    assert.equal(fs.existsSync(path.join(__dirname, f)), false, `${f} exists in the product`);
  }
});

test('restart: the stored modules.radio row is ignored with one warning, at every load', async () => {
  for (const boot of [1, 2]) {
    const { lines, log } = recorder();
    const cfg = createInstanceConfig({ env: {}, log, exit: () => { throw new Error('exited'); } });
    await cfg.init({ pool: poolWithRadioRow(), sendInternal: () => 0 });
    const snap = cfg.snapshot();
    assert.equal(snap.state.loaded, true, `boot ${boot}: the layer did not load`);
    assert.equal('modules.radio' in snap.values, false, `boot ${boot}: the radio's row reached the values`);
    assert.equal(snap.values['modules.obs'], true, `boot ${boot}: a live row next to it was lost`);
    assert.deepEqual(lines.warn.filter((l) => /modules\.radio/.test(l)),
      ['[instance-config] ignoring stored key modules.radio (not an instance-tier key in this schema)']);
    assert.deepEqual(lines.error, [], `boot ${boot}: an error was logged`);
  }
});

test('retry: a first load that fails, then succeeds, ignores the radio row the same way', async () => {
  const { lines, log } = recorder();
  const cfg = createInstanceConfig({ env: {}, log, exit: () => { throw new Error('exited'); } });
  const pool = poolWithRadioRow({ failFirst: true });
  await cfg.init({ pool, sendInternal: () => 0 });
  assert.equal(cfg.snapshot().state.loaded, false, 'the first load was meant to fail');
  // What the retry timer runs (scheduleRetry → load).
  assert.equal(await cfg.load(), true, 'the retry did not load');
  assert.equal('modules.radio' in cfg.snapshot().values, false);
  assert.equal(cfg.snapshot().values['modules.obs'], true);
  assert.equal(lines.warn.filter((l) => /ignoring stored key modules\.radio/.test(l)).length, 1);
  // POST /config/reload refuses the removed key: it is not a known setting name.
  const routes = {};
  cfg.registerConfigRoutes({ get() {}, put() {}, delete() {}, post: (p, _mw, h) => { routes[p] = h; } }, { requireSecret: () => {}, wrap: (fn) => fn });
  const res = { code: 0, body: null, set() { return this; }, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  await routes['/config/reload']({ body: { keys: ['modules.radio'] } }, res);
  assert.equal(res.code, 400, JSON.stringify(res.body));
});

// vacuity anchor: the runner read this file to its end.
test('anchor: read to the end', () => {
  assert.ok(fs.readFileSync(__filename, 'utf8').trimEnd().endsWith('// end: radio removed (ADR 0146)'));
});
// end: radio removed (ADR 0146)
