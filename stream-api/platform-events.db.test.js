// POST /chat/platform-delete — a ban, timeout or unban made ON a platform is RECORDED (task 112),
// against a REAL Postgres (a mock pool cannot reject illegal SQL), driven through the real register
// function with stand-ins for what each platform's chat sends (stream-ingest builds these payloads:
// platforms/moderation.test.js):
//   • Twitch's CLEARCHAT (ban, or timeout with its length; no moderator named), Kick's UserBannedEvent
//     and UserUnbannedEvent (who did it, permanent or with an end), YouTube's by-author clear (kind
//     'removed': YouTube does not say ban, timeout or hide, nor who);
//   • each is written as what it is: one site.platform_mod_events row and its site.mod_log record
//     (platform_ban · platform_timeout · platform_unban · platform_removed), never the site's own
//     standing ('ban'/'timeout'/'unban' rows are the site's: config/canonical-standing.mjs);
//   • the ECHO of the site's own fan-out is not a new event, in both orders: the platform's event
//     before the fan-out's own row is written, and after it; and a site ban's mod-log row (written
//     before the fan-out starts) matches it too;
//   • a platform's own ban seconds after a site TIMEOUT is not an echo; the same event told twice is
//     one record; a person the site does not know is mirrored and recorded nowhere; a payload with no
//     kind (an older stream-ingest) is mirrored as before and recorded nowhere;
//   • the server log carries ids, never the name the platform sent.
// Fixtures are scoped per test (other files share the database and run at the same time): the first
// test's canonical ids begin `e1120`, its platform ids are `pe-<t|k|y><digit>`; the fix round's `e112c`.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55612/stream node --test platform-events.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { registerChatMod } = require('./chat-mod');
const { CANONICAL_STANDING } = require('./canonicalStanding.generated');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
// The wait before a record is matched: long, and ended by the test itself (flushPlatformEvents), so no
// test depends on a timer racing an insert.
const SETTLE = 60_000;

function fakeRes() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

function harness(pool, lines) {
  const routes = {};
  const app = { post: (path, ...h) => { routes[path] = h[h.length - 1]; } };
  const log = { log: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) };
  const chatMod = registerChatMod(app, {
    pool, msgBuffer: [], broadcast: () => {}, redactBuffered: () => {}, touchBuffered: () => {},
    requireInternal: (q, s, n) => n(), wrap: (fn) => fn, platformEventSettleMs: SETTLE, log,
  });
  const post = async (body, path = '/chat/platform-delete') => { const res = fakeRes(); await routes[path]({ body }, res); return res; };
  return { post, settled: () => chatMod.flushPlatformEvents() };
}

test('a ban made on a platform is recorded once, as what it is, and its echo never', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL });
  const clean = () => serially(pool, async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id LIKE 'e1120%'`);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id LIKE 'e1120%' OR target_id LIKE '@pe-%'`);
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE target_platform_id ~ '^pe-[tky][0-9]$'`);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id LIKE 'e1120%'`);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id LIKE '@pe-%'`);
    await pool.query(`DELETE FROM stream.links WHERE platform_id ~ '^pe-[tky][0-9]$'`);
    await pool.query(`DELETE FROM stream.users WHERE id LIKE 'e1120%'`);
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE '@pe-%'`);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  // Six chatters, each with one platform identity; one (6) is linked to a site account.
  const people = [['e11200000001', 'twitch', 'pe-t1'], ['e11200000002', 'twitch', 'pe-t2'], ['e11200000003', 'kick', 'pe-k3'],
    ['e11200000004', 'youtube', 'pe-y4'], ['e11200000005', 'twitch', 'pe-t5'], ['e11200000006', 'twitch', 'pe-t6'],
    ['e11200000007', 'twitch', 'pe-t7'], ['e11200000008', 'kick', 'pe-k8'], ['e11200000009', 'twitch', 'pe-t9']];
  for (const [id, platform, pid] of people) {
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Pell')`, [id]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ($1, $2, $3)`, [platform, pid, id]);
    await pool.query(`INSERT INTO stream.chat_log (platform, user_id, username, message) VALUES ($1, $2, 'Pell', 'a made-up line')`, [platform, id]);
  }
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@pe-six:site.test', 'Six')`);
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ('@pe-six:site.test', 'twitch', 'pe-t6', 'e11200000006')`);

  const lines = [];
  const h = harness(pool, lines);
  const events = async (canonical) => (await pool.query(
    `SELECT e.platform, e.kind, e.platform_user_id, e.duration_seconds, e.by_name, e.by_platform_user_id, e.expires_at IS NOT NULL AS ends,
            m.action, m.target_id, m.performed_by, m.duration_minutes, m.reason
       FROM site.platform_mod_events e JOIN site.mod_log m ON m.id = e.mod_log_id
      WHERE e.canonical_id = $1 ORDER BY e.id`, [canonical])).rows;
  const flagged = async (canonical) => Number((await pool.query(`SELECT count(*)::int AS n FROM stream.chat_log WHERE user_id = $1 AND is_deleted`, [canonical])).rows[0].n);

  // Twitch: a ban (IRC names nobody who did it).
  let res = await h.post({ platform: 'twitch', platformUserId: 'pe-t1', username: 'pellone', kind: 'ban', at: '2026-11-24T03:00:00.000Z' });
  assert.equal(res.statusCode, 200);
  assert.equal(await flagged('e11200000001'), 1, 'their Twitch lines still leave the site at once, as before');
  assert.equal((await events('e11200000001')).length, 0, 'recorded only after the settle (the echo of the site\'s own call is matched first)');
  await h.settled();
  assert.deepEqual(await events('e11200000001'), [{
    platform: 'twitch', kind: 'ban', platform_user_id: 'pe-t1', duration_seconds: null, by_name: null, by_platform_user_id: null, ends: false,
    action: 'platform_ban', target_id: 'e11200000001', performed_by: 'platform:twitch', duration_minutes: null, reason: null,
  }]);
  const standing = await pool.query(`SELECT * FROM (${CANONICAL_STANDING}) s WHERE s.target_id = 'e11200000001'`);
  assert.equal(standing.rows.length, 0, 'a platform\'s ban is never the site\'s own standing');

  // Twitch: a timeout, with its length.
  await h.post({ platform: 'twitch', platformUserId: 'pe-t2', username: 'pelltwo', kind: 'timeout', durationSeconds: 600 });
  await h.settled();
  const [to] = await events('e11200000002');
  assert.equal(to.kind, 'timeout'); assert.equal(to.duration_seconds, 600); assert.equal(to.ends, true);
  assert.equal(to.action, 'platform_timeout'); assert.equal(to.duration_minutes, 10);

  // Kick: who did it is said.
  await h.post({ platform: 'kick', platformUserId: 'pe-k3', username: 'pellthree', kind: 'ban', byPlatformUserId: 'pe-kmod', byName: 'Gadget' });
  await h.settled();
  const [kb] = await events('e11200000003');
  assert.equal(kb.by_name, 'Gadget'); assert.equal(kb.by_platform_user_id, 'pe-kmod');
  assert.equal(kb.reason, null, 'who did it is kept once, on the event row (Mod history reads it there), never copied into the Mod history row');

  // Kick: an unban (its own route) is recorded and leaves their lines alone.
  await pool.query(`UPDATE stream.chat_log SET is_deleted = false WHERE user_id = 'e11200000003'`);
  await h.post({ platform: 'kick', platformUserId: 'pe-k3', username: 'pellthree', kind: 'unban', byName: 'Gadget' }, '/chat/platform-unban');
  await h.settled();
  assert.equal(await flagged('e11200000003'), 0, 'an unban removes nothing');
  assert.deepEqual((await events('e11200000003')).map((e) => e.action), ['platform_ban', 'platform_unban']);

  // YouTube: a by-author clear is 'removed' — not called a ban.
  await h.post({ platform: 'youtube', platformUserId: 'pe-y4', kind: 'removed' });
  await h.settled();
  assert.deepEqual((await events('e11200000004')).map((e) => [e.kind, e.action]), [['removed', 'platform_removed']]);

  // The echo, AFTER the fan-out's own row is written: the site banned on Twitch, Twitch tells us back.
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok)
                    VALUES ('ban', 'twitch', '@pe-mod:site.test', 'e11200000005', 'pe-t5', true)`);
  await h.post({ platform: 'twitch', platformUserId: 'pe-t5', username: 'pellfive', kind: 'ban' });
  await h.settled();
  assert.equal((await events('e11200000005')).length, 0, 'the echo after the fan-out row produced a record');

  // The echo BEFORE the fan-out's own row: Twitch's event arrives while the site's call is still
  // waiting for its answer; the row lands inside the settle.
  await h.post({ platform: 'twitch', platformUserId: 'pe-t9', username: 'pellnine', kind: 'timeout', durationSeconds: 300 });
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok, duration_seconds)
                    VALUES ('timeout', 'twitch', '@pe-mod:site.test', 'e11200000009', 'pe-t9', true, 300)`);
  await h.settled();
  assert.equal((await events('e11200000009')).length, 0, 'the echo before the fan-out row produced a record');

  // A site ban of a linked account: its mod-log row (written before the fan-out starts) matches.
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('ban', '@pe-six:site.test', '@pe-mod:site.test')`);
  await h.post({ platform: 'twitch', platformUserId: 'pe-t6', username: 'pellsix', kind: 'ban' });
  await h.settled();
  assert.equal((await events('e11200000006')).length, 0, 'the echo of a site ban by its mod-log row produced a record');

  // A platform's own BAN seconds after a site TIMEOUT is news, not an echo.
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok, duration_seconds)
                    VALUES ('timeout', 'twitch', '@pe-mod:site.test', 'e11200000007', 'pe-t7', true, 600)`);
  await h.post({ platform: 'twitch', platformUserId: 'pe-t7', username: 'pellseven', kind: 'ban' });
  await h.post({ platform: 'twitch', platformUserId: 'pe-t7', username: 'pellseven', kind: 'ban' });
  await h.settled();
  assert.deepEqual((await events('e11200000007')).map((e) => e.action), ['platform_ban'], 'a ban after a site timeout is news; told twice it is one record');

  // A person the site does not know: mirrored, recorded nowhere.
  res = await h.post({ platform: 'kick', platformUserId: 'pe-nobody', username: 'stranger', kind: 'ban' });
  assert.equal(res.statusCode, 200);
  await h.settled();
  assert.equal(Number((await pool.query(`SELECT count(*)::int AS n FROM site.platform_mod_events WHERE platform_user_id = 'pe-nobody'`)).rows[0].n), 0);

  // An older stream-ingest (no kind): mirrored as before, recorded nowhere.
  await h.post({ platform: 'kick', platformUserId: 'pe-k8', username: 'pelleight' });
  await h.settled();
  assert.equal(await flagged('e11200000008'), 1);
  assert.equal((await events('e11200000008')).length, 0);

  // A kind that is not one of ours is refused, never written.
  res = await h.post({ platform: 'kick', platformUserId: 'pe-k8', kind: 'nuke' });
  assert.equal(res.statusCode, 400);

  // The log names ids, never the name a platform sent.
  for (const name of ['pellone', 'pelltwo', 'pellthree', 'pellfive', 'pellsix', 'pellseven', 'pellnine', 'stranger', 'Gadget', 'pelleight']) {
    assert.ok(!lines.some((l) => l.includes(name)), `a log line carries the name ${name}: ${lines.join('\n')}`);
  }
  assert.ok(lines.some((l) => /^\[platform-event\] twitch ban user=pe-t1 → recorded #\d+$/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /^\[platform-event\] twitch ban user=pe-t5 → the site's own action, not recorded$/.test(l)), lines.join('\n'));
});

// ── Fix round (review of d8c0f98a..5f9a6272) ─────────────────────────────────

const { INGEST_KICK_UNBAN } = require('./testlib/ingest-requests.js');

test('fix round: unbans have their own route; an undone site action is not an echo; an oversized length is capped and kept', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL });
  const people = [['e112c0000001', 'kick', 'pe-kc1'], ['e112c0000002', 'twitch', 'pe-tc2'], ['e112c0000003', 'twitch', 'pe-tc3'],
    ['e112c0000004', 'twitch', 'pe-tc4'], ['e112c0000005', 'kick', 'pe-kc5'], ['e112c0000006', 'twitch', 'pe-tc6']];
  const clean = () => serially(pool, async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id LIKE 'e112c%'`);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id LIKE 'e112c%'`);
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE target_platform_id LIKE 'pe-%c%'`);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = '@pe-c10:site.test'`);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = '@pe-c10:site.test'`);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = '@pe-c10:site.test'`);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id LIKE 'e112c%'`);
    await pool.query(`DELETE FROM stream.links WHERE platform_id LIKE 'pe-%c%'`);
    await pool.query(`DELETE FROM stream.users WHERE id LIKE 'e112c%'`);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  for (const [id, platform, pid] of people) {
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Pell')`, [id]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ($1, $2, $3)`, [platform, pid, id]);
    await pool.query(`INSERT INTO stream.chat_log (platform, user_id, username, message) VALUES ($1, $2, 'Pell', 'a made-up line')`, [platform, id]);
  }
  const lines = [];
  const routes = {};
  const app = { post: (p, ...h) => { routes[p] = h[h.length - 1]; } };
  const log = { log: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) };
  const chatMod = registerChatMod(app, { pool, msgBuffer: [], broadcast: () => {}, redactBuffered: () => {}, touchBuffered: () => {},
    requireInternal: (q, s, n) => n(), wrap: (fn) => fn, platformEventSettleMs: SETTLE, log });
  const post = async (p, body) => { const h = routes[p]; if (!h) return { statusCode: 404 }; const res = fakeRes(); await h({ body }, res); return res; };
  const kinds = async (c) => (await pool.query(`SELECT kind, duration_seconds FROM site.platform_mod_events WHERE canonical_id = $1 ORDER BY id`, [c])).rows;
  const flagged = async (c) => Number((await pool.query(`SELECT count(*)::int AS n FROM stream.chat_log WHERE user_id = $1 AND is_deleted`, [c])).rows[0].n);

  // Finding 1: the unban's own route records it and removes nothing; the delete route refuses an unban.
  assert.equal((await post(INGEST_KICK_UNBAN.path, { ...INGEST_KICK_UNBAN.body, platformUserId: 'pe-kc1' })).statusCode, 200, 'no unban route');
  await chatMod.flushPlatformEvents();
  assert.deepEqual((await kinds('e112c0000001')).map((k) => k.kind), ['unban']);
  assert.equal(await flagged('e112c0000001'), 0, 'an unban removed lines');
  assert.equal((await post('/chat/platform-delete', { platform: 'kick', platformUserId: 'pe-kc1', kind: 'unban' })).statusCode, 400,
    'the delete route took an unban (an older ingest never sends one; one route, one meaning)');
  assert.equal(await flagged('e112c0000001'), 0);

  // Finding 5: a site ban already undone (an unban after it) is not the echo of a ban made on Twitch now.
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('ban', 'e112c0000002', '@pe-mod:site.test', now() - interval '60 seconds')`);
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('unban', 'e112c0000002', '@pe-mod:site.test', now() - interval '30 seconds')`);
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok, created_at)
                    VALUES ('ban', 'twitch', '@pe-mod:site.test', 'e112c0000002', 'pe-tc2', true, now() - interval '60 seconds'),
                           ('unban', 'twitch', '@pe-mod:site.test', 'e112c0000002', 'pe-tc2', true, now() - interval '30 seconds')`);
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc2', kind: 'ban' });
  // The same with only the platform's own rows (no mod-log rows on the person): still news.
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok, created_at)
                    VALUES ('ban', 'twitch', '@pe-mod:site.test', '@pe-other:site.test', 'pe-tc3', true, now() - interval '60 seconds'),
                           ('unban', 'twitch', '@pe-mod:site.test', '@pe-other:site.test', 'pe-tc3', true, now() - interval '30 seconds')`);
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc3', kind: 'ban' });
  // A site ban that still stands is the echo, as before.
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('ban', 'e112c0000004', '@pe-mod:site.test', now() - interval '20 seconds')`);
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc4', kind: 'ban' });
  // The echo of a site ban that the site lifts only AFTER the echo arrived (during the settle) is still
  // its echo: "undone" counts only before the platform's event.
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ('e112c0000007', 'Pell')`);
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('twitch', 'pe-tc7', 'e112c0000007')`);
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('ban', 'e112c0000007', '@pe-mod:site.test', now() - interval '5 seconds')`);
  // Second fix round, one clock: stream-api's own clock is 30 s fast here; the arrival is still taken
  // on the database's clock (its now() less the wait stream-api measured), so the unban written after
  // the arrival stays after it.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 30_000 });
  try {
    await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc7', kind: 'ban' });
    // The lift comes a clear second after the echo arrived (never a sub-millisecond race with the
    // arrival stream-api reconstructs from the database's clock).
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('unban', 'e112c0000007', '@pe-mod:site.test', clock_timestamp() + interval '1 second')`);
    await chatMod.flushPlatformEvents();
  } finally { t.mock.timers.reset(); }
  assert.deepEqual(await kinds('e112c0000007'), [], 'the echo of a site ban lifted after the echo arrived was recorded as a ban made on Twitch (app clock 30 s fast)');
  // The arrival is the database's: within a few seconds of its now(), whatever the app clock says.
  const skew = await pool.query(`SELECT abs(extract(epoch FROM now() - created_at)) AS s FROM site.platform_mod_events WHERE platform_user_id = 'pe-tc3'`);
  assert.ok(Number(skew.rows[0].s) < 10, `an arrival time from the app's clock (${skew.rows[0].s} s off)`);

  // Second fix round, finding 6: the site bans, lifts it 10 s later, and its echo arrives after the lift,
  // carrying the platform's own time from before it: still the site's own echo.
  for (const [c, pid] of [['e112c0000008', 'pe-tc8'], ['e112c0000009', 'pe-tc9']]) {
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Pell')`, [c]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('twitch', $1, $2)`, [pid, c]);
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('ban', $1, '@pe-mod:site.test', now() - interval '12 seconds')`, [c]);
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('unban', $1, '@pe-mod:site.test', now() - interval '2 seconds')`, [c]);
  }
  const platformTime = (await pool.query(`SELECT to_char((now() - interval '11 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t`)).rows[0].t;
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc8', kind: 'ban', at: platformTime });
  // Without the platform's time (an event that carries none) only the arrival is known: news.
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc9', kind: 'ban' });

  // Second fix round, finding 7: the rows the real routes write for a ban and its unban of an account
  // linked to an identity (pinned in web/app/api/mod/ban/banRoute.db.test.ts: identity, account,
  // identity, account), then a real ban made on Twitch: news.
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ('e112c000000a', 'Pell')`);
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('twitch', 'pe-tca', 'e112c000000a')`);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@pe-c10:site.test', 'Pell')`);
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ('@pe-c10:site.test', 'twitch', 'pe-tca', 'e112c000000a')`);
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES
    ('ban', 'e112c000000a', '@pe-mod:site.test', now() - interval '60 seconds'), ('ban', '@pe-c10:site.test', '@pe-mod:site.test', now() - interval '60 seconds'),
    ('unban', 'e112c000000a', '@pe-mod:site.test', now() - interval '30 seconds'), ('unban', '@pe-c10:site.test', '@pe-mod:site.test', now() - interval '30 seconds')`);
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tca', kind: 'ban' });
  await chatMod.flushPlatformEvents();
  assert.deepEqual(await kinds('e112c0000008'), [], 'the echo of a site ban lifted before it arrived (its platform time before the lift) was recorded');
  assert.deepEqual((await kinds('e112c0000009')).map((k) => k.kind), ['ban']);
  assert.deepEqual((await kinds('e112c000000a')).map((k) => k.kind), ['ban'], 'a ban on Twitch after the routes\' ban and unban (account and identity rows) was taken for an echo');
  assert.deepEqual((await kinds('e112c0000002')).map((k) => k.kind), ['ban'], 'a ban on Twitch after the site\'s ban was undone was taken for its echo');
  assert.deepEqual((await kinds('e112c0000003')).map((k) => k.kind), ['ban'], 'a ban on Twitch after the site\'s platform ban was lifted was taken for its echo');
  assert.deepEqual(await kinds('e112c0000004'), [], 'the echo of a standing site ban was recorded');

  // Finding 8: a length past the platform's maximum (or past a 32-bit integer) is capped; the record is kept.
  await post('/chat/platform-delete', { platform: 'kick', platformUserId: 'pe-kc5', kind: 'timeout', durationSeconds: 99999999999 });
  await post('/chat/platform-delete', { platform: 'twitch', platformUserId: 'pe-tc6', kind: 'timeout', durationSeconds: 5000000 });
  await chatMod.flushPlatformEvents();
  assert.deepEqual(await kinds('e112c0000005'), [{ kind: 'timeout', duration_seconds: 604800 }], 'Kick\'s longest timeout is 7 days');
  assert.deepEqual(await kinds('e112c0000006'), [{ kind: 'timeout', duration_seconds: 1209600 }], 'Twitch\'s longest timeout is 14 days');
  assert.ok(!lines.some((l) => /could not be written/.test(l)), lines.join('\n'));
});
