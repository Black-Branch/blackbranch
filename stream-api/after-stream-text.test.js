// The after-stream text's rules (after-stream-text.js), run on made-up speech: the edit check (only
// words left out; punctuation and capitals free), the kept words back on their lines with their
// starts, a sentence's time from its own words, and a translation cut into lines by characters.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkEdit, mapBack, sentencesOf, cutLines, parseNumbered, groupBy } = require('./after-stream-text');

test('checkEdit accepts words left out, punctuation, capitals and apostrophes', () => {
  const spoken = 'so uh i think that the the budget is um fine right';
  const edited = 'So I think that the budget is fine, right?';
  const c = checkEdit(spoken, edited);
  assert.equal(c.ok, true);
  assert.equal(c.of, 12);
  assert.equal(c.removed, 3);
  assert.equal(checkEdit('he said dont do it', '"He said: don\'t do it—"').ok, true);
  assert.equal(checkEdit('', '').ok, true);
});

test('checkEdit refuses an added, a replaced or a moved word, too much left out, and no answer', () => {
  const spoken = 'we went to the store and then we came home';
  assert.deepEqual(checkEdit(spoken, 'We went to the big store and then we came home.'), { ok: false, why: 'changed' });
  assert.deepEqual(checkEdit(spoken, 'We went to the shop and then we came home.'), { ok: false, why: 'changed' });
  assert.deepEqual(checkEdit(spoken, 'Then we went to the store and we came home.'), { ok: false, why: 'changed' });
  assert.deepEqual(checkEdit(spoken, 'We came home.'), { ok: false, why: 'too_much' });
  assert.deepEqual(checkEdit(spoken, undefined), { ok: false, why: 'missing' });
  // Two of ten left out is under the limit; over a limit of the caller's own, refused.
  assert.equal(checkEdit(spoken, 'We went to the store, then came home.').ok, true);
  assert.deepEqual(checkEdit(spoken, 'We went to the store, then came home.', 0.1), { ok: false, why: 'too_much' });
});

test('checkEdit refuses a negation left out, unless the same one is said again close by and kept', () => {
  assert.deepEqual(checkEdit("I'm not saying he cheated", "I'm saying he cheated."), { ok: false, why: 'negation' });
  assert.equal(checkEdit("I don't, I don't think so", "I don't think so.").ok, true);
  assert.deepEqual(checkEdit('it is nothing we did wrong today ok', 'It is we did wrong today, ok?'), { ok: false, why: 'negation' });
  assert.deepEqual(checkEdit('we cant do that here', 'We do that here.'), { ok: false, why: 'negation' });
  // The repeat must be the same word: a "not" kept does not stand for a "never" left out.
  assert.deepEqual(checkEdit('i never i did not go', 'I did not go.', 1), { ok: false, why: 'negation' });
  assert.equal(checkEdit('no no no that is wrong', 'No, that is wrong.', 1).ok, true);
  // A "not" kept in another clause close by is not a repeat: a word kept between the two means it is not a stutter.
  assert.deepEqual(checkEdit("it's not good, it's not bad", "It's good, it's not bad."), { ok: false, why: 'negation' });
  assert.equal(checkEdit("it's not, um, it's not bad", "It's not bad.", 1).ok, true);
});

test('checkEdit refuses a "like" left out before a number or "a", where it means "about" or "similar to"', () => {
  assert.deepEqual(checkEdit('I said it, like, 30 seconds ago', 'I said it 30 seconds ago.'), { ok: false, why: 'like' });
  assert.deepEqual(checkEdit('she was like a movie villain', 'She was a movie villain.'), { ok: false, why: 'like' });
  assert.deepEqual(checkEdit('cut it back to like once a week', 'Cut it back to once a week.'), { ok: false, why: 'like' });
  assert.equal(checkEdit('it was, like, really good', 'It was really good.').ok, true);
  assert.equal(checkEdit('it was like 30 seconds ago', 'It was like 30 seconds ago.').ok, true);
});

// Each refused case below is a meaning change the real model made on a past stream (2026-12-15).
test('checkEdit lets "like", "you know" and "I mean" go only where set off; never "hmm" or part of a hyphenated word', () => {
  const refused = (spoken, edited) => assert.deepEqual(checkEdit(spoken, edited), { ok: false, why: 'filler' });
  refused('Like I give a toss what she thinks.', 'I give a toss what she thinks.');
  refused('Like, that is a rebuttal.', 'That is a rebuttal.');
  refused('it was like really good', 'It was really good.');
  refused('tell me what hmm meeting means', 'Tell me what meeting means.');
  refused('so you know what I think', 'So what I think.');
  refused('Oh, uh-oh.', 'Oh-oh.');
  refused('Yeah, of course they will come back. Uh-huh.', 'Yeah, of course they will come back.');
  assert.equal(checkEdit('it was, like, really good', 'It was really good.').ok, true);
  assert.equal(checkEdit('and, you know, it is early', 'And it is early.').ok, true);
  assert.equal(checkEdit('You know, Casey, I do not think so.', 'Casey, I do not think so.').ok, true);
  assert.equal(checkEdit('So, I mean, it works for the people who use it', 'So it works for the people who use it.').ok, true);
  assert.equal(checkEdit('um so uh we are back', 'So we are back.').ok, true);
});

test('checkEdit refuses a cut of more than six words unless the words are said again after it', () => {
  assert.deepEqual(
    checkEdit('the way that I look at the whole thing and the way. Um, one, there is a rule', 'One, there is a rule.', 1),
    { ok: false, why: 'long_cut' },
  );
  assert.equal(checkEdit('back to the closing stages of the race, back to the closing stages of the race and', 'Back to the closing stages of the race and', 1).ok, true);
});

test('mapBack keeps each word on the line it was said in, with its start; a line can be left empty', () => {
  const lines = [
    { text: 'um so the', w: [0, 300, 600] },
    { text: 'uh uh', w: [0, 200] },
    { text: 'plan is is good, you know,', w: [0, 100, 200, 300, 400, 500] },
    { text: 'okay', w: null },
  ];
  const edited = 'So the plan is good — okay?';
  assert.equal(checkEdit(lines.map((l) => l.text).join(' '), edited, 1).ok, true);
  assert.deepEqual(mapBack(lines, edited), [
    { text: 'So the', starts: [300, 600] },
    { text: '', starts: [] },
    // The repeated "is": the first one said is the one kept. The lone dash goes with the word before.
    { text: 'plan is good —', starts: [0, 100, 300, 300] },
    { text: 'okay?', starts: null },
  ]);
  // A leading mark goes with the word after it.
  assert.deepEqual(mapBack([{ text: 'he said stop', w: null }], 'He said, “ stop”'), [{ text: 'He said, “ stop”', starts: null }]);
});

test('a sentence takes its time from its own first and last words', () => {
  // Line 1: 10.0–12.0 s, words at +0, +0.5, +1.5. Line 2: 12.0–14.0, no starts (spread evenly).
  const lines = [
    { a: 10, b: 12, text: 'Is it done? Yes', starts: [0, 500, 900, 1500] },
    { a: 12, b: 14, text: 'it is. And', starts: null },
  ];
  assert.deepEqual(sentencesOf(lines), [
    // "done?" ends where the next word in its line starts.
    { a: 10, b: 11.5, text: 'Is it done?' },
    // "Yes" from 11.5; "is." ends at the next word's start in its line (12 + 2·2/3).
    { a: 11.5, b: 12 + 4 / 3, text: 'Yes it is.' },
    // The passage's end closes the last one.
    { a: 12 + 4 / 3, b: 14, text: 'And' },
  ]);
});

test('a translation is cut into lines of at most 84 characters, its time shared by characters', () => {
  const text = `${'palabra '.repeat(20).trim()} final`;
  const rows = cutLines(text, 100, 110);
  assert.ok(rows.length >= 2);
  for (const r of rows) assert.ok([...r.text].length <= 84, r.text);
  assert.equal(rows.map((r) => r.text).join(' '), text);
  assert.equal(rows[0].a, 100);
  assert.equal(rows[rows.length - 1].b, 110);
  const chars = rows.map((r) => [...r.text].length);
  const total = chars.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs((rows[0].b - rows[0].a) - (10 * chars[0]) / total) < 1e-9);
  for (let i = 1; i < rows.length; i++) assert.equal(rows[i].a, rows[i - 1].b);
  // A word longer than a line is cut where it must be.
  const long = cutLines('x'.repeat(100), 0, 1);
  assert.deepEqual(long.map((r) => r.text.length), [84, 16]);
});

test('an answer is read as numbered JSON, a code fence or words around it ignored', () => {
  assert.deepEqual([...parseNumbered('```json\n[{"i":0,"text":"Hola."},{"i":1,"text":"Sí."}]\n```')], [[0, 'Hola.'], [1, 'Sí.']]);
  assert.equal(parseNumbered('no json here'), null);
  assert.equal(parseNumbered('[{"i":0,'), null);
  assert.deepEqual(groupBy([5, 5, 5, 20, 1], (x) => x, 10), [[5, 5], [5], [20], [1]]);
});
