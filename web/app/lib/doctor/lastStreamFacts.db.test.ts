// The doctor's "Last stream" fact against a real Postgres (v206): the newest stream with its last
// after-stream run reads as minutes and counts, and the doctor turns it red on a failed check and on
// an ended stream that was never checked after its end — and green on a quiet one.
//
// One transaction, rolled back. The stream starts in 2092 so it is the newest whatever else is there;
// its times are written relative to the database's own now() so the minutes are exact.
// Locally: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/doctor/lastStreamFacts.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { lastStreamFacts } from "./lastStreamFacts.ts";
import { DOCTOR } from "../doctor.generated.mjs";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

test("the newest stream's last run reads as minutes and counts, and the doctor says what failed or what never ran", async (t) => {
  if (!DB_URL) {
    assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
    t.skip("SQL_PARSE_DATABASE_URL not set");
    return;
  }
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  // now() is the transaction's start: one fixed instant for every statement below.
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ('lsf-a', now() + interval '70 years', NULL)`);
  const judge = (site: object) => DOCTOR.evaluate({ host: null, hostState: "none", site, siteError: null }).find((r: { id: string }) => r.id === "lastStream.checks");

  // Open, never checked: minutes since start are negative here (a future start), so only the shape is read.
  const open = await lastStreamFacts(q);
  assert.equal(open.stream, true);
  if (!open.stream) return;
  assert.deepEqual([open.endedMinutes, open.ranMinutes, open.final, open.results], [null, null, false, []]);

  // Ended an hour ago (relative to the fixed now), checked only while live 70 minutes ago: owed.
  await q(`UPDATE stream.sessions SET started_at = now() - interval '5 hours', ended_at = now() - interval '60 minutes' WHERE stream_id = 'lsf-a'`);
  await q(`INSERT INTO stream.sessions (stream_id, started_at) VALUES ('lsf-old', now() - interval '6 hours')`);
  await q(`INSERT INTO stream.stream_check_runs (stream_id, ran_at, final, results) VALUES ('lsf-a', now() - interval '70 minutes', false, $1)`,
    [JSON.stringify([{ name: "reader-gaps", sentence: "Reader gaps", n: 0 }])]);
  const owed = await lastStreamFacts(q);
  // Other files' sessions may be newer than five hours ago; this case reads only when ours is the newest.
  const ours = (await q(`SELECT stream_id FROM stream.sessions ORDER BY started_at DESC LIMIT 1`)).rows[0].stream_id === "lsf-a";
  if (!ours) { t.diagnostic("a newer stream is in this database; the owed case is not read"); return; }
  assert.deepEqual(owed, { stream: true, startedMinutes: 300, endedMinutes: 60, ranMinutes: 70, final: false, results: [{ name: "reader-gaps", sentence: "Reader gaps", n: 0 }] });
  assert.equal(judge({ lastStream: owed })?.status, "fail");

  // The final run after the end found a lost copy: red, with the sentence and the count.
  await q(`UPDATE stream.stream_check_runs SET ran_at = now() - interval '54 minutes', final = true, window_end = now() - interval '60 minutes', results = $1 WHERE stream_id = 'lsf-a'`,
    [JSON.stringify([{ name: "copies-unrecorded", sentence: "Lost copies", n: 3 }, { name: "reader-gaps", sentence: "Reader gaps", n: 0 }])]);
  const failed = judge({ lastStream: await lastStreamFacts(q) });
  assert.deepEqual([failed?.status, failed?.detail], ["fail", "checked after the stream ended, 54 min ago: Lost copies: 3"]);

  // A quiet one: green.
  await q(`UPDATE stream.stream_check_runs SET results = $1 WHERE stream_id = 'lsf-a'`, [JSON.stringify([{ name: "reader-gaps", sentence: "Reader gaps", n: 0 }])]);
  assert.equal(judge({ lastStream: await lastStreamFacts(q) })?.status, "ok");
});
