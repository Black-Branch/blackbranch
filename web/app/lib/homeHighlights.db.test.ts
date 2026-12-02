// Home's Highlights against a real Postgres (homeHighlights.ts loadHighlights, the real SQL, v186):
// pins still up, replaced and expired show; a pin a moderator took down, and one that ended before
// v186 recorded how, never do; nor a deleted line, an erased person's line or a pinned event card.
// The column refuses a record on a pin that is still up.
//
// Each case is one transaction, rolled back. Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/homeHighlights.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { loadHighlights } from "./homeHighlights.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const q = (sql: string, params: unknown[] = []) => db.query(sql, params);
  // The platform chatter and the one row every erased person's kept lines point at.
  await q(`INSERT INTO stream.users (id, name) VALUES ('abc123def456', 'ana'), ('(erased)', '') ON CONFLICT (id) DO NOTHING`);
  // A pinned message of each kind; returns the pin's text so a test can look for it.
  let at = 0;
  const pin = async (o: {
    text: string; platform?: "native" | "twitch"; active?: boolean; endedBy?: string | null; auto?: boolean;
    deleted?: boolean; eventCard?: boolean; erased?: boolean;
  }) => {
    const platform = o.platform ?? "native";
    const id = platform === "native"
      ? (await q(`INSERT INTO site.chat_messages (message, is_deleted, event_kind) VALUES ($1, $2, $3) RETURNING id`,
        [o.text, !!o.deleted, o.eventCard ? "donation" : null])).rows[0].id
      : (await q(`INSERT INTO stream.chat_log (user_id, platform, username, message, is_deleted) VALUES ($1, 'twitch', 'ana', $2, $3) RETURNING id`,
        [o.erased ? "(erased)" : "abc123def456", o.text, !!o.deleted])).rows[0].id;
    at += 1;
    await q(`INSERT INTO site.pinned_messages (platform, message_id, username, message, auto, active, ended_by, created_at, unpinned_at)
             VALUES ($1, $2, 'ana', $3, $4, $5, $6, now() - make_interval(mins => $7), CASE WHEN $5 THEN NULL ELSE now() END)`,
      [platform, id, o.text, !!o.auto, o.active ?? false, o.endedBy ?? null, 100 - at]);
  };
  const shown = async () => (await loadHighlights((sql, params) => q(sql, params), 50)).map((h) => h.text);
  return { q, pin, shown };
}

test("original path: up, replaced and expired pins show, newest first; taken down and unrecorded ones never do", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.q(`DELETE FROM site.pinned_messages`);
  await w.pin({ text: "replaced by the next", endedBy: "replaced" });
  await w.pin({ text: "a crowd pin that expired", endedBy: "expired", auto: true });
  await w.pin({ text: "a mod took this down", endedBy: "takedown" });
  await w.pin({ text: "ended before v186", endedBy: null });
  await w.pin({ text: "a crowd pin taken down early", endedBy: "takedown", auto: true });
  await w.pin({ text: "up right now", active: true });
  assert.deepEqual(await w.shown(), ["up right now", "a crowd pin that expired", "replaced by the next"]);
});

test("never a deleted line, an erased person's line or a pinned event card (money) — on either kind of line", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.q(`DELETE FROM site.pinned_messages`);
  await w.pin({ text: "a site line", endedBy: "replaced" });
  await w.pin({ text: "a twitch line", platform: "twitch", endedBy: "expired", auto: true });
  await w.pin({ text: "a deleted site line", endedBy: "replaced", deleted: true });
  await w.pin({ text: "a deleted twitch line", platform: "twitch", endedBy: "replaced", deleted: true });
  await w.pin({ text: "an erased person's line", platform: "twitch", endedBy: "replaced", erased: true });
  await w.pin({ text: "a $5 tip card", endedBy: "replaced", eventCard: true });
  assert.deepEqual(await w.shown(), ["a twitch line", "a site line"]);
});

test("a message pinned twice shows once — and not at all if either pin of it was taken down", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.q(`DELETE FROM site.pinned_messages`);
  const id = (await w.q(`INSERT INTO site.chat_messages (message) VALUES ('twice') RETURNING id`)).rows[0].id;
  const pinIt = (endedBy: string | null, active: boolean) => w.q(
    `INSERT INTO site.pinned_messages (platform, message_id, username, message, active, ended_by, unpinned_at) VALUES ('native', $1, 'ana', 'twice', $2, $3, CASE WHEN $2 THEN NULL ELSE now() END)`, [id, active, endedBy]);
  await pinIt("replaced", false);
  await pinIt(null, true);
  assert.deepEqual(await w.shown(), ["twice"]);
  await w.q(`UPDATE site.pinned_messages SET active = FALSE, unpinned_at = now(), ended_by = 'takedown' WHERE active`);
  assert.deepEqual(await w.shown(), [], "the Unpin button's own UPDATE takes it off Home too");
});

test("the column refuses a record on a pin still up, and any word but the three", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const id = (await w.q(`INSERT INTO site.chat_messages (message) VALUES ('x') RETURNING id`)).rows[0].id;
  await w.q("SAVEPOINT a");
  await assert.rejects(w.q(`INSERT INTO site.pinned_messages (platform, message_id, username, message, active, ended_by) VALUES ('native', $1, 'a', 'x', TRUE, 'expired')`, [id]), /pinned_messages_ended_by_check/);
  await w.q("ROLLBACK TO SAVEPOINT a");
  await assert.rejects(w.q(`INSERT INTO site.pinned_messages (platform, message_id, username, message, active, ended_by) VALUES ('native', $1, 'a', 'x', FALSE, 'removed')`, [id]), /pinned_messages_ended_by_check/);
});
