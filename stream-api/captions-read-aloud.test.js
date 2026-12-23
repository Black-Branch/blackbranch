// A chat message the streamer reads aloud, through the real modules: the transcriber's POST on the
// real captions route (captions.js), the chat buffer as ws-hub keeps it, and the highlight in the
// real chat-mod.js. The `spotlight` frame, the `quote` events in the frame and in the POST's answer,
// `to` moving on, the closing word, the withdrawal, a clicked pick standing, the 30 s end, the switch.
// Made-up lines only.
//
// Run: node --test captions-read-aloud.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createCaptions, captionsBodyLimit } = require('./captions');
const { registerChatMod } = require('./chat-mod');

const TOKEN = 'read-aloud-test-token';
const NOW = 1_000_000_000_000;
const T0 = 1_000_000_000; // the sender's clock, epoch s
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function boot(t, { settings = {}, autoMs = 30_000 } = {}) {
  const frames = [];
  const buffer = [];
  const config = { get: (k) => settings[k] };
  const broadcast = (f) => frames.push(f);
  const modApp = { routes: {}, post(path, ...h) { this.routes[path] = h[h.length - 1]; } };
  const chatMod = registerChatMod(modApp, {
    pool: { query: async () => ({ rows: [] }) }, msgBuffer: buffer, broadcast, redactBuffered: (b) => { b.deleted = true; b.message = ''; },
    touchBuffered: () => {}, requireInternal: (q, s, n) => n(), wrap: (fn) => fn, config, spotlightAutoMs: autoMs, log: { log() {}, warn() {} },
  });
  const captions = createCaptions({
    broadcast, now: () => NOW, log: { log() {}, warn() {} }, token: TOKEN, config,
    messages: () => buffer, onRecognised: (platform, messageId) => chatMod.autoSpotlight({ platform, messageId }),
  });
  const app = express();
  app.use('/captions/events', captionsBodyLimit);
  app.use(express.json());
  captions.start();
  captions.registerRoutes(app, { wrap, requireSecret: (q, s, n) => n(), requireInternal: (q, s, n) => n() });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { captions.stop(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let seq = 0;
  const post = async (events) => {
    const res = await fetch(`${base}/captions/events`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(events.map((e) => ({ seq: ++seq, t: T0, ...e }))),
    });
    return res.json();
  };
  const click = async (spotlight) => { const res = { json() {}, status() { return this; } }; await modApp.routes['/chat/spotlight']({ body: { spotlight } }, res); };
  const chat = (id, message, extra = {}) => buffer.push({ type: 'message', platform: 'twitch', id, username: 'casey', message, ts: NOW - 4000, ...extra });
  const quotesSent = () => frames.filter((f) => f.type === 'captions').flatMap((f) => f.events.filter((e) => e.kind === 'quote'));
  const spots = () => frames.filter((f) => f.type === 'spotlight').map((f) => f.spotlight);
  return { post, click, chat, frames, quotesSent, spots, captions, chatMod, buffer };
}

/** His words as add events; numeric ids, as a sender may send them. */
const say = (from, text) => text.split(' ').map((w, i) => ({ kind: 'add', src: 'mic', id: from + i, w, a: T0, b: T0 + 0.2 }));

test('a message read aloud: the spotlight frame as a click makes it, the quote in the frame and in the answer', async (t) => {
  const h = await boot(t);
  h.chat('c1', 'Purple giraffes dance slowly at midnight');
  const first = await h.post(say(1, 'oh'));
  assert.deepEqual(Object.keys(first).sort(), ['applied', 'dropped', 'ok'], 'nothing recognised: no `events` in the answer');
  const res = await h.post(say(2, 'purple giraffes dance'));
  assert.deepEqual(res.events, [{ kind: 'quote', src: 'mic', q: res.events[0].q, from: 2, to: 4 }], 'ids as sent: numbers stay numbers');
  assert.equal(typeof res.events[0].q, 'string');
  assert.deepEqual(h.spots(), [{ platform: 'twitch', messageId: 'c1' }], 'exactly the click\'s frame');
  assert.equal(h.quotesSent().length, 0, 'viewers have none of its words yet: the quote waits');
  await h.post([{ kind: 'settle', src: 'mic', ids: [1, 2, 3, 4] }]);
  const frame = h.frames.filter((f) => f.type === 'captions').at(-1);
  assert.deepEqual(frame.events.map((e) => e.kind), ['add', 'add', 'add', 'add', 'settle', 'quote'], 'in the same frame as the words it quotes');
  assert.deepEqual(frame.events.at(-1), { kind: 'quote', src: 'mic', q: res.events[0].q, from: '2', to: '4' });
  const connect = h.captions.connectFrame();
  assert.deepEqual(connect.events.map((e) => e.kind), ['snapshot', 'quote'], 'a connecting socket gets the quote after the snapshot');
});

test('to moves on with each next word of the message (one or two skipped too); another word ends it, nothing sent', async (t) => {
  const h = await boot(t);
  h.chat('c1', 'Purple giraffes dance slowly at midnight under moons');
  const { events: [q] } = await h.post(say(1, 'purple giraffes dance'));
  assert.deepEqual((await h.post(say(4, 'slowly'))).events, [{ kind: 'quote', src: 'mic', q: q.q, from: 1, to: 4 }]);
  assert.deepEqual((await h.post(say(5, 'midnight'))).events, [{ kind: 'quote', src: 'mic', q: q.q, from: 1, to: 5 }], '"at" skipped');
  const closing = await h.post(say(6, 'wow under'));
  assert.equal(closing.events, undefined, 'a word that does not follow: nothing sent');
  assert.equal(h.quotesSent().length, 0, 'none of its words has reached viewers');
  assert.equal((await h.post(say(8, 'moons'))).events, undefined, 'closed: a later word of the message does not reopen it');
  await h.post([{ kind: 'settle', src: 'mic', ids: [1, 2, 3, 4, 5, 6, 7, 8] }]);
  assert.deepEqual(h.quotesSent(), [{ kind: 'quote', src: 'mic', q: q.q, from: '1', to: '5' }], 'viewers get it once, where it ended');
});

test('a tail rewrite: the first word removed withdraws the quote; the last removed moves `to` back', async (t) => {
  const h = await boot(t);
  h.chat('c1', 'Purple giraffes dance slowly at midnight');
  const { events: [q] } = await h.post(say(1, 'purple giraffes dance slowly'));
  await h.post([{ kind: 'settle', src: 'mic', ids: [1, 2, 3] }]);
  assert.equal(h.quotesSent().length, 0, 'its last word has not reached viewers: it waits');
  const back = await h.post([{ kind: 'remove', src: 'mic', ids: [4] }]);
  assert.deepEqual(back.events, [{ kind: 'quote', src: 'mic', q: q.q, from: 1, to: 3 }]);
  assert.deepEqual(h.quotesSent(), [{ kind: 'quote', src: 'mic', q: q.q, from: '1', to: '3' }], 'moved back onto words viewers have: it goes');
  assert.deepEqual(h.captions.connectFrame().events.map((e) => e.kind), ['snapshot', 'quote']);
  const gone = await h.post([{ kind: 'remove', src: 'mic', ids: [1] }]);
  assert.deepEqual(gone.events, [{ kind: 'quote', src: 'mic', q: q.q, from: null, to: null }]);
  assert.deepEqual(h.quotesSent().at(-1), { kind: 'quote', src: 'mic', q: q.q, from: null, to: null }, 'viewers held it: the withdrawal goes');
  assert.deepEqual(h.captions.connectFrame().events.map((e) => e.kind), ['snapshot'], 'withdrawn: not in the connect frame');
  // A quote withdrawn before any of its words reached viewers is never sent at all.
  h.chat('c2', 'Orange llamas sing loudly tonight');
  assert.equal((await h.post(say(10, 'orange llamas sing'))).events.length, 1, 'premise: recognised');
  assert.equal((await h.post([{ kind: 'remove', src: 'mic', ids: [10] }])).events[0].from, null, 'premise: withdrawn');
  await h.post([{ kind: 'settle', src: 'mic', ids: [2, 3, 11, 12] }]);
  assert.equal(h.quotesSent().length, 2);
});

test('a quote sent by the transcriber is dropped like any unknown kind', async (t) => {
  const h = await boot(t);
  const res = await h.post([{ kind: 'quote', src: 'mic', q: 'x', from: 1, to: 2 }]);
  assert.equal(res.dropped, 1);
  assert.equal(h.quotesSent().length, 0);
});

test('his click wins: a clicked pick is not replaced; a click replaces an automatic one', async (t) => {
  const h = await boot(t);
  h.chat('c1', 'Purple giraffes dance slowly');
  h.chat('c2', 'Orange llamas sing loudly');
  await h.click({ platform: 'twitch', messageId: 'c9' });
  const res = await h.post(say(1, 'purple giraffes dance'));
  assert.equal(res.events.length, 1, 'the quote still goes: the marks are on both');
  assert.deepEqual(h.spots(), [{ platform: 'twitch', messageId: 'c9' }], 'the clicked pick stands');
  await h.click(null);
  await h.post(say(10, 'orange llamas sing'));
  assert.deepEqual(h.spots().at(-1), { platform: 'twitch', messageId: 'c2' });
  await h.click({ platform: 'twitch', messageId: 'c1' });
  assert.deepEqual(h.spots().at(-1), { platform: 'twitch', messageId: 'c1' });
});

test('an automatic highlight ends by itself after 30 s, unless something replaced it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await boot(t);
  h.chat('c1', 'Purple giraffes dance slowly');
  await h.post(say(1, 'purple giraffes dance'));
  t.mock.timers.tick(29_999);
  assert.equal(h.spots().length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(h.spots(), [{ platform: 'twitch', messageId: 'c1' }, null]);
  h.chat('c2', 'Orange llamas sing loudly');
  await h.post(say(10, 'orange llamas sing'));
  await h.click({ platform: 'twitch', messageId: 'c7' });
  t.mock.timers.tick(30_000);
  assert.deepEqual(h.spots().at(-1), { platform: 'twitch', messageId: 'c7' }, 'a click after it: the timer does not take the click down');
});

test('the switch off: no recognition, no highlight, no quote; the highlight switched off: the quote but no highlight', async (t) => {
  const off = await boot(t, { settings: { 'captions.readAloud': false } });
  off.chat('c1', 'Purple giraffes dance slowly');
  assert.equal((await off.post(say(1, 'purple giraffes dance'))).events, undefined);
  assert.deepEqual(off.spots(), []);
  assert.equal(off.quotesSent().length, 0);
  const dark = await boot(t, { settings: { 'chat.spotlight.off': true } });
  dark.chat('c1', 'Purple giraffes dance slowly');
  assert.equal((await dark.post(say(1, 'purple giraffes dance'))).events.length, 1);
  assert.deepEqual(dark.spots(), []);
});

test('never a deleted, encrypted, system or too old line', async (t) => {
  const h = await boot(t);
  h.chat('c1', 'Purple giraffes dance slowly', { deleted: true });
  h.chat('c2', 'Purple giraffes dance slowly', { encrypted: true });
  h.chat('c3', 'Purple giraffes dance slowly', { platform: 'system', system: 'sub' });
  h.chat('c4', 'Purple giraffes dance slowly', { ts: NOW - 90_001 });
  assert.equal((await h.post(say(1, 'purple giraffes dance'))).events, undefined);
  assert.deepEqual(h.spots(), []);
});

test('a change to a word inside a held quote never recognises again there: an older line sharing the opening is not picked', async (t) => {
  const h = await boot(t);
  h.chat('old', 'Purple giraffes dance tonight', { ts: NOW - 30_000 });
  h.chat('new', 'Purple giraffes dance forever', { ts: NOW - 3000 });
  await h.post(say(1, 'purple giraffes dance'));
  const again = await h.post([{ kind: 'change', src: 'mic', id: 3, w: 'dance', a: T0, b: T0 + 0.3 }]);
  assert.equal(again.events, undefined, 'no second quote');
  assert.deepEqual(h.spots(), [{ platform: 'twitch', messageId: 'new' }], 'the highlight stays on the newer line');
});

test('several words in one POST: the rule runs at each, and the newer of two messages wins', async (t) => {
  const h = await boot(t);
  h.chat('old', 'Purple giraffes dance tonight', { ts: NOW - 30_000 });
  h.chat('new', 'Purple giraffes dance forever', { ts: NOW - 3000 });
  const res = await h.post(say(1, 'purple giraffes dance okay then'));
  assert.deepEqual(res.events.map((e) => [e.from, e.to]), [[1, 3]], 'recognised at its third word though the POST went on');
  assert.deepEqual(h.spots(), [{ platform: 'twitch', messageId: 'new' }]);
});
