// The read-aloud rule (read-aloud.js): when the streamer's last word makes a chat message recognised.
// Made-up lines only.
//
// Run: node --test read-aloud.test.js

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tokens, recognise, FUNCTION_WORDS } = require('./read-aloud');

const NOW = 1_000_000;
/** His words as tokens, one id per word. */
const said = (text) => tokens(text).map((tok, i) => ({ tok, id: `w${i}` }));
const msg = (key, text, ts = NOW - 5000) => ({ key, ts, toks: tokens(text) });
const run = (text, messages, { now = NOW, last = new Map() } = {}) => recognise({ words: said(text), messages, now, last });

test('tokens: lower case, apostrophes kept inside a word (a curly one too), every other mark a break', () => {
  assert.deepEqual(tokens("Don’t STOP-the purple_giraffe's (dance)!"), ["don't", 'stop', 'the', 'purple', "giraffe's", 'dance']);
  assert.deepEqual(tokens(''), []);
  assert.ok(FUNCTION_WORDS.has("don't") && FUNCTION_WORDS.has('the') && !FUNCTION_WORDS.has('giraffe'));
});

test('A: his last three words are the message\'s first three, or its second to fourth, or its third to fifth', () => {
  const m = [msg('m1', 'purple giraffes dance slowly at midnight')];
  for (const [text, msgIdx] of [['well purple giraffes dance', 2], ['so giraffes dance slowly', 3], ['hm dance slowly at', 4]]) {
    const hit = run(text, m);
    assert.ok(hit, text);
    assert.equal(hit.key, 'm1');
    assert.equal(hit.msgIdx, msgIdx);
    assert.equal(hit.toIdx, 3, 'the word that made it sure: his last');
    assert.equal(hit.fromIdx, 1);
  }
  assert.equal(run('ok slowly at midnight', m), null, 'starting at the fourth word: not the start rule, and three words are too few for B');
  assert.equal(run('purple giraffes dance now', m), null, 'only at his last word: once he says another, A no longer holds there');
});

test('A: needs at least one word that is not a function word, and a message of three words or more', () => {
  assert.equal(run('so it is the', [msg('m1', 'it is the end')]), null, 'three function words');
  assert.ok(run('so it is them', [msg('m1', 'it is them')]) === null, 'all function words again');
  assert.ok(run('so it is pancakes', [msg('m1', 'it is pancakes')]), 'one real word is enough');
  assert.equal(run('so big pancakes', [msg('m1', 'big pancakes')]), null, 'a two-word message is never recognised');
});

test('B: four of the message\'s words in order within his last seven, at least two real words', () => {
  const m = [msg('m1', 'honestly the purple giraffe was dancing on my roof all night')];
  const hit = run('he says purple uh giraffe was um dancing', m);
  assert.ok(hit, 'four in order with fillers between');
  assert.equal(hit.msgIdx, 5, 'his last word is the message\'s "dancing"');
  assert.equal(hit.fromIdx, 2, 'from his "purple"');
  assert.deepEqual(hit.pairs, [[2, 2], [4, 3], [5, 4], [7, 5]]);
  assert.equal(run('purple x y z giraffe was dancing', m) !== null, true, 'within seven of his words');
  assert.equal(run('purple x y z q giraffe was dancing', m), null, 'eight: "purple" has left his window');
  assert.equal(run('so on my roof', m), null, 'four in order but only one real word ("roof")');
  assert.ok(run('x on my roof all', m), 'two real words ("roof", "all" is not a function word)');
});

test('B: the four must lie within seven words of the message, and the message needs four words', () => {
  const far = [msg('m1', 'purple a b c d e f g giraffe dancing roof')];
  assert.equal(run('purple giraffe dancing roof', far), null, 'more than seven of the message\'s words apart');
  assert.equal(run('giraffe uh dancing roof', [msg('m1', 'giraffe dancing roof')]), null, 'B never on a three-word message; A needs the three said in a row');
  assert.ok(run('giraffe dancing roof', [msg('m1', 'giraffe dancing roof')]), 'premise: said in a row, A has it');
});

test('90 s: an older message is never recognised; 20 s: one recognition per message', () => {
  assert.equal(run('well purple giraffes dance', [msg('m1', 'purple giraffes dance', NOW - 90_001)]), null);
  assert.ok(run('well purple giraffes dance', [msg('m1', 'purple giraffes dance', NOW - 90_000)]));
  const last = new Map([['m1', NOW - 19_999]]);
  assert.equal(run('well purple giraffes dance', [msg('m1', 'purple giraffes dance')], { last }), null);
  last.set('m1', NOW - 20_000);
  assert.ok(run('well purple giraffes dance', [msg('m1', 'purple giraffes dance')], { last }));
  assert.equal(last.get('m1'), NOW - 20_000, 'recognise never writes the map: the caller records a hit');
});

test('two messages at the same word: the newer one', () => {
  const older = msg('old', 'purple giraffes dance tonight', NOW - 30_000);
  const newer = msg('new', 'purple giraffes dance forever', NOW - 2000);
  assert.equal(run('ok purple giraffes dance', [newer, older]).key, 'new');
  assert.equal(run('ok purple giraffes dance', [older, newer]).key, 'new');
});

test('the whole list or only its tail: the same answer (the owner\'s replay may pass either)', () => {
  const m = [msg('m1', 'honestly the purple giraffe was dancing')];
  const all = said('a b c d e f g h i the purple giraffe was dancing');
  const a = recognise({ words: all, messages: m, now: NOW, last: new Map() });
  const b = recognise({ words: all.slice(-7), messages: m, now: NOW, last: new Map() });
  assert.equal(a.msgIdx, b.msgIdx);
  assert.equal(a.toIdx - a.fromIdx, b.toIdx - b.fromIdx);
});
