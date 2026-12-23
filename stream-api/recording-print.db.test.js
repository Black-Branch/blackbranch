// POST /recordings/print (recording-print.js) through a real Express app built as index.js builds it
// (the captions token checked before the 16 MiB body parser), the real token check and a REAL Postgres:
//   • a wrong or missing token: 401; each malformed body: 400 with its one reason; no session: 404;
//   • a kept print reads back from stream.sound_prints as sent (sound-print.js unpack/stretch), and a
//     second post replaces it whole;
//   • keeping a print clears every piece of that stream's measured first frame (and its tries), and
//     no other stream's;
//   • onKept is called with the stream after the answer is sent; its failure is logged, never thrown;
//   • nothing of the print's values is logged.
// And the after-stream subtitles' retiming (recording-subtitles.js retime) once a PeerTube piece is
// placed by its sound: its track is written again ONCE, every cue moved by the difference, and the
// next sweep writes nothing.
// Fixtures: random stream ids in the 8xxxxxxxx range, deleted before and after. A THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test recording-print.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { createCaptions } = require('./captions');
const { createRecordingPrint, printBodyLimit } = require('./recording-print');
const { createRecordingSubtitles } = require('./recording-subtitles');
const { unpack, MAX_VALUES } = require('./sound-print');
const { serially } = require('./testlib/db-serial.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const TOKEN = 'print-test-token';
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const quiet = { log() {}, warn() {}, error() {} };

test('POST /recordings/print and the retiming of a piece placed by its sound, against real Postgres', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const journal = [];
  const kept = [];
  // The answer of the request being handled: onKept reads whether it was already ended.
  let lastRes = null;
  const record = (id) => { kept.push({ id, answered: lastRes?.writableEnded === true }); };
  let onKept = record;
  const print = createRecordingPrint({
    pool, log: { log: (l) => journal.push(l), warn: (l) => journal.push(l) },
    onKept: (id) => onKept(id),
  });
  const captions = createCaptions({ broadcast: () => {}, token: TOKEN, log: quiet });
  captions.start();
  const app = express();
  app.use('/recordings/print', printBodyLimit((req, res, next) => captions.requireCaptionsToken(req, res, next)));
  app.use(express.json());
  app.use((_req, res, next) => { lastRes = res; next(); });
  print.registerRoutes(app, { wrap, requireCaptionsToken: captions.requireCaptionsToken });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async (body, auth = `Bearer ${TOKEN}`) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/recordings/print`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const out = { status: res.status, body: await res.json().catch(() => null) };
    return out;
  };

  const streamId = 800_000_000 + crypto.randomInt(99_999_999);
  const other = streamId + 1;
  const ids = [streamId, other, streamId + 2].map(String);
  const T0 = Math.floor(Date.now() / 1000) - 3 * 86_400;
  const at = (s) => new Date((T0 + s) * 1000);
  const clean = () => pool.query('DELETE FROM stream.sessions WHERE stream_id = ANY($1)', [ids]);
  const settle = () => new Promise((r) => setTimeout(r, 50));

  try {
    await serially(pool, () => run());
  } finally {
    await clean().catch(() => {});
    captions.stop();
    await new Promise((r) => server.close(r));
    await pool.end();
  }

  async function run() {
    await clean();
    await pool.query('INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3), ($4, $2, $3)',
      [String(streamId), at(0), at(7200), String(other)]);
    const measured = new Date(at(5).getTime() - 2000);
    await pool.query(
      `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present, first_frame_at, first_frame_by, first_frame_margin_s, hearing_tries)
       VALUES ($1, 'peertube', $2, $3, 3600, true, $4, 'sound', 0.04, 1), ($5, 'peertube', $6, $3, 3600, true, $4, 'sound', 0.04, 1)`,
      [String(streamId), `pp-${streamId}`, at(5), measured, String(other), `pp-${other}`]);

    const good = { stream_id: streamId, rate: 100, pieces: [{ a: T0 + 1, v: '0123456789abcdef' }, { a: T0 + 1.16, v: 'F0e' }, { a: T0 + 100, v: '7' }] };

    await t.test('without the token: 401, nothing kept', async () => {
      assert.equal((await post(good, null)).status, 401);
      assert.equal((await post(good, 'Bearer not-it')).status, 401);
      assert.equal((await pool.query('SELECT 1 FROM stream.sound_prints WHERE stream_id = $1', [String(streamId)])).rowCount, 0);
    });

    await t.test('each malformed body: 400 with its one reason', async () => {
      const cases = [
        [[], /expected/],
        [{ ...good, stream_id: 'x' }, /stream_id/],
        [{ ...good, rate: 50 }, /rate must be 100/],
        [{ ...good, pieces: [] }, /pieces/],
        [{ ...good, pieces: [{ a: T0, v: '' }] }, /piece 0: v/],
        [{ ...good, pieces: [{ a: T0, v: '12g' }] }, /piece 0: v/],
        [{ ...good, pieces: [{ a: 'now', v: '1' }] }, /piece 0: a/],
        // The second starts before the first's 16 values (0.16 s) are over: overlap.
        [{ ...good, pieces: [{ a: T0 + 1, v: '0123456789abcdef' }, { a: T0 + 1.15, v: '1' }] }, /piece 1: starts before/],
        [{ ...good, pieces: [{ a: T0 + 5, v: '1' }, { a: T0 + 4, v: '1' }] }, /piece 1: starts before/],
      ];
      for (const [body, why] of cases) {
        const r = await post(body);
        assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
        assert.match(r.body.error, why);
      }
      assert.equal((await post('{nope')).status, 400, 'bad json');
    });

    await t.test('more than MAX_VALUES values in all: 400', async () => {
      const half = 'a'.repeat(MAX_VALUES / 2);
      const r = await post({ stream_id: streamId, rate: 100, pieces: [{ a: T0, v: half }, { a: T0 + MAX_VALUES / 200, v: `${half}1` }] });
      assert.equal(r.status, 400);
      assert.match(r.body.error, /at most/);
      assert.equal((await post({ stream_id: streamId + 2, rate: 100, pieces: [{ a: T0, v: half }, { a: T0 + MAX_VALUES / 200, v: half }] })).status, 404,
        'exactly MAX_VALUES passes the check (and this stream has no session)');
    });

    await t.test('a stream with no session: 404', async () => {
      assert.equal((await post({ ...good, stream_id: streamId + 2 })).status, 404);
    });

    await t.test('kept: the values read back as sent; the stream\'s measurements cleared, another stream\'s not; onKept after the answer', async () => {
      const r = await post(good);
      assert.deepEqual(r, { status: 200, body: { kept: 20 } });
      await settle();
      assert.deepEqual(kept, [{ id: String(streamId), answered: true }]);
      const row = (await pool.query('SELECT rate, starts, counts, packed FROM stream.sound_prints WHERE stream_id = $1', [String(streamId)])).rows[0];
      assert.equal(row.rate, 100);
      assert.deepEqual(row.starts, [T0 + 1, T0 + 1.16, T0 + 100]);
      assert.deepEqual(row.counts, [16, 3, 1]);
      assert.deepEqual([...unpack(row.packed, 20)], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 15, 0, 14, 7]);
      const pieces = (await pool.query(
        `SELECT stream_id, first_frame_at, first_frame_by, first_frame_margin_s, hearing_tries FROM stream.recording_pieces WHERE stream_id = ANY($1) ORDER BY stream_id`, [ids])).rows;
      assert.deepEqual(pieces.map((p) => [p.stream_id, p.first_frame_at?.getTime() ?? null, p.first_frame_by, p.hearing_tries]), [
        [String(streamId), null, null, 0],
        [String(other), measured.getTime(), 'sound', 1],
      ]);
      assert.equal(pieces[0].first_frame_margin_s, null);
    });

    await t.test('a second post replaces the first whole', async () => {
      await pool.query(`UPDATE stream.recording_pieces SET first_frame_at = $2, first_frame_by = 'sound', hearing_tries = 3 WHERE stream_id = $1`, [String(streamId), measured]);
      const r = await post({ stream_id: streamId, rate: 100, pieces: [{ a: T0 + 50, v: '55' }] });
      assert.deepEqual(r.body, { kept: 2 });
      const rows = (await pool.query('SELECT starts, counts, packed FROM stream.sound_prints WHERE stream_id = $1', [String(streamId)])).rows;
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0].starts, rows[0].counts, [...unpack(rows[0].packed, 2)]], [[T0 + 50], [2], [5, 5]]);
      assert.equal(rows[0].packed.length, 1);
      const p = (await pool.query('SELECT first_frame_at, hearing_tries FROM stream.recording_pieces WHERE stream_id = $1', [String(streamId)])).rows[0];
      assert.deepEqual([p.first_frame_at, p.hearing_tries], [null, 0], 'heard again');
    });

    await t.test('a post of no pieces (the sender\'s probe) is refused and keeps the print and the measurements', async () => {
      await pool.query(`UPDATE stream.recording_pieces SET first_frame_at = $2, first_frame_by = 'sound', hearing_tries = 1 WHERE stream_id = $1`, [String(streamId), measured]);
      for (const pieces of [[], [{ a: T0 + 60, v: '' }]]) {
        const r = await post({ stream_id: streamId, rate: 100, pieces });
        assert.equal(r.status, 400);
      }
      const rows = (await pool.query('SELECT starts, counts, packed FROM stream.sound_prints WHERE stream_id = $1', [String(streamId)])).rows;
      assert.deepEqual([rows[0].starts, rows[0].counts, [...unpack(rows[0].packed, 2)]], [[T0 + 50], [2], [5, 5]]);
      const p = (await pool.query('SELECT first_frame_at, hearing_tries FROM stream.recording_pieces WHERE stream_id = $1', [String(streamId)])).rows[0];
      assert.deepEqual([p.first_frame_at?.getTime(), p.hearing_tries], [measured.getTime(), 1]);
    });

    await t.test('a failing onKept is logged, never thrown; no value in the journal', async () => {
      onKept = () => { throw new Error('hearing broke'); };
      assert.equal((await post({ stream_id: streamId, rate: 100, pieces: [{ a: T0, v: 'abcdeabcde' }] })).status, 200);
      await settle();
      assert.ok(journal.some((l) => /hearing broke/.test(l)), journal.join(' | '));
      assert.ok(journal.length > 0 && journal.every((l) => !/abcde|0123456789/.test(l)), journal.join(' | '));
      onKept = record;
    });

    await t.test('retime: a PeerTube piece placed by its sound is written again once, every cue moved; the next sweep writes nothing', async () => {
      const sid = String(streamId);
      const uploads = [];
      const pt = {
        running: () => true,
        call: async (_method, path, form) => {
          // Only this file's piece: another file's kept transcripts may be in the same database.
          if (path.includes(`pp-${sid}`)) uploads.push({ path, vtt: await form.get('captionfile').text() });
          return { status: 204 };
        },
      };
      const subs = createRecordingSubtitles({ pool, peertube: pt, log: quiet });
      await pool.query(`INSERT INTO stream.transcripts (stream_id, language) VALUES ($1, 'de')`, [sid]);
      await pool.query(
        `INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES ($1, 'de', $2, $3, NULL, 'Hallo zusammen')`,
        [sid, at(105), at(107)]);
      // By the figure: the first frame is 1.25 s before the reported start (5 s in): 3.75 s; the line at 105 s is 101.25 s in.
      // (retime counts every stream's pieces; this file's are counted by its uploads.)
      await subs.retime();
      assert.equal(uploads.length, 1);
      assert.match(uploads[0].vtt, /00:01:41\.250 --> 00:01:43\.250/);
      await subs.retime();
      assert.equal(uploads.length, 1, 'nothing new');
      // Measured 2 s before its reported start: 3 s in; the line is 102 s in, 0.75 s later.
      await pool.query('UPDATE stream.recording_pieces SET first_frame_at = $2, first_frame_by = \'sound\' WHERE stream_id = $1', [sid, measured]);
      await subs.retime();
      assert.equal(uploads.length, 2, 'written again once');
      assert.match(uploads[1].vtt, /00:01:42\.000 --> 00:01:44\.000/);
      await subs.retime();
      assert.equal(uploads.length, 2, 'and not on the next sweep');
    });
  }
});
