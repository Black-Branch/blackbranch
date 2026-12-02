// The go-live event (ROADMAP 29b): ONE row in stream.go_live_events per stream that goes live.
//
// This is the event's one emitter. lifecycle.js calls the start hook when a session OPENS (not on a
// resume, which reopens the same session), and index.js hands it to record(). Features that act on
// "the stream went live" read the table and keep their own state beside it — the website's
// announcement (web/app/lib/announce/) today, Web Push later. They never listen to stream-api.
//
// One stream, many sessions: the poller opens a new session after a drop it could not resume (a
// new broadcast id, or longer than the resume window). A session that opens within SAME_STREAM_GAP_MS
// of the end of an earlier one — or while an earlier one is still open — is the same stream and gets
// no row. The rule compares sessions with each other, not with the clock.
//
// Stored, never in memory: the primary key is the "already recorded" fact, so a repeated start of
// the same id, a stream-api restart or a stream-ingest restart cannot make a second row.
// Best-effort like every start hook: a failure is logged, never thrown; the next start of that id
// (the poller asks again) records it.

'use strict';

const SAME_STREAM_GAP_MS = 60 * 60 * 1000;
// An open session older than this beside a new one is a row nothing closed, not a stream running.
const OPEN_ROW_MAX_MS = 24 * 60 * 60 * 1000;

const RECORD_SQL = `
  INSERT INTO stream.go_live_events (stream_id)
  SELECT s.stream_id FROM stream.sessions s
   WHERE s.stream_id = $1
     AND NOT EXISTS (
       SELECT 1 FROM stream.sessions p
        WHERE p.stream_id <> s.stream_id
          AND p.started_at <= s.started_at
          AND ((p.ended_at IS NULL AND p.started_at > s.started_at - ($3::int * INTERVAL '1 millisecond'))
               OR p.ended_at > s.started_at - ($2::int * INTERVAL '1 millisecond')))
  ON CONFLICT (stream_id) DO NOTHING
  RETURNING stream_id`;

function createGoLive({ pool, log = console }) {
  /** Record that the stream of session `streamId` went live. Never throws.
   *  → { recorded: true } | { recorded: false, reason: 'already' | 'continues' | 'no-session' | 'error' } */
  async function record(streamId) {
    const id = typeof streamId === 'string' || typeof streamId === 'number' ? String(streamId) : '';
    if (!id) return { recorded: false, reason: 'no-session' };
    try {
      const r = await pool.query(RECORD_SQL, [id, SAME_STREAM_GAP_MS, OPEN_ROW_MAX_MS]);
      if (r.rowCount) {
        log.log(`[go-live] ${id}: the stream went live`);
        return { recorded: true };
      }
      const why = await pool.query(
        `SELECT EXISTS (SELECT 1 FROM stream.go_live_events WHERE stream_id = $1) AS already,
                EXISTS (SELECT 1 FROM stream.sessions WHERE stream_id = $1) AS session`, [id]);
      const w = why.rows[0] || {};
      if (w.already) return { recorded: false, reason: 'already' };
      if (!w.session) return { recorded: false, reason: 'no-session' };
      log.log(`[go-live] ${id}: the same stream as a session within the hour — no new event`);
      return { recorded: false, reason: 'continues' };
    } catch (e) {
      log.warn(`[go-live] ${id}: ${e && e.message}`);
      return { recorded: false, reason: 'error' };
    }
  }
  return { record };
}

module.exports = { createGoLive, SAME_STREAM_GAP_MS };
