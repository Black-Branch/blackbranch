// A past stream's subtitles, against a REAL database (SQL_PARSE_DATABASE_URL, a local throwaway):
// GET /api/streams/<id>/transcript?from=&to=&lang= answers the kept transcript's lines said during
// that window of the stream's clock, each at its moments on that clock, in the language asked
// (English when none is); a window over 10 minutes is cut to 10; a bad window answers 400 and a
// stream that is not a past stream of this site 404; the answer is public and kept a minute.
// Rows are scoped to 'rptr'-prefixed ids, removed before and after. Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test "app/api/streams/[streamId]/transcript/transcript.db.test.ts"
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import "../../../../lib/testTsx.ts";
import type { TranscriptLine } from "../../../../lib/pastStreams.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
if (!unsafe) process.env.DATABASE_URL = DB_URL;

const STREAM = "rptr-stream";
const ZERO = Date.parse("2026-03-17T04:13:00.000Z");
const at = (s: number) => new Date(ZERO + s * 1000);

test("the subtitles' read: a window of a past stream's kept transcript, on its clock, bounded", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must be a local throwaway in CI");
  const { GET } = await import("./route.ts");
  const { default: appPool } = await import("@/lib/db");
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const clean = async () => {
    await pool.query(`DELETE FROM stream.transcripts WHERE stream_id = $1`, [STREAM]);
    await pool.query(`DELETE FROM stream.recording_pieces WHERE stream_id = $1`, [STREAM]);
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id = $1`, [STREAM]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); await appPool.end(); });

  await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3)`, [STREAM, at(0), at(3600)]);
  // A Twitch past broadcast: playable without the YouTube mirror or PeerTube.
  await pool.query(`INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES ($1, 'twitch', 'rptr-vod', $2, 3600)`,
    [STREAM, at(0)]);
  await pool.query(`INSERT INTO stream.transcripts (stream_id, language) VALUES ($1, 'en'), ($1, 'es')`, [STREAM]);
  await pool.query(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text) VALUES
    ($1, 'en', $2, $3, NULL, 'A made-up opening line.'),
    ($1, 'en', $4, $5, 'guest', 'A made-up guest line.'),
    ($1, 'en', $6, $7, NULL, 'Past ten minutes.'),
    ($1, 'es', $2, $3, NULL, 'Una línea inventada.')`,
    [STREAM, at(100), at(103.5), at(200), at(202), at(700), at(702)]);

  const ask = (id: string, q: string) =>
    GET(new Request(`http://site.test/api/streams/${id}/transcript?${q}`), { params: Promise.resolve({ streamId: id }) });
  const linesOf = async (r: Response) => ((await r.json()) as { lines: TranscriptLine[] }).lines;

  const r = await ask(STREAM, "from=0&to=600");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("Cache-Control") ?? "", /public, max-age=60\b/);
  assert.deepEqual(await linesOf(r), [
    { a: 100, b: 103.5, speaker: null, text: "A made-up opening line." },
    { a: 200, b: 202, speaker: "guest", text: "A made-up guest line." },
  ]);
  assert.deepEqual((await linesOf(await ask(STREAM, "from=0&to=600&lang=es"))).map((l) => l.text), ["Una línea inventada."]);
  assert.deepEqual((await linesOf(await ask(STREAM, "from=0&to=3600"))).map((l) => l.a), [100, 200], "cut to ten minutes");
  assert.deepEqual((await linesOf(await ask(STREAM, "from=101&to=600"))).map((l) => l.a), [100, 200], "a line still being said at the start is in");
  assert.equal((await ask(STREAM, "from=x&to=600")).status, 400);
  assert.equal((await ask("rptr-nothing", "from=0&to=600")).status, 404);

  // The reading text (v210) where a line has one, with its kept words' starts; a line with no word
  // kept is left out; a line not edited is shown as heard, with its own starts.
  await pool.query(`INSERT INTO stream.transcript_lines (stream_id, language, starts_at, ends_at, speaker, text, word_starts, reading_text, reading_starts) VALUES
    ($1, 'en', $2, $3, NULL, 'um so it is it is done', '{0,200,400,600,800,1000,1200}', 'So it is done.', '{200,400,600,1200}'),
    ($1, 'en', $4, $5, NULL, 'uh uh', '{0,300}', '', NULL),
    ($1, 'en', $6, $7, 'guest', 'not edited yet', '{0,100,200}', NULL, NULL)`,
  [STREAM, at(300), at(302), at(303), at(304), at(305), at(306)]);
  assert.deepEqual((await linesOf(await ask(STREAM, "from=290&to=310"))), [
    { a: 300, b: 302, speaker: null, text: "So it is done.", w: [200, 400, 600, 1200] },
    { a: 305, b: 306, speaker: "guest", text: "not edited yet", w: [0, 100, 200] },
  ]);
});
