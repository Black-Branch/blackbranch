// After-stream subtitles (mounted with the `captions` module): the transcriber posts a whole
// stream's transcript once; the site keeps it (stream.transcripts and transcript_lines, v202: what
// was said, when on the wall clock, by whom), and each recording piece of that stream
// (stream.recording_pieces, v200) gets a WebVTT track cut from it, every line marked by who spoke.
//
// POST /recordings/subtitles, with the transcriber's own token (captions.js requireCaptionsToken),
// body { stream_id, language, cues: [{ a, b, speaker, text, w? }] } (a/b epoch s; speaker null = the
// streamer, or the sender's own label of at most 40 characters, kept as given and written into the
// file escaped; text at most 84 characters; w, optional: each word's start in whole ms after a, one
// per whitespace-separated word of text, non-decreasing, none past b — kept for replays (v209), and
// dropped, the cue kept, when it does not fit; at most 60,000 cues; its own body limit, 8 MB).
// The transcript is stored first, replacing the stream's earlier one in that language whole.
// Every piece is timed by the clock and nothing else: a line's place in a recording is its moment
// minus the recording's first frame (as measured by its sound where it has been, v211; else its
// platform's reported start minus that platform's start figure, config/stream-clock.mjs), kept only
// where it falls inside the recording. A piece marked
// unsure (its platform has not said when it started, so it stands at the stream's start; or its
// times do not add up to any end it can be held against) gets no track, and the answer says so: subtitles need the last second. A
// length not known yet runs to the stream's end.
//   • a PeerTube piece: the cut, PUT as PeerTube's track of that language (it replaces its own);
//   • a YouTube piece: the same cut, handed to web by the internal secret
//     (POST /api/internal/recording/captions), where the owner's YouTube link lives.
//   (A Twitch piece gets none: Twitch takes no subtitle track.)
// It answers once every upload is done or failed: { ok, stream_id, language, kept, pieces: [{ id,
// platform, ok, lines, units? } | { id, platform, ok: false, reason, units? }] } (kept: the lines
// stored; units: YouTube's, as web counted them).
//
// A TRANSCRIPT IN THE SPOKEN LANGUAGE (`captions.spokenLanguage`) also replaces the stream's
// translations, and when the after-stream pass can run (after-stream-text.js: for English the
// `captions.reading` slot has a model and its prices are set; for another language the same of
// `captions.translate`) it answers at once { ok, stream_id, language, kept, pieces: [], after:
// 'running' }; the pass makes the reading text (English only), then writes the spoken language to
// every piece (YouTube's once), then stores each translation and writes it to the PeerTube pieces
// only. The tracks carry the reading text where a line has one.
//
// RETIMING (retime(), after each of the stream clock's sweeps): each track written records the
// timing it was cut with (stream.subtitle_tracks). A recording the clock now places differently (its
// platform reported new times, a new figure) or one that was not known or not sure when the
// transcript came (PeerTube publishes later; YouTube answers later) is written from the kept
// transcript then. A failed upload is recorded too (failed_tries, v207): that piece alone is tried
// again by a sweep at least six hours after its last try, three tries in all, then not until the
// transcript is posted again or the timing changes; never on every sweep (YouTube charges for each try).
// A stream whose after-stream pass is in progress is skipped (a pass this process is not running is
// started again first), and a translation is never written to YouTube.
//
// No cue text in any log.
'use strict';

const express = require('express');
const { STREAM_CLOCK } = require('./streamClock.generated.js');
const { recordingOf } = require('./stream-clock');
const { createAfterStreamText } = require('./after-stream-text');
const { captionLanguages } = require('./captions');

const MAX_CUES = 60_000;
const MAX_TEXT = 84;
const MAX_BODY = '8mb';
const MAX_SPEAKER = 40;
/** A speaker label: the sender's own words, 1 to 40 characters, not blank, no control character
 *  (a line break or a NUL would break the file and the row). Escaped where the file needs it. */
const isSpeaker = (v) => typeof v === 'string' && v.trim() !== '' && [...v].length <= MAX_SPEAKER
  // eslint-disable-next-line no-control-regex -- the control characters are what it refuses
  && !/[\u0000-\u001f\u007f]/.test(v);
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const WEB_TIMEOUT_MS = 120_000;
/** A failed upload: tries in all (the first included), and the wait after each before the next. */
const MAX_TRIES = 3;
const RETRY_AFTER = '6 hours';

const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** The cleaned body, or { error } naming the first rule it breaks. */
function cleanBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'expected { stream_id, language, cues }' };
  if (!Number.isSafeInteger(b.stream_id) || b.stream_id < 0) return { error: 'stream_id must be a whole number' };
  if (typeof b.language !== 'string' || !LANGUAGE.test(b.language)) return { error: 'language must be a language code' };
  if (!Array.isArray(b.cues)) return { error: 'cues must be an array' };
  if (b.cues.length > MAX_CUES) return { error: `at most ${MAX_CUES} cues` };
  const cues = [];
  for (let i = 0; i < b.cues.length; i++) {
    const c = b.cues[i];
    if (!c || typeof c !== 'object' || !finite(c.a) || !finite(c.b) || c.b < c.a) return { error: `cue ${i}: a and b must be times, b not before a` };
    if (c.speaker !== null && c.speaker !== undefined && !isSpeaker(c.speaker)) return { error: `cue ${i}: speaker must be null or a label of 1 to ${MAX_SPEAKER} characters` };
    if (typeof c.text !== 'string' || [...c.text].length > MAX_TEXT) return { error: `cue ${i}: text must be at most ${MAX_TEXT} characters` };
    cues.push({ a: c.a, b: c.b, speaker: c.speaker ?? null, text: c.text, w: wordStarts(c.w, c.text, c.b - c.a) });
  }
  return { streamId: String(b.stream_id), language: b.language, cues };
}

/** A cue's word starts as kept (ms after its start, one per whitespace-separated word of its text,
 *  non-decreasing, none past its end), or null when it gave none or they do not fit the line: the
 *  line is kept either way. */
function wordStarts(w, text, lengthS) {
  if (!Array.isArray(w)) return null;
  const words = text.split(/\s+/).filter(Boolean).length;
  if (!words || w.length !== words) return null;
  // The column is a Postgres integer[]: a start past its range would refuse the whole transcript.
  const end = Math.min(lengthS * 1000, 2147483647);
  let prev = 0;
  for (const x of w) {
    if (!Number.isSafeInteger(x) || x < prev || x > end) return null;
    prev = x;
  }
  return w;
}

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Seconds → WebVTT's HH:MM:SS.mmm. */
function stamp(sec) {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/**
 * The cues that overlap one recording, as WebVTT on the recording's own clock: each shifted by its
 * first frame and clipped to [0, length]. A speaker is a voice tag; null has none.
 * @param {{ a: number, b: number, speaker: string|null, text: string }[]} cues  epoch s
 * @param {number} startEpoch  the recording's first frame, epoch s
 * @param {number|null} lengthS  its length in s; null = no end
 * @returns {{ vtt: string, lines: number }}
 */
function cuesToVtt(cues, startEpoch, lengthS) {
  const end = lengthS === null || lengthS === undefined ? Infinity : lengthS;
  const kept = [];
  for (const c of cues) {
    const a = Math.max(0, c.a - startEpoch);
    const b = Math.min(end, c.b - startEpoch);
    const text = c.text.replace(/\s+/g, ' ').trim();
    if (!text || Math.round(b * 1000) <= Math.round(a * 1000)) continue;
    kept.push({ a, b, speaker: c.speaker, text });
  }
  // A WebVTT file lists its cues by start time; speakers may overlap one another.
  kept.sort((x, y) => x.a - y.a || x.b - y.b);
  const body = kept.map((c) => {
    const voice = c.speaker ? `<v ${escapeText(c.speaker)}>` : '';
    return `${stamp(c.a)} --> ${stamp(c.b)}\n${voice}${escapeText(c.text)}`;
  });
  return { vtt: `WEBVTT\n\n${body.join('\n\n')}${body.length ? '\n' : ''}`, lines: kept.length };
}

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {{ call: Function, running: () => boolean }} o.peertube  peertube.js
 * @param {(body: { videoId: string, language: string, vtt: string }) => Promise<{ status: number, body: any }>} [o.postToWeb]
 */
function createRecordingSubtitles({
  pool, peertube, postToWeb = defaultPostToWeb, log = console, recordDelivery = () => Promise.resolve(),
  ai = null, config = null, readingPrompt = () => null, translatePrompt = () => null, afterLogEveryMs, notify,
} = {}) {
  const cfg = () => config || require('./instance-config').instanceConfig;
  /** The spoken language and the translation languages (read at each use): the spoken language's
   *  transcript is the source the after-stream pass reads and translates into the others. */
  const languages = () => captionLanguages(cfg());
  const spoken = () => languages().spoken;
  async function toPeerTube(piece, language, vtt) {
    if (!peertube.running()) return 'the peertube module is off';
    const form = new FormData();
    form.append('captionfile', new Blob([vtt], { type: 'text/vtt' }), `${language}.vtt`);
    // The upload's result (deliveries.js). A failed track is tried again only hours later (retime()),
    // not within the alarm's window, so one unexplained failure alarms.
    const result = (outcome, code, error) => void recordDelivery('caption-upload/peertube', outcome, { code, error, ref: piece.id, noRetry: true });
    let r;
    try {
      r = await peertube.call('PUT', `/api/v1/videos/${encodeURIComponent(piece.recording_id)}/captions/${encodeURIComponent(language)}`, form);
    } catch (e) {
      const why = e.code === 'signed_out' ? 'PeerTube is not connected' : `PeerTube did not answer (${e.message})`;
      result('unexplained', e.code === 'signed_out' ? 'signed_out' : 'no_answer', why);
      return why;
    }
    const ok = r.status >= 200 && r.status < 300;
    result(ok ? 'ok' : 'unexplained', ok ? null : `http_${r.status}`, null);
    return ok ? null : `PeerTube answered ${r.status}`;
  }

  /** null when written, else the reason; `units` = what web says YouTube charged. */
  async function toYouTube(piece, language, vtt) {
    let r;
    try {
      r = await postToWeb({ videoId: piece.recording_id, language, vtt });
    } catch (e) {
      return { reason: `the site did not answer (${e.message})`, units: 0 };
    }
    const units = Number.isFinite(r.body?.units) ? r.body.units : 0;
    if (r.body?.outcome === 'written') return { reason: null, units };
    return { reason: typeof r.body?.words === 'string' ? r.body.words : `the site answered ${r.status}`, units };
  }

  /** The transcript stored, replacing the stream's earlier one in that language whole; false = no
   *  such stream. Its row starts in `afterState` ('reading': the after-stream pass runs; null: it
   *  does not) and names `madeFrom`, the language it was translated from (null: as heard). Posting a
   *  language replaces the stream's translations made from it, whatever the settings list today. */
  async function store({ streamId, language, cues }, afterState = null, madeFrom = null) {
    const client = await pool.connect();
    // A connection whose transaction did not end cleanly is destroyed, never put back in the pool.
    let broken;
    try {
      await client.query('BEGIN');
      const s = await client.query('SELECT 1 FROM stream.sessions WHERE stream_id = $1 FOR SHARE', [streamId]);
      if (!s.rowCount) { await client.query('ROLLBACK'); return false; }
      await client.query('DELETE FROM stream.transcripts WHERE stream_id = $1 AND language = $2', [streamId, language]);
      const made = await client.query(
        'DELETE FROM stream.transcripts WHERE stream_id = $1 AND made_from = $2 RETURNING language', [streamId, language]);
      // Every track this transcript replaces (its own and its translations) is written anew: with no
      // row, a track the after-stream pass did not get to write is written by the sweep (retime())
      // once it is done. Tracks of other languages keep their rows.
      await client.query(
        `DELETE FROM stream.subtitle_tracks WHERE language = ANY($2)
           AND piece_id IN (SELECT id FROM stream.recording_pieces WHERE stream_id = $1)`,
        [streamId, [language, ...made.rows.map((r) => r.language)]]);
      await client.query(
        'INSERT INTO stream.transcripts (stream_id, language, after_state, made_from) VALUES ($1, $2, $3, $4)',
        [streamId, language, afterState, madeFrom]);
      await client.query(
        // Word starts go as array literals ('{0,180,420}'), one text per line: unnest flattens an
        // array of arrays into its numbers, so the lines' own arrays cannot pass as integer[][].
        `INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text, word_starts)
         SELECT $1, $2, to_timestamp(x.a), to_timestamp(x.b), x.speaker, x.text, x.w::integer[]
           FROM unnest($3::float8[], $4::float8[], $5::text[], $6::text[], $7::text[]) AS x(a, b, speaker, text, w)`,
        [streamId, language, cues.map((c) => c.a), cues.map((c) => c.b), cues.map((c) => c.speaker), cues.map((c) => c.text),
          cues.map((c) => (c.w ? `{${c.w.join(',')}}` : null))]);
      // The lines kept while live (captions.js) have done their job once the whole transcript is in.
      await client.query('DELETE FROM stream.live_lines WHERE stream_id = $1', [streamId]);
      await client.query('COMMIT');
      return true;
    } catch (e) {
      await client.query('ROLLBACK').catch((err) => { broken = err; });
      throw e;
    } finally {
      client.release(broken);
    }
  }

  /** The kept transcript's lines, as the route takes them (epoch s): the reading text where a line has
   *  one (v210; '' = no word kept, left out of the file by cuesToVtt). */
  async function linesOf(streamId, language) {
    const r = await pool.query(
      `SELECT extract(epoch FROM starts_at)::float8 AS a, extract(epoch FROM ends_at)::float8 AS b, speaker,
              COALESCE(reading_text, text) AS text
         FROM stream.transcript_lines WHERE stream_id = $1 AND language = $2 ORDER BY starts_at, id`, [streamId, language]);
    return r.rows;
  }

  /** Where the clock places a piece: its first frame (epoch s) and the length its lines are cut to
   *  (s; a length not known yet runs to the stream's end; null = no end). Null when the piece gets no
   *  track: its platform has not said when it started, or its times do not add up. */
  function timingOf(p) {
    if (p.unsure) return null;
    const first = STREAM_CLOCK.firstFrame(recordingOf(p));
    if (first === null) return null;
    const start = first / 1000;
    const endedMs = p.ended_at ? new Date(p.ended_at).getTime() : null;
    const length = p.length_s !== null && p.length_s !== undefined ? Number(p.length_s)
      : (endedMs !== null ? Math.max(0, endedMs / 1000 - start) : null);
    return { start, length };
  }

  /** One piece's track, cut from `cues` by the clock and uploaded; its timing recorded whenever an
   *  upload was tried (or there was nothing to send), with the failed uploads in a row: `priorTries`
   *  is the row's count on a retry, 0 on a post or a new timing. Returns the piece's line of the answer. */
  async function writePiece(p, streamId, language, cues, priorTries = 0) {
    const timing = timingOf(p);
    const { vtt, lines } = timing ? cuesToVtt(cues, timing.start, timing.length) : { vtt: '', lines: 0 };
    let reason;
    let units;
    if (!timing) reason = 'the platform has not said exactly when this recording started';
    else if (!lines) reason = 'no lines fall in this recording';
    else if (p.platform === 'peertube') reason = await toPeerTube(p, language, vtt);
    else ({ reason, units } = await toYouTube(p, language, vtt));
    const id = Number(p.id);
    if (timing) {
      await pool.query(
        `INSERT INTO stream.subtitle_tracks (piece_id, language, first_frame_at, length_s, failed_tries) VALUES ($1, $2, to_timestamp($3), $4, $5)
         ON CONFLICT (piece_id, language) DO UPDATE SET first_frame_at = EXCLUDED.first_frame_at, length_s = EXCLUDED.length_s,
           failed_tries = EXCLUDED.failed_tries, written_at = now()`,
        [id, language, timing.start, timing.length, reason && lines ? priorTries + 1 : 0]);
    }
    const cost = units === undefined ? '' : ` (${units} YouTube units)`;
    log.log(`[subtitles] stream ${streamId} ${language} piece ${id} (${p.platform}): ${reason ? `failed: ${reason}` : `${lines} lines written`}${cost}`);
    const r = reason ? { id, platform: p.platform, ok: false, reason } : { id, platform: p.platform, ok: true, lines };
    return units === undefined ? r : { ...r, units };
  }

  const PIECES_SQL = `SELECT p.id, p.stream_id, p.platform, p.recording_id, p.reported_start_at, p.reported_end_at, p.length_s, p.unsure,
           p.first_frame_at, s.ended_at
      FROM stream.recording_pieces p JOIN stream.sessions s ON s.stream_id = p.stream_id
     WHERE p.present AND p.platform IN ('peertube', 'youtube')`;

  /** Whether tracks go to YouTube at all (`captions.youtubeTrack`, on unless switched off). */
  const youtubeOn = () => { try { return cfg().get('captions.youtubeTrack') !== false; } catch { return true; } };

  /** Every present piece of the stream (`youtube` false, or the switch off: its PeerTube pieces only), each with its result. */
  async function deliver({ streamId, language, cues }, { youtube = true } = {}) {
    const pieces = (await pool.query(`${PIECES_SQL} AND p.stream_id = $1 AND ($2 OR p.platform <> 'youtube') ORDER BY p.reported_start_at, p.id`,
      [streamId, youtube && youtubeOn()])).rows;
    const out = [];
    for (const p of pieces) out.push(await writePiece(p, streamId, language, cues));
    return out;
  }

  // The after-stream text (after-stream-text.js): the spoken language's transcript's reading text
  // (English only) and translations. The spoken language goes to every piece once the pass has read
  // it; a translation to PeerTube only (YouTube offers its own translation of the spoken track, and
  // each track written costs units).
  const after = createAfterStreamText({
    pool, ai, config, log, readingPrompt, translatePrompt, store,
    deliver: async (streamId, language, opts) => deliver({ streamId, language, cues: await linesOf(streamId, language) }, opts),
    ...(afterLogEveryMs ? { logEveryMs: afterLogEveryMs } : {}),
    ...(notify ? { notify } : {}),
  });

  const sameTiming = (row, timing) => row.timed_first_frame_at !== null
    && Math.abs(new Date(row.timed_first_frame_at).getTime() - timing.start * 1000) < 1
    && (row.timed_length === null ? timing.length === null : timing.length !== null && Math.abs(Number(row.timed_length) - timing.length) < 0.001);

  /** Every kept transcript's pieces whose track was cut with another timing than the clock's now, or
   *  never cut: written again; and a piece whose upload failed once or twice with this timing, its
   *  last try at least RETRY_AFTER ago (the database's clock): tried again, by itself.
   *  `stopping` is asked between pieces. Returns how many were written. */
  async function retime({ stopping = () => false } = {}) {
    // An after-stream pass not running in this process (a restart in the middle) is picked up; while
    // one is in progress, none of its stream's tracks is written here (the pass writes them).
    const source = spoken();
    const passing = (await pool.query(
      `SELECT stream_id FROM stream.transcripts WHERE language = $1 AND after_state IN ('reading', 'translating')`, [source])).rows;
    for (const { stream_id: id } of passing) if (!after.running(id)) void after.run(id);
    const rows = (await pool.query(
      `SELECT x.*, t.language, k.first_frame_at AS timed_first_frame_at, k.length_s AS timed_length, k.failed_tries,
              k.failed_tries BETWEEN 1 AND ${MAX_TRIES - 1} AND k.written_at <= now() - interval '${RETRY_AFTER}' AS retry_due
         FROM (${PIECES_SQL}) x
         JOIN stream.transcripts t ON t.stream_id = x.stream_id
         LEFT JOIN stream.transcripts e ON e.stream_id = x.stream_id AND e.language = $1
         LEFT JOIN stream.subtitle_tracks k ON k.piece_id = x.id AND k.language = t.language
        WHERE e.after_state IS DISTINCT FROM 'reading' AND e.after_state IS DISTINCT FROM 'translating'
          -- a translation (the after-stream pass made it) never goes to YouTube
          AND NOT (x.platform = 'youtube' AND t.made_from IS NOT NULL)
          -- YouTube switched off: no track goes there
          AND ($2 OR x.platform <> 'youtube')
        ORDER BY x.stream_id, t.language, x.reported_start_at, x.id`, [source, youtubeOn()])).rows;
    let written = 0;
    let cues = null;
    let cuesFor = '';
    for (const row of rows) {
      if (stopping()) break;
      const timing = timingOf(row);
      if (!timing) continue;
      const retry = sameTiming(row, timing);
      if (retry && !row.retry_due) continue;
      const key = `${row.stream_id}\n${row.language}`;
      if (cuesFor !== key) { cues = await linesOf(row.stream_id, row.language); cuesFor = key; }
      await writePiece(row, row.stream_id, row.language, cues, retry ? row.failed_tries : 0);
      written += 1;
    }
    return written;
  }

  function registerRoutes(app, { wrap, requireCaptionsToken }) {
    app.post('/recordings/subtitles', requireCaptionsToken, wrap(async (req, res) => {
      const body = cleanBody(req.body);
      if (body.error) return res.status(400).json({ error: body.error });
      // A transcript in the spoken language gets the after-stream pass when it can run: the answer
      // comes at once (the lines are kept), and the tracks are written by the pass.
      const source = body.language === spoken();
      const passed = source && after.canRun();
      if (source) after.cancel(body.streamId);
      if (!(await store(body, passed ? 'reading' : null))) return res.status(404).json({ error: 'no such stream' });
      const base = { ok: true, stream_id: Number(body.streamId), language: body.language, kept: body.cues.length };
      if (passed) {
        void after.run(body.streamId);
        return res.json({ ...base, pieces: [], after: 'running' });
      }
      res.json({ ...base, pieces: await deliver(body) });
    }));
  }

  // `after`: the after-stream pass itself (its run(), for a measurement against a real model).
  return { registerRoutes, retime, after };
}

/** web's internal route, by the internal secret. WEB_INTERNAL_URL: web's address from here. */
async function defaultPostToWeb(body) {
  const base = (process.env.WEB_INTERNAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const res = await fetch(`${base}/api/internal/recording/captions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.STREAM_API_SECRET || ''}` },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed };
}

/** The route's own body parser, mounted before the app's (index.js): the token is checked first, so
 *  no one without it has 8 MB read; then at most 8 MB. */
const subtitlesBodyLimit = (requireToken) => [
  requireToken,
  express.json({ limit: MAX_BODY }),
  // Four arguments: that is how Express tells an error handler.
  (err, _req, res, _next) => res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'too large' : 'bad json' }),
];

module.exports = { createRecordingSubtitles, cuesToVtt, subtitlesBodyLimit };
