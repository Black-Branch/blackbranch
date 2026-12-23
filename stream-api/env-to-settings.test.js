// Values that were environment names a fresh install could not set, read through the settings layer:
// unset = the old default, stored = read without a restart, the environment name wins over stored.
// Each is asserted by what its module does (the request sent, the scene toggled, the frame
// broadcast), with a fake pool standing in for site.instance_config behind the real singleton.
//
// Run: node --test env-to-settings.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ENV = ['ELEVENLABS_MODEL', 'ELEVENLABS_FALLBACK_MODEL', 'ELEVENLABS_BOT_MODEL', 'AUDIO_SATELLITE_URL', 'OBS_AUDIO_SCENE',
  'SUPPORT_REMINDER_MIN', 'OPS_NOTIFY_ENABLED', 'OBS_SOUND_SOURCE', 'OBS_WS_URL', 'NTFY_WAKE_URL', 'NTFY_QUIET_URL', 'INSTANCE_MASTER_KEY'];
for (const k of ENV) delete process.env[k];
process.env.ELEVENLABS_API_KEY = 'test-key';
process.env.ELEVENLABS_VOICE_CASUAL = 'voice-one-id';

// obs.js talks to a stand-in for the OBS library, which records what it is asked.
const obsCalls = [];
class FakeOBS {
  on() {} once() {} off() {} removeAllListeners() {}
  async connect() { return {}; }
  async disconnect() {}
  async call(name, args) {
    obsCalls.push({ name, args });
    if (name === 'GetSceneItemId') return { sceneItemId: 1 };
    if (name === 'GetCurrentProgramScene') return { currentProgramSceneName: 'Main' };
    return {};
  }
}
const libPath = require.resolve('obs-websocket-js');
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: { OBSWebSocket: FakeOBS } };

const { instanceConfig } = require('./instance-config');
const tts = require('./tts');
const satellite = require('./audio-satellite-client');
const notifier = require('./notify');
const { createLifecycle } = require('./lifecycle');

let rows = {};
const pool = {
  query: async (sql) => (/FROM site\.instance_config/.test(sql)
    ? { rows: Object.entries(rows).map(([key, value]) => ({ key, value, updated_by: 'test', updated_at: new Date() })) } : { rows: [] }),
};
/** What the Admin Panel holds from now on, re-read as a save makes the process re-read it. */
async function saved(next) { rows = next; await instanceConfig.load(); }

test.before(async () => {
  const warn = console.warn; console.warn = () => {};
  try { await instanceConfig.init({ pool }); } finally { console.warn = warn; }
});
test.afterEach(() => { for (const k of ENV) delete process.env[k]; });

/** Speak one turn through the real synthesis; `refuse(n)` = the nth request is refused. → the models asked. */
async function modelsAsked(turn, refuse = () => false, during = async () => {}) {
  const asked = [];
  const realFetch = globalThis.fetch; const warn = console.warn;
  console.warn = () => {};
  globalThis.fetch = async (_url, init) => {
    asked.push(JSON.parse(init.body).model_id);
    await during(asked.length);
    return refuse(asked.length) ? { ok: false, status: 400, text: async () => 'refused' } : { ok: true, arrayBuffer: async () => new ArrayBuffer(4) };
  };
  try {
    await tts.speakTurn(turn, { play: () => ({ done: Promise.resolve(), kill() {} }), obs: { setSpeaking() {} }, wait: async () => {} });
  } finally { globalThis.fetch = realFetch; console.warn = warn; }
  return asked;
}
const first = (n) => n === 1;

test('voice models: the old defaults unset, the saved ones without a restart, the environment over both', async () => {
  await saved({ 'tts.botModel': 'made_up_bot' });
  assert.deepEqual(await modelsAsked({ text: 'casey tipped' }), ['eleven_flash_v2_5']);
  assert.deepEqual(await modelsAsked({ text: 'fine', bot: true }, first), ['made_up_bot', 'eleven_flash_v2_5']);
  await saved({ 'tts.alertModel': 'made_up_alert', 'tts.fallbackModel': 'made_up_fallback' });
  assert.deepEqual(await modelsAsked({ text: 'casey tipped' }, first), ['made_up_alert', 'made_up_fallback']);
  process.env.ELEVENLABS_MODEL = 'env_alert';
  process.env.ELEVENLABS_FALLBACK_MODEL = 'env_fallback';
  assert.deepEqual(await modelsAsked({ text: 'casey tipped' }, first), ['env_alert', 'env_fallback']);
});

test('voice models: a save in the middle of a turn applies to the next one', async () => {
  await saved({ 'tts.alertModel': 'old_alert', 'tts.fallbackModel': 'old_fallback' });
  const asked = await modelsAsked({ text: 'casey tipped' }, first, async (n) => {
    if (n === 1) await saved({ 'tts.alertModel': 'new_alert', 'tts.fallbackModel': 'new_fallback' });
  });
  assert.deepEqual(asked, ['old_alert', 'old_fallback']);
  assert.deepEqual(await modelsAsked({ text: 'casey tipped' }), ['new_alert']);
});

test('the audio satellite: off unset; a new address is used by the next play, and a kill goes where its play went', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-setting-'));
  const clip = path.join(dir, 'clip.bin');
  fs.writeFileSync(clip, 'made-up bytes');
  const servers = [];
  /** A satellite that holds each play open until it is killed (or answers at once). */
  async function box(hold) {
    const got = [];
    let release = () => {};
    const server = http.createServer((req, res) => {
      got.push(`${req.method} ${req.url}`);
      req.resume();
      if (req.method === 'DELETE') { release(); res.end(); return; }
      res.writeHead(200, { 'x-play-id': 'p1' });
      res.flushHeaders();
      if (hold) release = () => res.end(); else res.end();
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return { got, url: `http://127.0.0.1:${server.address().port}` };
  }
  t.after(() => {
    for (const s of servers) { s.closeAllConnections(); s.close(); }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const one = await box(true); const two = await box(false); const three = await box(false);

  await saved({});
  assert.equal(satellite.enabled(), false);
  await saved({ 'audio.satelliteUrl': `${one.url}/` });
  assert.equal(satellite.enabled(), true);
  const playing = satellite.play(clip);
  while (!one.got.length) await new Promise((r) => setTimeout(r, 5));

  await saved({ 'audio.satelliteUrl': two.url });
  await satellite.play(clip).done;
  assert.deepEqual(two.got, ['POST /play']);
  playing.kill();
  await playing.done;
  assert.deepEqual(one.got, ['POST /play', 'DELETE /play/p1'], 'the slash is trimmed; the kill went to the address the clip was sent to');
  assert.deepEqual(two.got, ['POST /play']);

  process.env.AUDIO_SATELLITE_URL = three.url;
  await satellite.play(clip).done;
  assert.deepEqual(three.got, ['POST /play'], 'the environment wins over the saved address');
});

test('the alert sound scene: Audio unset, the saved one at the next alert, the environment over it', async () => {
  process.env.OBS_WS_URL = 'ws://127.0.0.1:9';
  const obs = require('./obs');
  obs.start();
  await new Promise((r) => setImmediate(r));
  const sceneOf = async () => {
    obsCalls.length = 0;
    assert.equal(await obs.playSound(), true);
    return [...new Set(obsCalls.filter((c) => c.name === 'SetSceneItemEnabled').map((c) => c.args.sceneName))];
  };
  await saved({ 'obs.soundSource': ['Chime'] });
  assert.deepEqual(await sceneOf(), ['Audio']);
  await saved({ 'obs.soundSource': ['Chime'], 'obs.audioScene': 'Sounds' });
  assert.deepEqual(await sceneOf(), ['Sounds']);
  process.env.OBS_AUDIO_SCENE = 'FromEnv';
  assert.deepEqual(await sceneOf(), ['FromEnv']);
});

test('alerts to the phone: on unset, off when saved off, on again without a restart; the environment wins, and one it cannot read stays on', async () => {
  const sent = [];
  const realFetch = globalThis.fetch; const warn = console.warn;
  console.warn = () => {};
  globalThis.fetch = async (url) => { sent.push(String(url)); return { ok: true, status: 200 }; };
  let n = 0;
  const push = async () => { process.env.NTFY_WAKE_URL = 'https://ntfy.example/made-up'; const was = sent.length; await notifier.notify(`k${n++}`, 't', 'm'); return sent.length > was; };
  try {
    await saved({});
    assert.equal(await push(), true);
    await saved({ 'ops.notifyEnabled': false });
    assert.equal(await push(), false);
    process.env.OPS_NOTIFY_ENABLED = '1';
    assert.equal(await push(), true, 'the environment wins over the saved off');
    delete process.env.OPS_NOTIFY_ENABLED;
    await saved({ 'ops.notifyEnabled': true });
    assert.equal(await push(), true);
    process.env.OPS_NOTIFY_ENABLED = 'maybe';
    assert.equal(await push(), true, 'a value that cannot be read must not silence alerts');
  } finally { globalThis.fetch = realFetch; console.warn = warn; }
});

test('the support reminder: every 25 minutes unset; a saved interval applies while running; the environment wins', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  await saved({});
  let shown = 0;
  const live = { query: async (sql) => (/stream\.sessions/.test(sql) ? { rows: [{ stream_id: 's1', started_at: new Date() }] } : { rows: [{ fresh: true }] }) };
  createLifecycle({ pool: live, broadcast: (f) => { if (f.type === 'showSupportBubble') shown += 1; } });
  /** Minutes pass, one at a time, each tick's liveness read settled. → reminders shown meanwhile. */
  const minutes = async (m) => {
    const was = shown;
    for (let i = 0; i < m; i++) { t.mock.timers.tick(60_000); await new Promise((r) => setImmediate(r)); }
    return shown - was;
  };
  assert.equal(await minutes(24), 0);
  assert.equal(await minutes(1), 1, 'at 25 minutes');
  assert.equal(await minutes(10), 0);
  await saved({ 'support.reminderMinutes': 12 });
  assert.equal(await minutes(1), 0, '11 minutes since the last');
  assert.equal(await minutes(1), 1, '12 minutes since the last');
  assert.equal(await minutes(24), 2);
  process.env.SUPPORT_REMINDER_MIN = '5';
  assert.equal(await minutes(10), 2, 'the environment wins over the saved 12');
});
