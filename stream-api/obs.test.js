// Tests for obs.js — the alert sound rotation, and the program picture (last two tests).
//
// An install may name several alert sounds (instance key obs.soundSource, a list). Each alert plays
// one, picked at random and never the one that played last. The pick is tested as the real
// function; playSound() is tested against the real module with a stand-in for the OBS WebSocket
// library, asserting that the hide and the show both name the picked source.
//
// Run: node --test obs.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// A stand-in for obs-websocket-js: connect() succeeds, every call is recorded.
const calls = [];
let shotDelayMs = 0; // how long the stand-in OBS takes to render a screenshot
class FakeOBS {
  on() {}
  async connect() {}
  async call(name, args) {
    calls.push({ name, args });
    if (name === 'GetSceneItemId') return { sceneItemId: `id:${args.sourceName}` };
    if (name === 'GetCurrentProgramScene') return { currentProgramSceneName: 'Main' };
    if (name === 'GetSourceScreenshot') {
      await new Promise((r) => setTimeout(r, shotDelayMs));
      return { imageData: `data:image/jpg;base64,${Buffer.from('made-up jpeg bytes').toString('base64')}` };
    }
    return {};
  }
}

const KEYS = ['OBS_SOUND_SOURCE', 'OBS_WS_URL', 'OBS_WS_PASSWORD', 'OBS_BOT_SCENE', 'OBS_BOT_SOURCE', 'OBS_BOT_SHOW_SCENE', 'OBS_AUDIO_SCENE'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
for (const k of KEYS) delete process.env[k];
process.env.OBS_WS_URL = 'ws://obs.test:4455';

const libPath = require.resolve('obs-websocket-js');
const realLib = require.cache[libPath];
require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: { OBSWebSocket: FakeOBS } };
const obs = require('./obs.js');

test.after(() => {
  if (realLib) require.cache[libPath] = realLib; else delete require.cache[libPath];
  delete require.cache[require.resolve('./obs.js')];
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const FOUR = ['Chime1', 'Chime2', 'Chime3', 'Chime4'];

test('the pick uses every name and never repeats the last one', () => {
  const seen = new Set();
  let last = null;
  for (let i = 0; i < 400; i++) {
    const p = obs.pickSound(FOUR, last);
    assert.ok(FOUR.includes(p));
    assert.notEqual(p, last);
    seen.add(p);
    last = p;
  }
  assert.equal(seen.size, 4);
});

test('the pick with one name returns it every time, and an empty list returns null', () => {
  assert.equal(obs.pickSound(['Chime1'], null), 'Chime1');
  assert.equal(obs.pickSound(['Chime1'], 'Chime1'), 'Chime1');
  assert.equal(obs.pickSound([], null), null);
  assert.equal(obs.pickSound([], 'Chime1'), null);
});

test('the pick follows the random function among the names that are not the last', () => {
  assert.equal(obs.pickSound(FOUR, 'Chime1', () => 0), 'Chime2');
  assert.equal(obs.pickSound(FOUR, 'Chime4', () => 0.999), 'Chime3');
});

const toggles = () => calls.filter((c) => c.name === 'SetSceneItemEnabled')
  .map((c) => [c.args.sceneName, c.args.sceneItemId, c.args.sceneItemEnabled]);

test('playSound plays nothing when no source is named', async () => {
  obs.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(obs.isConnected(), true);
  calls.length = 0;
  assert.equal(await obs.playSound(), false);
  assert.deepEqual(toggles(), []);
});

test('playSound hides then shows the picked source, a different one each alert', async () => {
  process.env.OBS_SOUND_SOURCE = FOUR.join(',');
  let last = null;
  for (let i = 0; i < 6; i++) {
    calls.length = 0;
    assert.equal(await obs.playSound(), true);
    const t = toggles();
    assert.equal(t.length, 2);
    const [hide, show] = t;
    assert.equal(hide[0], 'Audio');
    assert.equal(hide[2], false);
    assert.deepEqual(show, [hide[0], hide[1], true]);
    const source = hide[1].slice('id:'.length);
    assert.ok(FOUR.includes(source));
    assert.notEqual(source, last);
    last = source;
  }
});

test('playSound with a single stored name (the value stored before lists) plays it', async () => {
  process.env.OBS_SOUND_SOURCE = 'Chime1';
  calls.length = 0;
  assert.equal(await obs.playSound(), true);
  assert.deepEqual(toggles(), [['Audio', 'id:Chime1', false], ['Audio', 'id:Chime1', true]]);
  assert.deepEqual(obs.config.soundSource, ['Chime1']);
});

// The program picture: one small JPEG of the scene OBS says is on program, never a source by name.
test('the program picture: the program scene at 640 px as JPEG; late is null within the budget; then held 10 s', async () => {
  assert.equal(obs.isConnected(), true, 'premise: connected by the tests above');
  calls.length = 0;
  shotDelayMs = 200;
  const t0 = Date.now();
  assert.equal(await obs.programPicture({ budgetMs: 50 }), null, 'OBS answers after the budget: no picture this time');
  assert.ok(Date.now() - t0 < 150, 'the caller waited the budget, not OBS');
  const shots = calls.filter((c) => c.name === 'GetSourceScreenshot');
  assert.equal(shots.length, 1);
  assert.deepEqual(shots[0].args, { sourceName: 'Main', imageFormat: 'jpg', imageWidth: 640, imageCompressionQuality: 70 },
    'the program scene by the name OBS reported, jpg, 640 wide');
  await new Promise((r) => setTimeout(r, 250));
  shotDelayMs = 0;
  const p = await obs.programPicture({ budgetMs: 50 });
  assert.equal(p.mediaType, 'image/jpeg');
  assert.equal(Buffer.from(p.data, 'base64').toString(), 'made-up jpeg bytes');
  assert.equal(calls.filter((c) => c.name === 'GetSourceScreenshot').length, 1, 'the late picture is the one held: OBS is not asked again');
  assert.equal(await obs.programPicture(), p, 'within 10 s the same picture');
});

test('GET /obs/program-picture answers the install\'s own processes only, with the picture', async (t) => {
  const express = require('express');
  const http = require('node:http');
  const app = express();
  const requireInternal = (req, res, next) => (req.headers['x-internal'] === 'yes' ? next() : res.status(401).json({ error: 'unauthorized' }));
  obs.registerPictureRoutes(app, { requireInternal, wrap: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/obs/program-picture`;
  assert.equal((await fetch(url)).status, 401);
  const body = await (await fetch(url, { headers: { 'x-internal': 'yes' } })).json();
  assert.equal(Buffer.from(body.picture.data, 'base64').toString(), 'made-up jpeg bytes');
});
