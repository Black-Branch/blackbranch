// The stream clock's lookups (config/stream-clock.mjs, through stream-api's generated copy): a
// recording's first frame from its platform's reported start, the recording and position that hold a
// moment (two pieces with a gap between, a preferred source and its fallback), the moment of a
// position, the unsure check, and the end a recording is held against besides its own.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { STREAM_CLOCK } = require('./streamClock.generated.js');
const { isoDuration, twitchDuration, independentEnd } = require('./stream-clock');

const T0 = Date.parse('2026-12-08T20:00:00Z');
const at = (s) => T0 + s * 1000;

// A two-hour stream: PeerTube in two pieces with a 60 s drop between, each reported 1.25 s after its
// first frame; YouTube whole, reported 5.8 s after its first frame.
const pt1 = { platform: 'peertube', id: 'pt1', reportedStart: at(1.25), reportedEnd: at(3000), length: 3000 };
const pt2 = { platform: 'peertube', id: 'pt2', reportedStart: at(3061.25), reportedEnd: at(7200), length: 4140 };
const yt = { platform: 'youtube', id: 'yt', reportedStart: at(5.8), reportedEnd: at(7200), length: 7205.8 };
const all = [pt1, pt2, yt];

test('a recording\'s first frame is its reported start minus its platform\'s figure: YouTube 5.8 s, PeerTube 1.25 s, Twitch 1.8 s early, Kick not measured', () => {
  const S = at(1000);
  const first = (platform) => STREAM_CLOCK.firstFrame({ platform, reportedStart: S, length: 60 });
  assert.equal(first('youtube'), S - 5800);
  assert.equal(first('peertube'), S - 1250);
  assert.equal(first('twitch'), S - 1800);
  assert.equal(first('kick'), S);
  assert.equal(STREAM_CLOCK.RECORDING_START.kick.measured, false);
  assert.equal(STREAM_CLOCK.firstFrame({ platform: 'youtube', reportedStart: null, length: 10 }), null, 'no reported start: not known');
  // A position in a PeerTube or Twitch recording is the moment that many seconds after its first frame.
  assert.equal(STREAM_CLOCK.momentOf({ platform: 'peertube', reportedStart: S, length: 60 }, 10), S - 1250 + 10_000);
  assert.deepEqual(STREAM_CLOCK.recordingAt([{ platform: 'twitch', reportedStart: S, length: 60 }], S).position, 1.8);
});

test('a recording placed by its sound is placed by its measured first frame; one without is placed by the figure', () => {
  const S = at(1000);
  // PeerTube measured 2.1 s before its reported start (the figure would say 1.25 s).
  const measured = { platform: 'peertube', reportedStart: S, reportedEnd: S + 60_000, length: 62.1, firstFrame: S - 2100 };
  assert.equal(STREAM_CLOCK.firstFrame(measured), S - 2100);
  assert.equal(STREAM_CLOCK.firstFrame({ ...measured, firstFrame: null }), S - 1250, 'not measured: the figure, as before');
  assert.equal(STREAM_CLOCK.firstFrame({ ...measured, firstFrame: undefined }), S - 1250);
  assert.equal(STREAM_CLOCK.firstFrame({ ...measured, firstFrame: Number.NaN }), S - 1250);
  assert.equal(STREAM_CLOCK.firstFrame({ ...measured, reportedStart: null }), S - 2100, 'measured, with no reported start');
  assert.equal(STREAM_CLOCK.momentOf(measured, 10), S - 2100 + 10_000);
  assert.deepEqual(STREAM_CLOCK.recordingAt([measured], S - 2000), { recording: measured, position: 0.1 });
  assert.equal(STREAM_CLOCK.recordingAt([measured], S - 2200), null, 'before its measured first frame');
  assert.equal(STREAM_CLOCK.recordingAt([{ ...measured, firstFrame: null }], S - 2000), null, 'by the figure it had not begun');
  // unsure is judged from the measured first frame: 2.1 s + 60 s = its length, so it adds up; by the
  // figure it would miss its end by 0.85 s, also within the check; a measurement 20 s off is not.
  assert.equal(STREAM_CLOCK.unsure(measured), false);
  assert.equal(STREAM_CLOCK.unsure({ ...measured, firstFrame: S - 22_000 }), true, 'measured 20 s earlier: misses its own end');
  assert.equal(STREAM_CLOCK.unsure({ ...measured, length: 82.1 }), true, 'by the figure or measured, 20 s long');
  assert.equal(STREAM_CLOCK.unsure({ ...measured, length: 82.1, firstFrame: S - 22_100 }), false, 'measured where its length says');
});

test('a moment to a position, both ways, across two pieces with a gap and a preferred source', () => {
  // In the first piece: PeerTube preferred and holding it.
  assert.deepEqual(STREAM_CLOCK.recordingAt(all, at(100), 'peertube'), { recording: pt1, position: 100 });
  // In the drop: PeerTube holds nothing, so YouTube plays it, 3,030 s into its recording.
  assert.deepEqual(STREAM_CLOCK.recordingAt(all, at(3030), 'peertube'), { recording: yt, position: 3030 });
  // After the drop: the second piece, from its own start.
  assert.deepEqual(STREAM_CLOCK.recordingAt(all, at(4000), 'peertube'), { recording: pt2, position: 940 });
  // YouTube preferred: YouTube, whatever PeerTube holds.
  assert.deepEqual(STREAM_CLOCK.recordingAt(all, at(4000), 'youtube'), { recording: yt, position: 4000 });
  // No preference: the one that began first.
  assert.equal(STREAM_CLOCK.recordingAt([pt2, yt], at(4000)).recording, yt);
  // Nothing holds a moment before every first frame or after every end.
  assert.equal(STREAM_CLOCK.recordingAt(all, at(-1), 'peertube'), null);
  assert.equal(STREAM_CLOCK.recordingAt(all, at(7300), 'peertube'), null);
  // And back: a position in one recording is the same moment in another.
  for (const [r, pos] of [[pt2, 940], [yt, 4000], [pt1, 100]]) {
    const moment = STREAM_CLOCK.momentOf(r, pos);
    const other = STREAM_CLOCK.recordingAt(all.filter((x) => x !== r), moment);
    if (other) assert.equal(STREAM_CLOCK.momentOf(other.recording, other.position), moment);
    assert.deepEqual(STREAM_CLOCK.recordingAt([r], moment), { recording: r, position: pos });
  }
});

test('unsure: start plus length misses the reported end by more than 10 s; no reported end is not checkable', () => {
  assert.equal(STREAM_CLOCK.unsure(pt1), false);
  assert.equal(STREAM_CLOCK.unsure(yt), false, 'YouTube\'s first frame is 5.8 s early, so its length is 5.8 s longer');
  assert.equal(STREAM_CLOCK.unsure({ ...pt1, length: 2980 }), true, '20 s short');
  assert.equal(STREAM_CLOCK.unsure({ ...pt1, length: 2995 }), false, '5 s short is within the check');
  assert.equal(STREAM_CLOCK.unsure({ ...pt1, reportedEnd: null, length: 1 }), false, 'Twitch reports no end');
});

// The live site's YouTube recordings (made-up times, the measured differences, seconds): `own` = its
// own reported end − (first frame + length); `other` = the stream's end as another platform's
// recording tells it − (YouTube's reported start + length). YouTube reports its end when it closed the
// broadcast, often minutes after the last frame.
const SHAPES = [
  { row: 'a', own: 120, other: -5, unsure: false },
  { row: 'b', own: 417, other: -2, unsure: false },
  { row: 'c', own: 149, other: 42, unsure: true },
  { row: 'd', own: 50, other: 3, unsure: false },
  { row: 'e', own: 8, other: -5, unsure: false },
  { row: 'f', own: 1, other: 7, unsure: false },
  { row: 'g', own: 17, other: 14157, unsure: true },
];
const LENGTH = 7200;
const ytOf = (own) => ({ platform: 'youtube', reportedStart: at(1000), reportedEnd: at(1000 - 5.8 + LENGTH + own), length: LENGTH });

test('unsure: start plus length misses its own reported end by more than 10 s and an end told by something else does not vouch for it', () => {
  for (const s of SHAPES) {
    assert.equal(STREAM_CLOCK.unsure(ytOf(s.own), at(1000 + LENGTH + s.other)), s.unsure, `row ${s.row}`);
  }
  // Older streams, YouTube only: nothing else tells the stream's end, so only the own end is there.
  assert.equal(STREAM_CLOCK.unsure(ytOf(35), null), true, '35 s late, nothing to vouch for it');
  assert.equal(STREAM_CLOCK.unsure(ytOf(10), null), false, '10 s late is within the check');
  // The encoder's end: a recording with a 60 s hole (60 s shorter than the stream) misses it, and it
  // misses its own reported end too (YouTube reported it 120 s after the last frame).
  const encoderEnd = at(1000 - 5.8 + LENGTH + 60);
  const holed = ytOf(120);
  assert.equal(holed.reportedEnd, at(1000 - 5.8 + LENGTH + 120), 'its own reported end, 120 s after its last frame');
  assert.equal(STREAM_CLOCK.unsure(holed, encoderEnd), true, 'a 60 s hole against the encoder\'s end, and 120 s off its own');
  assert.equal(STREAM_CLOCK.unsure(holed, at(1000 - 5.8 + LENGTH + 4)), false, '4 s off the encoder\'s end vouches for it');
  // The other end only vouches, never condemns: with no reported end of its own a recording is not unsure, whatever it says.
  const twitch = { platform: 'twitch', reportedStart: at(990), reportedEnd: null, length: LENGTH + 20 };
  assert.equal(STREAM_CLOCK.unsure(twitch, at(1000 - 5.8 + 3000)), false, 'a Twitch piece holding the whole stream, beside a YouTube recording that ended hours earlier (row g)');
  assert.equal(STREAM_CLOCK.unsure({ ...twitch, length: 3000 }, at(990 + LENGTH + 20)), false, 'a first part of two, far short of the stream\'s end');
  // No length: cannot be checked, not unsure.
  assert.equal(STREAM_CLOCK.unsure({ ...ytOf(500), length: null }, at(1000)), false);
});

test('independentEnd: the encoder\'s stop, else the latest last frame on another platform; never this platform\'s own', () => {
  const iso = (s) => new Date(at(s));
  const row = (stream, platform, start, length, extra = {}) => ({ stream_id: stream, platform, reported_start_at: iso(start), reported_end_at: null, length_s: length, encoder_ended_at: null, ...extra });
  const yt = row('s1', 'youtube', 1000, LENGTH);
  const tw = row('s1', 'twitch', 990, LENGTH + 5);
  const pt = row('s1', 'peertube', 995, LENGTH - 100);
  const ytOther = row('s1', 'youtube', 9000, 600);
  const elsewhere = row('s2', 'twitch', 1000, 99_999);
  const rows = [yt, tw, pt, ytOther, elsewhere];
  assert.equal(independentEnd(yt, rows), at(990 - 1.8 + LENGTH + 5), 'the latest of the other platforms\' last frames; not another YouTube piece, not another stream');
  assert.equal(independentEnd(tw, rows), at(9000 - 5.8 + 600), 'YouTube\'s last frame (its figure counted)');
  assert.equal(independentEnd({ ...yt, encoder_ended_at: iso(1000 + LENGTH) }, rows), at(1000 + LENGTH), 'the encoder\'s stop first');
  // The older streams: YouTube alone. Its stream's platform signal was made from this recording, so
  // nothing independent is there.
  assert.equal(independentEnd(yt, [yt]), null);
  assert.equal(independentEnd(yt, [yt, row('s1', 'twitch', 990, null)]), null, 'a recording of unknown length tells no end');
});

test('OBS\'s output events are the encoder\'s start and stop; the states between are not', () => {
  const { encoderReport } = require('./obs');
  assert.deepEqual(encoderReport({ outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }, 5), { active: true, at: 5 });
  assert.deepEqual(encoderReport({ outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' }, 9), { active: false, at: 9 });
  assert.equal(encoderReport({ outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' }, 1), null);
  assert.equal(encoderReport({ outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_RECONNECTING' }, 1), null);
});

test('what a platform holds: a lack of two minutes or less is closed, at either end or between recordings; a longer one stays', () => {
  const held = STREAM_CLOCK.heldStretches;
  assert.equal(STREAM_CLOCK.NEGLIGIBLE_LACK_S, 120);
  assert.deepEqual(held([{ from: 8, to: 3600 }], 3600), [{ from: 0, to: 3600 }], 'starting 8 s late');
  assert.deepEqual(held([{ from: 0, to: 3580 }], 3600), [{ from: 0, to: 3600 }], 'ending 20 s early');
  assert.deepEqual(held([{ from: 1560, to: 3600 }, { from: 0, to: 1500 }], 3600), [{ from: 0, to: 3600 }], 'a 60 s hole, out of order');
  assert.deepEqual(held([{ from: 0, to: 1500 }, { from: 2100, to: 3600 }], 3600), [{ from: 0, to: 1500 }, { from: 2100, to: 3600 }], 'a 10-minute hole');
  assert.deepEqual(held([{ from: 600, to: 3400 }], 3600), [{ from: 600, to: 3400 }], 'missing 10 minutes at the start and 200 s at the end');
  assert.deepEqual(held([{ from: -30, to: 120 }, { from: 100, to: 3700 }], 3600), [{ from: 0, to: 3600 }], 'clipped to the stream, overlaps merged');
  assert.deepEqual(held([{ from: 0, to: 3480 }], 3600), [{ from: 0, to: 3600 }], 'exactly two minutes is still not a difference');
  assert.deepEqual(held([{ from: 0, to: 3479 }], 3600), [{ from: 0, to: 3479 }], 'a second more is');
  assert.deepEqual(held([], 3600), []);
});

test('the platforms\' durations are read', () => {
  assert.equal(isoDuration('PT7H3M12S'), 25392);
  assert.equal(isoDuration('P1DT2H'), 93600);
  assert.equal(isoDuration('P0D'), 0);
  assert.equal(isoDuration('soon'), null);
  assert.equal(twitchDuration('3h2m1s'), 10921);
  assert.equal(twitchDuration('45s'), 45);
  assert.equal(twitchDuration(''), null);
});
