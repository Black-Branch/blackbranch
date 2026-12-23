// Speech is a SETTING, not an env-only switch: an env-only gate and voices read from env at require
// time are in neither the schema nor the bundle's compose, so paid read-aloud, /speak and alert
// narration would be dead on every install. So:
//   • tts.enabled (env ALERT_TTS_ENABLED only through the schema's env fallback) is read through
//     the settings layer, restart-applied: what the FIRST successful load resolved, never later;
//   • tts.voiceCasual (the one voice) and tts.botModel are read per turn;
//   • GET /tts/status answers { enabled, keySet, voiceSet, sink, output } and never a value.
//
// This file drives the real process singleton (each test FILE is its own process under node --test),
// with a fake pool standing in for site.instance_config.
//
// Run: node --test tts-settings.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

for (const k of ['ALERT_TTS_ENABLED', 'ELEVENLABS_VOICE_CASUAL', 'ELEVENLABS_BOT_MODEL', 'ELEVENLABS_API_KEY', 'TTS_SINK', 'INSTANCE_MASTER_KEY', 'AUDIO_SATELLITE_URL']) delete process.env[k];

const { instanceConfig } = require('./instance-config');
// rig-sink.js looks for pw-play on PATH once, as tts.js loads it: none here, so no output (`null`).
const realPath = process.env.PATH;
process.env.PATH = '';
const tts = require('./tts');
process.env.PATH = realPath;
const { createMoney } = require('./money');

// The one settings pool this process's layer is started with (the second test), re-read later.
let pool = null;

/** site.instance_config as a fake pool: `rows` is what the next load reads. */
function settingsPool(rows) {
  const state = { rows };
  return {
    state,
    query: async (sql) => {
      if (/FROM site\.instance_config/.test(sql)) return { rows: state.rows.map(([key, value]) => ({ key, value, updated_by: 'test', updated_at: new Date() })) };
      return { rows: [] };
    },
  };
}

function statusRoute() {
  const routes = {};
  createMoney({ tts, ttsEnabled: tts.enabled }).registerMoneyRoutes(
    { get: (p, ...h) => { routes[p] = h.at(-1); }, post: () => {} },
    { requireInternal: (q, s, n) => n(), wrap: (fn) => fn },
  );
  return () => {
    let body = null;
    routes['/tts/status']({}, { json(b) { body = b; } });
    return body;
  };
}


test('a fresh install speaks nothing: tts.enabled is off before and after the settings load', async () => {
  assert.equal(tts.enabled(), false, 'speech is on with nothing set');
  const status = statusRoute();
  assert.deepEqual(status(), { enabled: false, keySet: false, voiceSet: false, sink: null, output: null });
});

test('tts.enabled saved in the Admin Panel turns speech on at the first load, and a later save waits for the restart', async () => {
  pool = settingsPool([['tts.enabled', true], ['tts.voiceCasual', 'voice-casual-id']]);
  const origWarn = console.warn; console.warn = () => {};
  try {
    instanceConfig.init({ pool, notify: () => {} });
    await instanceConfig.loaded;
  } finally { console.warn = origWarn; }
  assert.equal(tts.enabled(), true, 'the stored tts.enabled did not switch speech on at the first load');

  // A second save (the switch turned off) is restart-applied: this process keeps speaking until it
  // restarts, which is what the Admin Panel's "pending restart" says.
  pool.state.rows = [['tts.enabled', false], ['tts.voiceCasual', 'voice-casual-id']];
  await instanceConfig.load();
  assert.equal(instanceConfig.get('tts.enabled'), false, 'premise: the layer re-read the switch');
  assert.equal(tts.enabled(), true, 'a saved change applied without a restart — the panel would say "pending" while it ran');
});

test('an install still holding the retired loud-voice rows loads, and the one voice and the bot model are read per turn', async () => {
  // Production stored tts.dualVoice=true and a tts.voiceLoud before the loud voice left.
  pool.state.rows = [['tts.enabled', true], ['tts.voiceCasual', 'voice-casual-id'],
    ['tts.dualVoice', true], ['tts.voiceLoud', 'voice-loud-id'], ['tts.botModel', 'eleven_v3']];
  const warned = [];
  const origWarn = console.warn; console.warn = (...a) => warned.push(a.join(' '));
  try {
    assert.equal(await instanceConfig.load(), true, 'the layer did not load');
  } finally { console.warn = origWarn; }
  assert.equal(tts.config.voice, 'voice-casual-id');
  assert.equal(tts.config.botModel, 'eleven_v3', 'the stored bot model was not read');
  assert.ok(warned.some((l) => l.includes('ignoring stored key tts.dualVoice')), 'premise: the retired row was there and skipped');
  // The voice is read at call time: a saved change applies to the next turn.
  pool.state.rows = [['tts.enabled', true], ['tts.voiceCasual', 'voice-two-id']];
  await instanceConfig.load();
  assert.equal(tts.config.voice, 'voice-two-id');
  assert.equal(tts.config.botModel, 'eleven_v4_turbo', 'unset = the default bot model');
  pool.state.rows = [['tts.enabled', true], ['tts.voiceCasual', 'voice-casual-id']];
  await instanceConfig.load();
});

test('GET /tts/status: enabled, keySet, voiceSet, sink — and never the key or a voice id', async () => {
  process.env.ELEVENLABS_API_KEY = 'sk_live_tts_status_never_shown_1234';
  process.env.TTS_SINK = 'speech_sink';
  try {
    const body = statusRoute()();
    assert.deepEqual(body, { enabled: true, keySet: true, voiceSet: true, sink: 'speech_sink', output: null });
    const wire = JSON.stringify(body);
    assert.ok(!wire.includes('sk_live') && !wire.includes('voice-casual-id'), `a value reached the status: ${wire}`);
  } finally { delete process.env.ELEVENLABS_API_KEY; delete process.env.TTS_SINK; }
  const off = statusRoute()();
  assert.equal(off.keySet, false, 'keySet with no key');
  assert.equal(off.sink, null);
});

test('money.js speaks a paid read-aloud only through ttsEnabled, and /speak answers "skipped" while it is off', async () => {
  const spoken = [];
  let on = false;
  const routes = {};
  const money = createMoney({
    tts: { speak: (t) => { spoken.push(t); return Promise.resolve(true); }, stopping: () => false }, ttsEnabled: () => on,
    cleanForTTS: (t) => t,
  });
  money.registerMoneyRoutes(
    { get: () => {}, post: (p, ...h) => { routes[p] = h.at(-1); } },
    { requireInternal: (q, s, n) => n(), requireSecret: (q, s, n) => n(), wrap: (fn) => fn },
  );
  const post = async (body) => { let out = null; await routes['/speak']({ body }, { json(b) { out = b; return this; }, status() { return this; } }); return out; };
  assert.deepEqual(await post({ text: 'hello' }), { ok: true, skipped: 'tts disabled' });
  assert.equal(spoken.length, 0);
  on = true;
  assert.deepEqual(await post({ text: 'hello' }), { ok: true });
  assert.equal(spoken.length, 1, 'switched on, /speak did not speak');
});
