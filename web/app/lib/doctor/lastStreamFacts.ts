// The doctor's fact on the after-stream checks (config/doctor.mjs `lastStream.checks`): the newest
// stream and its last run (stream-api stream-checks.js, migration v206, stream.stream_check_runs).
// Minutes only, the site's own clock: since it started, since it ended (null while open), since the
// last run (null when none). Each check's name, sentence and count; never a row's content.
//
// `.ts` extensions on imports: exercised under `node --test`.
import type { Query } from "../pastStreams.ts";

export type CheckResult = { name: string; sentence: string; n: number };
export type LastStreamFacts =
  | { stream: false }
  | { stream: true; startedMinutes: number; endedMinutes: number | null; ranMinutes: number | null; final: boolean; results: CheckResult[] };

const minutes = (col: string) => `floor(extract(epoch FROM now() - ${col}) / 60)::int`;

export async function lastStreamFacts(q: Query): Promise<LastStreamFacts> {
  const r = await q(
    `SELECT ${minutes("s.started_at")} AS started, ${minutes("s.ended_at")} AS ended, ${minutes("r.ran_at")} AS ran,
            coalesce(r.final, false) AS final, coalesce(r.results, '[]'::jsonb) AS results
       FROM stream.sessions s LEFT JOIN stream.stream_check_runs r ON r.stream_id = s.stream_id
      ORDER BY s.started_at DESC LIMIT 1`);
  const row = r.rows[0];
  if (!row) return { stream: false };
  const int = (v: unknown) => (Number.isInteger(v) ? (v as number) : null);
  const results = (Array.isArray(row.results) ? row.results : []).flatMap((x: unknown) => {
    const c = x as Partial<CheckResult> | null;
    return c && typeof c.name === "string" && typeof c.sentence === "string" && Number.isInteger(c.n)
      ? [{ name: c.name, sentence: c.sentence, n: c.n as number }] : [];
  });
  return { stream: true, startedMinutes: int(row.started) ?? 0, endedMinutes: int(row.ended), ranMinutes: int(row.ran), final: row.final === true, results };
}
