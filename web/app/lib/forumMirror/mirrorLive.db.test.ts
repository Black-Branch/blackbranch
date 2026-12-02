// v198 and the record of a copy take their locks in the account deletion's order. Against a real Postgres, rolled back. Made-up ids only.
// Run: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/forumMirror/mirrorLive.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ERASE_REMOVALS_SQL, ERASE_ITEMS_SQL, AUTHOR_LOCK_SQL, RECORD_LOCK_SQL } from "./mirror.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";

const V198 = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "migrations", "migrate-v198.sql"), "utf8")
  .split("\n").filter((l) => !/^\s*(BEGIN|COMMIT);\s*$/.test(l)).join("\n");

// Task 113a round 2 (the re-review's low): v198 run while an account deletion is open never
// deadlocks with it. The deletion writes the jobs, then the items (accountDeletion.ts); v198 takes
// its locks in that same order, up front, so it only waits for the deletion and the deletion's
// write to the items never waits for v198. Two real connections, both rolled back.
test("v198 waits for an open account deletion and never deadlocks with it: the deletion's write to the items goes through while v198 waits", { skip: !DB_URL }, async (t) => {
  const del = new Client({ connectionString: DB_URL }), mig = new Client({ connectionString: DB_URL });
  await del.connect();
  await mig.connect();
  t.after(async () => { await del.query("ROLLBACK").catch(() => null); await mig.query("ROLLBACK").catch(() => null); await del.end(); await mig.end(); });
  // Neither ever waits without a bound (a deadlock is reported by Postgres after a second).
  await del.query("BEGIN");
  await del.query("SET LOCAL lock_timeout = '10s'");
  await mig.query("BEGIN");
  await mig.query("SET LOCAL lock_timeout = '20s'");
  const nobody = "@t113a-nobody:site.test";
  // The deletion's first mirror write: the jobs.
  await del.query(ERASE_REMOVALS_SQL, [nobody]);
  const migPid = (await mig.query("SELECT pg_backend_pid() AS p")).rows[0].p;
  const running = mig.query(V198).then(() => "done", (e: { message?: string }) => `failed: ${e.message ?? ""}`);
  // v198 is waiting (for the deletion's jobs lock), a bounded wait.
  let waiting = false;
  for (let i = 0; i < 200 && !waiting; i++) {
    waiting = (await del.query(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [migPid])).rows.length > 0;
    if (!waiting) await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(waiting, "vacuity: v198 waits for the open deletion");
  // The deletion's next mirror write: the items. It must not wait on v198.
  const t0 = Date.now();
  await del.query(ERASE_ITEMS_SQL, [nobody]);
  assert.ok(Date.now() - t0 < 900, "the deletion waited on v198 (before Postgres's deadlock check, which would abort one)");
  await del.query("ROLLBACK");
  assert.equal(await running, "done", "v198 finishes once the deletion ends");
});

// Task 113a round 3 (the re-review's low D): the mirror's record of a copy (mirror.ts record()) takes
// the jobs table first, then writes the item, then (its author deleted) the jobs again. Against an
// open v198 it waits at its first statement and never deadlocks. Its statements in record()'s order,
// on two real connections, both rolled back; and record() itself runs the lock before the item.
test("the record of a copy against an open v198: it waits for v198 at its first lock, never holding the items while v198 waits for them", { skip: !DB_URL }, async (t) => {
  const rec = new Client({ connectionString: DB_URL }), mig = new Client({ connectionString: DB_URL });
  await rec.connect();
  await mig.connect();
  t.after(async () => { await rec.query("ROLLBACK").catch(() => null); await mig.query("ROLLBACK").catch(() => null); await rec.end(); await mig.end(); });
  const who = "@t113a-record:site.test";
  await rec.query("BEGIN");
  await rec.query("SET LOCAL lock_timeout = '10s'");
  await rec.query(AUTHOR_LOCK_SQL, [who]);
  await rec.query(RECORD_LOCK_SQL);
  await rec.query(`INSERT INTO site.forum_mirror_items (kind, origin, matrix_room_id, matrix_event_id, discord_thread_id, discord_message_id, content)
     VALUES ('post', 'site', '!room:site.test', '$t113a-record', '100000000000000990', '100000000000000990', $1::jsonb)`, [JSON.stringify({ author: who })]);
  await mig.query("BEGIN");
  await mig.query("SET LOCAL lock_timeout = '20s'");
  const migPid = (await mig.query("SELECT pg_backend_pid() AS p")).rows[0].p;
  const running = mig.query(V198).then(() => "done", (e: { message?: string }) => `failed: ${e.message ?? ""}`);
  let waiting = false;
  for (let i = 0; i < 200 && !waiting; i++) {
    waiting = (await rec.query(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [migPid])).rows.length > 0;
    if (!waiting) await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(waiting, "vacuity: v198 waits for the open record");
  // The author was deleted meanwhile: the record's write to the jobs must not wait on v198.
  const t0 = Date.now();
  await rec.query(ERASE_REMOVALS_SQL, [who]);
  assert.ok(Date.now() - t0 < 900, "the record waited on v198 (before Postgres's deadlock check, which would abort one)");
  await rec.query("ROLLBACK");
  assert.equal(await running, "done", "v198 finishes once the record ends");
  // record() runs that lock first, before it writes the item.
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "mirror.ts"), "utf8");
  const body = src.slice(src.indexOf("async function record("), src.indexOf("async function lostSend("));
  const lock = body.indexOf("await t(RECORD_LOCK_SQL);"), item = body.indexOf("await addItem(i, roomId, t);");
  assert.ok(lock > 0 && item > 0 && lock < item, "record() writes the item before it takes the jobs lock");
});
