// The doctor's recordings fact against a real Postgres (v201): a present recording marked unsure whose
// stream's end the encoder told is counted and its stream named by date; every other present unsure
// one is counted as unchecked; one no longer present, or not unsure, is neither.
//
// One transaction, rolled back. Stream ids start 'rf-'. Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/doctor/recordingFacts.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { recordingFacts } from "./recordingFacts.ts";
import { DOCTOR } from "../doctor.generated.mjs";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

test("recordings that missed the encoder's stop are counted and named by date, the rest of the unsure ones counted as unchecked, and the doctor says so", async (t) => {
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
  // Other files' rows may be there: this test reads the difference its own rows make.
  const before = await recordingFacts(q);

  // a: the encoder told its end, and the YouTube recording missed it → counted, named.
  // b: the platform told its end (no encoder) → unchecked. c: encoder-stamped with no end yet → unchecked.
  // d: the encoder told its end, but the recording has no reported end of its own → unchecked.
  // e: the encoder told its end, the recording is no longer present → neither. A recording not unsure → neither.
  await q(`INSERT INTO stream.sessions (stream_id, started_at, ended_at, signal_from, signal_started_at, signal_ended_at) VALUES
    ('rf-a', '2026-12-08T20:00:00Z', '2026-12-09T03:00:00Z', 'encoder', '2026-12-08T20:00:00Z', '2026-12-09T03:00:00Z'),
    ('rf-b', '2026-12-09T20:00:00Z', '2026-12-10T01:00:00Z', 'platform', '2026-12-09T20:00:00Z', '2026-12-10T01:00:00Z'),
    ('rf-c', '2026-12-10T20:00:00Z', '2026-12-11T01:00:00Z', 'encoder', '2026-12-10T20:00:00Z', NULL),
    ('rf-d', '2026-12-11T20:00:00Z', '2026-12-12T01:00:00Z', 'encoder', '2026-12-11T20:00:00Z', '2026-12-12T01:00:00Z'),
    ('rf-e', '2026-12-12T20:00:00Z', '2026-12-13T01:00:00Z', 'encoder', '2026-12-12T20:00:00Z', '2026-12-13T01:00:00Z')`);
  await q(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, reported_end_at, length_s, unsure, present) VALUES
    ('rf-a', 'youtube', 'rf-yt-a', '2026-12-08T20:00:06Z', '2026-12-09T03:00:00Z', 25000, true, true),
    ('rf-a', 'peertube', 'rf-pt-a', '2026-12-08T20:00:00Z', '2026-12-09T03:00:00Z', 25200, false, true),
    ('rf-b', 'youtube', 'rf-yt-b', '2026-12-09T20:00:06Z', '2026-12-10T01:00:00Z', 17000, true, true),
    ('rf-c', 'youtube', 'rf-yt-c', '2026-12-10T20:00:06Z', '2026-12-11T01:00:00Z', 17000, true, true),
    ('rf-d', 'youtube', 'rf-yt-d', '2026-12-11T20:00:06Z', NULL, 17000, true, true),
    ('rf-e', 'youtube', 'rf-yt-e', '2026-12-12T20:00:06Z', '2026-12-13T01:00:00Z', 17000, true, false)`);
  const after = await recordingFacts(q);
  assert.equal(after.unsure - before.unsure, 1, "the one held against the encoder's stop only");
  assert.ok(after.dates.includes("2026-12-08"), "its stream is named");
  assert.equal(after.unchecked - before.unchecked, 3, "no encoder end, no end yet, no reported end of its own");
  for (const day of ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"])
    assert.equal(after.dates.includes(day), before.dates.includes(day), `${day} is not named`);

  const row = DOCTOR.evaluate({ host: null, hostState: "none", site: { recordings: { unsure: 1, dates: ["2026-12-08"], unchecked: 3 } }, siteError: null })
    .find((r: { id: string }) => r.id === "recordings.unsure");
  assert.equal(row?.status, "warn");
  assert.match(String(row?.detail), /2026-12-08; 3 could not be checked/);
});
