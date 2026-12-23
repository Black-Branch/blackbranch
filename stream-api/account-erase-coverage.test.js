// Every `stream.*` column that can hold a person is declared — erased by the deletion, forgotten by
// the memory step, or kept with its reason (account-erase.js ERASE_DECLARATION) — exactly once.
// The stream half's twin of web's deletion completeness test (web/app/lib/accountDeletion.test.ts):
// it reads the GENERATED baseline schema (migrations/baseline/schema.sql), so a new table or column
// with a person in it cannot ship without someone deciding what a deletion does with it.
// Run: node --test account-erase-coverage.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { ERASE_DECLARATION } = require('./account-erase');

// A column that can hold a person, by its name: an id, a key, a name, a handle, a free-form body.
const PERSON_SHAPED = /(^|_)(user_id|user_name|username|name|name_lower|nickname|canonical|voter_key|matrix_id|platform_id|member_id|created_by|paused_by|speaker|target|account|body|raw)$/;

/** `CREATE TABLE stream.<t> ( <col> <type>, … );` blocks of a pg_dump, as table → columns. */
function streamTables(sql) {
  const out = new Map();
  for (const m of sql.matchAll(/^CREATE TABLE stream\.(\w+) \(\n([\s\S]*?)\n\);$/gm)) {
    out.set(m[1], m[2].split('\n').map((l) => /^ {4}(\w+) /.exec(l)?.[1]).filter((c) => c && c !== 'CONSTRAINT'));
  }
  return out;
}

function coverageProblems(schema, d) {
  const problems = [];
  const lists = [new Set(d.erased), new Set(d.forgotten), new Set(Object.keys(d.kept))];
  for (const [t, cols] of schema) {
    for (const c of cols) {
      if (!PERSON_SHAPED.test(c)) continue;
      const k = `${t}.${c}`;
      const n = lists.filter((s) => s.has(k)).length;
      if (n !== 1) problems.push(`stream.${k} is declared ${n === 0 ? 'nowhere' : 'twice'}`);
    }
  }
  for (const k of [...d.erased, ...d.forgotten, ...Object.keys(d.kept)]) {
    const [t, c] = k.split('.');
    if (!schema.get(t)?.includes(c)) problems.push(`declared stream.${k} is not in the schema`);
  }
  for (const [k, why] of Object.entries(d.kept)) if (!String(why).trim()) problems.push(`stream.${k} is kept without a reason`);
  return problems;
}

const BASELINE = readFileSync(join(__dirname, '..', 'migrations', 'baseline', 'schema.sql'), 'utf8');

test('every person-shaped column of the stream schema is declared erased, forgotten or kept, exactly once', () => {
  const schema = streamTables(BASELINE);
  // Vacuity: the parse found the stream schema, and read tables to their last column.
  assert.ok(schema.size >= 30, `only ${schema.size} stream tables parsed`);
  assert.ok(schema.get('poll_votes')?.includes('updated_at'), 'stream.poll_votes was not read to its end');
  assert.ok(schema.get('users')?.includes('name'));
  assert.deepEqual(coverageProblems(schema, ERASE_DECLARATION), []);
});

test('the completeness check fails for a new person column nobody declared (mutation)', () => {
  const schema = streamTables(BASELINE);
  const withTable = new Map(schema).set('new_per_person_thing', ['id', 'voter_key']);
  assert.deepEqual(coverageProblems(withTable, ERASE_DECLARATION), ['stream.new_per_person_thing.voter_key is declared nowhere']);
  const withColumn = new Map(schema).set('polls', [...schema.get('polls'), 'closed_by_name']);
  assert.deepEqual(coverageProblems(withColumn, ERASE_DECLARATION), ['stream.polls.closed_by_name is declared nowhere']);
  const twice = { ...ERASE_DECLARATION, kept: { ...ERASE_DECLARATION.kept, 'poll_votes.voter_key': 'twice' } };
  assert.deepEqual(coverageProblems(schema, twice), ['stream.poll_votes.voter_key is declared twice']);
  const gone = { ...ERASE_DECLARATION, erased: [...ERASE_DECLARATION.erased, 'polls.no_such_column'] };
  assert.deepEqual(coverageProblems(schema, gone), ['declared stream.polls.no_such_column is not in the schema']);
});
