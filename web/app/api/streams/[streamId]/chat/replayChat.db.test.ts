// A past stream's chat for the Replay tab, against a REAL database (SQL_PARSE_DATABASE_URL, a local
// throwaway): GET /api/streams/<id>/chat?from=&to= answers the lines of that window of the stream's
// clock with their moments (a platform line and a site line), not a line after `to`; never a removed
// line, a deleted account's line (as account-erase.js leaves it) or a line held for a moderator; at
// most 300 lines (the newest); a window longer than 10 minutes is cut to 10; a stream that is not a
// past stream of this site answers 404. Rows are scoped to 'rpch'-prefixed ids, removed before and after.
// Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test "app/api/streams/[streamId]/chat/replayChat.db.test.ts"
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import "../../../../lib/testTsx.ts";
import type { ChatMsg } from "../../../../lib/chatMsg.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
if (!unsafe) process.env.DATABASE_URL = DB_URL;

const CANON = "rpch00000001";
const WHO = "@rpch-kate:site.test";
const STREAM = "rpch-stream";
const BUSY = "rpch-busy";
const ERASED = "(erased)";
// Two made-up streams, each an hour long, far apart so neither's lines fall in the other's windows.
const ZERO = Date.parse("2026-03-17T04:13:00.000Z");
const BUSY_ZERO = Date.parse("2026-03-24T04:13:00.000Z");
const at = (zero: number, s: number) => new Date(zero + s * 1000);

test("the Replay tab's read: a window of a past stream's chat, public lines only, bounded", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must be a local throwaway in CI");
  const { GET } = await import("./route.ts");
  const { default: appPool } = await import("@/lib/db");
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const clean = async () => {
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = $1 OR (user_id = $2 AND created_at = $3)`, [CANON, ERASED, at(ZERO, 160)]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.automod_held WHERE twitch_msg_id LIKE 'rpch-%'`);
    await pool.query(`DELETE FROM stream.recording_pieces WHERE stream_id IN ($1, $2)`, [STREAM, BUSY]);
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id IN ($1, $2)`, [STREAM, BUSY]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [CANON]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); await appPool.end(); });

  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'casey')`, [CANON]);
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, '(deleted)') ON CONFLICT (id) DO NOTHING`, [ERASED]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'kate')`, [WHO]);
  for (const [id, zero] of [[STREAM, ZERO], [BUSY, BUSY_ZERO]] as const) {
    await pool.query(`INSERT INTO stream.sessions (stream_id, started_at, ended_at) VALUES ($1, $2, $3)`, [id, at(zero, 0), at(zero, 3600)]);
    // A Twitch past broadcast: playable without the YouTube mirror or PeerTube.
    await pool.query(
      `INSERT INTO stream.recording_pieces (stream_id, platform, recording_id, reported_start_at, length_s) VALUES ($1, 'twitch', $2, $3, 3600)`,
      [id, `${id}-vod`, at(zero, 0)]);
  }
  const line = (s: number, message: string, extra: { deleted?: boolean; user?: string } = {}) => pool.query(
    `INSERT INTO stream.chat_log (user_id, platform, username, message, is_deleted, created_at) VALUES ($1, 'twitch', $2, $3, $4, $5)`,
    [extra.user ?? CANON, extra.user === ERASED ? "(deleted)" : "casey", message, extra.deleted ?? false, at(ZERO, s)]);
  await line(100, "rpch the first line");
  await line(150, "rpch a removed line", { deleted: true });
  // What account-erase.js leaves of a deleted person's line: emptied, marked removed, on the erased row.
  await line(160, "", { deleted: true, user: ERASED });
  await line(700, "rpch after the window");
  await pool.query(`INSERT INTO site.chat_messages (matrix_id, message, created_at) VALUES ($1, 'rpch a site line', $2)`, [WHO, at(ZERO, 200)]);
  await pool.query(
    `INSERT INTO site.automod_held (twitch_msg_id, user_id, text, held_at) VALUES ('rpch-held', 'tw-1', 'rpch a held line', $1)`,
    [at(ZERO, 170)]);

  const ask = (id: string, from: number | string, to: number | string) =>
    GET(new Request(`http://site.test/api/streams/${id}/chat?from=${from}&to=${to}`), { params: Promise.resolve({ streamId: id }) });
  const linesOf = async (r: Response) => ((await r.json()) as { messages: ChatMsg[] }).messages;
  const momentOf = (m: ChatMsg) => (Number(m.ts) - ZERO) / 1000;

  const r = await ask(STREAM, 0, 600);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("Cache-Control") ?? "", /max-age=60\b/);
  const got = await linesOf(r);
  assert.deepEqual(got.map((m) => [momentOf(m), m.message]), [[100, "rpch the first line"], [200, "rpch a site line"]],
    "the window's public lines, oldest first, each at its moment");
  const raw = JSON.stringify(got);
  assert.doesNotMatch(raw, /rpch00000001|\(erased\)/, "no canonical id, no erased row");
  assert.doesNotMatch(raw, /held line|removed line|after the window/);

  // The window starts where asked: the first line is not in [101, 600).
  assert.deepEqual((await linesOf(await ask(STREAM, 101, 600))).map(momentOf), [200]);

  // Over 300 lines in a window: the newest 300, oldest first.
  const busy = Array.from({ length: 305 }, (_, i) => i);
  await pool.query(
    `INSERT INTO stream.chat_log (user_id, platform, username, message, created_at)
       SELECT $1, 'twitch', 'casey', 'rpch busy ' || i, $2::timestamptz + make_interval(secs => i) FROM unnest($3::int[]) AS i`,
    [CANON, at(BUSY_ZERO, 0), busy]);
  const many = await linesOf(await ask(BUSY, 0, 600));
  assert.equal(many.length, 300);
  assert.equal(many[0]!.message, "rpch busy 5", "the newest 300: the five oldest are left out");
  assert.equal(many.at(-1)!.message, "rpch busy 304");

  // A window over ten minutes is cut to ten: a line at 700 s is not reached from 0.
  const long = await linesOf(await ask(STREAM, 0, 3600));
  assert.deepEqual(long.map(momentOf), [100, 200]);
  assert.equal((await ask(STREAM, "x", 600)).status, 400);

  // Not a past stream of this site.
  assert.equal((await ask("rpch-nothing", 0, 600)).status, 404);
});
