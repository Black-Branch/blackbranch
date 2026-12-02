// The go-live event has ONE emitter: go-live.js, called from the session-open hook in index.js.
// The behaviour (one row per stream, the hour, restarts) is go-live.db.test.js; this pins the wiring
// a behavioural test cannot see: what calls record(), and that nothing else in the package writes
// the table.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync } = require('fs');
const { scanSource, at } = require('./testlib/source');

test('index.js records the go-live event in the session-OPEN hook, not the end hook', () => {
  const src = scanSource('index.js', /process\.on\('unhandledRejection'/);
  const start = at(src, 'onStreamStart:');
  const end = at(src, 'onStreamEnd:');
  const call = at(src, 'goLive.record(streamId)');
  assert.ok(start < call && call < end, 'goLive.record must sit inside onStreamStart');
  assert.equal(src.split('goLive.record(').length - 1, 1, 'one call site');
  assert.match(src, /const goLive = createGoLive\(\{ pool \}\)/);
});

test('lifecycle.js calls the start hook only where a NEW session row is inserted (a resume never does)', () => {
  const src = scanSource('lifecycle.js', /module\.exports = \{ createLifecycle, HEARTBEAT_MS \}/);
  const resume = at(src, 'if (resume === true)');
  const resumed = at(src, "return res.json({ ok: true, resumed: true })");
  const insert = at(src, 'INSERT INTO stream.sessions');
  const hook = at(src, 'await onStreamStart(streamId)');
  assert.ok(resume < resumed && resumed < insert && insert < hook, 'the resume branch returns before the insert and the hook');
  assert.equal(src.split('onStreamStart(').length - 1, 1, 'one call of the hook');
});

test('nothing but go-live.js writes stream.go_live_events', () => {
  const files = readdirSync(__dirname).filter((f) => f.endsWith('.js') && !f.includes('.test.'));
  assert.ok(files.length > 40 && files.includes('go-live.js') && files.includes('index.js'), `the scan read the package (${files.length} files)`);
  const writers = files.filter((f) => /INSERT INTO stream\.go_live_events|UPDATE stream\.go_live_events|DELETE FROM stream\.go_live_events/
    .test(scanSource(f, /[\s\S]/)));
  assert.deepEqual(writers, ['go-live.js']);
  assert.match(scanSource('go-live.js', /module\.exports = \{ createGoLive, SAME_STREAM_GAP_MS \}/), /ON CONFLICT \(stream_id\) DO NOTHING/);
});
