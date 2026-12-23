// The chat's history (loadChatHistory, what a chat shows when it opens and when it scrolls back)
// returns a line's GIFs (v199) for a platform line and a site line, exactly as stored; a deleted line
// returns none. Against a REAL database (SQL_PARSE_DATABASE_URL, a local throwaway). Its rows are
// scoped to a `gifh`-prefixed canonical and Matrix id, removed before and after.
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import "../../../lib/testTsx.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skip = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;
if (!unsafe) process.env.DATABASE_URL = DB_URL;

const CANON = "gifh00000001";
const WHO = "@gifh-kate:site.test";
const TEXT = "[Wave GIF by Made Up Studio]";
const GIFS = { [TEXT]: { id: "abc123", url: "https://media2.giphy.com/media/abc123/giphy.gif?cid=x1&rid=giphy.gif" } };

test("history carries a line's GIFs", { skip }, async (t) => {
  assert.ok(!unsafe, "SQL_PARSE_DATABASE_URL must be a local throwaway in CI");
  const { loadChatHistory } = await import("./route.ts");
  const { default: appPool } = await import("@/lib/db");
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const clean = async () => {
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = $1`, [CANON]);
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [CANON]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = $1`, [WHO]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [WHO]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); await appPool.end(); });
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'casey')`, [CANON]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'kate')`, [WHO]);
  const at = new Date(Date.now() - 60_000);
  const plat = (await pool.query(
    `INSERT INTO stream.chat_log (user_id, platform, username, message, gifs, created_at) VALUES ($1, 'twitch', 'casey', $2, $3, $4) RETURNING id`,
    [CANON, TEXT, JSON.stringify(GIFS), at])).rows[0].id;
  const gone = (await pool.query(
    `INSERT INTO stream.chat_log (user_id, platform, username, message, gifs, is_deleted, created_at) VALUES ($1, 'twitch', 'casey', $2, $3, true, $4) RETURNING id`,
    [CANON, TEXT, JSON.stringify(GIFS), at])).rows[0].id;
  const site = (await pool.query(
    `INSERT INTO site.chat_messages (matrix_id, message, gifs, created_at) VALUES ($1, $2, $3, $4) RETURNING id`,
    [WHO, TEXT, JSON.stringify(GIFS), at])).rows[0].id;

  const { messages } = await loadChatHistory({ before: Date.now(), limit: 200, viewer: { me: null, isMod: true } });
  const find = (platform: string, id: string) => messages.find((m) => m.platform === platform && String(m.id) === String(id));
  assert.deepEqual(find("twitch", plat)?.gifs, GIFS, "a platform line's GIFs");
  assert.deepEqual(find("native", site)?.gifs, GIFS, "a site line's GIFs");
  const deleted = find("twitch", gone);
  assert.ok(deleted, "a moderator's history holds the deleted line");
  assert.equal(deleted.gifs, null, "a deleted line carried its GIFs");
});
