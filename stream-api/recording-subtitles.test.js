// cuesToVtt (recording-subtitles.js): one stream's cues as the WebVTT track of one recording of it.
// Two recordings with a gap between them each get only their own cues, on their own clock; two
// speakers talking at once both stay; a speaker is a voice tag; the text is escaped.
//
// Run: node --test recording-subtitles.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cuesToVtt } = require('./recording-subtitles');

const T0 = 1_765_000_000; // the stream's start, epoch s (made up)

const cues = [
  { a: T0 + 5, b: T0 + 8.25, speaker: null, text: 'Good evening, everyone.' },
  { a: T0 + 7, b: T0 + 9, speaker: 'guest', text: 'Hi there.' },
  { a: T0 + 12, b: T0 + 14.5, speaker: 'video', text: 'A clip <with> tags & "quotes"' },
  { a: T0 + 3600 + 30, b: T0 + 3600 + 31.5, speaker: 'bot voice', text: 'Thanks for the support.' },
  // in the gap between the two recordings
  { a: T0 + 2000, b: T0 + 2002, speaker: null, text: 'Nobody recorded this.' },
];

test('two recordings with a gap: each gets only its cues, shifted onto its own clock', () => {
  const first = cuesToVtt(cues, T0 + 2, 1800); // 0:02 → 30:02 of the stream
  assert.equal(first.lines, 3);
  assert.equal(first.vtt, [
    'WEBVTT',
    '',
    '00:00:03.000 --> 00:00:06.250',
    'Good evening, everyone.',
    '',
    '00:00:05.000 --> 00:00:07.000',
    '<v guest>Hi there.',
    '',
    '00:00:10.000 --> 00:00:12.500',
    '<v video>A clip &lt;with&gt; tags &amp; "quotes"',
    '',
  ].join('\n'));

  const second = cuesToVtt(cues, T0 + 3600, 600); // 1:00:00 → 1:10:00
  assert.equal(second.lines, 1);
  assert.equal(second.vtt, 'WEBVTT\n\n00:00:30.000 --> 00:00:31.500\n<v bot voice>Thanks for the support.\n');
  assert.doesNotMatch(first.vtt + second.vtt, /Nobody recorded/);
});

test('a cue across a recording\'s edge is clipped to it; none past its end', () => {
  const r = cuesToVtt(cues, T0 + 6, 2); // 0:06 → 0:08
  assert.equal(r.vtt, [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:02.000',
    'Good evening, everyone.',
    '',
    '00:00:01.000 --> 00:00:02.000',
    '<v guest>Hi there.',
    '',
  ].join('\n'));
});

test('no length (YouTube, a stream not yet ended): no end; hours past ten written in full', () => {
  const r = cuesToVtt([{ a: T0 + 11 * 3600 + 61.0004, b: T0 + 11 * 3600 + 62, speaker: null, text: 'Late.' }], T0, null);
  assert.equal(r.vtt, 'WEBVTT\n\n11:01:01.000 --> 11:01:02.000\nLate.\n');
});

test('cues are listed by start time whatever order they came in; a line break never splits a cue', () => {
  const r = cuesToVtt([
    { a: T0 + 20, b: T0 + 21, speaker: null, text: 'second' },
    { a: T0 + 10, b: T0 + 11, speaker: 'guest', text: 'first\n\nline' },
  ], T0, 100);
  assert.equal(r.vtt, 'WEBVTT\n\n00:00:10.000 --> 00:00:11.000\n<v guest>first line\n\n00:00:20.000 --> 00:00:21.000\nsecond\n');
});

test('a speaker label of the transcriber\'s own is the voice tag, escaped; null has none', () => {
  const r = cuesToVtt([
    { a: T0 + 1, b: T0 + 2, speaker: 'Dr. <Pat> & Co', text: 'Made-up words.' },
    { a: T0 + 3, b: T0 + 4, speaker: 'Señora Ruiz', text: 'Hola.' },
  ], T0, null);
  assert.equal(r.vtt, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Dr. &lt;Pat&gt; &amp; Co>Made-up words.\n\n00:00:03.000 --> 00:00:04.000\n<v Señora Ruiz>Hola.\n');
});

test('nothing in range: a header and no cues', () => {
  assert.deepEqual(cuesToVtt(cues, T0 + 50_000, 10), { vtt: 'WEBVTT\n\n', lines: 0 });
});
