// POST /recordings/subtitles (recording-subtitles.js) through a real Express app built as index.js
// builds it (the token checked before the 8 MB body parser), the real captions token check, the real
// PeerTube client (peertube.js) against a fake PeerTube, a REAL Postgres holding a stream and its
// recording pieces, and a recorded stand-in for web's YouTube route:
//   • a wrong or missing token: 401, nothing read; over 60,000 cues or a text over 84: 400;
//   • an 8 MB body is accepted, a larger one 413;
//   • each piece gets its own cues on its own clock, from its first frame (its platform's reported
//     start minus that platform's figure), never the stream's start; a YouTube piece of unknown
//     length runs to the stream's end; a piece no longer present, or with no reported start, gets nothing;
//   • a second POST replaces what the first wrote, the kept transcript included; no cue text in the journal;
//   • an unsure recording gets no track and the answer says so; the transcript is kept, and the
//     retiming (after the clock's sweep) writes it once YouTube has answered, again when its reported
//     times change, and to a PeerTube recording published later;
//   • a failed upload (failed_tries, v207) is tried again by a sweep six hours after its last try,
//     that piece alone, three tries in all; a new timing or a new post starts the count over.
// Fixtures: one random stream id in the 9xxxxxxxx range and the one 'peertube' credentials row
// (shared with peertube.db.test.js, hence `serially`), deleted before and after. A THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test recording-subtitles.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { createPeerTube } = require('./peertube');
const { createCaptions } = require('./captions');
const { createRecordingSubtitles, subtitlesBodyLimit } = require('./recording-subtitles');
const { serially } = require('./testlib/db-serial.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const TOKEN = 'subtitles-test-token';
const PASSWORD = 'made-up-password';
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** A fake PeerTube: the sign-in, and the caption upload (multipart `captionfile`), kept per video and language. */
function fakePeerTube() {
  const st = { tracks: {}, puts: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
      const p = new URL(req.url, 'http://x').pathname;
      if (p === '/api/v1/oauth-clients/local') return send(200, { client_id: 'client-made-up', client_secret: 'client-secret-made-up' });
      if (p === '/api/v1/users/token') {
        const f = new URLSearchParams(raw.toString());
        return f.get('password') === PASSWORD ? send(200, { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 14399 }) : send(400, {});
      }
      if (req.headers.authorization !== 'Bearer access-1') return send(401, {});
      const m = /^\/api\/v1\/videos\/([^/]+)\/captions\/([^/]+)$/.exec(p);
      if (m && req.method === 'PUT') {
        const form = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] } }).formData();
        const file = form.get('captionfile');
        if (!file || typeof file === 'string') return send(400, {});
        st.puts += 1;
        st.tracks[`${m[1]}/${m[2]}`] = { name: file.name, type: file.type, text: await file.text() };
        return send(204);
      }
      return send(404, {});
    });
  });
  return { st, server };
}

test('POST /recordings/subtitles against a fake PeerTube and real Postgres', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const { st, server: ptServer } = fakePeerTube();
  await new Promise((r) => ptServer.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${ptServer.address().port}`;
  const quiet = { log() {}, warn() {}, error() {} };
  const pt = createPeerTube({
    pool, masterKey: crypto.randomBytes(32), log: quiet, notify: () => {},
    config: { get: (k) => ({ 'platform.peertube.url': origin, 'platform.peertube.channel': 'caseys_streams' })[k] ?? null },
  });
  const web = [];
  let webAnswer = { status: 200, body: { outcome: 'written', words: 'Written.', units: 450 } };
  let ptRunning = true;
  const journal = [];
  const values = { 'captions.youtubeTrack': true };
  const subs = createRecordingSubtitles({
    pool, peertube: { call: pt.call, running: () => ptRunning }, log: { log: (l) => journal.push(l), warn: (l) => journal.push(l) },
    postToWeb: async (b) => { web.push(b); return webAnswer; }, config: { get: (k) => values[k] ?? null },
  });
  const captions = createCaptions({ broadcast: () => {}, token: TOKEN, log: quiet });
  captions.start();
  const app = express();
  app.use('/recordings/subtitles', subtitlesBodyLimit((req, res, next) => captions.requireCaptionsToken(req, res, next)));
  app.use(express.json());
  subs.registerRoutes(app, { wrap, requireCaptionsToken: captions.requireCaptionsToken });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async (body, auth = `Bearer ${TOKEN}`) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/recordings/subtitles`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  const streamId = 900_000_000 + crypto.randomInt(99_999_999);
  const T0 = Math.floor(Date.now() / 1000) - 3 * 86_400; // the stream's start, epoch s
  const at = (s) => new Date((T0 + s) * 1000);
  // PeerTube reports its start 1.25 s after its recording's first frame (config/stream-clock.mjs): a
  // PeerTube piece whose first frame is `s` s in is reported at ptAt(s).
  const ptAt = (s) => at(s + 1.25);
  const clean = async () => {
    await pool.query('DELETE FROM stream.sessions WHERE stream_id = ANY($1)', [[streamId, streamId + 1, streamId + 2, streamId + 4, streamId + 5].map(String)]);
    await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
  };

  try {
    await serially(pool, async () => {
      await clean();
      assert.deepEqual(await pt.connect({ username: 'casey', password: PASSWORD, embedDomain: 'site.test' }), { ok: true, account: 'casey' });
      await pool.query('INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3)', [String(streamId), at(0), at(3 * 3600)]);
      const yt = `yt${streamId}`;
      // YouTube's recording began 10 s after the session row opened, and YouTube reports its start
      // 5.8 s after its first frame (config/stream-clock.mjs): reported at 15.8 s.
      const ids = (await pool.query(
        `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present) VALUES
           ($1, 'peertube', $2, $3, 3600, true), ($1, 'peertube', $4, $5, 1800, true),
           ($1, 'youtube', $6, $7, NULL, true), ($1, 'peertube', $8, $3, 3600, false)
         RETURNING id, recording_id`,
        [String(streamId), `pa-${streamId}`, ptAt(60), `pb-${streamId}`, ptAt(7200), yt, new Date((T0 + 15.8) * 1000), `gone-${streamId}`])).rows;
      const idOf = (rec) => Number(ids.find((x) => x.recording_id === rec).id);

      const cues = [
        { a: T0 + 100, b: T0 + 103, speaker: null, text: 'Welcome in.' },
        { a: T0 + 102, b: T0 + 104, speaker: 'guest', text: 'Glad to be here.' },
        { a: T0 + 5400, b: T0 + 5402, speaker: 'video', text: 'Between the two recordings.' },
        { a: T0 + 7210, b: T0 + 7212.5, speaker: 'bot voice', text: 'Thank you for the support.' },
        { a: T0 + 3 * 3600 + 5, b: T0 + 3 * 3600 + 7, speaker: null, text: 'After the end.' },
      ];

      await t.test('a wrong or missing token: 401, nothing sent anywhere', async () => {
        for (const auth of [null, 'Bearer wrong', TOKEN]) {
          const r = await post({ stream_id: streamId, language: 'en', cues }, auth);
          assert.equal(r.status, 401, String(auth));
        }
        assert.equal(st.puts, 0);
        assert.equal(web.length, 0);
      });

      await t.test('over 60,000 cues, a text over 84 characters, a speaker label too long, blank or with a line break: 400, nothing sent', async () => {
        const many = Array.from({ length: 60_001 }, (_, i) => ({ a: T0 + i, b: T0 + i + 0.5, speaker: null, text: 'x' }));
        assert.equal((await post({ stream_id: streamId, language: 'en', cues: many })).status, 400);
        assert.equal((await post({ stream_id: streamId, language: 'en', cues: [{ a: T0, b: T0 + 1, speaker: null, text: 'y'.repeat(85) }] })).status, 400);
        for (const speaker of ['h'.repeat(41), '', '   ', 'two\nlines', 7]) {
          assert.equal((await post({ stream_id: streamId, language: 'en', cues: [{ a: T0, b: T0 + 1, speaker, text: 'y' }] })).status, 400, JSON.stringify(speaker));
        }
        assert.equal((await post({ stream_id: String(streamId), language: 'en', cues })).status, 400);
        assert.equal(st.puts, 0);
        assert.equal(web.length, 0);
      });

      await t.test('an unknown stream: 404', async () => {
        assert.equal((await post({ stream_id: streamId + 3, language: 'en', cues })).status, 404);
      });

      await t.test('a line lands at its moment minus each recording\'s first frame (each platform\'s figure); the YouTube piece runs to the stream\'s end', async () => {
        const r = await post({ stream_id: streamId, language: 'en', cues });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, {
          ok: true, stream_id: streamId, language: 'en', kept: 5,
          pieces: [
            { id: idOf(yt), platform: 'youtube', ok: true, lines: 4, units: 450 },
            { id: idOf(`pa-${streamId}`), platform: 'peertube', ok: true, lines: 2 },
            { id: idOf(`pb-${streamId}`), platform: 'peertube', ok: true, lines: 1 },
          ],
        });
        assert.equal(st.tracks[`pa-${streamId}/en`].text,
          'WEBVTT\n\n00:00:40.000 --> 00:00:43.000\nWelcome in.\n\n00:00:42.000 --> 00:00:44.000\n<v guest>Glad to be here.\n');
        assert.equal(st.tracks[`pa-${streamId}/en`].type, 'text/vtt');
        assert.equal(st.tracks[`pb-${streamId}/en`].text, 'WEBVTT\n\n00:00:10.000 --> 00:00:12.500\n<v bot voice>Thank you for the support.\n');
        assert.equal(st.tracks[`gone-${streamId}/en`], undefined, 'a piece no longer present gets nothing');
        assert.equal(web.length, 1);
        assert.equal(web[0].videoId, yt);
        assert.equal(web[0].language, 'en');
        // Timed from YouTube's own first frame (10 s in), never from the stream's start.
        assert.match(web[0].vtt, /^WEBVTT\n\n00:01:30\.000 --> 00:01:33\.000\nWelcome in\./);
        assert.match(web[0].vtt, /01:29:50\.000 --> 01:29:52\.000\n<v video>Between the two recordings\./);
        assert.doesNotMatch(web[0].vtt, /After the end/);
        assert.equal(journal.length, 3);
        assert.ok(journal.every((l) => !/Welcome|Glad|support|recordings\./.test(l)), 'no cue text in the journal');
      });

      await t.test('a second POST replaces what the first wrote; a refusal from the site is that piece\'s reason', async () => {
        webAnswer = { status: 200, body: { outcome: 'failed', words: 'Link YouTube again to allow subtitles.', units: 0 } };
        const r = await post({ stream_id: streamId, language: 'en', cues: [{ a: T0 + 61, b: T0 + 62, speaker: null, text: 'Corrected.' }] });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.pieces, [
          { id: idOf(yt), platform: 'youtube', ok: false, reason: 'Link YouTube again to allow subtitles.', units: 0 },
          { id: idOf(`pa-${streamId}`), platform: 'peertube', ok: true, lines: 1 },
          { id: idOf(`pb-${streamId}`), platform: 'peertube', ok: false, reason: 'no lines fall in this recording' },
        ]);
        assert.equal(st.tracks[`pa-${streamId}/en`].text, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nCorrected.\n');
        // The kept transcript is the second post's, whole: the first one's lines are gone.
        const kept = (await pool.query(
          `SELECT extract(epoch FROM starts_at)::float8 AS a, speaker, text FROM stream.transcript_lines WHERE stream_id = $1 AND language = 'en'`, [String(streamId)])).rows;
        assert.deepEqual(kept, [{ a: T0 + 61, speaker: null, text: 'Corrected.' }]);
      });

      await t.test('YouTube switched off: a post and a sweep write PeerTube only; on again, YouTube too', async () => {
        const body = { stream_id: streamId, language: 'en', cues: [{ a: T0 + 61, b: T0 + 62, speaker: null, text: 'Corrected.' }] };
        const sent = web.length;
        values['captions.youtubeTrack'] = false;
        try {
          const r = await post(body);
          assert.equal(r.status, 200);
          assert.deepEqual(r.body.pieces.map((p) => p.platform), ['peertube', 'peertube'], 'no YouTube piece');
          await subs.retime();
          assert.equal(web.length, sent, 'nothing sent to YouTube, by the post or the sweep');
        } finally { values['captions.youtubeTrack'] = true; }
        const r = await post(body);
        assert.deepEqual(r.body.pieces.map((p) => p.platform), ['youtube', 'peertube', 'peertube']);
        assert.equal(web.length, sent + 1, 'on: the YouTube recording gets its track');
        assert.equal(web.at(-1).videoId, yt);
      });

      await t.test('an 8 MB body is accepted; one byte more is 413', async () => {
        const body = JSON.stringify({ stream_id: streamId, language: 'en', cues: [{ a: T0 + 61, b: T0 + 62, speaker: null, text: 'Padded.' }] });
        const limit = 8 * 1024 * 1024;
        const fits = body.slice(0, -1) + ' '.repeat(limit - body.length) + '}';
        assert.equal(Buffer.byteLength(fits), limit);
        assert.equal((await post(fits)).status, 200);
        assert.equal((await post(fits + ' ')).status, 413);
      });

      await t.test('a speaker label of the transcriber\'s own is kept as given and written into the file escaped', async () => {
        const label = 'Dr. <Pat> & "Co" 🎙';
        const r = await post({ stream_id: streamId, language: 'en', cues: [
          { a: T0 + 61, b: T0 + 62, speaker: label, text: 'Made-up words.' },
          { a: T0 + 63, b: T0 + 64, speaker: 'guest', text: 'An old label.' },
        ] });
        assert.equal(r.status, 200);
        assert.equal(st.tracks[`pa-${streamId}/en`].text,
          'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Dr. &lt;Pat&gt; &amp; "Co" 🎙>Made-up words.\n\n00:00:03.000 --> 00:00:04.000\n<v guest>An old label.\n');
        const kept = (await pool.query(
          `SELECT speaker FROM stream.transcript_lines WHERE stream_id = $1 AND language = 'en' ORDER BY starts_at`, [String(streamId)])).rows;
        assert.deepEqual(kept, [{ speaker: label }, { speaker: 'guest' }]);
      });

      await t.test('word starts (w, v209): kept per line when they fit; any that do not fit are dropped and the line kept', async () => {
        const cue = (s, text, w) => ({ a: T0 + s, b: T0 + s + 2, speaker: null, text, ...(w === undefined ? {} : { w }) });
        const r = await post({ stream_id: streamId, language: 'en', cues: [
          cue(61, 'Three made-up  words.', [0, 400, 1100]),
          cue(64, 'One.', [0]),
          cue(67, 'Ends exactly.', [0, 2000]),
          cue(70, 'Too few here.', [0, 300]),
          cue(73, 'Backwards order.', [500, 200]),
          cue(76, 'Past end.', [0, 2001]),
          cue(79, 'Before start.', [-1, 100]),
          cue(82, 'Not whole.', [0, 250.5]),
          cue(85, 'Strings given.', ['0', '100']),
          cue(88, 'Not a list.', '0,100,200'),
          cue(91, 'Nested lists.', [[0], [100]]),
          cue(94, 'No times.'),
          { a: T0 + 97, b: T0 + 97 + 3e6, speaker: null, text: 'Past integer.', w: [0, 2200000000] },
        ] });
        assert.equal(r.status, 200, 'a cue whose w does not fit is never a 400');
        assert.equal(r.body.kept, 13);
        const kept = (await pool.query(
          `SELECT text, word_starts FROM stream.transcript_lines WHERE stream_id = $1 AND language = 'en' ORDER BY starts_at`, [String(streamId)])).rows;
        assert.deepEqual(kept.map((l) => [l.text, l.word_starts]), [
          ['Three made-up  words.', [0, 400, 1100]],
          ['One.', [0]],
          ['Ends exactly.', [0, 2000]],
          ['Too few here.', null], ['Backwards order.', null], ['Past end.', null], ['Before start.', null],
          ['Not whole.', null], ['Strings given.', null], ['Not a list.', null], ['Nested lists.', null], ['No times.', null], ['Past integer.', null],
        ]);
        assert.match(st.tracks[`pa-${streamId}/en`].text, /00:00:01\.000 --> 00:00:03\.000\nThree made-up words\./, 'the track is cut as before');
      });

      await t.test('PeerTube signed out: its pieces fail with that reason, YouTube still goes', async () => {
        webAnswer = { status: 200, body: { outcome: 'written', words: 'Written.', units: 450 } };
        await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
        const r = await post({ stream_id: streamId, language: 'en', cues });
        assert.deepEqual(r.body.pieces.map((p) => [p.platform, p.ok, p.reason]), [
          ['youtube', true, undefined], ['peertube', false, 'PeerTube is not connected'], ['peertube', false, 'PeerTube is not connected'],
        ]);
      });

      await t.test('a recording whose platform has not said when it started gets nothing: it is never timed from the stream\'s start', async () => {
        const old = streamId + 2;
        await pool.query('INSERT INTO stream.sessions (stream_id, started_at, ended_at, yt_video_id) VALUES ($1, $2, $3, $4)',
          [String(old), at(0), at(3600), `yt${old}`]);
        // The shape the clock writes when YouTube has not answered: the stream's start, no length, unsure.
        await pool.query(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, unsure) VALUES ($1, 'youtube', $2, $3, NULL, true)`,
          [String(old), `yt${old}`, at(0)]);
        const asked = web.length;
        const r = await post({ stream_id: old, language: 'en', cues: [{ a: T0 + 30, b: T0 + 31, speaker: 'guest', text: 'Kept.' }] });
        assert.equal(r.status, 200);
        assert.equal(r.body.kept, 1, 'the transcript is kept all the same');
        assert.deepEqual(r.body.pieces.map((p) => [p.platform, p.ok, p.reason]), [['youtube', false, 'the platform has not said exactly when this recording started']]);
        assert.equal(web.length, asked, 'nothing sent');
        const rows = await pool.query(
          `SELECT 1 FROM stream.subtitle_tracks k JOIN stream.recording_pieces p ON p.id = k.piece_id WHERE p.recording_id = $1`, [`yt${old}`]);
        assert.equal(rows.rowCount, 0, 'an unsure piece gets no row, so no try is counted');
        await subs.retime();
        assert.equal(web.length, asked, 'nor is it tried by a sweep while it is unsure');
      });

      // The retiming: what the clock's sweep hands the kept transcripts to (stream-clock.js onSwept).
      const old = streamId + 2;
      const sentFor = (video) => web.filter((w) => w.videoId === video);
      const peertubeAuth = () => pt.connect({ username: 'casey', password: PASSWORD, embedDomain: 'site.test' });

      await t.test('YouTube answers later: the next sweep writes the kept transcript at the moment minus its first frame, once', async () => {
        // YouTube's word: it reports its start 25.8 s after the stream's, so its first frame is 20 s in.
        await pool.query(`UPDATE stream.recording_pieces SET reported_start_at = $2, reported_end_at = $3, length_s = 3500, unsure = false WHERE recording_id = $1`,
          [`yt${old}`, new Date((T0 + 25.8) * 1000), new Date((T0 + 25.8 + 3500) * 1000)]);
        await subs.retime();
        assert.equal(sentFor(`yt${old}`).length, 1);
        assert.equal(sentFor(`yt${old}`)[0].vtt, 'WEBVTT\n\n00:00:10.000 --> 00:00:11.000\n<v guest>Kept.\n');
        await subs.retime();
        assert.equal(sentFor(`yt${old}`).length, 1, 'the same timing is not written twice');
      });

      await t.test('the recording\'s reported times change: the next sweep writes it again on the new clock', async () => {
        await pool.query(`UPDATE stream.recording_pieces SET reported_start_at = $2, reported_end_at = $3 WHERE recording_id = $1`,
          [`yt${old}`, new Date((T0 + 15.8) * 1000), new Date((T0 + 15.8 + 3500) * 1000)]);
        await subs.retime();
        assert.equal(sentFor(`yt${old}`).length, 2);
        assert.equal(sentFor(`yt${old}`)[1].vtt, 'WEBVTT\n\n00:00:20.000 --> 00:00:21.000\n<v guest>Kept.\n');
      });

      await t.test('a PeerTube recording published after the post gets its track at the next sweep', async () => {
        await peertubeAuth();
        await pool.query(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES ($1, 'peertube', $2, $3, 3600)`,
          [String(old), `late-${old}`, ptAt(5)]);
        await subs.retime();
        assert.equal(st.tracks[`late-${old}/en`].text, 'WEBVTT\n\n00:00:25.000 --> 00:00:26.000\n<v guest>Kept.\n');
        assert.equal(sentFor(`yt${old}`).length, 2, 'YouTube, already written with this timing, is not asked again');
      });

      // The piece's row: its failed uploads in a row, and the age of its last try set by hand.
      const triesOf = async (rec) => (await pool.query(
        `SELECT k.failed_tries FROM stream.subtitle_tracks k JOIN stream.recording_pieces p ON p.id = k.piece_id WHERE p.recording_id = $1`, [rec])).rows.map((r) => r.failed_tries);
      const lastTryAgo = (rec, hours) => pool.query(
        `UPDATE stream.subtitle_tracks k SET written_at = now() - make_interval(hours => $2) FROM stream.recording_pieces p WHERE p.id = k.piece_id AND p.recording_id = $1`, [rec, hours]);
      const late = `late-${old}`;

      await t.test('a failed upload is not tried again before six hours; after, that piece alone is, once, and a landed retry is not repeated', async () => {
        await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
        await pool.query(`UPDATE stream.recording_pieces SET reported_start_at = $2 WHERE recording_id = $1`, [late, ptAt(6)]);
        const puts = st.puts;
        const lines = journal.length;
        await subs.retime();
        assert.ok(journal.slice(lines).some((l) => l.includes(`stream ${old} en`) && l.includes('PeerTube is not connected')));
        assert.deepEqual(await triesOf(late), [1], 'a new timing that fails counts one');
        await peertubeAuth();
        await subs.retime();
        await lastTryAgo(late, 5);
        await subs.retime();
        assert.equal(st.puts, puts, 'not within six hours of the last try');
        const youtubeAsked = sentFor(`yt${old}`).length;
        await lastTryAgo(late, 7);
        await subs.retime();
        assert.equal(st.puts, puts + 1, 'tried again after six hours');
        assert.equal(st.tracks[`late-${old}/en`].text, 'WEBVTT\n\n00:00:24.000 --> 00:00:25.000\n<v guest>Kept.\n');
        assert.deepEqual(await triesOf(late), [0], 'a retry that lands clears the count');
        assert.equal(sentFor(`yt${old}`).length, youtubeAsked, 'the PeerTube piece\'s retry does not upload the stream\'s YouTube track');
        await lastTryAgo(late, 7);
        await subs.retime();
        assert.equal(st.puts, puts + 1, 'a written track is not sent again');
      });

      await t.test('a failing piece is tried three times in all, then not again; a new timing starts the count over', async () => {
        await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
        await pool.query(`UPDATE stream.recording_pieces SET reported_start_at = $2 WHERE recording_id = $1`, [late, ptAt(4)]);
        await subs.retime();
        assert.deepEqual(await triesOf(late), [1]);
        await lastTryAgo(late, 7);
        await subs.retime();
        assert.deepEqual(await triesOf(late), [2]);
        await lastTryAgo(late, 7);
        await subs.retime();
        assert.deepEqual(await triesOf(late), [3], 'the third failure is the last try');
        await peertubeAuth();
        const puts = st.puts;
        await lastTryAgo(late, 7);
        await subs.retime();
        assert.equal(st.puts, puts, 'no fourth try');
        assert.deepEqual(await triesOf(late), [3]);
        await pool.query(`UPDATE stream.recording_pieces SET reported_start_at = $2 WHERE recording_id = $1`, [late, ptAt(3)]);
        await subs.retime();
        assert.equal(st.puts, puts + 1, 'a new timing is written');
        assert.equal(st.tracks[`late-${old}/en`].text, 'WEBVTT\n\n00:00:27.000 --> 00:00:28.000\n<v guest>Kept.\n');
        assert.deepEqual(await triesOf(late), [0]);
      });

      await t.test('a post again writes every piece and resets a stopped count', async () => {
        await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
        await pool.query(`UPDATE stream.recording_pieces SET reported_start_at = $2 WHERE recording_id = $1`, [late, ptAt(4)]);
        await subs.retime();
        for (let i = 0; i < 2; i++) { await lastTryAgo(late, 7); await subs.retime(); }
        assert.deepEqual(await triesOf(late), [3]);
        await peertubeAuth();
        const puts = st.puts;
        const youtubeAsked = sentFor(`yt${old}`).length;
        const r = await post({ stream_id: old, language: 'en', cues: [{ a: T0 + 30, b: T0 + 31, speaker: 'guest', text: 'Kept.' }] });
        assert.deepEqual(r.body.pieces.map((p) => [p.platform, p.ok]), [['peertube', true], ['youtube', true]]);
        assert.equal(st.puts, puts + 1);
        assert.equal(sentFor(`yt${old}`).length, youtubeAsked + 1, 'a post writes every piece, YouTube included');
        assert.deepEqual(await triesOf(late), [0]);
        assert.deepEqual(await triesOf(`yt${old}`), [0]);
      });

      await t.test('a post whose upload fails counts one, and a sweep after six hours tries it again', async () => {
        await pool.query(`DELETE FROM stream.platform_credentials WHERE platform = 'peertube'`);
        await post({ stream_id: old, language: 'en', cues: [{ a: T0 + 30, b: T0 + 31, speaker: 'guest', text: 'Kept.' }] });
        assert.deepEqual(await triesOf(late), [1]);
        await peertubeAuth();
        const puts = st.puts;
        await lastTryAgo(late, 7);
        await subs.retime();
        assert.equal(st.puts, puts + 1);
        assert.deepEqual(await triesOf(late), [0]);
      });
      await clean();
    });
  } finally {
    captions.stop();
    await new Promise((r) => server.close(r));
    await new Promise((r) => ptServer.close(r));
    await pool.end();
  }
});
