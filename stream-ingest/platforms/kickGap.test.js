// Kick chat after a gap (platforms/kick.js fillKickGap): what was said while the socket was gone is
// read back from Kick's history route and stored as caught-up. Against a recorded, MADE-UP history
// answer in Kick's shape ({ data: { messages[25], cursor } }, newest first, `?cursor=` the next older
// page, no overlap):
//   • pages back until a page reaches the gap's start, oldest first, only what was said in the gap;
//   • at most the page cap;
//   • a message the socket already delivered is dropped, and none is sent twice;
//   • only chat (message, reply) — anything else in the history is not a chat line;
//   • through the real pipeline: the line reaches stream-api's /chat with `caughtUp` and its own time,
//     and nothing reacts to it — a caught-up command is not run.
//
// Run: node --test platforms/kickGap.test.js
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.STREAM_API_URL = 'http://stream-api.site.test';
delete process.env.ENABLE_COMMANDS;

const { fillKickGap } = await import('./kick.js');
const { processMessage } = await import('../lib/pipeline.js');

const T0 = Date.parse('2026-12-01T03:00:00Z');
/** 100 made-up messages, one every 10 s from T0; newest first in pages of 25. */
const ALL = Array.from({ length: 100 }, (_, i) => ({
  id: `m-${i}`, chat_id: 1, user_id: 500 + (i % 3), content: `line ${i}`, type: 'message', metadata: {},
  sender: { id: 500 + (i % 3), slug: `viewer${i % 3}`, username: `Viewer${i % 3}`, identity: { color: '#00ff00', badges: [] } },
  created_at: new Date(T0 + i * 10_000).toISOString().replace('.000Z', 'Z'),
})).reverse();
function history() {
  const asked = [];
  const fetchPage = async (channelId, cursor) => {
    asked.push(cursor);
    const start = cursor ? Number(cursor) : 0;
    const messages = ALL.slice(start, start + 25);
    return { data: { messages, cursor: start + 25 < ALL.length ? String(start + 25) : null } };
  };
  return { asked, fetchPage };
}
const at = (i) => T0 + i * 10_000;

test('pages back to the gap start and stores only the gap, oldest first, caught-up with its own time', async () => {
  const h = history();
  const got = [];
  // The gap: from message 40 to message 89 (the socket came back at 89's second).
  const r = await fillKickGap({ channelId: '42', from: at(40), to: at(89), seen: new Set(), sink: (m) => got.push(m), channelSlug: 'host', fetchPage: h.fetchPage });
  assert.deepEqual(h.asked, [null, '25', '50'], 'three pages: the third reaches message 40');
  assert.equal(r.reached, true);
  assert.equal(r.stored, 50);
  assert.deepEqual(got.map((m) => m.message), Array.from({ length: 50 }, (_, i) => `line ${40 + i}`));
  for (const m of got) {
    assert.equal(m.caughtUp, true);
    assert.equal(m.platform, 'kick');
  }
  assert.equal(got[0].at, new Date(at(40)).toISOString());
  assert.equal(got[0].platformMsgId, 'm-40');
});

test('the page cap stops the read; what it read is still stored', async () => {
  const h = history();
  const got = [];
  const r = await fillKickGap({ channelId: '42', from: at(0), to: at(99), seen: new Set(), sink: (m) => got.push(m), channelSlug: 'host', fetchPage: h.fetchPage, maxPages: 2 });
  assert.equal(h.asked.length, 2);
  assert.equal(r.reached, false);
  assert.equal(got.length, 50);
});

test('a line the socket delivered is dropped; a second read-back sends nothing again; non-chat types are skipped', async () => {
  const seen = new Set(['m-95', 'm-97']);
  const real = history();
  const odd = { ...ALL[1], type: 'celebration' }; // m-98, not a chat line
  const fetchPage = async (c, cursor) => {
    const p = await real.fetchPage(c, cursor);
    return { data: { ...p.data, messages: p.data.messages.map((m) => (m.id === 'm-98' ? odd : m)) } };
  };
  const got = [];
  await fillKickGap({ channelId: '42', from: at(94), to: at(99), seen, sink: (m) => got.push(m), channelSlug: 'host', fetchPage });
  assert.deepEqual(got.map((m) => m.platformMsgId), ['m-94', 'm-96', 'm-99']);
  const again = [];
  await fillKickGap({ channelId: '42', from: at(94), to: at(99), seen, sink: (m) => again.push(m), channelSlug: 'host', fetchPage });
  assert.deepEqual(again, [], 'never twice');
});

test('through the pipeline: /chat gets caughtUp and the time; a caught-up command is not run', async () => {
  const calls = [];
  const realFetch = global.fetch;
  const quiet = { log: console.log, warn: console.warn };
  console.log = () => {};
  console.warn = () => {};
  global.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ id: 41, canonicalId: 'c0ffee000001', caughtUp: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const cmd = { ...ALL[0], id: 'm-cmd', content: '!she' };
    const fetchPage = async () => ({ data: { messages: [cmd, ...ALL.slice(1, 3)], cursor: null } });
    await fillKickGap({ channelId: '42', from: at(97), to: at(99), seen: new Set(), sink: (m) => processMessage(m), channelSlug: 'host', fetchPage });
    for (let i = 0; i < 50 && calls.filter((c) => c.url.endsWith('/chat')).length < 3; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    global.fetch = realFetch;
    Object.assign(console, quiet);
  }
  const chat = calls.filter((c) => c.url.endsWith('/chat'));
  assert.equal(chat.length, 3);
  for (const c of chat) {
    assert.equal(c.body.caughtUp, true);
    assert.match(c.body.at, /^2026-12-01T03:16:\d\d\.000Z$/);
  }
  assert.deepEqual(calls.filter((c) => !c.url.endsWith('/chat')).map((c) => c.url), [], 'nothing after the store: no command, no score, no memory');
});
