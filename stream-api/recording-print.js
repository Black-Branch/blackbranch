// A stream's sound print, from the transcriber (mounted with the `captions` module, beside
// recording-subtitles.js, by the same token: captions.js requireCaptionsToken).
//
// POST /recordings/print, body { stream_id, rate: 100, pieces: [{ a, v }] }: `a` the piece's first
// value, epoch s on the sender's clock; `v` one hex digit per value (sound-print.js valueOf), the
// pieces in time order, none starting before the one before it ends (a + its values / rate). At most
// MAX_VALUES values in all; its own body limit, 16 MiB. Anything else: 400 naming the first rule it
// breaks; a stream with no session: 404.
//
// Kept as one row of stream.sound_prints (v211), replacing the stream's earlier print whole, and in
// the same transaction every recording piece of the stream loses its measured first frame (a new
// print is heard again: first_frame_at/by/margin_s NULL, hearing_tries 0). Answers { kept: <values> },
// then calls `onKept(streamId)` once the answer is sent (the hearing, recording-hearing.js).
//
// None of the print's values in any log.
'use strict';

const express = require('express');
const { RATE, MAX_VALUES, pack } = require('./sound-print');

const MAX_BODY = '16mb';
const HEX = /^[0-9a-fA-F]+$/;
/** Float slack when a piece's end (a + n / rate) is held against the next piece's start. */
const EPS_S = 1e-6;

/** The cleaned body, or { error } naming the first rule it breaks. */
function cleanBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'expected { stream_id, rate, pieces }' };
  if (!Number.isSafeInteger(b.stream_id) || b.stream_id < 0) return { error: 'stream_id must be a whole number' };
  if (b.rate !== RATE) return { error: `rate must be ${RATE}` };
  if (!Array.isArray(b.pieces) || !b.pieces.length) return { error: 'pieces must be a non-empty array' };
  let total = 0;
  let end = -Infinity;
  for (let i = 0; i < b.pieces.length; i++) {
    const p = b.pieces[i];
    if (!p || typeof p !== 'object' || typeof p.a !== 'number' || !Number.isFinite(p.a)) return { error: `piece ${i}: a must be a time` };
    if (typeof p.v !== 'string' || !HEX.test(p.v)) return { error: `piece ${i}: v must be one hex digit per value, at least one` };
    if (p.a < end - EPS_S) return { error: `piece ${i}: starts before the piece before it ends` };
    total += p.v.length;
    if (total > MAX_VALUES) return { error: `at most ${MAX_VALUES} values` };
    end = p.a + p.v.length / RATE;
  }
  return { streamId: String(b.stream_id), pieces: b.pieces, total };
}

/** Every piece's hex digits, in order, as values (0..15). */
function valuesOf(pieces, total) {
  const out = new Uint8Array(total);
  let k = 0;
  for (const { v } of pieces) {
    for (let i = 0; i < v.length; i++) {
      const c = v.charCodeAt(i);
      // '0'-'9' → 0-9; 'a'-'f' / 'A'-'F' → 10-15 (the body was checked to be hex).
      out[k++] = c <= 57 ? c - 48 : (c | 32) - 87;
    }
  }
  return out;
}

/**
 * @param {object} o
 * @param {import('pg').Pool} o.pool
 * @param {(streamId: string) => unknown} [o.onKept]  called after the answer is sent; errors logged
 */
function createRecordingPrint({ pool, onKept = null, log = console } = {}) {
  /** The print stored and the stream's measurements cleared; false = no such stream. */
  async function store({ streamId, pieces, total }) {
    const packed = pack(valuesOf(pieces, total));
    const client = await pool.connect();
    // A connection whose transaction did not end cleanly is destroyed, never put back in the pool.
    let broken;
    try {
      await client.query('BEGIN');
      const s = await client.query('SELECT 1 FROM stream.sessions WHERE stream_id = $1 FOR SHARE', [streamId]);
      if (!s.rowCount) { await client.query('ROLLBACK'); return false; }
      await client.query(
        `INSERT INTO stream.sound_prints (stream_id, rate, starts, counts, packed) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (stream_id) DO UPDATE SET rate = EXCLUDED.rate, starts = EXCLUDED.starts, counts = EXCLUDED.counts,
           packed = EXCLUDED.packed, received_at = now()`,
        [streamId, RATE, pieces.map((p) => p.a), pieces.map((p) => p.v.length), packed]);
      await client.query(
        `UPDATE stream.recording_pieces SET first_frame_at = NULL, first_frame_by = NULL, first_frame_margin_s = NULL, hearing_tries = 0
          WHERE stream_id = $1`, [streamId]);
      await client.query('COMMIT');
      return true;
    } catch (e) {
      await client.query('ROLLBACK').catch((err) => { broken = err; });
      throw e;
    } finally {
      client.release(broken);
    }
  }

  function registerRoutes(app, { wrap, requireCaptionsToken }) {
    app.post('/recordings/print', requireCaptionsToken, wrap(async (req, res) => {
      const body = cleanBody(req.body);
      if (body.error) return res.status(400).json({ error: body.error });
      if (!(await store(body))) return res.status(404).json({ error: 'no such stream' });
      log.log(`[print] stream ${body.streamId}: ${body.total} values in ${body.pieces.length} pieces kept`);
      res.json({ kept: body.total });
      if (onKept) {
        setImmediate(() => {
          Promise.resolve().then(() => onKept(body.streamId))
            .catch((e) => log.warn(`[print] stream ${body.streamId}: after keeping: ${e.message}`));
        });
      }
    }));
  }

  return { registerRoutes };
}

/** The route's own body parser, mounted before the app's (index.js): the token is checked first, so
 *  no one without it has 16 MiB read; then at most 16 MiB. */
const printBodyLimit = (requireToken) => [
  requireToken,
  express.json({ limit: MAX_BODY }),
  // Four arguments: that is how Express tells an error handler.
  (err, _req, res, _next) => res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? 'too large' : 'bad json' }),
];

module.exports = { createRecordingPrint, printBodyLimit };
