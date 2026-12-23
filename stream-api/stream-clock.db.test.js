// stream-clock.js against fake YouTube and Twitch APIs (local HTTP servers speaking their shapes) and
// a REAL Postgres, through the pg driver:
//   • YouTube's answer becomes the stored row: reported start and end and length, and the recording's
//     first frame (worked out from the row by the shared clock) 5.8 s before the reported start;
//   • a recording whose length adds up to neither its reported end nor the stream's end as something
//     else tells it (another platform's recording, the encoder's stop) is marked unsure; that other
//     end only vouches, so a piece with no reported end (Twitch) is never marked by it; a stream's
//     platform signal, made from the recording itself, never vouches for it; the subtitles' retiming
//     after a sweep places a track once its piece turns sure, and keeps one when it turns unsure;
//   • a Twitch past broadcast is placed on the stream it overlaps most;
//   • a stream with no encoder signal runs from its recordings' earliest first frame to their latest
//     last frame (never to a reported end that comes later than the recording);
//   • a second sweep writes nothing;
//   • an encoder start before the stream's row opens is that stream's signal start (within 30
//     minutes), its stop the signal's end, and the platforms never overwrite it.
// Fixtures: stream ids starting 'sc201-', deleted before and after. Point it at a THROWAWAY database.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test stream-clock.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Pool } = require('pg');
const { createStreamClock, recordingOf } = require('./stream-clock');
const { createRecordingSubtitles } = require('./recording-subtitles');
const { STREAM_CLOCK } = require('./streamClock.generated.js');
const { serially } = require('./testlib/db-serial.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const quiet = { log() {}, warn() {}, error() {} };
const HOUR = 3_600_000;

function fakePlatforms() {
  // twCursor: every page names a next one (a list longer than the sweep reads); twStatus: Twitch's answer code.
  const st = { yt: {}, tw: [], asked: [], twCursor: '', twStatus: 200 };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    st.asked.push(u.pathname + u.search);
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/yt/videos') {
      if (u.searchParams.get('key') !== 'yt-key-made-up') return send(403, {});
      const ids = (u.searchParams.get('id') || '').split(',');
      return send(200, { items: ids.filter((id) => st.yt[id]).map((id) => ({ id, ...st.yt[id] })) });
    }
    if (req.headers.authorization !== 'Bearer tw-token-made-up' || req.headers['client-id'] !== 'tw-client-made-up') return send(401, {});
    if (u.pathname === '/tw/users') return send(200, { data: u.searchParams.get('login') === 'caseys_channel' ? [{ id: '4242' }] : [] });
    if (u.pathname === '/tw/videos' && u.searchParams.get('user_id') === '4242' && u.searchParams.get('type') === 'archive') {
      if (st.twStatus !== 200) return send(st.twStatus, {});
      return send(200, { data: st.tw, pagination: st.twCursor ? { cursor: st.twCursor } : {} });
    }
    return send(404, {});
  });
  return { st, server };
}

test('stream-clock.js against fake YouTube and Twitch and real Postgres', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const { st, server } = fakePlatforms();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const settings = { 'youtube.apiKey': 'yt-key-made-up', 'twitch.clientId': 'tw-client-made-up', 'platform.twitch.channel': 'Caseys_Channel' };
  const make = () => createStreamClock({
    pool, log: quiet, config: { get: (k) => settings[k] ?? null }, twitchToken: async () => 'tw-token-made-up',
    youtubeBase: `${origin}/yt`, twitchBase: `${origin}/tw`,
  });
  const clock = make();
  const clean = () => pool.query(`DELETE FROM stream.sessions WHERE stream_id LIKE 'sc201-%'`);
  const piece = async (id) => (await pool.query(`SELECT * FROM stream.recording_pieces WHERE recording_id = $1`, [id])).rows[0];
  const session = async (id) => (await pool.query(`SELECT * FROM stream.sessions WHERE stream_id = $1`, [id])).rows[0];
  // Far from any other file's streams.
  const T0 = Date.now() - 200 * 24 * HOUR + Math.floor(Math.random() * HOUR);
  const at = (s) => new Date(T0 + s * 1000);
  const iso = (s) => at(s).toISOString();

  try {
    await serially(pool, async () => {
      await clean();
      await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id) VALUES
        ('sc201-a', $1, $2, 'sc201-yt-a'), ('sc201-b', $3, $4, 'sc201-yt-b')`, [at(0), at(3 * 3600), at(86400), at(86400 + 7200)]);
      // A: YouTube reports 40 s after the row opened; its length adds up to its reported end.
      st.yt['sc201-yt-a'] = { liveStreamingDetails: { actualStartTime: iso(40), actualEndTime: iso(3 * 3600 + 2) }, contentDetails: { duration: 'PT2H59M28S' } };
      // B: its length falls ten minutes short of its reported end.
      st.yt['sc201-yt-b'] = { liveStreamingDetails: { actualStartTime: iso(86400 + 10), actualEndTime: iso(86400 + 7200) }, contentDetails: { duration: 'PT1H50M' } };
      // Twitch: a past broadcast over A, and one over no stream (a test push).
      st.tw = [
        { id: 'sc201-tw-a', created_at: iso(20), duration: '2h59m50s', type: 'archive' },
        { id: 'sc201-tw-far', created_at: iso(-30 * 86400), duration: '10m', type: 'archive' },
      ];

      await t.test('with no YouTube key, each YouTube recording still has a place: the stream\'s start, marked unsure', async () => {
        settings['youtube.apiKey'] = '';
        try { await clock.sweep(); } finally { settings['youtube.apiKey'] = 'yt-key-made-up'; }
        const a = await piece('sc201-yt-a');
        assert.equal(a.reported_start_at.getTime(), at(0).getTime(), 'the session\'s start (no signal yet)');
        assert.equal(a.length_s, null);
        assert.equal(a.unsure, true, 'not YouTube\'s word');
        assert.equal(st.asked.filter((x) => x.startsWith('/yt/')).length, 0, 'YouTube not asked');
      });

      await t.test('YouTube\'s answer is the stored row, and the recording\'s first frame is 5.8 s before its reported start', async () => {
        await clock.sweep();
        const a = await piece('sc201-yt-a');
        assert.equal(a.stream_id, 'sc201-a');
        assert.equal(a.reported_start_at.getTime(), at(40).getTime());
        assert.equal(a.reported_end_at.getTime(), at(3 * 3600 + 2).getTime());
        assert.equal(a.length_s, 10768);
        assert.equal(a.first_frame_at, null, 'the first frame is never stored');
        assert.equal(STREAM_CLOCK.firstFrame(recordingOf(a)), at(34.2).getTime());
        assert.equal(a.unsure, false, 'YouTube\'s own word, and it adds up');
      });

      await t.test('a recording whose length does not add up is marked unsure', async () => {
        const b = await piece('sc201-yt-b');
        assert.equal(b.length_s, 6600);
        assert.equal(b.unsure, true);
      });

      await t.test('a Twitch past broadcast is placed on the stream it overlaps; one over no stream is not', async () => {
        const tw = await piece('sc201-tw-a');
        assert.equal(tw.stream_id, 'sc201-a');
        assert.equal(tw.platform, 'twitch');
        assert.equal(tw.reported_start_at.getTime(), at(20).getTime());
        assert.equal(tw.reported_end_at, null, 'Twitch reports no end');
        assert.equal(tw.length_s, 10790);
        assert.equal(tw.unsure, false, 'no reported end: not checkable');
        assert.equal(await piece('sc201-tw-far'), undefined);
      });

      await t.test('with no encoder, the signal runs from the earliest first frame to the latest last frame, not to a late reported end', async () => {
        const a = await session('sc201-a');
        assert.equal(a.signal_from, 'platform');
        assert.equal(a.signal_started_at.getTime(), at(20 - 1.8).getTime(), 'Twitch\'s first frame came first, 1.8 s before its reported start');
        assert.equal(a.signal_ended_at.getTime(), at(20 - 1.8 + 10790).getTime(), 'Twitch\'s last frame came last');
        // B: YouTube reported its end ten minutes after its recording's last frame; the stream ends at the frame.
        const b = await session('sc201-b');
        assert.equal(b.signal_started_at.getTime(), at(86400 + 10 - 5.8).getTime());
        assert.equal(b.signal_ended_at.getTime(), at(86400 + 10 - 5.8 + 6600).getTime());
      });

      await t.test('a second sweep writes nothing, and asks YouTube nothing it already knows', async () => {
        const asked = st.asked.filter((x) => x.includes('sc201-yt-')).length;
        assert.deepEqual(await clock.sweep(), { youtube: 0, twitch: 0, unsure: 0, signals: 0 });
        assert.equal(st.asked.filter((x) => x.includes('sc201-yt-')).length, asked);
      });

      await t.test('a Twitch past broadcast the whole archive list no longer names is gone; a list cut short, refused or empty marks nothing', async () => {
        st.tw.push({ id: 'sc201-tw-b', created_at: iso(86400 + 15), duration: '1h0m0s', type: 'archive' });
        await clock.sweep();
        assert.equal((await piece('sc201-tw-b')).present, true);
        // Older than the oldest archive the list names (sc201-tw-far, 30 days before A): Twitch deletes its
        // oldest past broadcasts first, so an expired recording is always older than everything listed.
        await pool.query(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present, checked_at)
          VALUES ('sc201-a', 'twitch', 'sc201-tw-old', $1, 600, true, now())`, [at(-40 * 86400)]);
        st.tw = st.tw.filter((v) => v.id !== 'sc201-tw-b');
        const before = (await piece('sc201-tw-b')).checked_at.getTime();
        try {
          st.twCursor = 'more';
          await clock.sweep();
          assert.equal((await piece('sc201-tw-b')).present, true, 'a list longer than the pages read');
          st.twCursor = '';
          st.twStatus = 500;
          await clock.sweep();
          assert.equal((await piece('sc201-tw-b')).present, true, 'Twitch refused');
          st.twStatus = 200;
          const kept = st.tw;
          st.tw = [];
          try { await clock.sweep(); } finally { st.tw = kept; }
          assert.equal((await piece('sc201-tw-b')).present, true, 'an empty list');

          assert.equal((await clock.sweep()).twitch, 2, 'the two unnamed pieces marked');
          const gone = await piece('sc201-tw-b');
          assert.equal(gone.present, false, 'not named');
          assert.ok(gone.checked_at.getTime() >= before);
          assert.equal((await piece('sc201-tw-a')).present, true, 'still listed');
          assert.equal((await piece('sc201-tw-old')).present, false, 'expired: older than the oldest listed, and gone');
          assert.equal((await clock.sweep()).twitch, 0, 'marked once');

          st.tw.push({ id: 'sc201-tw-b', created_at: iso(86400 + 15), duration: '1h0m0s', type: 'archive' });
          await clock.sweep();
          assert.equal((await piece('sc201-tw-b')).present, true, 'listed again: present again');
        } finally {
          st.twCursor = '';
          st.twStatus = 200;
          st.tw = st.tw.filter((v) => v.id !== 'sc201-tw-b');
          await pool.query(`DELETE FROM stream.recording_pieces WHERE recording_id IN ('sc201-tw-b', 'sc201-tw-old')`);
          await clock.sweep();
        }
      });

      await t.test('what is handed to onSwept runs after a sweep, with the times already written; a stopped clock runs none', async () => {
        const c = make();
        const seen = [];
        c.onSwept(async ({ stopping }) => { seen.push([(await piece('sc201-yt-a')).reported_start_at.getTime(), stopping()]); });
        await c.sweep();
        assert.deepEqual(seen, [[at(40).getTime(), false]]);
        await c.stop();
        await c.sweep();
        assert.equal(seen.length, 1);
      });

      await t.test('an encoder start before the stream\'s row is that stream\'s signal start; its stop the end; the platforms never overwrite it', async () => {
        const c = make();
        const start = at(5 * 86400);
        await c.encoderStarted(start.getTime());
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, yt_video_id) VALUES ('sc201-c', $1, 'sc201-yt-c')`, [at(5 * 86400 + 600)]);
        await c.sessionStarted('sc201-c');
        let s = await session('sc201-c');
        assert.equal(s.signal_from, 'encoder');
        assert.equal(s.signal_started_at.getTime(), start.getTime());
        assert.equal(s.signal_ended_at, null);
        // A restart within the stream keeps the first start.
        await c.encoderStopped(at(5 * 86400 + 3000).getTime());
        await c.encoderStarted(at(5 * 86400 + 3060).getTime());
        await c.encoderStopped(at(5 * 86400 + 7200).getTime());
        s = await session('sc201-c');
        assert.equal(s.signal_started_at.getTime(), start.getTime());
        assert.equal(s.signal_ended_at.getTime(), at(5 * 86400 + 7200).getTime());
        await pool.query(`UPDATE stream.sessions SET ended_at = $1 WHERE stream_id = 'sc201-c'`, [at(5 * 86400 + 7300)]);
        st.yt['sc201-yt-c'] = { liveStreamingDetails: { actualStartTime: iso(5 * 86400 + 650), actualEndTime: iso(5 * 86400 + 7250) }, contentDetails: { duration: 'PT1H50M6S' } };
        await c.sweep();
        s = await session('sc201-c');
        assert.equal(s.signal_from, 'encoder', 'the encoder\'s word stands');
        assert.equal(s.signal_started_at.getTime(), start.getTime());
      });

      await t.test('an encoder start more than 30 minutes before the row is not that stream\'s', async () => {
        const d = make();
        await d.encoderStarted(at(7 * 86400).getTime());
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at) VALUES ('sc201-d', $1)`, [at(7 * 86400 + 45 * 60)]);
        await d.sessionStarted('sc201-d');
        const s = await session('sc201-d');
        assert.equal(s.signal_from, null);
        assert.equal(s.signal_started_at, null);
        await pool.query(`UPDATE stream.sessions SET ended_at = now() WHERE stream_id = 'sc201-d'`);
        await d.stop();
      });

      await t.test('a stop missed once is not stamped by the next stop days later', async () => {
        const e = make();
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at) VALUES ('sc201-e', $1)`, [at(9 * 86400)]);
        await e.encoderStarted(at(9 * 86400 + 30).getTime());
        // OBS went away without a stop; the stream ended.
        await pool.query(`UPDATE stream.sessions SET ended_at = $1 WHERE stream_id = 'sc201-e'`, [at(9 * 86400 + 3600)]);
        // Ten days on: a test push, started and stopped with no stream open.
        await e.encoderStarted(at(19 * 86400).getTime());
        await e.encoderStopped(at(19 * 86400 + 60).getTime());
        const s = await session('sc201-e');
        assert.equal(s.signal_from, 'encoder');
        assert.equal(s.signal_ended_at, null);
        // A stop within 10 minutes of the stream's end still counts.
        await e.encoderStopped(at(9 * 86400 + 3600 + 300).getTime());
        assert.equal((await session('sc201-e')).signal_ended_at.getTime(), at(9 * 86400 + 3900).getTime());
        await e.stop();
      });

      // Adding up against an end told by something else (YouTube reports its end when it closed the
      // broadcast, often minutes after the last frame), and the subtitles' retiming that follows the mark.
      // Before every stream above ('sc201-d' runs on to now, so a Twitch broadcast after it lands there).
      const D = -60 * 86400;
      const L = 7200;
      const web = [];
      const subs = createRecordingSubtitles({
        pool, log: quiet, peertube: { call: async () => { throw new Error('not used'); }, running: () => false },
        postToWeb: async (b) => { web.push(b); return { status: 200, body: { outcome: 'written', words: 'Written.', units: 450 } }; },
      });
      const f = make();
      f.onSwept(({ stopping }) => subs.retime({ stopping }));
      const sentFor = (video) => web.filter((w) => w.videoId === video);
      const tracksOf = async (rec) => (await pool.query(
        `SELECT k.* FROM stream.subtitle_tracks k JOIN stream.recording_pieces p ON p.id = k.piece_id WHERE p.recording_id = $1`, [rec])).rows;

      await t.test('YouTube\'s own end 120 s late: unsure until another platform tells the stream\'s end, then sure, and its subtitles placed at that sweep', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id) VALUES ('sc201-f', $1, $2, 'sc201-yt-f')`, [at(D), at(D + L + 100)]);
        await pool.query(`INSERT INTO stream.transcripts (stream_id, language) VALUES ('sc201-f', 'en')`);
        await pool.query(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES ('sc201-f', 'en', $1, $2, 'guest', 'Made-up line.')`,
          [at(D + 100), at(D + 101)]);
        // First frame at D + 34.2; last frame at D + 7234.2; YouTube closed the broadcast 120 s later.
        st.yt['sc201-yt-f'] = { liveStreamingDetails: { actualStartTime: iso(D + 40), actualEndTime: iso(D + 40 - 5.8 + L + 120) }, contentDetails: { duration: 'PT2H' } };
        await f.sweep();
        assert.equal((await piece('sc201-yt-f')).unsure, true, 'held against its own end only: 120 s off');
        assert.equal(sentFor('sc201-yt-f').length, 0, 'no track while unsure');
        // Twitch's past broadcast appears: it ends 5 s before YouTube's reported start + length (row a).
        st.tw.push({ id: 'sc201-tw-f', created_at: iso(D + 35), duration: '2h0m0s', type: 'archive' });
        await f.sweep();
        assert.equal((await piece('sc201-yt-f')).unsure, false, 'within 0.8 s of the end Twitch tells');
        assert.equal((await piece('sc201-tw-f')).unsure, false);
        assert.equal(sentFor('sc201-yt-f').length, 1, 'its track written by the retiming after that sweep');
        assert.equal(sentFor('sc201-yt-f')[0].vtt, 'WEBVTT\n\n00:01:05.800 --> 00:01:06.800\n<v guest>Made-up line.\n');
      });

      await t.test('sure to unsure: the track already written stays, and is not sent again', async () => {
        // Twitch now says its broadcast was a minute shorter: YouTube misses that end by 59 s and its own by 120 s.
        st.tw.find((v) => v.id === 'sc201-tw-f').duration = '1h59m0s';
        await f.sweep();
        assert.equal((await piece('sc201-yt-f')).unsure, true);
        assert.equal((await piece('sc201-tw-f')).unsure, false, 'Twitch reports no end of its own: YouTube\'s end never condemns it');
        assert.equal(sentFor('sc201-yt-f').length, 1, 'nothing sent');
        assert.equal((await tracksOf('sc201-yt-f')).length, 1, 'the record of the written track is kept');
        // And back: the same timing as the track already written, so nothing is sent again.
        st.tw.find((v) => v.id === 'sc201-tw-f').duration = '2h0m0s';
        await f.sweep();
        assert.equal((await piece('sc201-yt-f')).unsure, false);
        assert.equal(sentFor('sc201-yt-f').length, 1);
      });

      await t.test('a YouTube-only stream is never vouched for by the signal made from its own recording', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id) VALUES ('sc201-g', $1, $2, 'sc201-yt-g')`, [at(D + 86400), at(D + 86400 + L + 100)]);
        st.yt['sc201-yt-g'] = { liveStreamingDetails: { actualStartTime: iso(D + 86400 + 40), actualEndTime: iso(D + 86400 + 40 - 5.8 + L + 35) }, contentDetails: { duration: 'PT2H' } };
        await f.sweep();
        await f.sweep();
        const s = await session('sc201-g');
        assert.equal(s.signal_from, 'platform');
        assert.equal(s.signal_ended_at.getTime(), at(D + 86400 + 40 - 5.8 + L).getTime(), 'the signal\'s end is this recording\'s last frame');
        assert.equal((await piece('sc201-yt-g')).unsure, true, '35 s off its own end, and nothing else tells the stream\'s end');
        assert.equal(sentFor('sc201-yt-g').length, 0);
      });

      await t.test('against the encoder\'s end: a recording with a 60 s hole is unsure; one that reaches it is sure', async () => {
        const E = D + 2 * 86400;
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id, signal_started_at, signal_ended_at, signal_from) VALUES
          ('sc201-h', $1, $2, 'sc201-yt-h', $1, $3, 'encoder'), ('sc201-i', $4, $5, 'sc201-yt-i', $4, $6, 'encoder')`,
        [at(E), at(E + L + 100), at(E + 34.2 + L + 60), at(E + 86400), at(E + 86400 + L + 100), at(E + 86400 + 34.2 + L + 3)]);
        st.yt['sc201-yt-h'] = { liveStreamingDetails: { actualStartTime: iso(E + 40), actualEndTime: iso(E + 40 - 5.8 + L + 120) }, contentDetails: { duration: 'PT2H' } };
        st.yt['sc201-yt-i'] = { liveStreamingDetails: { actualStartTime: iso(E + 86400 + 40), actualEndTime: iso(E + 86400 + 40 - 5.8 + L + 120) }, contentDetails: { duration: 'PT2H' } };
        await f.sweep();
        const h = await piece('sc201-yt-h');
        assert.equal(h.reported_end_at.getTime(), at(E + 40 - 5.8 + L + 120).getTime(), 'its own reported end: 120 s after its last frame');
        assert.equal(h.unsure, true, '60 s short of the encoder\'s stop, 120 s short of its own end');
        assert.equal((await piece('sc201-yt-i')).unsure, false, '3 s from the encoder\'s stop');
        await f.stop();
      });
    });
  } finally {
    await clock.stop();
    await clean().catch(() => {});
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});
