// The doctor's fact on recordings (config/doctor.mjs `recordings.unsure`): the present recordings the
// stream clock marked unsure (stream-api stream-clock.js: start plus length misses the platform's
// reported end, and nothing else vouches), in two kinds. `unsure` and `dates`: those the clock held
// against the encoder's stop and that missed it too, a real contradiction, counted and named by their
// streams' dates. `unchecked`: every other one, whose platform's word alone marked it (that word is
// late by seconds to minutes on recordings that add up), only counted. Dates only: no title, no id.
//
// "The encoder told the stream's end" is the condition stream-api/stream-clock.js writes in JUDGED_SQL
// (`signal_from = 'encoder'` with its `signal_ended_at`) and independentEnd reads first: the two must
// agree. The clock never marks a recording with no reported end of its own; it is unchecked here.
//
// `.ts` extensions on imports: exercised under `node --test`.
import type { Query } from "../pastStreams.ts";

export type RecordingFacts = { unsure: number; dates: string[]; unchecked: number };

/** The newest stream dates named (the count says the rest). */
const MAX_DATES = 10;

export async function recordingFacts(q: Query): Promise<RecordingFacts> {
  const r = await q(
    `SELECT to_char(s.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
            (p.reported_end_at IS NOT NULL AND s.signal_from = 'encoder' AND s.signal_ended_at IS NOT NULL) AS checked,
            count(*)::int AS n
       FROM stream.recording_pieces p JOIN stream.sessions s ON s.stream_id = p.stream_id
      WHERE p.unsure AND p.present
      GROUP BY 1, 2 ORDER BY 1 DESC`);
  const checked = r.rows.filter((row) => row.checked === true);
  const count = (rows: typeof r.rows) => rows.reduce((sum, row) => sum + Number(row.n), 0);
  return {
    unsure: count(checked),
    dates: checked.slice(0, MAX_DATES).map((row) => String(row.day)),
    unchecked: count(r.rows.filter((row) => row.checked !== true)),
  };
}

/** The doctor's fact on hearing (config/doctor.mjs `recordings.heard`): of the present PeerTube
 *  recordings of the newest streams that have a sound print (stream.sound_prints, v211), how many the
 *  hearing placed by their sound (stream-api recording-hearing.js writes `first_frame_by = 'sound'`). */
export type HeardFacts = { placed: number; of: number };

/** How many of the newest printed streams are counted. */
const HEARD_STREAMS = 5;

export async function heardFacts(q: Query): Promise<HeardFacts> {
  const r = await q(
    `SELECT count(*) FILTER (WHERE p.first_frame_by = 'sound')::int AS placed, count(*)::int AS of
       FROM stream.recording_pieces p
      WHERE p.platform = 'peertube' AND p.present
        AND p.stream_id IN (SELECT sp.stream_id FROM stream.sound_prints sp
                              JOIN stream.sessions s ON s.stream_id = sp.stream_id
                             ORDER BY s.started_at DESC LIMIT $1)`, [HEARD_STREAMS]);
  return { placed: Number(r.rows[0]?.placed ?? 0), of: Number(r.rows[0]?.of ?? 0) };
}
