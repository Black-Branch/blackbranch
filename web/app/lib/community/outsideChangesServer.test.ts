// POST /api/admin/community/outside (task 85): a decision is one mod-log row per room, written from
// what the SERVER read (the newest run), under one lock; Unban and Adopt ask the host for a run, Keep
// and Leave out do not. The SQL runs for real when SQL_PARSE_DATABASE_URL names a local throwaway.
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { decideResponse, feedDecisions, outsideNow } from "./outsideChangesServer.ts";

const S = "example.test";
const R = (x: string) => `!${x}:${S}`;
const ghost = `@puppet_9:${S}`;
const drift = [
  { kind: "ban", roomId: R("general"), userId: ghost, label: "#General", eventId: "$g1" },
  { kind: "ban", roomId: R("tech"), userId: ghost, label: "#Tech", eventId: "$t1" },
  { op: "warn", code: "not_in_panel", roomId: R("stray"), label: R("stray") },
];

function fakePool(o: { drift?: unknown; decisions?: unknown[]; failInsert?: boolean } = {}) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const inserted: unknown[][] = [];
  const query = async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (/INSERT INTO site\.mod_log/.test(sql)) { if (o.failInsert) throw new Error("db down"); inserted.push(params ?? []); return { rows: [] }; }
    if (/FROM site\.community_runs/.test(sql)) return { rows: [{ drift: o.drift ?? drift }] };
    if (/FROM site\.mod_log/.test(sql)) return { rows: o.decisions ?? [] };
    return { rows: [] };
  };
  let released = 0;
  const pool = { query: query as never, connect: async () => ({ query: query as never, release: () => { released++; } }) };
  return { pool, calls, inserted, released: () => released };
}
const post = (body: unknown) => new Request("https://site.test/api/admin/community/outside", { method: "POST", body: JSON.stringify(body) });
const quiet = { log: () => {}, error: () => {} };

test("Keep: one row per room the newest run lists for that account, each carrying its room and ban event; no run is asked", async () => {
  const f = fakePool();
  let asked = 0;
  const res = await decideResponse(post({ kind: "ban", userId: ghost, decision: "keep" }), { pool: f.pool, ask: async () => { asked++; return { ok: true, requestedAt: "2026-11-17T00:00:00Z" }; }, admin: "@owner:example.test", log: quiet });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, rooms: 2, requestedAt: null });
  assert.equal(asked, 0, "Keep changes nothing in the rooms");
  const [actions, targets, reasons, by] = f.inserted[0]!;
  assert.deepEqual(actions, ["community_ban_kept", "community_ban_kept"]);
  assert.deepEqual(targets, [ghost, ghost]);
  assert.deepEqual(reasons, [`kept a ban made outside the site (#General) · ${R("general")} · $g1`, `kept a ban made outside the site (#Tech) · ${R("tech")} · $t1`]);
  assert.equal(by, "@owner:example.test");
  // Under the one lock, read inside the same transaction, committed; the client given back.
  const sqls = f.calls.map((c) => c.sql.trim().split(/\s+/).slice(0, 3).join(" "));
  assert.equal(sqls[0], "BEGIN");
  assert.match(f.calls[1]!.sql, /pg_advisory_xact_lock/);
  assert.equal(sqls.at(-1), "COMMIT");
  assert.equal(f.released(), 1);
});

test("Unban and Adopt ask the host for an apply run (they are done by it); the answer says when", async () => {
  for (const body of [{ kind: "ban", userId: ghost, decision: "unban" }, { kind: "room", roomId: R("stray"), decision: "adopt" }]) {
    const f = fakePool();
    let asked = 0;
    const res = await decideResponse(post(body), { pool: f.pool, ask: async () => { asked++; return { ok: true, requestedAt: "2026-11-17T01:00:00Z" }; }, admin: "@owner:example.test", log: quiet });
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal((await res.json() as { requestedAt: string }).requestedAt, "2026-11-17T01:00:00Z");
    assert.equal(asked, 1);
    assert.deepEqual(f.inserted[0]![0], body.kind === "ban" ? ["community_ban_lifted", "community_ban_lifted"] : ["community_room_adopted"]);
  }
});

test("refusals: an account or room the newest run does not list, nothing to undo, a bad body — nothing written", async () => {
  const cases: [unknown, number][] = [
    [{ kind: "ban", userId: `@someone:${S}`, decision: "keep" }, 409],
    [{ kind: "room", roomId: R("nope"), decision: "leave_out" }, 409],
    [{ kind: "ban", userId: ghost, decision: "undo" }, 409],
    [{ kind: "room", roomId: R("stray"), decision: "undo" }, 409],
    [{ kind: "ban", userId: ghost, decision: "delete" }, 400],
    [{ kind: "ban", userId: "not an id", decision: "keep" }, 400],
    [{ kind: "room", roomId: "#general", decision: "adopt" }, 400],
    [{ kind: "space" }, 400],
    [[1, 2], 400],
  ];
  for (const [body, status] of cases) {
    const f = fakePool();
    const res = await decideResponse(post(body), { pool: f.pool, ask: async () => ({ ok: true, requestedAt: "x" }), admin: "@owner:example.test", log: quiet });
    assert.equal(res.status, status, JSON.stringify(body));
    assert.equal(f.inserted.length, 0, JSON.stringify(body));
  }
});

test("an Unban is refused while the runs name no ban event (an older reconciler): nothing written, Keep still saved", async () => {
  const noEvents = drift.map((d) => ("eventId" in d ? { ...d, eventId: undefined } : d));
  const f = fakePool({ drift: noEvents });
  const res = await decideResponse(post({ kind: "ban", userId: ghost, decision: "unban" }), { pool: f.pool, ask: async () => ({ ok: true, requestedAt: "x" }), admin: "@o:example.test", log: quiet });
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as { error: string }).error, /older than this site/);
  assert.equal(f.inserted.length, 0);
  const keep = fakePool({ drift: noEvents });
  assert.equal((await decideResponse(post({ kind: "ban", userId: ghost, decision: "keep" }), { pool: keep.pool, ask: async () => ({ ok: true, requestedAt: "x" }), admin: "@o:example.test", log: quiet })).status, 200);
  assert.match(String((keep.inserted[0]![2] as string[])[0]), / · -$/, "a Keep without an event says so");
});

test("a database that does not answer: 503, rolled back, the client given back", async () => {
  const f = fakePool({ failInsert: true });
  const res = await decideResponse(post({ kind: "room", roomId: R("stray"), decision: "leave_out" }), { pool: f.pool, ask: async () => ({ ok: true, requestedAt: "x" }), admin: "@o:example.test", log: quiet });
  assert.equal(res.status, 503);
  assert.ok(f.calls.some((c) => c.sql === "ROLLBACK"));
  assert.equal(f.released(), 1);
});

// ── The real SQL ──────────────────────────────────────────────────────────────────────────────
const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
const skipDb = unsafe ? (process.env.CI ? false : "SQL_PARSE_DATABASE_URL unset or unsafe") : false;

test("on a real database: a decision written, read back, undone; the feed carries the Unban by its event (restart: a new pool reads the same)", { skip: skipDb }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  // This test COMMITS a run row (the restart proof needs a second pool to read it). The tests that read the
  // whole run log inside a transaction (runFacts.db.test.ts, desiredServer.db.test.ts) saw it mid-test, so all
  // three take this lock: here on its own connection, from before the row is written until it is deleted again.
  const lock = new Pool({ connectionString: DB_URL, max: 1 });
  const held = await lock.connect();
  await held.query("SELECT pg_advisory_lock(hashtextextended('test:site.community_runs', 0))");
  const mark = `@decide-test-${Date.now()}:${S}`;
  const runDrift = [{ kind: "ban", roomId: R("general"), userId: mark, label: "#General", eventId: "$real1" }];
  try {
    await pool.query(`INSERT INTO site.community_runs (mode, started_at, finished_at, ok, drift, applied) VALUES ('report', now(), now(), true, $1::jsonb, '[]')`, [JSON.stringify(runDrift)]);
    const deps = { pool: pool as never, ask: async () => ({ ok: true as const, requestedAt: "2026-11-17T00:00:00Z" }), admin: "@owner:example.test", log: quiet };
    assert.equal((await decideResponse(post({ kind: "ban", userId: mark, decision: "unban" }), deps)).status, 200);
    const again = new Pool({ connectionString: DB_URL, max: 1 });
    try {
      const fd = await feedDecisions(again);
      assert.ok(fd.liftBans.some((l) => l.userId === mark && l.roomId === R("general") && l.eventId === "$real1"));
      assert.equal((await outsideNow(again)).view.decided.unbanning.filter((g) => g.userId === mark).length, 1);
    } finally { await again.end(); }
    const batch = await pool.query<{ n: number }>(`SELECT count(DISTINCT batch_id)::int AS n FROM site.mod_log WHERE target_id = $1`, [mark]);
    assert.equal(batch.rows[0]!.n, 1, "one batch per decision");
    assert.equal((await decideResponse(post({ kind: "ban", userId: mark, decision: "undo" }), deps)).status, 200);
    assert.ok(!(await feedDecisions(pool)).liftBans.some((l) => l.userId === mark), "undone: no Unban in the feed");
    assert.equal((await outsideNow(pool)).view.open.bans.filter((g) => g.userId === mark).length, 1, "and it waits again");
  } finally {
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = $1`, [mark]);
    await pool.query(`DELETE FROM site.community_runs WHERE drift::text LIKE $1`, [`%${mark}%`]);
    await pool.end();
    held.release(true); // closing the connection releases the lock
    await lock.end();
  }
});
