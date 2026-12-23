// The viewer's own Twitch copy, reported back (POST /api/chat/copy-outcome, twitchCopyReport.ts):
// the handler the route runs, over a REAL Postgres (site.chat_messages for whose line it is, and
// stream.record_delivery for the record). What it must hold, since the browser could lie:
//   • signed out: refused, nothing recorded;
//   • someone else's line, or a line older than a few minutes: refused, nothing recorded;
//   • the sender's own recent line: recorded once on chat-copy/twitch, with the class the SERVER
//     judges (unavailable → unexplained; Twitch's own words → refused), the line's id as the reference;
//   • the same line again: taken, not recorded twice; over the rate limit: 429;
//   • an error the send itself never carries: 400.
// The paths are this install's real `chat-copy/twitch`, so each case reads only the rows whose
// reference is one of ITS lines (never a count over the table).
// Run (never the prod DATABASE_URL):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=6G --quiet node --test app/lib/twitchCopyReport.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { createCopyReportHandler } from "./twitchCopyReport.ts";
import { deliveryRecorder } from "./deliveries.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

const RUN = `r${process.pid}x${Date.now().toString(36)}`;
const CASEY = `@${RUN}casey:site.test`, ROBIN = `@${RUN}robin:site.test`;

test("the browser's Twitch copy report: own recent line only, once, judged by the server", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const lines: number[] = [];
  t.after(async () => {
    await pool.query("DELETE FROM stream.delivery_failures WHERE path = 'chat-copy/twitch' AND ref = ANY($1::text[])", [lines.map(String)]);
    await pool.query("DELETE FROM site.chat_messages WHERE id = ANY($1::bigint[])", [lines]);
    await pool.query("DELETE FROM site.users WHERE matrix_id IN ($1, $2)", [CASEY, ROBIN]);
    await pool.end();
  });
  await pool.query("INSERT INTO site.users (matrix_id) VALUES ($1), ($2)", [CASEY, ROBIN]);
  const line = async (who: string, minutesAgo = 0): Promise<number> => {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO site.chat_messages (matrix_id, message, created_at) VALUES ($1, 'made-up line', now() - make_interval(mins => $2)) RETURNING id`, [who, minutesAgo]);
    const id = Number(rows[0]!.id);
    lines.push(id);
    return id;
  };
  const failures = async (id: number) =>
    (await pool.query<{ class: string; code: string | null }>("SELECT class, code FROM stream.delivery_failures WHERE path = 'chat-copy/twitch' AND ref = $1", [String(id)])).rows;
  const okCount = async () => Number((await pool.query<{ n: number }>("SELECT coalesce(sum(ok), 0)::int AS n FROM stream.delivery_counts WHERE path = 'chat-copy/twitch'")).rows[0]!.n);

  let who: string | null = CASEY;
  let limited = false;
  const failed: number[] = [];
  const handle = createCopyReportHandler({
    user: async () => who ?? new Response("Unauthorized", { status: 401 }),
    query: (sql, params) => pool.query(sql, params),
    record: deliveryRecorder((sql, params) => pool.query(sql, params), () => {}),
    failed: async (id) => { failed.push(id); },
    limited: () => limited,
  });
  const report = (body: unknown) => handle(new Request("http://site.test/api/chat/copy-outcome", { method: "POST", body: JSON.stringify(body) }));

  const mine = await line(CASEY);
  who = null;
  assert.equal((await report({ id: mine, ok: false, error: "unavailable" })).status, 401, "signed out");
  assert.deepEqual(await failures(mine), []);
  who = CASEY;

  const theirs = await line(ROBIN);
  assert.equal((await report({ id: theirs, ok: false, error: "unavailable" })).status, 404, "someone else's line");
  assert.deepEqual(await failures(theirs), []);
  assert.deepEqual(failed, [], "stream-api is told nothing about someone else's line");

  const old = await line(CASEY, 10);
  assert.equal((await report({ id: old, ok: false, error: "unavailable" })).status, 404, "a line from ten minutes ago");
  assert.deepEqual(await failures(old), []);

  assert.equal((await report({ id: mine, ok: false, error: "made_up" })).status, 400, "an error the send never carries");

  assert.equal((await report({ id: mine, ok: false, error: "unavailable" })).status, 204);
  assert.deepEqual(await failures(mine), [{ class: "unexplained", code: "browser.unavailable" }]);
  assert.equal((await report({ id: mine, ok: false, error: "unavailable" })).status, 204, "the same line again is taken");
  assert.equal((await failures(mine)).length, 1, "…and not recorded twice");

  const refused = await line(CASEY);
  assert.equal((await report({ id: refused, ok: false, error: "refused", reason: "you're timed out there", dropCode: "msg_timedout" })).status, 204);
  assert.deepEqual(await failures(refused), [{ class: "refused", code: "msg_timedout" }], "Twitch's own refusal: the person was told");

  const worded = await line(CASEY);
  assert.equal((await report({ id: worded, ok: false, error: "unavailable", dropCode: "made_up_word" })).status, 204);
  assert.deepEqual(await failures(worded), [{ class: "unexplained", code: "browser.unavailable" }], "a drop code rides only Twitch's own refusal");

  const delivered = await line(CASEY);
  const before = await okCount();
  assert.equal((await report({ id: delivered, ok: true })).status, 204);
  assert.equal(await okCount(), before + 1);

  limited = true;
  const late = await line(CASEY);
  assert.equal((await report({ id: late, ok: false, error: "unavailable" })).status, 429, "over the rate limit");
  assert.deepEqual(await failures(late), []);
});
