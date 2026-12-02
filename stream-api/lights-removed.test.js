// The room lights were an owner plugin's module; they are REMOVED (ADR 0146 item 21, ADR 0147): the
// product's webhook output replaces them, and the owner's Home Assistant listens to it. Gone with
// them: the `lights` manifest, the homeassistant.url / homeassistant.token keys and the Home
// Assistant Test button. An install that ran them still holds `modules.lights = true` in
// site.instance_config and the token in site.instance_secrets; nothing deletes either. Both must be
// IGNORED — one warning each, never an error — at every load (restart) and after a failed one (retry).
// Run: node --test lights-removed.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createInstanceConfig } = require('./instance-config');
const { MODULES, INSTANCE_KEYS, instanceEntry } = require('./instanceSchema.generated.js');
const { loadOwnerPlugin } = require('./plugins');

function poolWithLightsRows({ failFirst = false } = {}) {
  let calls = 0;
  return {
    query: async (sql) => {
      if (/FROM site\.instance_config/.test(sql)) {
        calls += 1;
        if (failFirst && calls === 1) throw new Error('connection reset');
        return { rows: [
          { key: 'modules.lights', value: true, updated_by: 'admin', updated_at: new Date(0) },
          { key: 'modules.obs', value: true, updated_by: 'admin', updated_at: new Date(0) },
        ] };
      }
      if (/FROM site\.instance_secrets/.test(sql)) {
        return { rows: [{ key: 'homeassistant.token', ciphertext: 'not-read', last4: 'abcd', updated_by: 'admin', updated_at: new Date(0) }] };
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
const IGNORED = [
  '[instance-config] ignoring stored key modules.lights (not an instance-tier key in this schema)',
  '[instance-config] ignoring stored secret homeassistant.token (not a secret key in this schema)',
];
const ours = (l) => /modules\.lights|homeassistant/.test(l);

test('the manifest has no lights module and the schema no Home Assistant key; the webhook module is there, off by default', () => {
  assert.ok(MODULES.length >= 4, `vacuity: only ${MODULES.length} manifests read`);
  assert.equal(MODULES.find((m) => m.id === 'lights'), undefined);
  for (const k of ['modules.lights', 'homeassistant.url', 'homeassistant.token']) assert.equal(instanceEntry(k), null, `${k} is still a schema key`);
  assert.equal(INSTANCE_KEYS.filter((e) => /homeassistant|^HA_/.test(`${e.key} ${e.env.join(' ')}`)).length, 0);
  const w = MODULES.find((m) => m.id === 'webhooks');
  assert.deepEqual([w.kind, w.defaultOn, w.packages], ['module', false, ['stream-api']]);
  assert.ok(instanceEntry('modules.webhooks'), 'the check reads a real key');
});

test('the owner plugin starts no lights and answers no Home Assistant test; the files are gone', () => {
  for (const f of ['lights.js', 'owner/lights.js', 'owner/lights.test.js', 'owner/timer-lights.test.js', 'timerLights.test.js']) {
    assert.equal(fs.existsSync(path.join(__dirname, f)), false, `${f} exists again`);
  }
  const src = ['index.js', 'alert.js', 'timer.js'].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
  assert.doesNotMatch(src, /\blights\.(flash|off|enabled)\(|owner\?\.lights/, 'a product file still drives the lights');
  assert.match(src, /module\.exports = \{ createTimer/, 'vacuity: timer.js read to its exports');
  const plugin = loadOwnerPlugin();
  if (!plugin) return; // the public cut: no owner folder
  assert.deepEqual(Object.keys(plugin.moduleStarters({})), []);
  assert.equal('lights' in plugin, false);
  assert.equal(plugin.localChecks, undefined);
});

test('restart: the stored lights rows are ignored with one warning each, at every load', async () => {
  for (const boot of [1, 2]) {
    const { lines, log } = recorder();
    const cfg = createInstanceConfig({ env: {}, log, exit: () => { throw new Error('exited'); } });
    await cfg.init({ pool: poolWithLightsRows(), sendInternal: () => 0 });
    const snap = cfg.snapshot();
    assert.equal(snap.state.loaded, true, `boot ${boot}: the layer did not load`);
    assert.equal('modules.lights' in snap.values, false);
    assert.equal(snap.values['modules.obs'], true, `boot ${boot}: a live row next to it was lost`);
    assert.deepEqual(lines.warn.filter(ours), IGNORED);
    assert.deepEqual(lines.error, [], `boot ${boot}: an error was logged`);
  }
});

test('retry: a first load that fails, then succeeds, ignores them the same way', async () => {
  const { lines, log } = recorder();
  const cfg = createInstanceConfig({ env: {}, log, exit: () => { throw new Error('exited'); } });
  await cfg.init({ pool: poolWithLightsRows({ failFirst: true }), sendInternal: () => 0 });
  assert.equal(cfg.snapshot().state.loaded, false, 'the first load was meant to fail');
  assert.equal(await cfg.load(), true, 'the retry did not load');
  assert.equal(cfg.snapshot().values['modules.obs'], true);
  assert.deepEqual(lines.warn.filter(ours), IGNORED);
});

// vacuity anchor: the runner read this file to its end.
test('anchor: read to the end', () => {
  assert.ok(fs.readFileSync(__filename, 'utf8').trimEnd().endsWith('// end: lights removed (ADR 0147)'));
});
// end: lights removed (ADR 0147)
