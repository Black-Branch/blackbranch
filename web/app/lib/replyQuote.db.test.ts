// The reply quote's two reads against the real schema (security read S8b): the server's copy of a
// replied-to line names its author and words — a site line by its row (a card by the name it
// shows), a platform line by stream.chat_log on that platform — and a deleted line quotes nothing.
// Runs in CI (the web job sets SQL_PARSE_DATABASE_URL); locally point it at a throwaway replayed
// database (migrations/replay-into.sh).
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { replyQuote } from "./replyQuote.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

const RUN = `rq${process.pid}x${Date.now().toString(36)}`;

test("the quote is the stored line's author and words, and only a visible line's", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must point at a local throwaway database in CI");
  const pool = new Pool({ connectionString: DB_URL });
  const author = `@${RUN}:site.test`;
  const nameless = `@${RUN}-b:site.test`;
  const canon = RUN.slice(0, 12).padEnd(12, "0");
  const clean = async () => {
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id IN ($1, $2)`, [author, nameless]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id IN ($1, $2)`, [author, nameless]);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = $1`, [canon]);
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [canon]);
  };
  t.after(async () => { await clean(); await pool.end(); });
  await clean();
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Jamie'), ($2, NULL)`, [author, nameless]);
  const ins = (sql: string, p: unknown[]) => pool.query<{ id: string }>(sql, p).then((r) => Number(r.rows[0]!.id));
  const line = await ins(`INSERT INTO site.chat_messages (matrix_id, message) VALUES ($1, $2) RETURNING id`, [author, "w".repeat(150)]);
  const bare = await ins(`INSERT INTO site.chat_messages (matrix_id, message) VALUES ($1, 'hi') RETURNING id`, [nameless]);
  const gone = await ins(`INSERT INTO site.chat_messages (matrix_id, message, is_deleted) VALUES ($1, 'gone', true) RETURNING id`, [author]);
  const card = await ins(`INSERT INTO site.chat_messages (matrix_id, message, event_kind, event_json) VALUES ($1, 'tipped', 'donation', '{"username":"Card Name"}') RETURNING id`, [author]);
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $1)`, [canon]);
  const tw = await ins(`INSERT INTO stream.chat_log (user_id, platform, username, message) VALUES ($1, 'twitch', 'tw_viewer', 'platform words') RETURNING id`, [canon]);
  const twGone = await ins(`INSERT INTO stream.chat_log (user_id, platform, username, message, is_deleted) VALUES ($1, 'twitch', 'tw_viewer', 'x', true) RETURNING id`, [canon]);

  const q = (sql: string, params: unknown[]) => pool.query(sql, params);
  assert.deepEqual(await replyQuote(q, line, "native"), { username: "Jamie", text: "w".repeat(100) });
  assert.deepEqual(await replyQuote(q, String(line), null), { username: "Jamie", text: "w".repeat(100) }, "no platform = a site line");
  assert.deepEqual(await replyQuote(q, bare, "native"), { username: nameless, text: "hi" }, "no display name: the id, as history shows");
  assert.deepEqual(await replyQuote(q, card, "native"), { username: "Card Name", text: "tipped" });
  assert.deepEqual(await replyQuote(q, gone, "native"), { username: null, text: null }, "a deleted line was quoted");
  assert.deepEqual(await replyQuote(q, tw, "twitch"), { username: "tw_viewer", text: "platform words" });
  assert.deepEqual(await replyQuote(q, tw, "kick"), { username: null, text: null }, "another platform's line was quoted");
  assert.deepEqual(await replyQuote(q, twGone, "twitch"), { username: null, text: null }, "a deleted platform line was quoted");
  assert.deepEqual(await replyQuote(q, "ephemeral-1", "native"), { username: null, text: null });
});
