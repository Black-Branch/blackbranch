// What is said on stream is kept while live (captions.js → stream.live_lines, v205), against a REAL
// Postgres through the real routes:
//   • a finished line is stored only while a stream is open, under that stream, with its source and
//     the label the transcriber gave it; a line finished while it is closed is not;
//   • GET /captions/live-lines (internal) gives the open stream's lines of the last minutes, oldest first;
//   • the stream's after-stream transcript (POST /recordings/subtitles) deletes its live lines in the
//     same transaction; another stream's lines stay;
//   • deleting a session takes its live lines with it.
// Fixtures: random stream ids in the 8xxxxxxxx range, made-up words, deleted before and after; the
// shared test lock (testlib/db-serial.js) around it. A THROWAWAY database only.
// Run: SQL_PARSE_DATABASE_URL=postgres://postgres:probe@localhost:55432/stream node --test captions-live-lines.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { createCaptions, captionsBodyLimit } = require('./captions');
const { createRecordingSubtitles, subtitlesBodyLimit } = require('./recording-subtitles');
const { serially } = require('./testlib/db-serial.js');

const URL_ = process.env.SQL_PARSE_DATABASE_URL || '';
const TOKEN = 'live-lines-test-token';
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const quiet = { log() {}, warn() {}, error() {} };

test('live lines: kept while a stream is open, read back, and deleted by the after-stream transcript', async (t) => {
  if (!URL_) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL_, max: 4 });
  const captions = createCaptions({ broadcast: () => {}, pool, token: TOKEN, log: quiet });
  captions.start();
  const subs = createRecordingSubtitles({
    pool, peertube: { call: async () => ({ status: 500 }), running: () => false }, log: quiet,
    postToWeb: async () => ({ status: 200, body: { outcome: 'written', words: 'Written.', units: 0 } }),
  });
  const app = express();
  app.use('/captions/events', captionsBodyLimit);
  app.use('/recordings/subtitles', subtitlesBodyLimit((req, res, next) => captions.requireCaptionsToken(req, res, next)));
  app.use(express.json());
  const requireInternal = (req, res, next) => (req.headers['x-internal'] === 'yes' ? next() : res.status(401).json({ error: 'unauthorized' }));
  captions.registerRoutes(app, { wrap, requireSecret: requireInternal, requireInternal });
  subs.registerRoutes(app, { wrap, requireCaptionsToken: captions.requireCaptionsToken });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const recent = async (minutes, internal = true) => {
    const res = await fetch(`${base}/captions/live-lines?minutes=${minutes}`, { headers: internal ? { 'x-internal': 'yes' } : {} });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  const ids = [0, 1].map(() => String(800_000_000 + crypto.randomInt(99_999_999)));
  const [first, second] = ids;
  const linesOf = async (id) => (await pool.query(
    'SELECT source, label, text, ends_at >= starts_at AS ordered FROM stream.live_lines WHERE stream_id = $1 ORDER BY id', [id])).rows;
  const clean = () => pool.query('DELETE FROM stream.sessions WHERE stream_id = ANY($1)', [ids]);

  let seq = 0;
  const T = () => Date.now() / 1000;
  /** One source says `text`, settled: one finished line. */
  async function say(src, text) {
    const now = T();
    const words = text.split(' ');
    // Each line's last word ends just before it is posted, so lines said later end later.
    const evs = words.map((w, i) => ({ seq: ++seq, t: now, kind: 'add', src, id: `${src}${seq}`, w, a: now - (words.length - i) * 0.2, b: now - (words.length - i) * 0.2 + 0.15 }));
    evs.push({ seq: ++seq, t: now, kind: 'settle', src, ids: evs.map((e) => e.id) });
    assert.equal((await post('/captions/events', evs)).status, 200);
    await new Promise((r) => setTimeout(r, 80)); // the insert is not awaited by the route
  }

  try {
    await serially(pool, async () => {
      await clean();
      await post('/captions/events', [{ seq: ++seq, t: T(), kind: 'sources', list: [{ src: 'mic', label: 'Casey' }, { src: 'browser', label: 'Video' }, { src: 'vm', label: 'Bot' }] }]);

      await t.test('a line finished while the stream is closed is not kept', async () => {
        await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, now() - interval '2 hours', now() - interval '1 hour')`, [first]);
        await say('mic', 'Nobody is live right now.');
        assert.deepEqual(await linesOf(first), []);
      });

      await t.test('while it is open each finished line is kept under it, with its source and label', async () => {
        await pool.query('UPDATE stream.sessions SET ended_at = NULL, started_at = now() WHERE stream_id = $1', [first]);
        await say('mic', 'Welcome back to the show.');
        await say('browser', 'In other news the river rose.');
        await say('vm', 'Thanks for the support.');
        const rows = await linesOf(first);
        assert.deepEqual(rows.map((r) => [r.source, r.label, r.text]), [
          ['mic', 'Casey', 'Welcome back to the show.'],
          ['browser', 'Video', 'In other news the river rose.'],
          ['vm', 'Bot', 'Thanks for the support.'],
        ]);
        assert.ok(rows.every((r) => r.ordered));
      });

      await t.test('the catch-up route gives the open stream\'s last minutes, oldest first, to internal callers only', async () => {
        assert.equal((await recent(5, false)).status, 401);
        const r = await recent(5);
        assert.equal(r.status, 200);
        const mine = r.body.lines.filter((l) => ['Welcome back to the show.', 'In other news the river rose.', 'Thanks for the support.'].includes(l.text));
        assert.deepEqual(mine.map((l) => l.src), ['mic', 'browser', 'vm']);
        assert.ok(mine.every((l) => Number.isFinite(l.a) && l.b >= l.a && Math.abs(l.b - Date.now()) < 60_000), 'times are ms on the server clock');
        await pool.query(`UPDATE stream.live_lines SET starts_at = now() - interval '20 minutes', ends_at = now() - interval '20 minutes' WHERE stream_id = $1 AND source = 'vm'`, [first]);
        const later = (await recent(5)).body.lines.map((l) => l.text);
        assert.ok(!later.includes('Thanks for the support.'), 'a line older than the minutes asked for is left out');
      });

      await t.test('the after-stream transcript deletes this stream\'s live lines, and only this stream\'s', async () => {
        await pool.query('UPDATE stream.sessions SET ended_at = now() WHERE stream_id = $1', [first]);
        await pool.query('INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, now())', [second]);
        await say('mic', 'A second stream starts.');
        assert.equal((await linesOf(second)).length, 1);
        const now = T();
        const r = await post('/recordings/subtitles', { stream_id: Number(first), language: 'en', cues: [{ a: now - 60, b: now - 58, speaker: null, text: 'Welcome back to the show.' }] });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual(await linesOf(first), []);
        assert.equal((await linesOf(second)).length, 1, 'the other stream keeps its lines');
      });

      await t.test('deleting a session takes its live lines with it', async () => {
        await pool.query('DELETE FROM stream.sessions WHERE stream_id = $1', [second]);
        assert.deepEqual(await linesOf(second), []);
      });

      await t.test('the Live subtitles card\'s figure: the after-stream text\'s spend on the newest stream with an English transcript, and its cap', async () => {
        // `first` has the English transcript posted above; a newer stream with none does not hide it.
        await pool.query('UPDATE stream.sessions SET started_at = now() + interval \'1 day\' WHERE stream_id = $1', [first]);
        await pool.query('INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, now() + interval \'2 days\')', [second]);
        await pool.query(`UPDATE stream.transcripts SET after_spent_usd = 0.4321 WHERE stream_id = $1 AND language = 'en'`, [first]);
        const res = await fetch(`${base}/captions/translate`, { headers: { 'x-internal': 'yes' } });
        assert.equal(res.status, 200);
        assert.deepEqual((await res.json()).after, { spentUsd: 0.4321, capUsd: 2 });
      });
    });
  } finally {
    await clean().catch(() => {});
    captions.stop();
    server.close();
    await pool.end();
  }
});
