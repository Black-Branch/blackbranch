// A paid read-aloud is told it was spoken only when its audio exists; every turn has one fallback
// model; the shutdown's stop() drops what has not started and answers every waiter at once.
// The real tts.js queue and the real POST /chat/event and POST /speak handlers, with the synthesizer
// and the player injected: no network, no audio device, no database.
// Run: node --test tts-paid.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-paid-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
process.env.TTS_TMP_DIR = TMP;
process.env.ELEVENLABS_VOICE_CASUAL = 'voice-one-id';
delete process.env.ELEVENLABS_API_KEY;
delete process.env.ELEVENLABS_MODEL;
delete process.env.ELEVENLABS_FALLBACK_MODEL;
delete process.env.ELEVENLABS_BOT_MODEL;

const { createMoney } = require('./money');
const { buildEventCard } = require('./alert');

/** A fresh copy of tts.js: stop() is for the life of a process, so each test gets its own. */
function freshTts() {
  delete require.cache[require.resolve('./tts')];
  return require('./tts');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function quietly(fn) {
  const lines = [];
  const real = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  try { return { lines, value: await fn() }; } finally { console.warn = real; }
}

/** An injected player that records what played, each clip taking `ms`. */
function player(ms = 0) {
  const played = [];
  const play = (file) => {
    played.push(fs.readFileSync(file, 'utf8'));
    return { done: sleep(ms), kill: () => {} };
  };
  return { played, play };
}

/** A synthesizer: `answer(text, model)` → { ms, audio } or { ms, status } (a refusal). */
function synth(answer) {
  const calls = [];
  const fn = async (text, voiceId, model, signal) => {
    calls.push({ text, model });
    const a = answer(text, model, calls.length);
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, a.ms || 0);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
    });
    if (a.status) throw Object.assign(new Error(`ElevenLabs ${a.status}`), { status: a.status });
    return Buffer.from(a.audio || text);
  };
  return { calls, fn };
}

/** The real money handlers over `tts` (the real module, its deps injected per call). */
function moneyOver(tts, deps, { ceilingMs } = {}) {
  const { money, persisted } = moneyFor(tts, deps, ceilingMs);
  const routes = {};
  money.registerMoneyRoutes(
    { post: (p, ...h) => { routes[p] = h.at(-1); }, get: (p, ...h) => { routes[p] = h.at(-1); } },
    { requireInternal: (q, s, n) => n(), requireSecret: (q, s, n) => n(), wrap: (fn) => fn },
  );
  const call = async (route, body) => {
    const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, on() { return this; } };
    await routes[route]({ body }, res);
    return res;
  };
  const paid = (message, spendId, spendAttempt) => call('/chat/event', {
    kind: 'tts_msg', username: 'Casey', cheererMatrixId: '@casey:site.test', message, coins: 100, spendId,
    ...(spendAttempt === undefined ? {} : { spendAttempt }),
  });
  return { paid, speak: (body) => call('/speak', body), persisted };
}

/** The same handlers on a real Express server, for what only a real connection shows (a caller
 *  that goes away). Closed by the test's own after hook. */
async function httpOver(t, tts, deps) {
  const express = require('express');
  const { money } = moneyFor(tts, deps);
  const app = express();
  app.use(express.json());
  money.registerMoneyRoutes(app, {
    requireInternal: (q, s, n) => n(), requireSecret: (q, s, n) => n(),
    wrap: (fn) => (q, s, n) => Promise.resolve(fn(q, s, n)).catch(n),
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return (body, signal) => fetch(`${base}/speak`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  }).then((r) => r.json(), (e) => ({ gone: e.name }));
}

function moneyFor(tts, deps, ceilingMs) {
  const persisted = [];
  const money = createMoney({
    pool: { query: async () => ({ rows: [{}], rowCount: 1 }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
    economics: { stripeNet: (u) => u, formatUSD: (u) => `$${u}` },
    alert: { buildEventCard, fireStreamEffects: async () => ({}), dispatch: async () => {} },
    supportBar: { add: () => ({ deltaSeconds: 0 }), reset: () => {} },
    timer: { reset() {}, adjust() { return 0; } },
    tts: {
      speak: (turn) => tts.speak(turn, deps),
      speakPaid: (text, o) => tts.speakPaid(text, { ...o, deps: { which: rigUp, ...deps }, ...(ceilingMs ? { ceilingMs } : {}) }),
      stopping: tts.stopping,
    },
    sounds: { play: async () => false },
    cleanForTTS: tts.cleanForTTS,
    persistEventCard: async (m) => { persisted.push(m); return 900 + persisted.length; },
    maskBlacklist: (t) => t,
    broadcast: () => {}, bufferPush: () => {}, bufferReplace: () => {},
    ttsEnabled: () => true,
  });
  return { money, persisted };
}

const obs = { setSpeaking: () => {} };
/** An output that can play now (a connected rig page), for the tests about everything else. */
const rigUp = () => 'rig';

// ── The paid read-aloud ──────────────────────────────────────────────────────

test('audio made → spoken, a card, and it plays', async () => {
  const tts = freshTts();
  const s = synth(() => ({ ms: 5 }));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  const res = await m.paid('hello there', 'spend-1');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.spoken, true);
  assert.equal(m.persisted.length, 1, 'the card is posted');
  await sleep(20);
  assert.deepEqual(p.played, ['hello there']);
});

test('every model refuses → not spoken, no card, nothing plays', async () => {
  const tts = freshTts();
  const s = synth(() => ({ status: 400 }));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  const { value: res } = await quietly(() => m.paid('[laughs] [cheers]', 'spend-2'));
  assert.deepEqual(res.body, { ok: false, spoken: false, reason: 'voice', detail: 'refused' });
  assert.equal(m.persisted.length, 0);
  await sleep(20);
  assert.deepEqual(p.played, []);
});

test('past the ceiling → not spoken, and the audio that arrives late never plays', async () => {
  const tts = freshTts();
  // A synthesizer that ignores the abort, so the late audio really arrives.
  let late = false;
  const slow = async (text) => { await sleep(80); late = true; return Buffer.from(text); };
  const p = player();
  const m = moneyOver(tts, { synth: slow, play: p.play, obs }, { ceilingMs: 30 });
  const t0 = Date.now();
  const { value: res, lines } = await quietly(() => m.paid('too slow', 'spend-3'));
  assert.ok(Date.now() - t0 < 70, 'answered at the ceiling, not when the audio came');
  assert.deepEqual(res.body, { ok: false, spoken: false, reason: 'voice', detail: 'slow' });
  assert.ok(lines.some((l) => /not made within 30ms — not spoken: spend spend-3/.test(l)));
  await sleep(120);
  assert.equal(late, true, 'premise: the audio did arrive');
  assert.deepEqual(p.played, []);
});

test('the ceiling aborts the synthesis', async () => {
  const tts = freshTts();
  let aborted = false;
  const fn = (text, v, model, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
  });
  const { value } = await quietly(() => tts.speakPaid('wait for it', { spendId: 's', ceilingMs: 20, deps: { synth: fn, play: player().play, obs, which: rigUp } }));
  assert.equal(value, false);
  assert.equal(aborted, true);
});

test('a replayed spendId hears the first answer and speaks nothing twice', async () => {
  const tts = freshTts();
  const s = synth(() => ({ ms: 2 }));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  const first = await m.paid('once only', 'spend-4');
  const again = await m.paid('once only', 'spend-4');
  assert.equal(again.body.deduped, true);
  assert.deepEqual({ ...again.body, deduped: undefined }, { ...first.body, deduped: undefined });
  assert.equal(s.calls.length, 1);
  await sleep(20);
  assert.deepEqual(p.played, ['once only']);
});

test('two paid turns play in the order they were bought when the second is made first', async () => {
  const tts = freshTts();
  const s = synth((text) => ({ ms: text === 'first' ? 40 : 2 }));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  const [a, b] = await Promise.all([m.paid('first', 'spend-5'), m.paid('second', 'spend-6')]);
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.equal(m.persisted.length, 2);
  await sleep(30);
  assert.deepEqual(p.played, ['first', 'second']);
});

// ── One fallback model ───────────────────────────────────────────────────────

const paidOnce = async (text, answer) => {
  const tts = freshTts();
  const s = synth(answer);
  const p = player();
  const { value, lines } = await quietly(() => tts.speakPaid(text, { spendId: 'f', deps: { synth: s.fn, play: p.play, obs, which: rigUp } }));
  await sleep(10);
  return { spoken: value, calls: s.calls, played: p.played, lines };
};

test('fallback: the first model speaks → one call', async () => {
  const r = await paidOnce('casey says [cheer] hi', () => ({}));
  assert.equal(r.spoken, true);
  assert.deepEqual(r.calls, [{ text: 'casey says [cheer] hi', model: 'eleven_flash_v2_5' }]);
});

test('fallback: the first model refuses → the fallback speaks it without brackets', async () => {
  process.env.ELEVENLABS_MODEL = 'eleven_v4_turbo';
  try {
    const r = await paidOnce('casey says [cheer] hi', (t, model) => (model === 'eleven_v4_turbo' ? { status: 400 } : {}));
    assert.equal(r.spoken, true);
    assert.deepEqual(r.calls, [
      { text: 'casey says [cheer] hi', model: 'eleven_v4_turbo' },
      { text: 'casey says hi', model: 'eleven_flash_v2_5' },
    ]);
    assert.deepEqual(r.played, ['casey says hi']);
  } finally { delete process.env.ELEVENLABS_MODEL; }
});

test('fallback: a brackets-only line refused → no second call, not spoken', async () => {
  process.env.ELEVENLABS_MODEL = 'eleven_v4_turbo';
  try {
    const r = await paidOnce('[laughs] [applause]', () => ({ status: 400 }));
    assert.equal(r.spoken, false);
    assert.equal(r.calls.length, 1);
  } finally { delete process.env.ELEVENLABS_MODEL; }
});

test('fallback: the fallback is the model that refused → no second call', async () => {
  const r = await paidOnce('casey says hi', () => ({ status: 400 }));
  assert.equal(r.spoken, false);
  assert.deepEqual(r.calls, [{ text: 'casey says hi', model: 'eleven_flash_v2_5' }]);
});

test('fallback: both refuse → not spoken, nothing plays', async () => {
  process.env.ELEVENLABS_MODEL = 'eleven_v4_turbo';
  try {
    const r = await paidOnce('casey says hi', () => ({ status: 422 }));
    assert.equal(r.spoken, false);
    assert.equal(r.calls.length, 2);
    assert.deepEqual(r.played, []);
  } finally { delete process.env.ELEVENLABS_MODEL; }
});

// ── A turn of brackets only ──────────────────────────────────────────────────
// ElevenLabs refuses text with nothing outside its brackets; on a model that reads brackets each
// is sent followed by " ...", which it performs. Every other text goes as it is.

test('forModel: what a model that reads brackets is sent, per case', () => {
  const { forModel } = freshTts();
  assert.equal(forModel('[laughs]', 'eleven_v4_turbo'), '[laughs] ...');
  assert.equal(forModel('[laughs] [applause]', 'eleven_v4_turbo'), '[laughs] ... [applause] ...');
  assert.equal(forModel('[laughs] that was good', 'eleven_v4_turbo'), '[laughs] that was good');
  assert.equal(forModel('just words', 'eleven_v4_turbo'), 'just words');
  assert.equal(forModel('[laughs]', 'eleven_flash_v2_5'), '[laughs]', 'a model that does not read brackets');
});

test('a paid turn of one bracket on a bracket model is sent with " ..." and spoken', async () => {
  process.env.ELEVENLABS_MODEL = 'eleven_v4_turbo';
  try {
    const r = await paidOnce('[laughs]', (text) => (text === '[laughs]' ? { status: 400 } : {}));
    assert.equal(r.spoken, true);
    assert.deepEqual(r.calls, [{ text: '[laughs] ...', model: 'eleven_v4_turbo' }]);
  } finally { delete process.env.ELEVENLABS_MODEL; }
});

test('a paid turn with words is sent byte for byte', async () => {
  process.env.ELEVENLABS_MODEL = 'eleven_v4_turbo';
  try {
    const r = await paidOnce('[laughs] casey  wins', () => ({}));
    assert.deepEqual(r.calls, [{ text: '[laughs] casey wins', model: 'eleven_v4_turbo' }]);
  } finally { delete process.env.ELEVENLABS_MODEL; }
});

test("the bot's line of brackets only, on its bracket model, is sent with \" ...\" after each", async () => {
  const tts = freshTts();
  const s = synth(() => ({}));
  const p = player();
  const ok = await tts.speak({ text: '[sighs] [laughs]', bot: true }, { synth: s.fn, play: p.play, obs });
  assert.equal(ok, true);
  assert.deepEqual(s.calls, [{ text: '[sighs] ... [laughs] ...', model: 'eleven_v4_turbo' }]);
});

// ── Why a paid turn was not spoken ───────────────────────────────────────────

test('nothing left to say → reason empty, nothing synthesized, and a retry hears the same', async () => {
  const tts = freshTts();
  const s = synth(() => ({}));
  const m = moneyOver(tts, { synth: s.fn, play: player().play, obs });
  const { value: first } = await quietly(() => m.paid('https://example.test/x :wave:', 'spend-e'));
  assert.deepEqual(first.body, { ok: false, spoken: false, reason: 'empty', detail: 'empty' });
  const again = await m.paid('https://example.test/x :wave:', 'spend-e');
  assert.equal(again.body.reason, 'empty');
  assert.equal(again.body.spoken, false);
  assert.equal(s.calls.length, 0);
  assert.equal(m.persisted.length, 0);
});

test('the voice refused the text under its terms (403) → reason refused, and a retry hears the same without a second try', async () => {
  const tts = freshTts();
  const s = synth(() => ({ status: 403 }));
  const m = moneyOver(tts, { synth: s.fn, play: player().play, obs });
  const { value: first } = await quietly(() => m.paid('casey says hi', 'spend-v'));
  assert.deepEqual(first.body, { ok: false, spoken: false, reason: 'refused', detail: 'refused' });
  const again = await m.paid('casey says hi', 'spend-v');
  assert.equal(again.body.reason, 'refused');
  assert.equal(again.body.spoken, false);
  assert.equal(s.calls.length, 1);
});

test('a bad key (401) or too many requests (429) is refused too, but not about the text → reason voice', async () => {
  for (const status of [401, 429]) {
    const tts = freshTts();
    const m = moneyOver(tts, { synth: synth(() => ({ status })).fn, play: player().play, obs });
    const { value: res } = await quietly(() => m.paid('casey says hi', `spend-${status}`));
    assert.deepEqual(res.body, { ok: false, spoken: false, reason: 'voice', detail: 'refused' }, `status ${status}`);
  }
});

// ── A new debit is a new try ─────────────────────────────────────────────────
// Web refunds a read-aloud answered not spoken and voids its ledger row; the composer's next try
// debits the same spendId again as a new row, and sends that row's id as `spendAttempt`.

test('refused, refunded, then the same spendId on a new debit reaches the voice and is spoken', async () => {
  const tts = freshTts();
  let refuse = true;
  const s = synth(() => (refuse ? { status: 400 } : { ms: 2 }));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  const { value: first, lines } = await quietly(() => m.paid('casey reads this', 'spend-again', '101'));
  assert.deepEqual(first.body, { ok: false, spoken: false, reason: 'voice', detail: 'refused' });
  const journal = lines.filter((l) => /\[chat\/event\] paid read-aloud not spoken/.test(l));
  assert.deepEqual(journal, ['[chat/event] paid read-aloud not spoken: spend spend-again, refused'],
    'one journal line: the spend and the detail, no text');
  refuse = false;
  const second = await m.paid('casey reads this', 'spend-again', '102');
  assert.equal(second.body.spoken, true, 'the new debit heard the first try\'s answer instead of asking the voice');
  assert.equal(second.body.deduped, undefined);
  assert.equal(s.calls.length, 2, 'the voice was asked once per debit');
  assert.equal(m.persisted.length, 1, 'one card, for the try that was spoken');
  await sleep(20);
  assert.deepEqual(p.played, ['casey reads this']);
});

test('the same debit sent twice (the web\'s timeout retry) replays, and the voice is asked once', async () => {
  const tts = freshTts();
  const s = synth(() => ({ ms: 2 }));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  const first = await m.paid('only once', 'spend-retry', '201');
  const again = await m.paid('only once', 'spend-retry', '201');
  assert.equal(first.body.spoken, true);
  assert.equal(again.body.deduped, true);
  assert.equal(again.body.spoken, true);
  assert.equal(s.calls.length, 1);
  assert.equal(m.persisted.length, 1);
  await sleep(20);
  assert.deepEqual(p.played, ['only once']);
});

test('a refused attempt sent again replays its refusal and does not ask the voice again', async () => {
  const tts = freshTts();
  const s = synth(() => ({ status: 401 }));
  const m = moneyOver(tts, { synth: s.fn, play: player().play, obs });
  await quietly(() => m.paid('casey asks twice', 'spend-r2', '301'));
  const again = await m.paid('casey asks twice', 'spend-r2', '301');
  assert.equal(again.body.deduped, true);
  assert.equal(again.body.detail, 'refused');
  assert.equal(s.calls.length, 1);
});

// ── stop() ───────────────────────────────────────────────────────────────────

test('stop: every waiter is answered at once, the playing one too; the bot line queued is dropped, the paid one whose audio is made plays in playPaid', async () => {
  const tts = freshTts();
  const s = synth(() => ({ ms: 1 }));
  const p = player(300); // each clip plays 0.3 s
  const deps = { synth: s.fn, play: p.play, obs };
  const m = moneyOver(tts, deps);
  const playing = m.speak({ text: 'now playing', wait: true });
  await sleep(20); // it is playing
  const waiting = m.speak({ text: 'queued line', wait: true });
  const paidRes = await m.paid('queued paid line', 'spend-7'); // its audio is made, its place is behind
  assert.equal(paidRes.statusCode, 200, 'premise: the paid turn was answered spoken (card posted)');
  assert.equal(m.persisted.length, 1);

  const t0 = Date.now();
  const { lines } = await quietly(() => tts.stop());
  const [a, b] = await Promise.all([playing, waiting]);
  assert.ok(Date.now() - t0 < 100, 'the waiters were answered at once, not at the end of the audio');
  assert.deepEqual(a.body, { ok: true, played: false });
  assert.deepEqual(b.body, { ok: true, played: false });
  assert.deepEqual(lines, []);

  const { lines: drainLines } = await quietly(() => tts.playPaid());
  assert.deepEqual(p.played, ['now playing', 'queued paid line'], 'the paid line played before the drain went on; the bot line did not');
  assert.deepEqual(drainLines, []);
});

test('playPaid: what does not fit its bound is dropped, logged by its spend and refunded', async () => {
  const tts = freshTts();
  const s = synth(() => ({ ms: 1 }));
  const p = player(300);
  const refunds = [];
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs, refund: async (id) => { refunds.push(id); return true; } });
  m.speak({ text: 'now playing' });
  await sleep(20);
  await m.paid('first paid line', 'spend-a');
  await m.paid('second paid line', 'spend-b');
  await tts.stop();
  const t0 = Date.now();
  const { lines } = await quietly(() => tts.playPaid(400)); // the bot line ends at ~0.3 s, the first paid one starts
  assert.ok(Date.now() - t0 < 500, 'the drain went on at the bound');
  assert.deepEqual(lines, ['[tts] paid read-aloud not played (restart): spend spend-b']);
  assert.deepEqual(refunds, ['spend-b'], 'the dropped one is refunded, inside the drain');
  await sleep(500);
  assert.deepEqual(p.played, ['now playing', 'first paid line'], 'the one started played to its end; the dropped one never played');
  assert.deepEqual(refunds, ['spend-b'], 'the one that played is not refunded');
});

// ── The output goes away while a paid turn waits ─────────────────────────────

test('a paid turn answered spoken, the rig page gone before its turn → nothing plays, refunded once by its spend', async () => {
  const tts = freshTts();
  const p = player(100);
  const refunds = [];
  let output = 'rig';
  const m = moneyOver(tts, { synth: synth(() => ({ ms: 1 })).fn, play: p.play, obs, which: () => output, refund: async (id) => { refunds.push(id); return true; } });
  m.speak({ text: 'a bot line ahead' });
  await sleep(10);
  const res = await m.paid('read this out', 'spend-gone');
  assert.equal(res.body.spoken, true, 'premise: answered spoken while the rig page was there');
  output = null; // the rig page disconnects while it waits
  const { lines } = await quietly(() => sleep(200));
  assert.deepEqual(p.played, ['a bot line ahead']);
  assert.deepEqual(refunds, ['spend-gone']);
  assert.deepEqual(lines, ['[tts] paid read-aloud not played: no output can play it now (spend spend-gone)']);
  // The queue goes on.
  output = 'rig';
  await m.paid('the next one', 'spend-next');
  await sleep(20);
  assert.deepEqual(p.played, ['a bot line ahead', 'the next one']);
  assert.deepEqual(refunds, ['spend-gone']);
});

test('the satellite (the owner\'s site): a paid turn behind a line plays as before, nothing refunded', async () => {
  const tts = freshTts();
  const p = player(100);
  const refunds = [];
  const m = moneyOver(tts, { synth: synth(() => ({ ms: 1 })).fn, play: p.play, obs, which: () => 'satellite', refund: async (id) => { refunds.push(id); return true; } });
  m.speak({ text: 'a bot line ahead' });
  await sleep(10);
  assert.equal((await m.paid('read this out', 'spend-sat')).body.spoken, true);
  await sleep(250);
  assert.deepEqual(p.played, ['a bot line ahead', 'read this out']);
  assert.deepEqual(refunds, []);
});

test('playPaid: with no paid line kept it does not wait for the line playing', async () => {
  const tts = freshTts();
  const p = player(500);
  const m = moneyOver(tts, { synth: synth(() => ({ ms: 1 })).fn, play: p.play, obs });
  m.speak({ text: 'a long bot line' });
  await sleep(20);
  await tts.stop();
  const t0 = Date.now();
  await tts.playPaid();
  assert.ok(Date.now() - t0 < 50, 'the drain did not wait on a bot line');
});

// ── A caller that stops waiting ──────────────────────────────────────────────

test('a waiting /speak whose caller goes away before its turn starts is never spoken; the queue moves on', async (t) => {
  const tts = freshTts();
  const p = player(300);
  const post = await httpOver(t, tts, { synth: synth(() => ({ ms: 1 })).fn, play: p.play, obs });
  const playing = post({ text: 'now playing', wait: true });
  await sleep(30);
  const leaving = new AbortController();
  const stale = post({ text: 'a stale line', wait: true }, leaving.signal);
  const after = post({ text: 'the next line', wait: true });
  await sleep(30);
  leaving.abort(); // the brain's own timeout
  assert.deepEqual(await stale, { gone: 'AbortError' });
  const [a, b] = await Promise.all([playing, after]);
  assert.equal(a.played, true);
  assert.equal(b.played, true);
  assert.deepEqual(p.played, ['now playing', 'the next line'], 'the line whose caller left was not spoken late');
});

test('a waiting /speak whose caller goes away while it plays plays to its end', async (t) => {
  const tts = freshTts();
  const p = player(200);
  const post = await httpOver(t, tts, { synth: synth(() => ({ ms: 1 })).fn, play: p.play, obs });
  const leaving = new AbortController();
  const line = post({ text: 'already playing', wait: true }, leaving.signal);
  await sleep(50);
  leaving.abort();
  await line;
  await sleep(250);
  assert.deepEqual(p.played, ['already playing']);
});

test('stop: a paid turn still being made is answered not spoken, and no card is posted', async () => {
  const tts = freshTts();
  const s = synth(() => ({ ms: 300 }));
  const m = moneyOver(tts, { synth: s.fn, play: player().play, obs });
  const pending = m.paid('still being made', 'spend-8');
  await sleep(20);
  await quietly(() => tts.stop());
  const { value: res } = await quietly(() => pending);
  assert.deepEqual(res.body, { ok: false, spoken: false, reason: 'voice', detail: 'stopping' });
  assert.equal(m.persisted.length, 0);
});

test('after stop: /speak answers 503 restarting, a paid turn is not spoken, nothing is queued', async () => {
  const tts = freshTts();
  const s = synth(() => ({}));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs });
  await tts.stop();
  const sp = await m.speak({ text: 'too late', wait: true });
  assert.equal(sp.statusCode, 503);
  assert.deepEqual(sp.body, { error: 'restarting' });
  const { value: paid } = await quietly(() => m.paid('too late to pay', 'spend-9'));
  assert.deepEqual(paid.body, { ok: false, spoken: false, reason: 'voice', detail: 'stopping' });
  assert.equal(s.calls.length, 0, 'nothing was synthesized');
  await sleep(10);
  assert.deepEqual(p.played, []);
});

// ── An output that can play it ───────────────────────────────────────────────

test('no output can play it → not spoken (reason voice, refunded web-side), nothing synthesized, no card', async () => {
  const tts = freshTts();
  const s = synth(() => ({}));
  const p = player();
  const m = moneyOver(tts, { synth: s.fn, play: p.play, obs, which: () => null });
  const { value: res } = await quietly(() => m.paid('nobody hears this', 'spend-no-output'));
  assert.deepEqual(res.body, { ok: false, spoken: false, reason: 'voice', detail: 'no_output' });
  assert.equal(s.calls.length, 0, 'no ElevenLabs call');
  assert.equal(m.persisted.length, 0);
  await sleep(10);
  assert.deepEqual(p.played, []);
});

/** The real rig-sink.js choice in its own process: the satellite address and PATH it loads with
 *  are set here; `rig` fakes a connected rig page. The synthesizer and the player are injected (no
 *  network, no sound). Answers { spoken, calls, played, output }. */
function paidInChild(t, { satellite = null, localPlayer = false, rig = false }) {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(TMP, 'out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  if (localPlayer) fs.writeFileSync(path.join(bin, 'pw-play'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, PATH: bin, TTS_TMP_DIR: dir, ELEVENLABS_VOICE_CASUAL: 'voice-one-id' };
  delete env.AUDIO_SATELLITE_URL;
  if (satellite) env.AUDIO_SATELLITE_URL = satellite;
  const r = spawnSync(process.execPath, ['-e', `
    const { rig } = require('./rig');
    if (${rig}) rig.connected = () => true;
    const tts = require('./tts');
    let calls = 0; const played = [];
    const deps = {
      synth: async (text) => { calls++; return Buffer.from(text); },
      play: (file) => { played.push(require('fs').readFileSync(file, 'utf8')); return { done: Promise.resolve(), kill() {} }; },
      obs: { setSpeaking() {} },
    };
    console.warn = console.log = () => {};
    tts.speakPaid('read this out', { spendId: 'spend-child', deps }).then(async (spoken) => {
      await new Promise((r) => setTimeout(r, 50));
      process.stdout.write(JSON.stringify({ spoken, calls, played, output: tts.status().output }));
      process.exit(0);
    });`], { cwd: __dirname, env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('real rig-sink: no satellite, no rig page, no pw-play on PATH → not spoken and never synthesized', (t) => {
  assert.deepEqual(paidInChild(t, {}), { spoken: false, calls: 0, played: [], output: null });
});

test('real rig-sink: a connected rig page → spoken', (t) => {
  assert.deepEqual(paidInChild(t, { rig: true }), { spoken: true, calls: 1, played: ['read this out'], output: 'rig' });
});

test('real rig-sink: pw-play on PATH → spoken on this machine', (t) => {
  assert.deepEqual(paidInChild(t, { localPlayer: true }), { spoken: true, calls: 1, played: ['read this out'], output: 'local' });
});

test('real rig-sink: AUDIO_SATELLITE_URL set (the owner\'s site) → spoken as before', (t) => {
  assert.deepEqual(paidInChild(t, { satellite: 'http://127.0.0.1:9' }), { spoken: true, calls: 1, played: ['read this out'], output: 'satellite' });
});

/** The real rig-sink.js choice, a rig page connected when the paid turn arrives and gone before its
 *  turn (a line plays ahead of it). Answers { spoken, played, refunds }. */
function rigGoneInChild(t, { satellite = null }) {
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(TMP, 'gone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, PATH: dir, TTS_TMP_DIR: dir, ELEVENLABS_VOICE_CASUAL: 'voice-one-id' };
  delete env.AUDIO_SATELLITE_URL;
  if (satellite) env.AUDIO_SATELLITE_URL = satellite;
  const r = spawnSync(process.execPath, ['-e', `
    const { rig } = require('./rig');
    rig.connected = () => true;
    const tts = require('./tts');
    const played = []; const refunds = [];
    const deps = {
      synth: async (text) => Buffer.from(text),
      play: (file) => { played.push(require('fs').readFileSync(file, 'utf8')); return { done: new Promise((r) => setTimeout(r, 50)), kill() {} }; },
      obs: { setSpeaking() {} },
      refund: async (id) => { refunds.push(id); return true; },
    };
    console.warn = console.log = () => {};
    tts.speak({ text: 'a line ahead' }, deps);
    tts.speakPaid('read this out', { spendId: 'spend-child', deps }).then(async (spoken) => {
      rig.connected = () => false;
      await new Promise((r) => setTimeout(r, 150));
      process.stdout.write(JSON.stringify({ spoken, played, refunds }));
      process.exit(0);
    });`], { cwd: __dirname, env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('real rig-sink: the rig page gone before a paid turn\'s turn, no satellite → not played, refunded', (t) => {
  assert.deepEqual(rigGoneInChild(t, {}), { spoken: true, played: ['a line ahead'], refunds: ['spend-child'] });
});

test('real rig-sink: the same with AUDIO_SATELLITE_URL set (the owner\'s site) → played as before, no refund', (t) => {
  assert.deepEqual(rigGoneInChild(t, { satellite: 'http://127.0.0.1:9' }), { spoken: true, played: ['a line ahead', 'read this out'], refunds: [] });
});
