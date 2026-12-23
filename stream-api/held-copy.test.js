// A site line whose Twitch copy Twitch's AutoMod held, then a mod ALLOWED (task 59).
//
// What ran on prod (2026-10-18 → 11-10, 27 such lines): Twitch posts the allowed copy ~0.1 s after
// the Allow, under a NEW Twitch message id and from the sender's own Twitch account. Its echo came
// back to /chat and was either swallowed by the 60 s send-to-all window (24 lines: the copy was out,
// but nothing recorded it, so a later site delete could not reach it and every count read "missed")
// or, when the Allow came after the window (3 lines, 105–207 s), shown on the site as a SECOND line.
//
// The fix: the resolve route arms stream-api with the held line just before it asks Twitch to
// allow it (POST /chat/echo-copies with a `heldCopy`, the route that already
// registers a copy's id — no new route). The arm is read from the durable held row, so it survives a
// restart of either process; the echo that matches it (platform + the sender's platform account +
// the text) is suppressed whatever the hold's age and recorded in site.chat_message_platform_copies
// with the id Twitch gave it — exactly once. A deny never arms; an Allow Twitch refused cancels.
//
// The real routes in-process with an injected pool (no Postgres, no platform, no money endpoint).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createChat } = require('./chat.js');

async function harness(t) {
  const quiet = console.log;
  console.log = () => {};
  t.after(() => { console.log = quiet; });
  const logged = [];
  const copies = [];
  const pool = {
    query: async (sql, params) => {
      if (/INSERT INTO site\.chat_message_platform_copies/.test(sql)) { copies.push(params); return { rows: [] }; }
      if (/INSERT INTO site\.chat_messages/.test(sql)) return { rows: [{ id: 9001 }] };
      if (/INSERT INTO stream\.chat_log/.test(sql)) { logged.push(params); return { rows: [{ id: 77, user_id: 'u1' }] }; }
      return { rows: [] };
    },
  };
  const start = async () => {
    // A fresh createChat is a fresh process: nothing in memory from before.
    const chat = createChat({
      pool,
      resolveOrCreate: async (_platform, userId) => `canon-${userId}`,
      resolveCanonical: async () => null,
      pollEngine: { active: () => false },
      msgBuffer: [],
      broadcast: () => {},
      bufferPush: () => {},
    });
    const app = express();
    app.use(express.json());
    chat.registerChatRoutes(app, {
      requireInternal: (_req, _res, next) => next(),
      wrap: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
    });
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    return (p, b) => fetch(base + p, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify(b),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  };
  return { start, logged, copies };
}

const HELD = { nativeMsgId: 212023, heldCopy: { platform: 'twitch', platformUserId: '55512345', message: 'held words here' } };
const held = (over) => ({ ...HELD, heldCopy: { ...HELD.heldCopy, ...over } });
const echo = (over = {}) => ({
  platform: 'twitch', userId: '55512345', username: 'casey', message: 'held words here',
  platformMsgId: 'twitch-new-id-1', ...over,
});

test('an allowed held copy that arrives long after the send is recorded as the copy, never shown twice (the defect)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const h = await harness(t);
  const post = await h.start();

  // The site line went out to everyone; Twitch held its copy (no id came back).
  await post('/chat/native', {
    matrixId: '@casey:site.test', username: 'Casey', message: 'held words here',
    allSend: true, canonicalId: 'canon-55512345', expectedEchoes: 1, expectedPlatforms: ['twitch'],
    senderPlatformIds: { twitch: '55512345' },
  });
  // The mod allows it after three and a half minutes — past every send-time window.
  t.mock.timers.tick(207_000);
  const armed = await post('/chat/echo-copies', HELD);
  assert.equal(armed.status, 202, 'stream-api takes the arm');

  const before = h.logged.length;
  const r = await post('/chat', echo());
  assert.equal(r.body?.suppressed, true, 'the copy Twitch posted on Allow is not a new site line');
  assert.equal(r.body?.id, 212023, 'it answers as the site line it copies');
  assert.equal(h.logged.length, before, 'no second chat_log row');
  assert.deepEqual(h.copies, [[212023, 'twitch', 'twitch-new-id-1']], 'the copy is recorded with the id Twitch gave it');
});

test('a held copy survives a restart: the arm is made at Allow time from the held row, not from the send', async (t) => {
  const h = await harness(t);
  // The send happened in a process that is gone; this one never saw it.
  const post = await h.start();
  assert.equal((await post('/chat/echo-copies', HELD)).status, 202);
  const r = await post('/chat', echo());
  assert.equal(r.body?.suppressed, true);
  assert.deepEqual(h.copies, [[212023, 'twitch', 'twitch-new-id-1']]);
});

test('retry: an Allow pressed twice arms twice, and the copy is still taken and recorded exactly once', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', HELD);
  await post('/chat/echo-copies', HELD);
  assert.equal((await post('/chat', echo())).body?.suppressed, true);
  // The same person typing the same words again on Twitch is a real new line.
  const before = h.logged.length;
  const again = await post('/chat', echo({ platformMsgId: 'twitch-new-id-2' }));
  assert.ok(!again.body?.suppressed, 'a second identical line is theirs, not a copy');
  assert.equal(h.logged.length, before + 1);
  assert.equal(h.copies.length, 1, 'one copy row');
});

test('a cancelled arm (Twitch refused the Allow, or the hold expired) swallows nothing', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', HELD);
  assert.equal((await post('/chat/echo-copies', { ...HELD, cancel: true })).status, 202);
  const before = h.logged.length;
  const r = await post('/chat', echo());
  assert.ok(!r.body?.suppressed);
  assert.equal(h.logged.length, before + 1);
  assert.equal(h.copies.length, 0);
});

test('an arm is narrow: another account, another platform or other words are not taken; it ends after 30 s', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', HELD);
  for (const other of [
    echo({ userId: '999', username: 'viewer' }),
    echo({ platform: 'kick', userId: '55512345' }),
    echo({ message: 'different words' }),
  ]) {
    const before = h.logged.length;
    const r = await post('/chat', other);
    assert.ok(!r.body?.suppressed, `${other.platform}/${other.userId}/${other.message} is a real line`);
    assert.equal(h.logged.length, before + 1);
  }
  t.mock.timers.tick(31_000);
  const before = h.logged.length;
  const late = await post('/chat', echo());
  assert.ok(!late.body?.suppressed, 'an arm older than 30 s has lapsed');
  assert.equal(h.logged.length, before + 1);
  assert.equal(h.copies.length, 0);
});

test('a malformed arm is refused', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  for (const bad of [
    { heldCopy: HELD.heldCopy }, { ...HELD, nativeMsgId: 'x' }, { ...HELD, nativeMsgId: 1.5 },
    { ...HELD, heldCopy: 'x' }, held({ platform: '' }), held({ platformUserId: '' }), held({ message: '' }),
    held({ platform: 'native' }), held({ platformUserId: 7 }),
  ]) {
    assert.equal((await post('/chat/echo-copies', bad)).status, 400, JSON.stringify(bad));
  }
});

// ── Two lines out at once with the same words on the platform ────────────────
// The sender's browser queues its copies, so two lines (`||one|| hi`, `||two|| hi`) can be armed
// before the first copy lands. Each copy belongs to its own line, or a delete reaches the wrong one.
const armOf = (nativeMsgId, message = 'held words here') => ({ ...held({ message }), nativeMsgId });
const landed = (n) => echo({ platformMsgId: `twitch-new-id-${n}` });

test('two lines with the same words: each copy is recorded for its own line, in the order sent', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', armOf(1));
  await post('/chat/echo-copies', armOf(2, 'Held  WORDS here'));
  assert.equal((await post('/chat', landed(1))).body?.id, 1);
  assert.equal((await post('/chat', landed(2))).body?.id, 2);
  assert.deepEqual(h.copies, [[1, 'twitch', 'twitch-new-id-1'], [2, 'twitch', 'twitch-new-id-2']]);
  assert.ok(!(await post('/chat', landed(3))).body?.suppressed, 'a third is a new line');
});

test('the first copy failed: the next one to land is the second line\'s', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', armOf(1));
  await post('/chat/echo-copies', armOf(2));
  assert.equal((await post('/chat/echo-copies', { nativeMsgId: 1, heldCopyFailed: true })).status, 202);
  await post('/chat', landed(1));
  // "Failed" can be a timeout whose copy landed after all: it is still known, after the others.
  await post('/chat', landed(2));
  assert.deepEqual(h.copies, [[2, 'twitch', 'twitch-new-id-1'], [1, 'twitch', 'twitch-new-id-2']]);
  assert.equal((await post('/chat/echo-copies', { nativeMsgId: 'x', heldCopyFailed: true })).status, 400);
});

test('a moderator allows a line whose copy was reported failed: it is taken as that line\'s again', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  for (const n of [1, 2]) {
    await post('/chat/echo-copies', armOf(n));
    await post('/chat/echo-copies', { nativeMsgId: n, heldCopyFailed: true });
  }
  await post('/chat/echo-copies', armOf(2));
  await post('/chat', landed(1));
  assert.deepEqual(h.copies, [[2, 'twitch', 'twitch-new-id-1']]);
});

test('a cancel takes back its own line only, and a line armed under two texts is taken once', async (t) => {
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', armOf(1));
  await post('/chat/echo-copies', armOf(2));
  await post('/chat/echo-copies', { ...armOf(1), cancel: true });
  // A reply: the words alone, and with the "@name " Twitch may add.
  await post('/chat/echo-copies', armOf(2, '@sam held words here'));
  await post('/chat/echo-copies', armOf(3, '@sam held words here'));
  await post('/chat', landed(1));
  await post('/chat', echo({ message: '@sam held words here', platformMsgId: 'twitch-new-id-2' }));
  assert.deepEqual(h.copies, [[2, 'twitch', 'twitch-new-id-1'], [3, 'twitch', 'twitch-new-id-2']]);
});

test('the first line\'s time is over: the copy that lands is the second line\'s', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const h = await harness(t);
  const post = await h.start();
  await post('/chat/echo-copies', armOf(1));
  t.mock.timers.tick(20_000);
  await post('/chat/echo-copies', armOf(2));
  t.mock.timers.tick(11_000);
  await post('/chat', landed(1));
  assert.deepEqual(h.copies, [[2, 'twitch', 'twitch-new-id-1']]);
});
