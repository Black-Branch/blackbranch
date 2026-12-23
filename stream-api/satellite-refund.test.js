// A paid read-aloud and a paid sound clip sent to an audio satellite: refunded once by its spend when
// the satellite is not there, refuses, dies or never ends its answer; never when it played. The real
// POST /chat/event handler, the real tts.js queue, sounds.js, rig-sink.js, audio-satellite-client.js
// and refund-unplayed.js; the satellite is a stand-in server on loopback or the real
// audio-satellite.js with a stub player. The synthesizer and web's refund route are fakes.
// Run: node --test satellite-refund.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'satellite-refund-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
// Read once, at load: the voice queue's max-turn guard, and whether sounds are sold.
process.env.TTS_MAX_TURN_MS = '600';
process.env.SOUNDS_ENABLED = '1';
process.env.TTS_TMP_DIR = TMP;
process.env.ELEVENLABS_VOICE_CASUAL = 'voice-one-id';
for (const k of ['ELEVENLABS_API_KEY', 'TTS_SINK', 'AUDIO_SATELLITE_URL']) delete process.env[k];

const satellite = require('./audio-satellite-client');
const rigSink = require('./rig-sink');
const tts = require('./tts');
const { createSounds } = require('./sounds');
const { createMoney } = require('./money');
const { buildEventCard } = require('./alert');
const { createRefundUnplayed } = require('./refund-unplayed');

// The wait after a kill, short: everything else in the client is as it ships.
const GRACE_MS = 80;
const shippedPlay = satellite.play;
satellite.play = (file, o) => shippedPlay(file, { ...o, graceMs: GRACE_MS });

const CLIPS = path.join(TMP, 'clips');
fs.mkdirSync(CLIPS);
fs.writeFileSync(path.join(CLIPS, 'sounds.json'), JSON.stringify([{ id: 'horn', file: 'horn.mp3', price: 50 }]));
fs.writeFileSync(path.join(CLIPS, 'horn.mp3'), 'made-up audio');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) assert.fail(`never happened: ${what}`); await sleep(5); }
}

/** The shop: paid('tts_msg' | 'sound', spendId) through the real handler. `refunds`: every spend web
 *  was asked to give back. `lines`: the journal. */
function shop(t, { obs = { setSpeaking() {} } } = {}) {
  const refunds = [];
  const lines = [];
  const realWarn = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  t.after(() => { console.warn = realWarn; });
  const refund = createRefundUnplayed({ post: async (id) => { refunds.push(id); return true; } });
  tts.setRefundUnplayed(refund);
  const deps = { synth: async (text) => Buffer.from(text), obs };
  const money = createMoney({
    pool: { query: async () => ({ rows: [{}], rowCount: 1 }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
    economics: { stripeNet: (u) => u, formatUSD: (u) => `$${u}` },
    alert: { buildEventCard, fireStreamEffects: async () => ({}), dispatch: async () => {} },
    supportBar: { add: () => ({ deltaSeconds: 0 }), reset() {} },
    timer: { reset() {}, adjust() { return 0; } },
    tts: { speak: (turn) => tts.speak(turn, deps), speakPaid: (text, o) => tts.speakPaid(text, { ...o, deps }), stopping: tts.stopping },
    sounds: createSounds({ refund, dir: CLIPS, overrunMs: 0 }), // a clip may run 1 s in all
    cleanForTTS: tts.cleanForTTS,
    persistEventCard: async () => 900,
    maskBlacklist: (x) => x,
    broadcast() {}, bufferPush() {}, bufferReplace() {},
    ttsEnabled: () => true,
  });
  const routes = {};
  money.registerMoneyRoutes(
    { post: (p, ...h) => { routes[p] = h.at(-1); }, get() {} },
    { requireInternal: (q, s, n) => n(), requireSecret: (q, s, n) => n(), wrap: (fn) => fn },
  );
  const call = async (route, body) => {
    const res = { body: null, status() { return this; }, json(b) { this.body = b; return this; }, on() { return this; } };
    await routes[route]({ body }, res);
    return res.body;
  };
  const paid = async (kind, spendId) => {
    const answer = await call('/chat/event', { kind, username: 'Casey', senderMatrixId: '@casey:site.test', coins: 50, spendId,
      ...(kind === 'sound' ? { soundId: 'horn', label: 'Horn' } : { message: 'hello there' }) });
    assert.equal(kind === 'sound' ? answer.played : answer.spoken, true, 'premise: the buyer was told it was accepted');
  };
  return { paid, refunds, lines, speak: (body) => call('/speak', body) };
}

const DONE = JSON.stringify({ done: true, killed: false, ms: 5 }); // also what copies already installed answer

/** A stand-in satellite: the nth POST /play is answered by the nth handler, the last one repeating. */
async function standIn(t, ...handlers) {
  const got = [];
  let plays = 0;
  const server = http.createServer((req, res) => {
    got.push(`${req.method} ${req.url}`);
    req.resume();
    if (req.method === 'DELETE') { if (server.onKill) server.onKill(); res.end('{"killed":true}'); return; }
    const handler = handlers[Math.min(plays++, handlers.length - 1)];
    req.on('end', () => handler(res, server));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  process.env.AUDIO_SATELLITE_URL = `http://127.0.0.1:${server.address().port}`;
  return { got, plays: () => plays };
}
test.afterEach(() => { delete process.env.AUDIO_SATELLITE_URL; });

const head = (res) => { res.writeHead(200, { 'X-Play-Id': 'p1' }); res.flushHeaders(); };
const plays = (res) => { head(res); res.end(DONE); };

const NOT_PLAYED = {
  'accepts and never answers': { first: () => {}, line: /never ended its answer/ },
  'answers its headers and never ends': { first: head, line: /never ended its answer/, killed: true },
  'refuses with 403': { first: (res) => { res.writeHead(403); res.end('forbidden'); }, line: /HTTP 403/ },
  'refuses with 500': { first: (res) => { res.writeHead(500); res.end('no'); }, line: /HTTP 500/ },
  'is cut after its headers': { first: (res) => { head(res); res.write(' '); setTimeout(() => res.destroy(), 20); }, line: /UND_ERR_SOCKET|ECONNRESET/ },
  'ends an empty answer': { first: (res) => { head(res); res.end(); }, line: /did not confirm/ },
  'says the player failed': { first: (res) => { head(res); res.end('  {"done":false,"killed":false,"ms":3}'); }, line: /did not confirm/ },
  'says it was killed': { first: (res) => { head(res); res.end('{"done":true,"killed":true,"ms":3}'); }, line: /did not confirm/ },
};
for (const kind of ['tts_msg', 'sound']) {
  for (const [name, { first, line, killed }] of Object.entries(NOT_PLAYED)) {
    test(`${kind}: a satellite that ${name} → refunded once, and the next one plays`, async (t) => {
      const s = shop(t);
      const sat = await standIn(t, first, plays);
      const id = `${kind}-${name}`;
      await s.paid(kind, id);
      await s.paid(kind, `${id}-next`);
      await until(() => sat.plays() === 2, 'the queue went on to the next one');
      await sleep(GRACE_MS + 60);
      assert.deepEqual(s.refunds, [id]);
      const satLines = s.lines.filter((l) => l.startsWith('[satellite]'));
      assert.equal(satLines.length, 1, satLines.join('\n'));
      assert.match(satLines[0], line);
      assert.equal(s.lines.filter((l) => /^\[(tts|sounds)\] paid .* not played: /.test(l) && l.endsWith(`(spend ${id})`)).length, 1);
      assert.ok(!s.lines.some((l) => l.includes('127.0.0.1')), 'the address is never logged');
      if (killed) assert.ok(sat.got.includes('DELETE /play/p1'), 'the clip was told to stop');
    });
  }

  test(`${kind}: nothing listens → each refunded once`, async (t) => {
    const s = shop(t);
    const gone = http.createServer();
    await new Promise((r) => gone.listen(0, '127.0.0.1', r));
    const { port } = gone.address();
    await new Promise((r) => gone.close(r));
    process.env.AUDIO_SATELLITE_URL = `http://127.0.0.1:${port}`;
    await s.paid(kind, `${kind}-gone-1`);
    await s.paid(kind, `${kind}-gone-2`);
    await until(() => s.refunds.length === 2, 'both refunded');
    await sleep(40);
    assert.deepEqual(s.refunds, [`${kind}-gone-1`, `${kind}-gone-2`]);
    assert.deepEqual(s.lines.filter((l) => l.startsWith('[satellite]')),
      ['[satellite] not played to its end: ECONNREFUSED', '[satellite] not played to its end: ECONNREFUSED']);
  });

  test(`${kind}: played, at once or after a slow answer full of heartbeat spaces → never refunded`, async (t) => {
    const s = shop(t);
    let ended = 0;
    const slow = (res) => {
      setTimeout(() => {
        head(res);
        const beat = setInterval(() => res.write(' '), 10);
        setTimeout(() => { clearInterval(beat); ended++; res.end(DONE); }, 150);
      }, 60);
    };
    await standIn(t, plays, slow);
    await s.paid(kind, `${kind}-ok`);
    await s.paid(kind, `${kind}-slow`);
    await until(() => ended === 1, 'the slow one ended');
    await sleep(60);
    assert.deepEqual(s.refunds, []);
    assert.deepEqual(s.lines, []);
  });

  test(`${kind}: stopped for running too long, but the satellite confirms its end in the wait → not refunded`, async (t) => {
    const s = shop(t);
    let ended = false;
    const sat = await standIn(t, (res, server) => {
      head(res);
      server.onKill = () => setTimeout(() => { ended = true; res.end(DONE); }, 20);
    });
    await s.paid(kind, `${kind}-late-end`);
    await until(() => ended, 'killed, then ended');
    await sleep(GRACE_MS + 60);
    assert.ok(sat.got.includes('DELETE /play/p1'));
    assert.deepEqual(s.refunds, []);
  });

  // The new satellite answers done: false for a killed player, copies already installed done: true.
  for (const done of [false, true]) {
    test(`${kind}: heard until our limit cut it (done: ${done}, killed: true) → not refunded`, async (t) => {
      const s = shop(t);
      let ended = false;
      await standIn(t, (res, server) => {
        head(res);
        server.onKill = () => { ended = true; res.end(JSON.stringify({ done, killed: true, ms: 600 })); };
      });
      await s.paid(kind, `${kind}-cut-${done}`);
      await until(() => ended, 'killed at the limit');
      await sleep(GRACE_MS + 60);
      assert.deepEqual(s.refunds, []);
      assert.deepEqual(s.lines.filter((l) => /not played/.test(l)), []);
    });
  }

  test(`${kind}: our limit passed before the satellite gave the clip its id, then it answers killed → refunded once`, async (t) => {
    const s = shop(t);
    const sat = await standIn(t, (res, server) => {
      server.onKill = () => res.end('{"done":false,"killed":true,"ms":1}');
      setTimeout(() => head(res), kind === 'sound' ? 1030 : 630); // the limits here: 1 s and 0.6 s
    });
    await s.paid(kind, `${kind}-early-kill`);
    await until(() => s.refunds.length === 1, 'refunded');
    await sleep(GRACE_MS + 60);
    assert.ok(sat.got.includes('DELETE /play/p1'));
    assert.deepEqual(s.refunds, [`${kind}-early-kill`]);
    assert.ok(s.lines.includes('[satellite] not played to its end: the satellite did not confirm it'), 'it answered inside the wait');
  });

  test(`${kind}: the real satellite, a player still playing at our limit → cut, not refunded, and the next one plays`, async (t) => {
    const player = path.join(TMP, `long-${kind}.sh`);
    const log = path.join(TMP, `long-${kind}.log`);
    fs.writeFileSync(player, `#!/bin/sh\necho started >> ${log}\nexec sleep 5\n`, { mode: 0o755 });
    const child = spawn(process.execPath, [path.join(__dirname, 'audio-satellite.js')], {
      env: { ...process.env, SATELLITE_PORT: '0', SATELLITE_PLAY_CMD: player, TMPDIR: TMP }, stdio: ['ignore', 'pipe', 'ignore'],
    });
    t.after(() => child.kill('SIGTERM')); // it stops its players
    const port = await new Promise((resolve) => {
      let out = '';
      child.stdout.on('data', (c) => { out += c; const m = out.match(/listening on (\d+)/); if (m) resolve(m[1]); });
    });
    process.env.AUDIO_SATELLITE_URL = `http://127.0.0.1:${port}`;
    const s = shop(t);
    const started = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').length : 0);
    await s.paid(kind, `${kind}-long`);
    await s.paid(kind, `${kind}-long-next`);
    await until(() => started() === 2, 'the first was cut and the next one started');
    await sleep(1000 + GRACE_MS + 100); // the next one is cut too
    assert.deepEqual(s.refunds, []);
  });

  test(`${kind}: the real satellite: a player that plays, one that fails, one that is missing`, async (t) => {
    const script = (name, body) => { const f = path.join(TMP, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };
    const cases = [
      [script(`ok-${kind}.sh`, 'sleep 0.15'), []],
      [script(`fails-${kind}.sh`, 'exit 1'), [`${kind}-real-1`]],
      [path.join(TMP, 'no-such-player'), [`${kind}-real-2`]],
    ];
    for (const [i, [player, refunded]] of cases.entries()) {
      const child = spawn(process.execPath, [path.join(__dirname, 'audio-satellite.js')], {
        env: { ...process.env, SATELLITE_PORT: '0', SATELLITE_PLAY_CMD: player, SATELLITE_HEARTBEAT_MS: '20', TMPDIR: TMP },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      t.after(() => child.kill('SIGKILL'));
      const port = await new Promise((resolve) => {
        let out = '';
        child.stdout.on('data', (c) => { out += c; const m = out.match(/listening on (\d+)/); if (m) resolve(m[1]); });
      });
      process.env.AUDIO_SATELLITE_URL = `http://127.0.0.1:${port}`;
      const s = shop(t);
      await s.paid(kind, `${kind}-real-${i}`);
      await sleep(400);
      assert.deepEqual(s.refunds, refunded, player);
      child.kill('SIGKILL');
    }
  });
}

test('a read-aloud turn that throws is refunded once, and the next one plays', async (t) => {
  let broken = true;
  const s = shop(t, { obs: { setSpeaking() { if (broken) { broken = false; throw new Error('made-up failure'); } } } });
  const sat = await standIn(t, plays);
  await s.paid('tts_msg', 'throws');
  await s.paid('tts_msg', 'throws-next');
  await until(() => sat.plays() === 1, 'the next one was sent');
  await sleep(60);
  assert.deepEqual(s.refunds, ['throws']);
  assert.ok(s.lines.includes('[tts] paid read-aloud not played: made-up failure (spend throws)'));
});

test('a sound clip that throws is refunded once, and the next one plays', async (t) => {
  const s = shop(t);
  const sat = await standIn(t, plays);
  const real = rigSink.play;
  rigSink.play = () => { rigSink.play = real; throw new Error('made-up failure'); };
  await s.paid('sound', 'sound-throws');
  await s.paid('sound', 'sound-throws-next');
  await until(() => sat.plays() === 1, 'the next one was sent');
  await sleep(60);
  assert.deepEqual(s.refunds, ['sound-throws']);
});

test("the bot's /speak with wait hears played: false when the satellite refuses, played: true when it plays", async (t) => {
  const s = shop(t);
  await standIn(t, (res) => { res.writeHead(500); res.end(); }, plays);
  assert.deepEqual(await s.speak({ text: 'hello there', wait: true }), { ok: true, played: false });
  assert.equal((await s.speak({ text: 'hello there', wait: true })).played, true);
  assert.deepEqual(s.refunds, [], 'nobody paid for it');
});

test('killed before the satellite gave the clip its id → told to stop as soon as the id arrives', async (t) => {
  shop(t); // keeps the journal lines out of the output
  const sat = await standIn(t, (res) => { setTimeout(() => head(res), 40); });
  const file = path.join(TMP, 'clip.bin');
  fs.writeFileSync(file, 'made-up audio');
  const p = satellite.play(file);
  await until(() => sat.plays() === 1, 'the clip was sent');
  p.kill();
  assert.equal(await p.done, false);
  assert.deepEqual(sat.got, ['POST /play', 'DELETE /play/p1']);
});
