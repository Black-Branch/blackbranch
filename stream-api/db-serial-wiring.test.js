'use strict';
// The database test files run in parallel against one database. An aggregate rebuild (a whole-table
// INSERT … SELECT over stream.users) fails its foreign key when another file deletes a person while
// it runs — and not every deleter takes testlib/db-serial.js (fixture cleanups, product code such
// as identity merges). So every test that rebuilds inside its own transaction takes
// `LOCK TABLE stream.users IN SHARE MODE` first: every writer of stream.users then waits until the
// rollback. account-erase.db.test.js went without it and failed in 3 of 20 full runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const files = [];
// owner/ is absent from the public cut.
for (const dir of ['.', 'owner'].filter((d) => existsSync(join(__dirname, d)))) {
  for (const name of readdirSync(join(__dirname, dir))) if (name.endsWith('.db.test.js')) files.push(join(dir, name));
}

test('every test that runs an aggregate rebuild in its own transaction locks stream.users (SHARE) right after BEGIN, before the rebuild', () => {
  assert.ok(files.length >= 20, `vacuity: ${files.length} database test files read`);
  const rebuilders = files.filter((f) => /createAggregates\(/.test(readFileSync(join(__dirname, f), 'utf8')));
  assert.ok(rebuilders.length >= 2, `vacuity: ${rebuilders.length} files rebuild`);
  for (const f of rebuilders) {
    const src = readFileSync(join(__dirname, f), 'utf8');
    const begin = src.indexOf("query('BEGIN')");
    const rebuild = src.indexOf('createAggregates(', begin);
    if (begin === -1) continue; // no transaction of its own: not this rule's case
    const lock = src.indexOf("query('LOCK TABLE stream.users IN SHARE MODE')", begin);
    assert.ok(lock !== -1 && lock < rebuild, `${f}: the rebuild's transaction does not lock stream.users first`);
    // The transaction's first statement: only comments between BEGIN and the lock.
    const between = src.slice(src.indexOf('\n', begin) + 1, lock).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
    assert.deepEqual(between, ['await client.'], `${f}: the lock is the first statement after BEGIN`);
  }
});
