// stream.record_delivery (migration v204) and the alarm sweep (deliveries.js) against a REAL Postgres,
// through the pg driver. The function is the one place the alarm rules live; these cases are the
// rules a person's phone depends on:
//   • a rare path alarms at 2 unexplained failures in a row (1 when the action has no retry), once;
//     its next success recovers it, once;
//   • a busy path (chat-copy/*) alarms at 5 unexplained failures over the current and previous
//     15-minute windows when they outnumber the successes, and not on an older window; it recovers on
//     a success once that no longer holds;
//   • refused never counts, on either kind of path;
//   • an alarm that recovers before the sweep ran sends nothing;
//   • the failure log keeps the newest 300 per path;
//   • the sweep pushes once per pending alarm (path and count, never an error text) and clears it.
// Fixtures: only paths whose second part starts with this run's tag; deleted before and after.
// Point it at a THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test deliveries.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createDeliveries } = require('./deliveries');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const TAG = `t203${process.pid}x${Date.now().toString(36)}`;

test('deliveries against real Postgres', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL, max: 3 });
  const clean = () => pool.query('DELETE FROM stream.delivery_paths WHERE split_part(path, \'/\', 2) LIKE $1', [`${TAG}%`]);
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  let n = 0;
  const path = (action) => `${action}/${TAG}${++n}`;
  const rec = async (p, outcome, noRetry = false) =>
    (await pool.query('SELECT stream.record_delivery($1, $2, $3, $4, $5, $6) AS a', [p, outcome, outcome === 'ok' ? null : 'http_503', null, '42', noRetry])).rows[0].a;
  const row = async (p) => (await pool.query('SELECT * FROM stream.delivery_paths WHERE path = $1', [p])).rows[0];
  /** Move a path's counted windows back in time, as if `min` minutes had passed. */
  const age = (p, min) => pool.query('UPDATE stream.delivery_counts SET bucket = bucket - make_interval(mins => $2) WHERE path = $1', [p, min]);

  await t.test('a rare path alarms at two unexplained in a row, once, and recovers once', async () => {
    const p = path('token');
    assert.equal(await rec(p, 'unexplained'), null, 'one failure is not an alarm');
    assert.equal(await rec(p, 'unexplained'), 'fail');
    assert.equal(await rec(p, 'unexplained'), null, 'alarmed once');
    const r = await row(p);
    assert.equal(r.fail_streak, 3); assert.ok(r.alarmed_since); assert.ok(r.failing_since); assert.equal(r.last_code, 'http_503');
    await pool.query('UPDATE stream.delivery_paths SET pending_alarm = NULL WHERE path = $1', [p]); // the sweep took it
    assert.equal(await rec(p, 'ok'), 'recover');
    assert.equal(await rec(p, 'ok'), null, 'recovered once');
    const after = await row(p);
    assert.equal(after.fail_streak, 0); assert.equal(after.alarmed_since, null); assert.equal(after.failing_since, null);
  });

  await t.test('an action with no retry alarms at its first unexplained failure', async () => {
    assert.equal(await rec(path('caption-upload'), 'unexplained', true), 'fail');
  });

  await t.test('refused never counts, on a rare or a busy path', async () => {
    for (const p of [path('mod'), path('chat-copy')]) {
      for (let i = 0; i < 12; i++) assert.equal(await rec(p, 'refused'), null);
      const r = await row(p);
      assert.equal(r.fail_streak, 0); assert.equal(r.alarmed_since, null); assert.equal(r.pending_alarm, null);
    }
  });

  await t.test('a success between two failures resets the streak', async () => {
    const p = path('stream-info');
    await rec(p, 'unexplained'); await rec(p, 'ok');
    assert.equal(await rec(p, 'unexplained'), null);
  });

  await t.test('a busy path alarms at 5 unexplained over two windows when they outnumber the successes', async () => {
    const p = path('chat-copy');
    for (let i = 0; i < 4; i++) assert.equal(await rec(p, 'unexplained'), null, `failure ${i + 1} of 4 is no alarm`);
    assert.equal(await rec(p, 'unexplained'), 'fail');
    assert.equal(await rec(p, 'unexplained'), null, 'alarmed once');
    await pool.query('UPDATE stream.delivery_paths SET pending_alarm = NULL WHERE path = $1', [p]); // the sweep took it
    // Successes while failures still outnumber them: still failing, nothing sent.
    for (let i = 0; i < 5; i++) assert.equal(await rec(p, 'ok'), null, `success ${i + 1}: 6 failed, ${i + 1} delivered`);
    assert.ok((await row(p)).alarmed_since);
    assert.equal(await rec(p, 'ok'), 'recover', '6 delivered against 6 failed: no longer more failures');

    const busy = path('chat-copy');
    for (let i = 0; i < 10; i++) await rec(busy, 'ok');
    for (let i = 0; i < 6; i++) assert.equal(await rec(busy, 'unexplained'), null, 'more delivered than failed: no alarm');
  });

  await t.test('the previous window counts, an older one does not', async () => {
    const p = path('chat-copy');
    for (let i = 0; i < 3; i++) await rec(p, 'unexplained');
    await age(p, 15);
    await rec(p, 'unexplained');
    assert.equal(await rec(p, 'unexplained'), 'fail', '3 in the previous window and 2 now');

    const q = path('chat-copy');
    for (let i = 0; i < 4; i++) await rec(q, 'unexplained');
    await age(q, 30);
    for (let i = 0; i < 4; i++) assert.equal(await rec(q, 'unexplained'), null, 'the 4 from half an hour ago are out of the rule');
  });

  await t.test('an alarm that recovers before the sweep sends nothing', async () => {
    const p = path('automod');
    await rec(p, 'unexplained'); assert.equal(await rec(p, 'unexplained'), 'fail');
    await rec(p, 'ok');
    assert.equal((await row(p)).pending_alarm, null);
  });

  await t.test('the failure log keeps the newest 300 per path, with its reference', async () => {
    const p = path('push');
    for (let i = 0; i < 5; i++) await rec(p, 'refused');
    // The fifth row's id: the oldest five must be the ones dropped. (Ids are not contiguous: another
    // test file may write failures on its own paths at the same time.)
    const fifth = Number((await pool.query('SELECT max(id) AS id FROM stream.delivery_failures WHERE path = $1', [p])).rows[0].id);
    for (let i = 0; i < 300; i++) await rec(p, 'refused');
    const { rows } = await pool.query('SELECT count(*)::int AS n, min(id) AS lo, bool_and(ref = \'42\') AS refs FROM stream.delivery_failures WHERE path = $1', [p]);
    assert.equal(rows[0].n, 300);
    assert.ok(Number(rows[0].lo) > fifth, 'the newest 300 are kept');
    assert.equal(rows[0].refs, true);
  });

  await t.test('the sweep pushes once per pending alarm and clears it', async () => {
    const failing = path('golive'), back = path('webhook');
    await rec(failing, 'unexplained', true);
    await rec(back, 'unexplained', true);
    await pool.query('UPDATE stream.delivery_paths SET pending_alarm = NULL WHERE path = $1', [back]);
    await rec(back, 'ok');
    const sent = [];
    const d = createDeliveries({ pool, notify: (key, title, message) => { sent.push({ key, title, message }); return Promise.resolve(true); }, log: { warn() {} } });
    await d.sweep();
    const mine = sent.filter((s) => s.message.startsWith(`${failing}:`) || s.message.startsWith(`${back} `));
    assert.deepEqual(mine.map((s) => s.key).sort(), [`delivery.fail.golive.${failing.split('/')[1]}`, `delivery.recover.webhook.${back.split('/')[1]}`].sort());
    assert.match(mine.find((s) => s.key.startsWith('delivery.fail')).message, new RegExp(`^${failing}: 1 unexplained failure in a row\\.`));
    assert.ok(mine.every((s) => !/http_503/.test(s.message)), 'never the code or error in a push');
    sent.length = 0;
    await d.sweep();
    assert.deepEqual(sent.filter((s) => s.message.includes(TAG)), [], 'taken once');
    await d.stop();
  });

  await t.test('a chat reader never alarms by the streak: two failures in a row leave no alarm', async () => {
    const p = path('reader');
    assert.equal(await rec(p, 'unexplained'), null);
    assert.equal(await rec(p, 'unexplained'), null, 'a reader waits for the 3-minute rule');
    assert.equal((await row(p)).pending_alarm, null);
  });

  await t.test('an alarm notify holds back stays pending and is sent at a later sweep; a recovery meanwhile cancels it', async () => {
    const mine = (rows) => rows.filter((s) => s.message.includes(TAG));
    let open = false;
    const sent = [];
    const d = createDeliveries({ pool, notify: (key, title, message) => { if (open) sent.push({ key, message }); return Promise.resolve(open); }, notifyEnabled: () => true, log: { warn() {} } });
    const held = path('token');
    await rec(held, 'unexplained'); await rec(held, 'unexplained');
    await d.sweep();
    assert.equal((await row(held)).pending_alarm, 'fail', 'held back, not lost');
    open = true;
    await d.sweep();
    assert.equal(mine(sent).filter((s) => s.message.startsWith(held)).length, 1, 'sent once the cooldown allows');
    assert.equal((await row(held)).pending_alarm, null);

    open = false;
    const flap = path('token');
    await rec(flap, 'unexplained'); await rec(flap, 'unexplained');
    await d.sweep();
    assert.equal(await rec(flap, 'ok'), null, 'the held "failing" and the recovery cancel');
    open = true;
    await d.sweep();
    assert.equal(mine(sent).filter((s) => s.message.startsWith(flap)).length, 0);
    await d.stop();
  });

  // The batch 13 fix round's review: each minute's retry of a held alarm counted as one more in the
  // push's "(+N more)", so one held alarm read as ten. Run against the real notify.js gate.
  await t.test('a held alarm is not asked again while its key cools down: the push that goes counts none of the waits', async () => {
    const notifyJs = require('./notify.js');
    notifyJs._resetNotifyState();
    const bodies = [];
    let now = Date.now();
    const notify = (key, title, message) => {
      const g = notifyJs.gate(key, now);
      if (g.send) bodies.push(message + g.suffix);
      return Promise.resolve(g.send);
    };
    const d = createDeliveries({ pool, notify, notifyEnabled: () => true, coolingDown: (k) => notifyJs.coolingDown(k, now), log: { warn() {} } });
    const p = path('token');
    await rec(p, 'unexplained'); await rec(p, 'unexplained');
    await d.sweep();
    assert.equal(bodies.filter((b) => b.startsWith(p)).length, 1, 'the first "failing" goes');
    await rec(p, 'ok');
    await d.sweep(); // its "works again" is a different key: it goes too
    await rec(p, 'unexplained'); await rec(p, 'unexplained');
    for (let m = 0; m < 10; m++) { now += 60_000; await d.sweep(); }
    assert.equal((await row(p)).pending_alarm, 'fail', 'the second "failing" waits on the row');
    now += 6 * 60_000; // past the 15 minutes
    await d.sweep();
    const fails = bodies.filter((b) => b.startsWith(p) && /unexplained failures? in a row/.test(b));
    assert.equal(fails.length, 2);
    assert.doesNotMatch(fails[1], /\+\d+ more/, `the waits are not counted: ${fails[1]}`);
    notifyJs._resetNotifyState();
    await d.stop();
  });

  // The same review: in a restart's overlap a "failing" taken by one process could be put back after
  // the path had recovered, and pushed after the recovery.
  await t.test('an unsent "failing" is not put back once the path has recovered meanwhile', async () => {
    const p = path('token');
    // The push hangs; meanwhile the path works again and the other process takes and sends its "works again".
    const notify = async () => { await rec(p, 'ok'); await pool.query('UPDATE stream.delivery_paths SET pending_alarm = NULL WHERE path = $1', [p]); return false; };
    const d = createDeliveries({ pool, notify, notifyEnabled: () => true, log: { warn() {} } });
    await rec(p, 'unexplained'); await rec(p, 'unexplained');
    await d.sweep();
    const r = await row(p);
    assert.equal(r.alarmed_since, null, 'recovered while the push hung');
    assert.equal(r.pending_alarm, null, 'the stale "failing" is not put back');
    await d.stop();
  });

  await t.test('a recording failure never throws to the caller', async () => {
    const d = createDeliveries({ pool, notify: () => Promise.resolve(false), log: { warn() {} } });
    assert.equal(await d.record('Not A Path', 'ok'), undefined);
    assert.equal(await d.record(path('token'), 'maybe'), undefined);
  });
});
