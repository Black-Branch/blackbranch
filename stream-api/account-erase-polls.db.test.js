// "Delete my account", the stream half (account-erase.js), for polls, against a REAL Postgres: the
// person's votes go under both keys a vote can carry (the canonical id of their identity, and
// `matrix:<account>` when the site account had none), a poll they opened loses their account and
// name on the poll row and on its stored chat card, the open poll's live count loses their vote —
// and another person's votes are untouched. An outward webhook they set up loses who set it up.
// Fixtures are scoped to ids and texts beginning `aeptest` and removed before and after.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test account-erase-polls.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { NATIVE_PLATFORM } = require('./native-platform');
const { createAccountErase, ERASED_CANONICAL } = require('./account-erase');
const { createPoll, pollVoterKey } = require('./poll');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const quiet = { log() {}, warn() {}, error() {} };

test('account erase removes their poll votes and their name as a poll opener', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL });
  const me = '@aeptest-casey:site.test';
  const other = '@aeptest-robin:site.test';
  const clean = () => serially(pool, async () => {
    await pool.query(`DELETE FROM stream.poll_votes WHERE voter_key LIKE 'aeptest%' OR voter_key LIKE 'matrix:@aeptest%'`);
    await pool.query(`DELETE FROM stream.polls WHERE question LIKE 'aeptest%'`);
    await pool.query(`DELETE FROM site.chat_messages WHERE message LIKE 'aeptest%'`);
    await pool.query(`DELETE FROM stream.webhook_endpoints WHERE name LIKE 'aeptest%'`);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id LIKE '@aeptest%'`);
    await pool.query(`DELETE FROM stream.links WHERE canonical LIKE 'aeptest%'`);
    await pool.query(`DELETE FROM stream.users WHERE id LIKE 'aeptest%'`);
    await pool.query(`DELETE FROM stream.user_stats WHERE user_id = $1`, [ERASED_CANONICAL]);
    // Another file may keep a line for the erased person between the check and the delete: it stays then.
    await pool.query(`DELETE FROM stream.users u WHERE u.id = $1
      AND NOT EXISTS (SELECT 1 FROM stream.chat_log WHERE user_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM stream.support_events WHERE user_id = u.id)`, [ERASED_CANONICAL])
      .catch((e) => { if (e.code !== '23503') throw e; });
  });
  await clean();
  let engine = null;
  // The open poll's end timer is stopped first, so the file ends by itself even when a check fails.
  t.after(async () => { await engine?.cancel(null); await clean(); await pool.end(); });

  // Casey's site account has a stream identity; Robin's votes are under both kinds of key too.
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ('aeptestcasey', 'casey'), ('aeptestrobin', 'robin')`);
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ($1, $2, 'aeptestcasey'), ($1, $3, 'aeptestrobin')`, [NATIVE_PLATFORM, me, other]);

  // An ended poll Casey opened, with its stored chat card naming Casey.
  const old = (await pool.query(
    `INSERT INTO stream.polls (question, options, created_by, created_by_name, ends_at, status)
     VALUES ('aeptest old poll', '[{"n":1,"text":"a"},{"n":2,"text":"b"}]', $1, 'Casey', now(), 'ended') RETURNING id`, [me])).rows[0].id;
  const card = (await pool.query(
    `INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json) VALUES (NULL, 'aeptest old poll', 'poll', $1::jsonb) RETURNING id`,
    [JSON.stringify({ type: 'message', system: 'poll', username: 'Casey', message: 'aeptest old poll', poll: { pollId: Number(old), question: 'aeptest old poll', createdByName: 'Casey', status: 'ended', total: 4 } })])).rows[0].id;
  await pool.query(`UPDATE stream.polls SET card_id = $1 WHERE id = $2`, [card, old]);
  // Robin's poll, which Casey voted in.
  const robins = (await pool.query(
    `INSERT INTO stream.polls (question, options, created_by, created_by_name, ends_at, status)
     VALUES ('aeptest robin poll', '[{"n":1,"text":"a"},{"n":2,"text":"b"}]', $1, 'Robin', now(), 'ended') RETURNING id`, [other])).rows[0].id;
  await pool.query(
    `INSERT INTO stream.poll_votes (poll_id, voter_key, option_n, platform) VALUES
       ($1, 'aeptestcasey', 1, 'twitch'), ($1, $3, 2, $5), ($1, 'aeptestrobin', 1, 'twitch'), ($1, $4, 2, $5),
       ($2, 'aeptestcasey', 2, 'twitch'), ($2, 'aeptestrobin', 2, 'twitch')`,
    [old, robins, pollVoterKey(me), pollVoterKey(other), NATIVE_PLATFORM]);
  await pool.query(`INSERT INTO stream.webhook_endpoints (name, url, secret_ct, created_by) VALUES ('aeptest lights', 'https://hooks.example.test/a', 'v1:x', $1)`, [me]);

  // The poll open right now, opened by Casey; both of them have voted.
  // The replay buffer and every frame open screens are sent, as index.js wires them.
  const msgBuffer = [];
  const frames = [];
  const touched = [];
  // The old poll's card is still in the buffer too (it ended minutes ago).
  msgBuffer.push({ type: 'message', platform: NATIVE_PLATFORM, id: Number(card), system: 'poll', username: 'Casey', message: 'aeptest old poll', poll: { pollId: Number(old), question: 'aeptest old poll', createdByName: 'Casey' } });
  engine = createPoll({ broadcast: (f) => frames.push(f), bufferPush: (c) => msgBuffer.push(c), pool, persistCard: async () => null });
  const started = await engine.start({ question: 'aeptest live poll', options: ['yes', 'no'], durationSec: 120, createdBy: me, createdByName: 'Casey' });
  assert.ok(started.ok);
  await engine.vote({ voterKey: 'aeptestcasey', platform: NATIVE_PLATFORM, optionN: 1 });
  await engine.vote({ voterKey: 'aeptestrobin', platform: NATIVE_PLATFORM, optionN: 1 });
  assert.equal(engine.current().tallies[1], 2, 'vacuity: both votes count before the erase');

  assert.equal(msgBuffer.filter((b) => b.system === 'poll' && b.username === 'Casey').length, 2, 'vacuity: both cards are buffered with the name');
  const ae = createAccountErase({ pool, memory: { forget: async () => ({ deleted: 0 }) }, polls: engine, msgBuffer,
    broadcast: (f) => frames.push(f), touchBuffered: (b) => touched.push(b), log: quiet });
  frames.length = 0;
  const out = await ae.erase(me);
  assert.equal(out.pollVotes, 4, 'their four stored votes (three polls, both keys)');

  const votes = async (poll) => (await pool.query(`SELECT voter_key, option_n FROM stream.poll_votes WHERE poll_id = $1 ORDER BY voter_key`, [poll])).rows;
  assert.deepEqual(await votes(old), [{ voter_key: 'aeptestrobin', option_n: 1 }, { voter_key: pollVoterKey(other), option_n: 2 }]);
  assert.deepEqual(await votes(robins), [{ voter_key: 'aeptestrobin', option_n: 2 }]);
  const live = (await pool.query(`SELECT id FROM stream.polls WHERE question = 'aeptest live poll'`)).rows[0].id;
  assert.deepEqual(await votes(live), [{ voter_key: 'aeptestrobin', option_n: 1 }]);

  // The polls they opened keep their question and results, without them.
  const polls = (await pool.query(`SELECT question, created_by, created_by_name FROM stream.polls WHERE question LIKE 'aeptest%' ORDER BY question`)).rows;
  assert.deepEqual(polls, [
    { question: 'aeptest live poll', created_by: null, created_by_name: null },
    { question: 'aeptest old poll', created_by: null, created_by_name: null },
    { question: 'aeptest robin poll', created_by: other, created_by_name: 'Robin' },
  ]);
  const ev = (await pool.query(`SELECT event_json FROM site.chat_messages WHERE id = $1`, [card])).rows[0].event_json;
  assert.equal(ev.username, 'poll');
  assert.equal(ev.poll.createdByName, null);
  assert.equal(ev.poll.total, 4, 'the card keeps its result');
  assert.equal((await pool.query(`SELECT created_by FROM stream.webhook_endpoints WHERE name = 'aeptest lights'`)).rows[0].created_by, null);

  // The open poll: their vote and their name are gone from what every screen is shown.
  const now = engine.current();
  assert.equal(now.tallies[1], 1);
  assert.equal(now.createdByName, null);
  assert.equal(engine.creatorOf(), null);

  // The replay buffer: no card of theirs carries the name, and each one was touched (so a resuming
  // connection gets the change). No ended poll is broadcast: the poll overlay would show it on stream.
  const pollCards = msgBuffer.filter((b) => b.system === 'poll');
  assert.equal(pollCards.length, 2);
  for (const b of pollCards) {
    assert.equal(b.username, 'poll');
    assert.equal(b.poll.createdByName, null);
    assert.ok(touched.includes(b), 'a changed card was not touched');
  }
  assert.doesNotMatch(JSON.stringify(msgBuffer), /Casey/);
  assert.equal(frames.find((f) => f.type === 'pollUpdate' && f.poll?.question === 'aeptest old poll'), undefined,
    'an ended poll was broadcast, and the stream overlay would show it');

  // Idempotent: a second erase finds nothing left.
  const again = await ae.erase(me);
  assert.equal(again.pollVotes, 0);
  assert.equal(again.polls, 0);
  await engine.cancel(null);
});
