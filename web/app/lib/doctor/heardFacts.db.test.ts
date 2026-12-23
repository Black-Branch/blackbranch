// The doctor's hearing fact against a real Postgres (v211): of the present PeerTube recordings of the
// newest five streams that have a sound print, how many the hearing placed by their sound. A stream
// with no print, an older printed stream past the five, a recording no longer present and another
// platform's recording are not counted.
//
// One transaction, rolled back. Stream ids start 'hf-'; their streams are dated 2099 so they are the
// newest whatever else the database holds. Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/doctor/heardFacts.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { heardFacts } from "./recordingFacts.ts";
import { DOCTOR } from "../doctor.generated.mjs";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

test("the newest five printed streams' present PeerTube recordings are counted, and those placed by sound, and the doctor says so", async (t) => {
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

  // hf-1 … hf-6 printed (hf-1 the oldest, past the newest five); hf-7 the newest, with no print.
  for (let i = 1; i <= 7; i++) {
    await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3)`,
      [`hf-${i}`, `2099-01-0${i}T20:00:00Z`, `2099-01-0${i}T23:00:00Z`]);
    if (i <= 6) await q(`INSERT INTO stream.sound_prints (stream_id, rate, starts, counts, packed) VALUES ($1, 100, '{0}', '{2}', '\\x00')`, [`hf-${i}`]);
  }
  const piece = (stream: string, platform: string, id: string, present: boolean, bySound: boolean) =>
    q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s, present, first_frame_at, first_frame_by, first_frame_margin_s)
       VALUES ($1, $2, $3, '2099-01-01T20:00:01Z', 10000, $4, $5, $6, $7)`,
      [stream, platform, id, present, bySound ? "2099-01-01T20:00:00Z" : null, bySound ? "sound" : null, bySound ? 0.02 : null]);
  await piece("hf-1", "peertube", "hf-pt-1", true, true); // past the newest five printed streams
  await piece("hf-2", "peertube", "hf-pt-2", true, true); // counted, placed
  await piece("hf-3", "peertube", "hf-pt-3", true, false); // counted, not placed
  await piece("hf-4", "peertube", "hf-pt-4", false, true); // no longer present
  await piece("hf-5", "youtube", "hf-yt-5", true, false); // another platform
  await piece("hf-6", "peertube", "hf-pt-6", true, true); // counted, placed
  await piece("hf-7", "peertube", "hf-pt-7", true, false); // no print

  const facts = await heardFacts(q);
  assert.deepEqual(facts, { placed: 2, of: 3 });

  const site = { modules: [{ id: "captions", on: true }, { id: "peertube", on: true }], heard: { ffmpeg: true, recordings: facts } };
  const row = DOCTOR.evaluate({ host: null, hostState: "none", site, siteError: null })
    .find((r: { id: string }) => r.id === "recordings.heard");
  assert.deepEqual([row?.status, row?.detail], ["ok", "2 of 3 recordings of the last streams placed by sound"]);
});
