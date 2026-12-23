// Live subtitles' ingest (captions.js), driven through the real route on a real Express app and the
// real socket hub: the transcriber's token, every validation rule, the limits, the dropped count,
// the keep-alive, the 10 s silence, the snapshot a new socket gets, and the clock conversion.
//
// Run: node --test captions.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const WebSocket = require('ws');
const { createCaptions, captionsBodyLimit } = require('./captions');
const { createWsHub } = require('./ws-hub');

const TOKEN = 'caption-test-token';
/** Both translation prices set (made-up figures); the cap at its default. */
const PRICED = { 'captions.translatePriceInPerM': 0.2, 'captions.translatePriceOutPerM': 0.8 };
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** The app as index.js builds it: the route's own body parser before the app's, the route on the app. */
async function boot(t, opts = {}) {
  const frames = [];
  const logs = [];
  let clock = opts.clock ?? 1_000_000_000_000;
  const log = { log: (l) => logs.push(l), warn: (l) => logs.push(l) };
  const captions = createCaptions({
    broadcast: (f) => { frames.push(f); opts.broadcast?.(f); }, now: () => clock, log,
    token: 'token' in opts ? opts.token : TOKEN, silenceMs: opts.silenceMs ?? 10_000, logEveryMs: opts.logEveryMs ?? 60_000,
    ai: opts.ai ?? { route: () => ({ enabled: false }), chat: () => Promise.reject(new Error('no model in this test')) },
    config: opts.config ?? { get: (k) => PRICED[k] },
    notify: opts.notify ?? (() => {}),
    ...(opts.sendInternal ? { sendInternal: opts.sendInternal } : {}),
  });
  const app = express();
  app.use('/captions/events', captionsBodyLimit);
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  captions.start();
  const requireSecret = (req, res, next) => (req.headers['x-test-secret'] === 'shh' ? next() : res.status(401).json({ error: 'unauthorized' }));
  captions.registerRoutes(app, { wrap, requireSecret, requireInternal: requireSecret });
  const server = opts.server ?? http.createServer(app);
  if (opts.server) server.on('request', app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { captions.stop(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (body, { auth = `Bearer ${TOKEN}`, raw } = {}) => {
    const res = await fetch(`${base}/captions/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: raw ?? JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const want = async (langs, secret = 'shh') => {
    const res = await fetch(`${base}/captions/want`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-secret': secret }, body: JSON.stringify({ langs }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const spend = async () => (await fetch(`${base}/captions/translate`, { headers: { 'x-test-secret': 'shh' } })).json();
  return { captions, frames, logs, post, want, spend, server, setClock: (ms) => { clock = ms; }, clock: () => clock };
}

const T0 = 1_000_000_000; // the sender's clock, epoch s: 1 000 000 s behind the server's (1e12 ms)
const add = (seq, id, w, a, extra = {}) => ({ seq, t: T0 + a, kind: 'add', src: 'mic', id, w, a: T0 + a, b: T0 + a + 0.3, ...extra });

test('a missing or wrong token is refused (401) and nothing is broadcast', async (t) => {
  const { post, frames } = await boot(t);
  const said = [add(1, 'w1', 'hello', 0), settle(2, ['w1'])];
  assert.equal((await post(said, { auth: null })).status, 401);
  assert.equal((await post(said, { auth: 'Bearer nope' })).status, 401);
  assert.equal((await post(said, { auth: TOKEN })).status, 401, 'the bare token without "Bearer"');
  assert.deepEqual(frames, []);
  assert.equal((await post(said)).status, 200, 'premise: the right token is let in');
  assert.equal(frames.length, 1, 'premise: and its word is broadcast');
});

test('no token in the environment: every POST is refused, and one startup warning says why', async (t) => {
  const { post, logs } = await boot(t, { token: null });
  const saved = process.env.CAPTIONS_INGEST_TOKEN;
  assert.equal(saved, undefined, 'premise: the test shell carries no token');
  assert.equal((await post([add(1, 'w1', 'hello', 0)])).status, 401);
  assert.equal((await post([add(1, 'w1', 'hello', 0)], { auth: 'Bearer ' })).status, 401);
  assert.equal(logs.filter((l) => /CAPTIONS_INGEST_TOKEN/.test(l)).length, 1);
});

test('the limits: an array only, at most 200 events, at most 64 KB', async (t) => {
  const { post, frames } = await boot(t);
  assert.equal((await post({ kind: 'hb' })).status, 400, 'an object, not an array');
  assert.equal((await post(null, { raw: '[{' })).status, 400, 'bad JSON');
  const many = Array.from({ length: 201 }, (_, i) => ({ seq: i, t: T0, kind: 'hb' }));
  assert.equal((await post(many)).status, 413);
  assert.equal((await post(many.slice(0, 200))).status, 200, '200 events are allowed');
  const big = [{ seq: 1, t: T0, kind: 'hb', pad: 'x'.repeat(70 * 1024) }];
  assert.equal((await post(big)).status, 413, 'over 64 KB');
  assert.deepEqual(frames, [], 'keep-alives are never broadcast');
});

test('each rule drops the bad event and keeps the rest; the count reaches the journal once a minute, with no word in it', async (t) => {
  const { post, frames, logs } = await boot(t, { logEveryMs: 100 });
  const bad = [
    { seq: 1, t: T0, kind: 'shout', src: 'mic' },                          // unknown kind
    add(2, 'w2', 'secretword', 0, { src: 'Phone' }),                       // a source key not of [a-z0-9_-]
    add(3, 'w3', 'x'.repeat(65), 0),                                       // word over 64 chars
    add(4, 'i'.repeat(33), 'secretword', 0),                               // id over 32 chars
    { ...add(5, 'w5', 'secretword', 0), a: 'soon' },                       // a not a number
    { ...add(6, 'w6', 'secretword', 0), seq: null },                       // seq missing
    { seq: 7, t: T0, kind: 'remove', src: 'mic', ids: ['ok', 'i'.repeat(33)] }, // an id too long
    { seq: 8, t: Infinity, kind: 'hb' },                                   // t not finite (JSON makes it null)
    'hb',                                                                  // not an object
  ];
  const good = [add(9, 'w9', 'hello', 0), settle(10, ['w9'])];
  const r = await post([...bad, ...good]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, applied: 2, dropped: bad.length });
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].events.filter((e) => e.kind === 'add').map((e) => e.w), ['hello'], 'only the valid word is broadcast');
  await new Promise((res) => setTimeout(res, 250));
  const lines = logs.filter((l) => /dropped/.test(l));
  assert.equal(lines.length, 1, 'one line for the minute, not one per event or per tick');
  assert.match(lines[0], /dropped 9 invalid event/);
  assert.ok(!logs.some((l) => /secretword|hello/.test(l)), 'never a word in the journal');
});

test('the clock: a/b move onto the server clock by the smallest offset of the last minute, and the frame carries now', async (t) => {
  const SERVER = 1_000_000_000_000 + 1_000_000_000; // server ms
  const { post, frames, setClock } = await boot(t, { clock: SERVER });
  // Sender clock 1000 s behind; this POST arrives with 0.4 s of transit.
  setClock((T0 + 1000 + 0.4) * 1000);
  // Each word settled in its POST: a viewer is sent a word once it settles.
  await post([{ ...add(1, 'w1', 'one', 1000), t: T0 + 1000 }, settle(100, ['w1'])]);
  let e = frames.at(-1).events[0];
  // offset = now - t = 0.4 s (transit) → a lands 0.4 s late on the server clock.
  assert.equal(e.a, (T0 + 1000) * 1000 + 400);
  assert.equal(frames.at(-1).now, (T0 + 1000 + 0.4) * 1000);
  // The next POST arrives with only 0.1 s of transit: the smaller offset wins.
  setClock((T0 + 1002 + 0.1) * 1000);
  await post([{ ...add(2, 'w2', 'two', 1002), t: T0 + 1002 }, settle(101, ['w2'])]);
  e = frames.at(-1).events[0];
  assert.equal(e.a, (T0 + 1002) * 1000 + 100);
  assert.equal(e.b, (T0 + 1002.3) * 1000 + 100);
  // A slow POST (2 s transit) does not drag it: the minimum of the last minute still holds.
  setClock((T0 + 1004 + 2) * 1000);
  await post([{ ...add(3, 'w3', 'three', 1004), t: T0 + 1004 }, settle(102, ['w3'])]);
  assert.equal(frames.at(-1).events[0].a, (T0 + 1004) * 1000 + 100);
  // A minute later the old sample has aged out.
  setClock((T0 + 1070 + 2) * 1000);
  await post([{ ...add(4, 'w4', 'four', 1070), t: T0 + 1070 }, settle(103, ['w4'])]);
  assert.equal(frames.at(-1).events[0].a, (T0 + 1070) * 1000 + 2000);
});

/** The words a viewer's page on the OLDER web build holds after these frames, folded as that build
 *  folds them (add appends unsettled; settle marks settled; change and remove revise; snapshot replaces). */
function oldFold(frames) {
  let words = {};
  for (const f of frames) for (const e of f.events) {
    if (e.kind === 'snapshot') words = Object.fromEntries(Object.entries(e.words).map(([s, l]) => [s, l.map(({ id, w, s: settled }) => ({ id, w, s: settled }))]));
    else if (e.kind === 'add') (words[e.src] ??= []).push({ id: e.id, w: e.w, s: false });
    else if (e.kind === 'settle') for (const x of words[e.src] ?? []) { if (e.ids.includes(x.id)) x.s = true; }
    else if (e.kind === 'change') for (const x of words[e.src] ?? []) { if (x.id === e.id) x.w = e.w; }
    else if (e.kind === 'remove') words[e.src] = (words[e.src] ?? []).filter((x) => !e.ids.includes(x.id));
  }
  return words;
}

test('a viewer is sent a word once it settles, in spoken order; the unsettled tail\'s revisions never reach a viewer', async (t) => {
  const { post, frames, captions } = await boot(t);
  await post([
    add(3, 'w3', 'there', 1, { after: 'w1' }),
    add(1, 'w1', 'hello', 0),
    { seq: 2, t: T0, kind: 'sources', list: [{ src: 'mic', label: '' }, { src: 'discord', label: 'Guest' }] },
  ]);
  assert.deepEqual(frames[0].events.map((e) => e.kind), ['sources'], 'sorted by seq; unsettled words are not broadcast');
  await post([
    { seq: 4, t: T0 + 2, kind: 'change', src: 'mic', id: 'w3', w: 'friend', a: T0 + 1, b: T0 + 1.5 },
    { seq: 5, t: T0 + 2, kind: 'settle', src: 'mic', ids: ['w3'] },
    { seq: 6, t: T0 + 2, kind: 'add', src: 'discord', id: 'g1', w: 'hi', a: T0 + 2, b: T0 + 2.2 },
  ]);
  assert.equal(frames.length, 1, 'w3 settled before w1: it waits for w1, so nothing goes');
  await post([
    { seq: 7, t: T0 + 3, kind: 'settle', src: 'mic', ids: ['w1'] },
    { seq: 8, t: T0 + 3, kind: 'remove', src: 'discord', ids: ['g1'] },
    { seq: 9, t: T0 + 3, kind: 'add', src: 'discord', id: 'g2', w: 'hey', a: T0 + 2, b: T0 + 2.2 },
  ]);
  assert.deepEqual(frames.at(-1).events.map((e) => [e.kind, e.w ?? e.ids]), [['add', 'hello'], ['add', 'friend'], ['settle', ['w1', 'w3']]],
    'both of his words in spoken order, the correction already in; the guest\'s revision not sent');
  const snap = captions.connectFrame().events[0];
  assert.deepEqual(snap.words.mic.map((x) => [x.w, x.s]), [['hello', true], ['friend', true]]);
  assert.equal(snap.words.discord, undefined, 'a connecting socket gets only what viewers were sent');
  // A block cleared with a word unsettled: the word goes out, settled, before the clear.
  await post([{ seq: 10, t: T0 + 4, kind: 'clear', src: 'discord' }]);
  assert.deepEqual(frames.at(-1).events.map((e) => e.kind), ['add', 'settle', 'clear']);
  assert.equal(frames.at(-1).events[0].w, 'hey');
  assert.deepEqual(oldFold(frames), { mic: [{ id: 'w1', w: 'hello', s: true }, { id: 'w3', w: 'friend', s: true }], discord: [{ id: 'g2', w: 'hey', s: true }] },
    'a page on the older build reads every word it was sent as settled, none revised');
  await post([add(11, 'w4', 'bye', 4), { seq: 12, t: T0 + 4, kind: 'off' }]);
  assert.deepEqual(frames.at(-1).events.map((e) => e.kind), ['add', 'settle', 'off'], 'off: the unsettled word goes first');
  assert.equal(captions.connectFrame(), null, 'off: nothing for a new socket');
});

test('the settled tail is capped at 60 words per source', async (t) => {
  const { post, captions } = await boot(t);
  const evs = [];
  for (let i = 0; i < 80; i++) evs.push(add(i, `w${i}`, `w${i}`, i * 0.1));
  evs.push({ seq: 100, t: T0, kind: 'settle', src: 'mic', ids: evs.map((e) => e.id).slice(0, 75) });
  await post(evs);
  const mic = captions.connectFrame().events[0].words.mic;
  assert.equal(mic.length, 60, 'a connecting socket gets the settled words');
  assert.equal(mic[0].w, 'w15', 'the oldest settled words go first');
  await post([settle(101, ['w75', 'w76', 'w77', 'w78', 'w79'])]);
  assert.equal(captions.connectFrame().events[0].words.mic.at(-1).w, 'w79', 'the unsettled tail is never cut');
});

test('hb keeps it alive and is not broadcast; 10 s of nothing broadcasts off and clears', async (t) => {
  const { post, frames, captions } = await boot(t, { silenceMs: 150 });
  await post([add(1, 'w1', 'hello', 0), settle(2, ['w1'])]);
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 80));
    await post([{ seq: 2 + i, t: T0, kind: 'hb' }]);
  }
  assert.equal(frames.length, 1, 'keep-alives broadcast nothing');
  assert.ok(captions.connectFrame(), 'still showing after 240 ms of keep-alives');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(frames.at(-1).events, [{ kind: 'off' }]);
  assert.equal(frames.filter((f) => f.events[0].kind === 'off').length, 1, 'off once, not on every tick');
  assert.equal(captions.connectFrame(), null, 'cleared');
});

test('a socket that connects gets the current words first, on the server clock; a viewer gets the same frames', async (t) => {
  const { captions, post } = await boot(t);
  const server = http.createServer();
  const hub = createWsHub({ server, connectFrames: [() => captions.connectFrame()] });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(() => { ws.terminate(); hub.wss.close(); server.close(); });
  const got = [];
  ws.on('message', (m) => got.push(JSON.parse(m.toString())));
  await new Promise((r) => ws.on('open', r));
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!got.some((f) => f.type === 'captions'), 'nothing showing: no captions frame on connect');
  ws.terminate();

  await post([
    { seq: 1, t: T0, kind: 'sources', list: [{ src: 'mic', label: '' }] },
    add(2, 'w1', 'hello', 0),
    settle(3, ['w1']),
  ]);
  const ws2 = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  t.after(() => ws2.terminate());
  const got2 = [];
  ws2.on('message', (m) => got2.push(JSON.parse(m.toString())));
  await new Promise((r) => ws2.on('open', r));
  await new Promise((r) => setTimeout(r, 50));
  const cap = got2.find((f) => f.type === 'captions');
  assert.ok(cap, 'the snapshot reached the new socket');
  const snap = cap.events[0];
  assert.equal(snap.kind, 'snapshot');
  assert.deepEqual(snap.sources, [{ src: 'mic', label: '' }]);
  assert.equal(snap.words.mic[0].w, 'hello');
  assert.equal(typeof cap.now, 'number');
  assert.ok(Math.abs(snap.words.mic[0].a - 1_000_000_000_000) < 1000, 'a is on the server clock, not the sender\'s');
});

test('a source is any key the transcriber chooses, shown with its label; at most 8 at a time, a ninth dropped and counted', async (t) => {
  const { captions, post, frames, logs } = await boot(t, { logEveryMs: 100 });
  // A made-up rig: the streamer and a co-host, keys this server has never heard of.
  let r = await post([
    { seq: 1, t: T0, kind: 'sources', list: [{ src: 'mic', label: '' }, { src: 'co-host_2', label: 'Sam (co-host)' }] },
    add(2, 'c1', 'hiya', 0, { src: 'co-host_2' }),
    { ...settle(3, ['c1']), src: 'co-host_2' },
  ]);
  assert.deepEqual(r.body, { ok: true, applied: 3, dropped: 0 });
  assert.deepEqual(frames.at(-1).events, [
    { kind: 'sources', list: [{ src: 'mic', label: '' }, { src: 'co-host_2', label: 'Sam (co-host)' }] },
    { kind: 'add', src: 'co-host_2', id: 'c1', w: 'hiya', a: frames.at(-1).events[1].a, b: frames.at(-1).events[1].b },
    { kind: 'settle', src: 'co-host_2', ids: ['c1'] },
  ]);
  const snap = captions.connectFrame().events[0];
  assert.deepEqual(snap.sources, [{ src: 'mic', label: '' }, { src: 'co-host_2', label: 'Sam (co-host)' }], 'a new socket gets the label');
  assert.equal(snap.words['co-host_2'][0].w, 'hiya');

  // Keys that break the rule: upper case, a space, 17 characters, empty, and the two names every object already has.
  const bad = ['Mic', 'co host', 'a'.repeat(17), '', 'constructor', '__proto__'];
  r = await post(bad.map((src, i) => add(10 + i, `b${i}`, 'x', 0, { src })));
  assert.deepEqual(r.body, { ok: true, applied: 0, dropped: bad.length });
  assert.deepEqual(r = await post([{ seq: 20, t: T0, kind: 'sources', list: [{ src: 'Mic', label: '' }] }]), { status: 200, body: { ok: true, applied: 0, dropped: 1 } });

  // Six more makes eight; the ninth source at once is dropped, its neighbours in the same POST kept.
  const six = ['s3', 's4', 's5', 's6', 's7', 's8'];
  r = await post([
    ...six.flatMap((src, i) => [add(30 + i, `w${src}`, 'one', 0, { src }), { ...settle(60 + i, [`w${src}`]), src }]),
    add(40, 'n1', 'ninth', 0, { src: 's9' }), add(41, 'm2', 'still', 0), settle(42, ['m2']),
  ]);
  assert.deepEqual(r.body, { ok: true, applied: 14, dropped: 1 });
  assert.ok(!frames.at(-1).events.some((e) => e.src === 's9'), 'nothing of the ninth is broadcast');
  assert.equal(Object.keys(captions.connectFrame().events[0].words).length, 8);
  // A sources list of nine is dropped whole; one that leaves a source out makes room for another.
  const nine = ['mic', 'co-host_2', ...six, 's9'].map((src) => ({ src, label: src }));
  assert.deepEqual((await post([{ seq: 50, t: T0, kind: 'sources', list: nine }])).body, { ok: true, applied: 0, dropped: 1 });
  r = await post([{ seq: 51, t: T0, kind: 'sources', list: nine.filter((x) => x.src !== 's8') }, add(52, 'n2', 'room', 0, { src: 's9' }), { ...settle(53, ['n2']), src: 's9' }]);
  assert.deepEqual(r.body, { ok: true, applied: 3, dropped: 0 });
  assert.equal(captions.connectFrame().events[0].words.s9[0].w, 'room');

  await new Promise((res) => setTimeout(res, 250));
  const counted = logs.map((l) => /dropped (\d+) invalid event/.exec(l)).filter(Boolean).reduce((n, m) => n + Number(m[1]), 0);
  assert.equal(counted, 9, 'the bad keys, the ninth and the list of nine are in the journal\'s counts');
});

// ── translation ──────────────────────────────────────────────────────────────────────────────

/** A stand-in for the AI wrapper: the slot configured, each call answered with its usage. */
function stubAi({ enabled = true, usage = { in: 100, out: 40 }, answer = (lang, text) => `${lang}:${text}`, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    route: (slot) => ({ enabled, slot }),
    chat: (route, req) => {
      const lang = /into (.+)\.$/.exec(req.system)[1];
      calls.push({ route, req, lang, text: req.messages[0].content });
      if (fail) return Promise.reject(Object.assign(new Error('ai: x'), { code: fail }));
      return Promise.resolve({ text: answer(lang, req.messages[0].content), usage, stopReason: 'end_turn' });
    },
  };
}
const settle = (seq, ids) => ({ seq, t: T0, kind: 'settle', src: 'mic', ids });
const flush = () => new Promise((r) => setImmediate(r));
const lineFrames = (frames) => frames.flatMap((f) => f.events).filter((e) => e.kind === 'line');
/** Words added and settled in one POST: [[id, word, a(s)], ...]. */
async function speak(post, seq, list, { settled = true } = {}) {
  const evs = list.map(([id, w, a], i) => add(seq + i, id, w, a));
  if (settled) evs.push(settle(seq + list.length, list.map(([id]) => id)));
  await post(evs);
  await flush();
}

test('a line ends at a settled . ? or !, at 40 words, or at its source\'s clear; unsettled words wait', async (t) => {
  const ai = stubAi();
  const { post, want } = await boot(t, { ai });
  await want(['es']);
  await speak(post, 1, [['w1', 'Hello', 0], ['w2', 'there.', 0.4], ['w3', 'How', 1], ['w4', 'are', 1.2], ['w5', 'you?', 1.4]]);
  assert.deepEqual(ai.calls.map((c) => c.text), ['Hello there.', 'How are you?']);
  // Added but not settled: no line yet, even with its end mark.
  await speak(post, 10, [['w6', 'Not', 2], ['w7', 'yet!', 2.2]], { settled: false });
  assert.equal(ai.calls.length, 2);
  // Settled out of order: only up to the first unsettled word.
  await post([settle(20, ['w7'])]);
  await flush();
  assert.equal(ai.calls.length, 2, 'w7 settled before w6: nothing cut past an unsettled word');
  await post([settle(21, ['w6'])]);
  await flush();
  assert.deepEqual(ai.calls.map((c) => c.text).slice(2), ['Not yet!']);
  // No end mark: the source's clear ends it.
  await speak(post, 30, [['w8', 'and', 3], ['w9', 'then', 3.2]]);
  assert.equal(ai.calls.length, 3);
  await post([{ seq: 40, t: T0, kind: 'clear', src: 'mic' }]);
  await flush();
  assert.equal(ai.calls.at(-1).text, 'and then');
  // Forty settled words without an end mark make a line of their own.
  const many = Array.from({ length: 45 }, (_, i) => [`m${i}`, `word${i}`, 10 + i * 0.1]);
  await speak(post, 100, many);
  assert.equal(ai.calls.at(-1).text.split(' ').length, 40);
  assert.equal(ai.calls.length, 5, 'the five left over wait for their end');
});

test('a finished line goes to the install\'s internal sockets as its own frame, with its source and label, and never to a viewer\'s socket', async (t) => {
  const server = http.createServer();
  const hub = createWsHub({ server, isInternalUpgrade: (h) => h['x-internal'] === 'yes' });
  const { post } = await boot(t, { server, broadcast: (f) => hub.broadcast(f), sendInternal: (f) => hub.sendInternal(f) });
  const url = `ws://127.0.0.1:${server.address().port}`;
  const open = async (headers) => {
    const ws = new WebSocket(url, { headers });
    const got = [];
    ws.on('message', (m) => got.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.on('open', r));
    t.after(() => ws.terminate());
    return got;
  };
  t.after(() => hub.wss.close());
  const inside = await open({ 'x-internal': 'yes' });
  const viewer = await open({});
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(inside.some((f) => f.type === 'hello' && f.internal === true), 'premise: the first socket is internal');
  await post([{ seq: 1, t: T0, kind: 'sources', list: [{ src: 'mic', label: 'Casey' }, { src: 'browser', label: 'Video' }] }]);
  await speak(post, 2, [['w1', 'Hello', 0], ['w2', 'there.', 0.4]]);
  await new Promise((r) => setTimeout(r, 50));
  const lines = inside.filter((f) => f.type === 'live_line');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, 'Hello there.');
  assert.equal(lines[0].src, 'mic');
  assert.equal(lines[0].label, 'Casey');
  assert.ok(Math.abs(lines[0].a - 1_000_000_000_000) < 1000 && lines[0].b > lines[0].a, 'times on the server clock');
  assert.ok(viewer.some((f) => f.type === 'captions'), 'premise: the viewer does get the words themselves');
  assert.ok(!viewer.some((f) => f.type === 'live_line'), 'no live_line frame on a viewer\'s socket');
});

test('only the languages asked for in the last 2 minutes are called; none wanted = no call; English and junk are not languages to call', async (t) => {
  const ai = stubAi();
  const { post, want, setClock, clock } = await boot(t, { ai });
  await speak(post, 1, [['a1', 'Nobody', 0], ['a2', 'asked.', 0.3]]);
  assert.equal(ai.calls.length, 0, 'none wanted: no model call');
  const r = await want(['en', 'xx', 'es', 'fr', 7]);
  assert.deepEqual(r.body.taken, ['es', 'fr']);
  assert.equal((await want(['es'], 'wrong')).status, 401, 'web presents the secret');
  await speak(post, 10, [['b1', 'Two', 1], ['b2', 'please.', 1.3]]);
  assert.deepEqual(ai.calls.map((c) => c.lang).sort(), ['French', 'Spanish']);
  // Spanish asked again a minute later; French not.
  setClock(clock() + 60_000);
  await want(['es']);
  setClock(clock() + 61_000);
  await speak(post, 20, [['c1', 'Only', 2], ['c2', 'one.', 2.3]]);
  assert.deepEqual(ai.calls.slice(2).map((c) => c.lang), ['Spanish'], 'French expired after 2 minutes');
  setClock(clock() + 60_000);
  await speak(post, 30, [['d1', 'Gone', 3], ['d2', 'now.', 3.3]]);
  assert.equal(ai.calls.length, 3, 'Spanish expired too');
});

test('a price unset: no model call, languages wanted and the slot configured; the card is told', async (t) => {
  for (const values of [{}, { 'captions.translatePriceInPerM': 0.2 }, { 'captions.translatePriceOutPerM': 0.8 }, { 'captions.translatePriceInPerM': 0, 'captions.translatePriceOutPerM': 0.8 }]) {
    const ai = stubAi();
    const { post, want, spend } = await boot(t, { ai, config: { get: (k) => values[k] } });
    await want(['es']);
    await speak(post, 1, [['a1', 'Hola.', 0]]);
    assert.equal(ai.calls.length, 0, JSON.stringify(values));
    assert.equal((await spend()).priced, false);
  }
  const { spend } = await boot(t, { ai: stubAi() });
  assert.equal((await spend()).priced, true, 'premise: both set');
});

test('the slot not configured: no call', async (t) => {
  const ai = stubAi({ enabled: false });
  const { post, want } = await boot(t, { ai });
  await want(['de']);
  await speak(post, 1, [['a1', 'Hallo.', 0]]);
  assert.equal(ai.calls.length, 0);
});

test('the line frame: lang, src, the first word\'s start and the last word\'s end on the server clock, the translation', async (t) => {
  const ai = stubAi();
  const { post, want, frames } = await boot(t, { ai });
  await want(['pt']);
  await speak(post, 1, [['w1', 'Good', 5], ['w2', 'evening.', 5.4]]);
  const adds = frames.flatMap((f) => f.events).filter((e) => e.kind === 'add');
  const lines = frames.filter((f) => f.events.some((e) => e.kind === 'line'));
  assert.equal(lines.length, 1);
  assert.equal(typeof lines[0].now, 'number');
  assert.equal(lines[0].type, 'captions');
  assert.deepEqual(lines[0].events, [{ kind: 'line', lang: 'pt', src: 'mic', a: adds[0].a, b: adds[1].b, text: 'Portuguese (Brazil):Good evening.' }]);
  assert.match(ai.calls[0].req.system, /Output only the translation/, 'the slot\'s default prompt');
});

test('the minute\'s log line counts the translated lines sent per language, never their words; a minute with none logs nothing', async (t) => {
  const ai = stubAi({ answer: (lang, text) => (lang === 'French' && /Third/.test(text) ? '' : `${lang}:${text}`) });
  const { post, want, logs } = await boot(t, { ai, logEveryMs: 150 });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!logs.some((l) => /translated/.test(l)), 'nothing translated: no line');
  await want(['es', 'fr']);
  await speak(post, 1, [['a1', 'First', 0], ['a2', 'secret.', 0.3]]);
  await speak(post, 10, [['b1', 'Second', 1], ['b2', 'secret.', 1.3]]);
  await speak(post, 20, [['c1', 'Third', 2], ['c2', 'secret.', 2.3]]);
  await new Promise((r) => setTimeout(r, 200));
  const counted = logs.filter((l) => /translated/.test(l));
  assert.deepEqual(counted, ['[captions] translated es=3 fr=2 line(s) sent in the last minute'], 'a refused French line is not counted');
  assert.ok(!logs.some((l) => /secret|First/.test(l)), 'no word in the journal');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(logs.filter((l) => /translated/.test(l)).length, 1, 'the next minute, with none, logs nothing');
});

test('a failed or refused call drops that line for viewers and logs no text; the original words still flow', async (t) => {
  const ai = stubAi({ fail: 'timeout' });
  const { post, want, frames, logs } = await boot(t, { ai });
  await want(['es']);
  await speak(post, 1, [['w1', 'Private', 0], ['w2', 'words.', 0.3]]);
  assert.equal(ai.calls.length, 1);
  assert.deepEqual(lineFrames(frames), []);
  assert.ok(frames.flatMap((f) => f.events).some((e) => e.kind === 'add' && e.w === 'Private'), 'the original was broadcast');
  const refusing = stubAi({ answer: () => '' });
  const b = await boot(t, { ai: refusing });
  await b.want(['es']);
  await speak(b.post, 1, [['w1', 'Hello.', 0]]);
  assert.deepEqual(lineFrames(b.frames), [], 'an empty answer shows nothing');
  assert.ok(![...logs, ...b.logs].some((l) => /Private|words|Hello/.test(l)), 'no word in the journal');
});

test('the cap: at its cost translation stops, ONE alarm, the original goes on; the stream\'s start resets it', async (t) => {
  // Each call: 1,000,000 in at $0.30/M + 0 out = $0.30; the cap is $1.00 → the 4th call crosses it.
  const ai = stubAi({ usage: { in: 1_000_000, out: 0 } });
  const alarms = [];
  const values = { 'captions.translateCapUsd': 1, 'captions.translatePriceInPerM': 0.3, 'captions.translatePriceOutPerM': 1 };
  const { post, want, frames, captions, spend } = await boot(t, { ai, config: { get: (k) => values[k] }, notify: (...a) => alarms.push(a) });
  await want(['es']);
  for (let i = 0; i < 6; i++) await speak(post, 10 * (i + 1), [[`w${i}`, `Line${i}.`, i]]);
  assert.equal(ai.calls.length, 4, 'three calls under the cap, the fourth crosses it, then none');
  assert.equal(alarms.length, 1, 'one alarm');
  assert.equal(alarms[0][0], 'captions.translate.cap');
  assert.ok(!/Line/.test(alarms[0].join(' ')), 'no word in the alarm');
  const s = await spend();
  assert.equal(s.capped, true);
  assert.equal(s.capUsd, 1);
  assert.ok(Math.abs(s.spentUsd - 1.2) < 1e-9);
  assert.ok(frames.flatMap((f) => f.events).some((e) => e.kind === 'add' && e.w === 'Line5.'), 'the original words still flow past the cap');
  captions.resetSpend();
  await speak(post, 100, [['n1', 'Again.', 10]]);
  assert.equal(ai.calls.length, 5, 'a new stream translates again');
  assert.equal((await spend()).capped, false);
  assert.equal(alarms.length, 1);
});

test('every frame and the connect frame say whether translation is set up (both prices), so the player offers the languages only then', async (t) => {
  const values = { ...PRICED };
  const { post, frames, captions } = await boot(t, { config: { get: (k) => values[k] } });
  await speak(post, 1, [['w1', 'Hello.', 0]]);
  assert.ok(frames.length > 0);
  assert.ok(frames.every((f) => f.translated === true), 'priced');
  assert.equal(captions.connectFrame().translated, true);
  delete values['captions.translatePriceOutPerM'];
  await speak(post, 10, [['w2', 'Again.', 2]]);
  assert.equal(frames.at(-1).translated, false, 'one price unset: nothing is translated');
  assert.equal(captions.connectFrame().translated, false);
});

test('the languages: by default English as spoken and the four translations; spoken Spanish into English and Italian is offered so, and never translated into Spanish', async (t) => {
  const plain = await boot(t);
  await speak(plain.post, 1, [['w1', 'Hello.', 0]]);
  assert.deepEqual(plain.frames.at(-1).langs, ['en', 'es', 'pt', 'fr', 'de'], 'the defaults: today\'s menu and order');
  assert.deepEqual(plain.captions.connectFrame().langs, ['en', 'es', 'pt', 'fr', 'de']);

  const ai = stubAi();
  const values = { ...PRICED, 'captions.spokenLanguage': 'es', 'captions.translateLanguages': ['it', 'es', 'en'] };
  const { post, want, frames, captions } = await boot(t, { ai, config: { get: (k) => values[k] } });
  await speak(post, 1, [['a1', 'Hola.', 0]]);
  assert.deepEqual(frames.at(-1).langs, ['es', 'en', 'it'], 'the spoken language first, then the menu\'s order; Spanish never a target');
  assert.deepEqual(captions.connectFrame().langs, ['es', 'en', 'it']);
  const r = await want(['es', 'en', 'it', 'de']);
  assert.deepEqual(r.body.taken, ['en', 'it'], 'no Spanish-to-Spanish translation; a language not chosen is not taken');
  await speak(post, 10, [['b1', 'Buenas', 1], ['b2', 'noches.', 1.3]]);
  assert.deepEqual(ai.calls.map((c) => c.lang).sort(), ['English', 'Italian']);
});

test('the Doctor\'s fact: whether the token is set, when the transcriber was last heard, and since when this process listens', async (t) => {
  const { post, spend, setClock, clock } = await boot(t);
  const up = clock();
  let s = await spend();
  assert.deepEqual([s.token, s.heardAt, s.upSince], [true, null, up]);
  assert.equal((await post([], { auth: 'Bearer wrong' })).status, 401);
  assert.equal((await spend()).heardAt, null, 'a refused post is not the transcriber heard');
  setClock(up + 5000);
  assert.equal((await post([])).status, 200);
  s = await spend();
  assert.equal(s.heardAt, up + 5000, 'a keep-alive is heard too');
  assert.equal(s.heardFrom, up + 5000, 'the first post starts the run');
  // Every 5 s for ten minutes: one run, from its first post to its last.
  for (let ms = 10_000; ms <= 605_000; ms += 5000) { setClock(up + ms); await post([]); }
  s = await spend();
  assert.deepEqual([s.heardFrom, s.heardAt], [up + 5000, up + 605_000]);
  // Over a minute of silence: the next post starts a new run.
  setClock(up + 605_000 + 61_000);
  await post([]);
  s = await spend();
  assert.deepEqual([s.heardFrom, s.heardAt], [up + 666_000, up + 666_000]);
  const none = await boot(t, { token: null });
  assert.equal((await none.spend()).token, false, 'no token: every post is refused');
});

test('a transcriber\'s snapshot does not translate what it had already settled', async (t) => {
  const ai = stubAi();
  const { post, want } = await boot(t, { ai });
  await want(['es']);
  await post([{ seq: 1, t: T0, kind: 'snapshot', sources: [], words: { mic: [{ id: 'o1', w: 'Old.', a: T0, b: T0 + 0.2, s: true }, { id: 'o2', w: 'new', a: T0 + 1, b: T0 + 1.2, s: false }] } }]);
  await post([add(2, 'o3', 'words.', 1.5), settle(3, ['o2', 'o3'])]);
  await flush();
  assert.deepEqual(ai.calls.map((c) => c.text), ['new words.']);
});
