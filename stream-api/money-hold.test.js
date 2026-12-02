// The money journal (config/money-journal.mjs, this package's generated copy) and the hold that
// keeps money events on disk while an update has the front door closed (money-hold.js) — task 79.
// The ingresses' own tests are money-hold-ingress.test.js; the real-database replay is
// money-hold.db.test.js.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MONEY_JOURNAL: J } = require('./moneyJournal.generated');
const { createMoneyHold } = require('./money-hold');

/** A scratch install: door/ and money-journal/stream-api/, each in its own temporary folder. */
function scratch({ closed = true, marker = 'reads=1\n' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-hold-'));
  const doorDir = path.join(root, 'door');
  const dir = path.join(root, 'money-journal', 'stream-api');
  fs.mkdirSync(doorDir, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  // The service's journal key (on a bundle: root-owned, read through the service's own group).
  const keyFile = path.join(root, 'money-key');
  fs.writeFileSync(keyFile, require('crypto').randomBytes(32).toString('hex'), { mode: 0o400 });
  if (closed) fs.writeFileSync(path.join(doorDir, 'closed'), 'since=x\n');
  if (marker != null) fs.writeFileSync(path.join(doorDir, 'journal'), marker);
  return {
    root, doorDir, dir,
    env: { BB_DOOR_DIR: doorDir, BB_MONEY_JOURNAL_DIR: dir, BB_MONEY_KEY_FILE: keyFile },
    open() { fs.rmSync(path.join(doorDir, 'closed'), { force: true }); },
    close() { fs.writeFileSync(path.join(doorDir, 'closed'), 'since=y\n'); },
    lines() { try { return fs.readFileSync(path.join(dir, J.FILES.lines), 'utf8'); } catch { return null; } },
    status() { try { return JSON.parse(fs.readFileSync(path.join(dir, J.FILES.status), 'utf8')); } catch { return null; } },
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}
const noSleep = () => Promise.resolve();
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
const quietSync = (fn) => { const e = console.error; console.error = () => {}; try { return fn(); } finally { console.error = e; } };

test('an install that is not a bundle (no door folder, no journal folder in its environment): the hold is never on, whatever is on disk', () => {
  const s = scratch();
  try {
    // The door folder exists and is closed with a marker — but this process was not TOLD where it is.
    const hold = createMoneyHold({ env: {} });
    assert.equal(hold.enabled, false);
    assert.equal(hold.holding(), false);
    assert.equal(hold.keep('kofi', 'kofi:1', { data: {} }), null);
    // One of the two alone is not enough either.
    assert.equal(createMoneyHold({ env: { BB_DOOR_DIR: s.doorDir } }).holding(), false);
    assert.equal(createMoneyHold({ env: { BB_MONEY_JOURNAL_DIR: s.dir } }).holding(), false);
    assert.equal(s.lines(), null, 'nothing written');
  } finally { s.cleanup(); }
});

test('the hold is on only while the door is closed AND an updater that replays wrote the marker in a format this release writes', () => {
  const cases = [
    [{ closed: false }, false, 'door open'],
    [{ closed: true, marker: null }, false, 'closed by an updater with no journal (0.1.0-preview.5 or older): the old behavior, nothing held'],
    [{ closed: true, marker: 'reads=2\n' }, false, 'the updater reads only a format this release does not write: not held (the way back could not apply it)'],
    [{ closed: true, marker: 'garbage\n' }, false, 'an unreadable marker'],
    [{ closed: true, marker: 'reads=1\n' }, true, 'closed, marker reads=1'],
    [{ closed: true, marker: 'reads=2\nreads=1\n' }, true, 'a newer updater that also reads 1'],
  ];
  for (const [opts, want, why] of cases) {
    const s = scratch(opts);
    try { assert.equal(createMoneyHold({ env: s.env }).holding(), want, why); } finally { s.cleanup(); }
  }
});

test('keep: one line, written as "\\n" + JSON (sealed) + "\\n", flushed (fsync) before it returns; the folder flushed when the file is new', () => {
  const s = scratch();
  try {
    const calls = [];
    const spy = { ...fs };
    for (const k of ['openSync', 'writeSync', 'fsyncSync', 'closeSync']) spy[k] = (...a) => { calls.push(k); return fs[k](...a); };
    const hold = createMoneyHold({ env: s.env, fs: spy });
    const line = hold.keep('kofi', 'kofi:tx1', { data: { amount: '3.00' } });
    assert.ok(line && line.id);
    assert.equal(line.v, 1);
    assert.equal(line.ingress, 'kofi');
    assert.equal(line.key, 'kofi:tx1');
    assert.deepEqual(line.fields, { data: { amount: '3.00' } });
    const text = s.lines();
    // The line's own bytes, then its seal before the closing brace.
    const body = JSON.stringify(line);
    assert.match(text, /^\n\{.*,"mac":"[0-9a-f]{64}"\}\n$/);
    assert.equal(text.slice(1, body.length), body.slice(0, -1), 'the sealed bytes are the line as it was made');
    // The line's file: open, write, fsync, close — then the new file's folder: open, fsync, close.
    const first = calls.slice(0, 7);
    assert.deepEqual(first, ['openSync', 'writeSync', 'fsyncSync', 'closeSync', 'openSync', 'fsyncSync', 'closeSync']);
    // A second line: no folder flush (the name is already durable).
    calls.length = 0;
    hold.keep('kofi', 'kofi:tx2', { data: {} });
    assert.deepEqual(calls.slice(0, 4), ['openSync', 'writeSync', 'fsyncSync', 'closeSync']);
    assert.ok(!calls.slice(4).includes('fsyncSync'), 'no folder flush for an existing file');
    assert.equal(fs.statSync(path.join(s.dir, J.FILES.lines)).mode & 0o777, 0o600, 'the lines hold names: mode 600');
  } finally { s.cleanup(); }
});

test('keep THROWS when the door is closed and the line cannot be written (the sender is then answered an error, never "ok")', () => {
  const s = scratch();
  try {
    fs.rmSync(s.dir, { recursive: true });
    const hold = createMoneyHold({ env: s.env });
    assert.equal(hold.holding(), true);
    assert.throws(() => hold.keep('kofi', 'kofi:tx1', { data: {} }));
    // fsync failing is a failure too.
    fs.mkdirSync(s.dir, { recursive: true });
    const bad = { ...fs, fsyncSync: () => { const e = new Error('EIO'); e.code = 'EIO'; throw e; } };
    assert.throws(() => createMoneyHold({ env: s.env, fs: bad }).keep('kofi', 'kofi:tx1', { data: {} }), /EIO/);
  } finally { s.cleanup(); }
});

test('replay: nothing applied while the door is closed; once open, each line in order through its applier, marked applied, spaced, then the journal is cleared and the counts kept', async () => {
  const s = scratch();
  try {
    const sleeps = [];
    const hold = createMoneyHold({ env: s.env, sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); } });
    const seen = [];
    hold.register('kofi', async (f, l) => { seen.push(['kofi', f.data.n, l.key]); });
    hold.register('alert', async (f) => { seen.push(['alert', f.body.n]); });
    hold.keep('kofi', 'kofi:a', { data: { n: 1 } });
    hold.keep('alert', 'alert:twitch:b', { body: { n: 2 } });
    hold.keep('kofi', 'kofi:c', { data: { n: 3 } });
    await hold.pass();
    assert.deepEqual(seen, [], 'the door is closed: nothing applied');
    s.open();
    assert.equal(hold.holding(), false);
    await hold.pass();
    assert.deepEqual(seen, [['kofi', 1, 'kofi:a'], ['alert', 2], ['kofi', 3, 'kofi:c']]);
    assert.deepEqual(sleeps, [J.SPACING_MS, J.SPACING_MS, J.SPACING_MS], 'spaced, so their alerts never fire in one second');
    assert.equal(s.lines(), null, 'every line applied: the journal (names, messages) is removed');
    const st = s.status();
    assert.equal(st.kept, 3);
    assert.equal(st.applied, 3);
    assert.equal(st.waiting, 0);
    assert.ok(st.doneAt);
    // A second pass applies nothing again.
    await hold.pass();
    assert.equal(seen.length, 3);
  } finally { s.cleanup(); }
});

test('restart: killed between applying a line and marking it applied, the next process applies it again (the ledger dedups it); a fully applied line is never applied twice', async () => {
  const s = scratch();
  try {
    const first = createMoneyHold({ env: s.env, sleep: noSleep });
    first.keep('kofi', 'kofi:a', { data: { n: 1 } });
    first.keep('kofi', 'kofi:b', { data: { n: 2 } });
    s.open();
    // The "kill": line a applies, then the process dies before its mark is flushed.
    const markFails = { ...fs, openSync: (f, ...r) => { if (String(f).endsWith(J.FILES.applied)) throw Object.assign(new Error('killed'), { code: 'KILLED' }); return fs.openSync(f, ...r); } };
    const dying = createMoneyHold({ env: s.env, fs: markFails, sleep: noSleep });
    const appliedByDying = [];
    dying.register('kofi', async (f) => { appliedByDying.push(f.data.n); });
    await dying.pass();
    assert.deepEqual(appliedByDying, [1], 'applied, then died before the mark');
    // The next start: both are still to apply (a was never marked) — a again, then b.
    const next = createMoneyHold({ env: s.env, sleep: noSleep });
    const appliedByNext = [];
    next.register('kofi', async (f) => { appliedByNext.push(f.data.n); });
    await next.pass();
    assert.deepEqual(appliedByNext, [1, 2]);
    // And a third start applies nothing.
    const third = createMoneyHold({ env: s.env, sleep: noSleep });
    const none = [];
    third.register('kofi', async (f) => { none.push(f.data.n); });
    await third.pass();
    assert.deepEqual(none, []);
  } finally { s.cleanup(); }
});

test('retry: a line whose applier throws is kept and tried again next pass, and never stops the lines after it', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    let down = true;
    const seen = [];
    hold.register('kofi', async (f) => {
      if (f.data.n === 1 && down) throw Object.assign(new Error('the database is away'), { code: 'ECONNREFUSED' });
      seen.push(f.data.n);
    });
    hold.keep('kofi', 'kofi:a', { data: { n: 1 } });
    hold.keep('kofi', 'kofi:b', { data: { n: 2 } });
    s.open();
    await hold.pass();
    assert.deepEqual(seen, [2], 'the line after a failing one is applied');
    const st = s.status();
    assert.equal(st.waiting, 1);
    assert.match(st.reasons.join(' '), /1 not applied yet: ECONNREFUSED/);
    assert.ok(s.lines(), 'the journal stays while a line waits');
    down = false;
    await hold.pass();
    assert.deepEqual(seen, [2, 1]);
    assert.equal(s.lines(), null);
    assert.equal(s.status().waiting, 0);
  } finally { s.cleanup(); }
});

test('one event, two lines (a redelivery, a history replay): applied once, the second marked same-event', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('streamlabs', async (f) => { seen.push(f.donation._id); });
    hold.keep('streamlabs', 'streamlabs:d1', { donation: { _id: 'd1' } });
    hold.keep('streamlabs', 'streamlabs:d1', { donation: { _id: 'd1' } });
    hold.keep('streamlabs', '', { donation: { _id: null } });
    hold.keep('streamlabs', '', { donation: { _id: null } });
    s.open();
    await hold.pass();
    assert.deepEqual(seen, ['d1', null, null], 'a line with no key is never merged with another (its normal path decides, as a live one does)');
    assert.equal(s.status().kept, 4);
    assert.equal(s.status().applied, 4);
  } finally { s.cleanup(); }
});

test('a torn last line (power cut mid-write, never answered ok) is counted as torn, never applied, and never runs into the next line', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('kofi', async (f) => { seen.push(f.data.n); });
    hold.keep('kofi', 'kofi:a', { data: { n: 1 } });
    // The cut: half a line, no closing newline.
    fs.appendFileSync(path.join(s.dir, J.FILES.lines), '\n{"v":1,"id":"torn","ingress":"kofi","key":"kofi:t","fields":{"data":{"n":');
    // The next keep starts with its own newline, so it stands alone.
    hold.keep('kofi', 'kofi:b', { data: { n: 2 } });
    const parsed = J.parseLines(s.lines());
    assert.equal(parsed.torn, 1);
    assert.deepEqual(parsed.lines.map((l) => l.key), ['kofi:a', 'kofi:b']);
    s.open();
    await hold.pass();
    assert.deepEqual(seen, [1, 2]);
    assert.equal(s.status().torn, 1);
    assert.equal(s.lines(), null, 'a torn line never blocks the journal from finishing (it was never acknowledged)');
  } finally { s.cleanup(); }
});

test('a line in a format this release does not know, or of a kind it has no path for: KEPT on disk, counted as waiting, never applied, never dropped — and the lines around it are applied', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('kofi', async (f) => { seen.push(f.data.n); });
    hold.keep('kofi', 'kofi:a', { data: { n: 1 } });
    fs.appendFileSync(path.join(s.dir, J.FILES.lines), '\n' + JSON.stringify({ v: 2, id: 'from-a-newer-release', ingress: 'kofi', key: 'kofi:n', at: 'x', fields: { data: { n: 9 } } }) + '\n');
    hold.keep('mystery', 'mystery:1', { what: 1 });
    hold.keep('kofi', 'kofi:b', { data: { n: 2 } });
    s.open();
    await hold.pass();
    await hold.pass();
    assert.deepEqual(seen, [1, 2]);
    const st = s.status();
    assert.equal(st.waiting, 2);
    assert.match(st.reasons.join(' '), /2 in a format or of a kind this release cannot apply/);
    const still = J.parseLines(s.lines()).lines.map((l) => l.id);
    assert.ok(still.includes('from-a-newer-release'), 'never dropped');
  } finally { s.cleanup(); }
});

test('the next update closes the door in the middle of a replay: the replay stops before the next line and waits', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('kofi', async (f) => { seen.push(f.data.n); if (f.data.n === 1) s.close(); });
    hold.keep('kofi', 'kofi:a', { data: { n: 1 } });
    hold.keep('kofi', 'kofi:b', { data: { n: 2 } });
    s.open();
    await hold.pass();
    assert.deepEqual(seen, [1]);
    s.open();
    await hold.pass();
    assert.deepEqual(seen, [1, 2]);
  } finally { s.cleanup(); }
});

test('stop: no pass after it, and a running pass finishes the line it is applying', async () => {
  const s = scratch();
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('kofi', async (f) => { if (f.data.n === 1) await gate; seen.push(f.data.n); });
    hold.keep('kofi', 'kofi:a', { data: { n: 1 } });
    hold.keep('kofi', 'kofi:b', { data: { n: 2 } });
    s.open();
    const running = hold.pass();
    const stopping = hold.stop();
    release();
    await stopping;
    await running;
    assert.deepEqual(seen, [1], 'the line in hand finished; the next was left for the next start');
    await hold.pass();
    assert.deepEqual(seen, [1]);
  } finally { s.cleanup(); }
});

// ── Only this service's own lines are applied (the review of task 79, should-fix 2) ────────────
// Each line carries a MAC over its own bytes, made with a key derived from the service's key file.
// A line without it, with another key's, or with one byte changed is NOT applied, writes nothing,
// is counted and shown ("not applied: not written by this install"), and is never dropped.
const INGRESSES = ['kofi', 'patreon', 'streamlabs', 'alert', 'chatevent', 'stripe', 'paypal'];
function forge(s, o) { fs.appendFileSync(path.join(s.dir, J.FILES.lines), '\n' + JSON.stringify(o) + '\n'); }
test('a forged line — of every ingress — is never applied, writes nothing, is counted and kept; the real lines around it are applied', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    for (const i of INGRESSES) hold.register(i, async (f) => { seen.push([i, f.n]); });
    hold.keep('kofi', 'kofi:real-1', { n: 'real-1' });
    for (const i of INGRESSES) {
      // No seal at all; a seal of the right shape but not this key's.
      forge(s, { v: 1, id: `forged-${i}`, ingress: i, key: `${i}:forged`, at: 'x', fields: { n: `forged-${i}` } });
      const body = JSON.stringify({ v: 1, id: `forged2-${i}`, ingress: i, key: `${i}:forged2`, at: 'x', fields: { n: `forged2-${i}` } });
      fs.appendFileSync(path.join(s.dir, J.FILES.lines), '\n' + body.slice(0, -1) + `,"mac":"${'ab'.repeat(32)}"}\n`);
    }
    hold.keep('alert', 'alert:real-2', { n: 'real-2' });
    s.open();
    await quiet(() => hold.pass());
    await quiet(() => hold.pass());
    assert.deepEqual(seen, [['kofi', 'real-1'], ['alert', 'real-2']], 'only this service\'s own lines were applied');
    const st = s.status();
    assert.equal(st.notOurs, INGRESSES.length * 2);
    assert.equal(st.waiting, INGRESSES.length * 2);
    assert.ok(st.reasons.includes(`${INGRESSES.length * 2} not applied: not written by this install`), JSON.stringify(st.reasons));
    assert.ok(s.lines() && s.lines().includes('forged-kofi'), 'kept on disk for a person to look at, never dropped');
  } finally { s.cleanup(); }
});

test('a real line with ONE byte changed (the amount) is not applied; a line sealed with another install\'s key is not applied', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('kofi', async (f) => { seen.push(f.data.amount); });
    hold.keep('kofi', 'kofi:a', { data: { amount: '3.00' } });
    const file = path.join(s.dir, J.FILES.lines);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"3.00"', '"9.00"'));
    // Another install (its own key file) writes a perfectly sealed line into this folder.
    const other = scratch();
    try {
      const theirs = createMoneyHold({ env: { ...other.env, BB_MONEY_JOURNAL_DIR: s.dir }, sleep: noSleep });
      theirs.keep('kofi', 'kofi:b', { data: { amount: '5.00' } });
    } finally { other.cleanup(); }
    s.open();
    await quiet(() => hold.pass());
    assert.deepEqual(seen, [], 'neither line was applied');
    assert.equal(s.status().notOurs, 2);
  } finally { s.cleanup(); }
});

test('the rollback case: the release an update goes back to reads the same key file, so it applies what the newer release kept', async () => {
  const s = scratch();
  try {
    const newer = createMoneyHold({ env: s.env, sleep: noSleep });
    newer.keep('alert', 'alert:x', { n: 1 });
    s.open();
    // The release from before: another process, the same install, the same key file (it is in
    // $BB_HOME/money-key, which a restore never touches — install/money-journal.test.mjs).
    const older = createMoneyHold({ env: { ...s.env }, sleep: noSleep });
    const seen = [];
    older.register('alert', async (f) => { seen.push(f.n); });
    await quiet(() => older.pass());
    assert.deepEqual(seen, [1]);
  } finally { s.cleanup(); }
});

// The second review of task 79, should-fix 1: the folders configured but no usable key must REFUSE
// while the door is closed (never "no hold": that wrote the ledger and answered ok during an update a
// rollback then erased). Three ways a key is unusable: missing, unreadable, too short.
function keyCases(s) {
  const unreadable = { ...fs, readFileSync: (f, ...r) => { if (f === s.env.BB_MONEY_KEY_FILE) throw Object.assign(new Error('no'), { code: 'EACCES' }); return fs.readFileSync(f, ...r); } };
  const short = path.join(s.root, 'short-key');
  fs.writeFileSync(short, 'abc');
  return [
    ['missing', { env: { ...s.env, BB_MONEY_KEY_FILE: path.join(s.root, 'missing') } }],
    ['unreadable', { env: s.env, fs: unreadable }],
    ['too short', { env: { ...s.env, BB_MONEY_KEY_FILE: short } }],
  ];
}
test('no usable key, the door closed by an updater that replays: the hold REFUSES — keep throws, holding() is true (the choke point refuses), nothing is written, nothing replays', () => {
  const s = scratch();
  try {
    for (const [why, opts] of keyCases(s)) {
      const hold = quietSync(() => createMoneyHold(opts));
      assert.equal(hold.enabled, false, why);
      assert.equal(hold.holding(), true, `${why}: the ledger's choke point must refuse while the door is closed`);
      let built = 0;
      assert.throws(() => hold.keep('kofi', 'kofi:a', () => { built++; return { data: {} }; }), (e) => e.code === 'NO_JOURNAL_KEY', why);
      assert.equal(built, 0, `${why}: nothing built`);
      assert.equal(s.lines(), null, `${why}: nothing written`);
      const k = JSON.parse(fs.readFileSync(path.join(s.dir, 'key.json'), 'utf8'));
      assert.deepEqual([k.ok, k.problem], [false, why], 'said for people in key.json');
    }
  } finally { s.cleanup(); }
});

test('no usable key, the door OPEN: payments flow as always (nothing held), the replay waits, and key.json says the problem', async () => {
  const s = scratch();
  try {
    s.open();
    for (const [why, opts] of keyCases(s)) {
      const hold = quietSync(() => createMoneyHold(opts));
      assert.equal(hold.holding(), false, why);
      assert.equal(hold.keep('kofi', 'kofi:a', { data: {} }), null, why);
      await hold.pass();
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, 'key.json'), 'utf8')).ok, false);
    // A usable key: key.json says so.
    createMoneyHold({ env: s.env });
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, 'key.json'), 'utf8')).ok, true);
  } finally { s.cleanup(); }
});

test('with the hold off, a lazily built line is never built: a throwing builder cannot fail the payment', () => {
  const s = scratch();
  try {
    s.open();
    const hold = createMoneyHold({ env: s.env });
    let built = 0;
    assert.equal(hold.keep('stripe', 'stripe:e', () => { built++; throw new Error('the strip failed'); }), null);
    assert.equal(built, 0);
    assert.equal(createMoneyHold({ env: {} }).keep('stripe', 'stripe:e', () => { built++; throw new Error('x'); }), null);
    assert.equal(built, 0);
    // With the hold on it is built, once, and its throw is the keep's (the route answers 503).
    s.close();
    assert.throws(() => hold.keep('stripe', 'stripe:e', () => { built++; throw new Error('the strip failed'); }), /the strip failed/);
    assert.equal(built, 1);
  } finally { s.cleanup(); }
});

test('a forged "applied" mark does not stop its line being applied; a real mark with one byte changed does not either; both are counted and shown', async () => {
  const s = scratch();
  try {
    // First: a real line and a real mark, made by a process that then stops (so the mark is genuine).
    const first = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    first.register('kofi', async (f) => { seen.push(f.data.n); });
    const a = first.keep('kofi', 'kofi:a', { data: { n: 'a' } });
    const b = first.keep('kofi', 'kofi:b', { data: { n: 'b' } });
    const marks = path.join(s.dir, J.FILES.applied);
    // A file-only writer marks line a applied (no seal) and copies a real-looking seal onto line b's mark.
    fs.appendFileSync(marks, '\n' + JSON.stringify({ id: a.id, outcome: 'applied', at: 'x' }) + '\n');
    fs.appendFileSync(marks, '\n' + JSON.stringify({ id: b.id, outcome: 'applied', at: 'x' }).slice(0, -1) + `,"mac":"${'ef'.repeat(32)}"}\n`);
    s.open();
    await quiet(() => first.pass());
    assert.deepEqual(seen, ['a', 'b'], 'both lines applied through their normal path despite the forged marks');
    const st = s.status();
    // The journal finished (every line applied): the not-believed marks are HISTORY, never a standing count.
    assert.equal(st.forgedMarks, 0);
    assert.equal(st.forgedMarksResolved, 2);
    assert.ok(st.doneAt);
    assert.ok(st.reasons.some((r) => /2 "applied" mark\(s\) not written by this install/.test(r)), JSON.stringify(st.reasons));
  } finally { s.cleanup(); }
});

test('a real applied mark with one byte changed is not believed (its line is applied again; the ledger dedups it)', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('kofi', async (f) => { seen.push(f.data.n); });
    hold.keep('kofi', 'kofi:a', { data: { n: 'a' } });
    hold.keep('mystery', 'mystery:1', { n: 1 }); // keeps the journal from finishing, so the marks stay
    s.open();
    await quiet(() => hold.pass());
    assert.deepEqual(seen, ['a']);
    const marks = path.join(s.dir, J.FILES.applied);
    fs.writeFileSync(marks, fs.readFileSync(marks, 'utf8').replace('"outcome":"applied"', '"outcome":"applieD"'));
    await quiet(() => hold.pass());
    assert.deepEqual(seen, ['a', 'a'], 'the changed mark was not believed: the line went through its normal path again');
    assert.equal(s.status().forgedMarks, 1);
  } finally { s.cleanup(); }
});

test('a damaged mark on a line with NO key (no durable dedup) is NOT applied again: held for a person, counted, kept; a keyed one is applied again', async () => {
  const s = scratch();
  try {
    const hold = createMoneyHold({ env: s.env, sleep: noSleep });
    const seen = [];
    hold.register('streamlabs', async (f) => { seen.push(f.n); });
    hold.keep('streamlabs', '', { n: 'keyless' });
    hold.keep('streamlabs', 'streamlabs:k1', { n: 'keyed' });
    hold.keep('mystery', 'mystery:1', { n: 0 }); // keeps the journal (and its marks) from finishing
    s.open();
    await quiet(() => hold.pass());
    assert.deepEqual(seen, ['keyless', 'keyed']);
    const marks = path.join(s.dir, J.FILES.applied);
    // Both real marks damaged (one byte each).
    fs.writeFileSync(marks, fs.readFileSync(marks, 'utf8').replaceAll('"outcome":"applied"', '"outcome":"applieD"'));
    await quiet(() => hold.pass());
    await quiet(() => hold.pass());
    assert.deepEqual(seen, ['keyless', 'keyed', 'keyed'], 'the keyed line went again (its path dedups); the keyless one did NOT');
    const st = s.status();
    assert.equal(st.markHeld, 1);
    assert.ok(st.reasons.some((r) => /1 held for a person: its "applied" mark is not this install's and it has no key/.test(r)), JSON.stringify(st.reasons));
    assert.ok(s.lines().includes('keyless'), 'held on disk, never dropped');
  } finally { s.cleanup(); }
});

test('every ingress a release registers is on one side of the rule: its path dedups durably on a non-empty key', () => {
  assert.deepEqual([...J.DEDUP_DURABLE].sort(), ['alert', 'chatevent', 'kofi', 'patreon', 'paypal', 'streamlabs', 'stripe']);
});

test('status.json is for people: the hold writes it and never reads it, so nothing in it can skip a replay', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'config', 'money-journal.mjs'), 'utf8');
  assert.match(src, /return \{ enabled, keep, holding, register, pass, start, stop \};\s*\},\s*\};\s*$/, 'END of the module read');
  assert.equal((src.match(/FILES\.status/g) || []).length, 1, 'FILES.status is used once — by writeStatus');
  assert.match(src, /const file = path\.join\(statusDir, MONEY_JOURNAL\.FILES\.status\);\s*const tmp = /);
  assert.doesNotMatch(src, /readFileSync\([^)]*status/i, 'nothing reads a status file');
});

// END anchor: the module this file tests ends with its exports.
test('vacuity: the hold module was read whole', () => {
  const src = fs.readFileSync(path.join(__dirname, 'money-hold.js'), 'utf8');
  assert.match(src, /module\.exports = \{ createMoneyHold \};\s*$/);
});
