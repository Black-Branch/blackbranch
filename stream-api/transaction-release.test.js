'use strict';
// A pooled connection whose transaction's end was not CONFIRMED must never go back to the pool: what
// the pool sends on it next runs inside that open transaction and is lost with it (the reviewer's
// blocker on 78de29c0, membership-lock.js). The shape that does it: a ROLLBACK whose failure is
// swallowed (`.catch(() => {})`) and then a plain `release()`. The fix: keep the rollback's error and
// `release(err)`, which destroys the connection. This scan holds every stream-api file to it; the two
// files listed below still have the old shape and are reported to the lead (outside task 71's range) —
// the list may only shrink.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPORTED = ['content.js', 'instance-config.js'];

function sources() {
  const out = [];
  for (const dir of ['.', 'owner']) {
    const abs = path.join(__dirname, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs)) {
      if (!f.endsWith('.js') || f.includes('.test.')) continue;
      out.push({ name: dir === '.' ? f : `${dir}/${f}`, src: fs.readFileSync(path.join(abs, f), 'utf8') });
    }
  }
  return out;
}

test('no stream-api transaction returns a connection to the pool after a rollback that may have failed', () => {
  const files = sources();
  assert.ok(files.length > 50, `vacuity: only ${files.length} files read`);
  const quiet = /\.query\('ROLLBACK'\)\.catch\(\(\) => \{\}\)/;
  const offenders = files.filter((f) => quiet.test(f.src) && /\b(?:client|db)\.release\(\);/.test(f.src)).map((f) => f.name).sort();
  assert.deepEqual(offenders.filter((n) => !REPORTED.includes(n)), [], 'a NEW transaction swallows its ROLLBACK and puts the connection back');
  // The fixed files keep the fix.
  for (const name of ['identity.js', 'money.js', 'account-erase.js', 'membership-lock.js']) {
    const f = files.find((x) => x.name === name);
    assert.ok(f, `${name} not read`);
    assert.doesNotMatch(f.src, quiet, `${name} swallows a ROLLBACK again`);
  }
  // …and the negative checks above saw real transactions (each of these files has its fix three times).
  // money.js has a fourth since task 113 (a sticker boost's locked update).
  for (const [name, want] of [['identity.js', 3], ['money.js', 4]]) {
    const n = (files.find((x) => x.name === name).src.match(/\.release\(rollbackErr \|\| undefined\);/g) || []).length;
    assert.equal(n, want, `vacuity: ${name} has ${n} fixed releases, expected ${want}`);
  }
  // The list only shrinks: a reported file that is fixed must leave it.
  for (const name of REPORTED) assert.ok(offenders.includes(name), `${name} is fixed — take it off REPORTED`);
});

test('membership-lock.js states the invariant and destroys every connection it did not commit', () => {
  const src = fs.readFileSync(path.join(__dirname, 'membership-lock.js'), 'utf8');
  assert.match(src, /INVARIANT: a connection leaves this module either COMMITTED \(and returned to the pool\) or DESTROYED/);
  assert.match(src, /lock\.release\(committed \? undefined : \(lost \|\| failure \|\| new Error\(`\$\{key\}: transaction state unknown`\)\)\);/);
  // The lock is waited for under a server-side bound, and only THEN is the transaction exempted.
  const bound = src.indexOf('SET LOCAL lock_timeout');
  // Each key of the holder (one for a membership, one per account for withViewerLocks, task 108).
  const lock = src.indexOf("for (const k of keys) await lock.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [k]);");
  const exempt = src.indexOf("SET LOCAL idle_in_transaction_session_timeout = 0");
  assert.ok(bound > 0 && lock > bound && exempt > lock, 'the order is: bound the wait, take the lock, then exempt the holder');
  assert.doesNotMatch(src, /SET LOCAL statement_timeout = 0/);
  assert.match(src, /module\.exports = \{ withMembershipLock, withViewerLocks, MembershipBusy, MAX_WAITING, lockWaitMs, setWaitMsForTest \};\s*$/, 'vacuity: the file was read to its end');
});
