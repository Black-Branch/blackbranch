// Admin nicknames (ADR 0148): an admin sets a nickname for a person; only admins ever read it.
//
// The handlers (adminNicknameServer.ts) run here with their dependencies swapped: the route's
// requireAdmin() answers null for a moderator and for a viewer, so both are refused before any
// read or write. The SQL runs against a real Postgres when SQL_PARSE_DATABASE_URL is set (CI's
// replayed schema): one Mod history row per set and per clear, none for a no-op, the read
// answering under every id the person is known by, and an account deletion clearing it.
//
// Run: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=… node --test app/lib/adminNickname.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import {
  checkNickname, nicknamesResponse, setNicknameResponse, NICKNAMES_READ_SQL,
  ADMIN_ONLY_LOG_ACTIONS, type NicknameDeps,
} from "./adminNicknameServer.ts";
import { stripComments } from "./testSource.ts";

const ADMIN = "@boss:site.test";
const post = (body: unknown) => new Request("http://x/api/admin/nicknames", { method: "POST", body: JSON.stringify(body) });

function fakeDeps(admin: string | null, rowsFor: (sql: string) => Record<string, unknown>[] = () => []) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const deps: NicknameDeps = {
    admin: async () => admin,
    query: async (sql, params) => { calls.push({ sql, params }); return { rows: rowsFor(sql) }; },
  };
  return { deps, calls };
}

test("a nickname is 1–24 characters of one plain line", () => {
  assert.deepEqual(checkNickname("  Big Al  "), { ok: true, nickname: "Big Al" });
  assert.equal(checkNickname("x".repeat(24)).ok, true);
  assert.equal(checkNickname("🦊".repeat(24)).ok, true, "length counts characters, not UTF-16 units");
  assert.equal(checkNickname("x".repeat(25)).ok, false);
  assert.equal(checkNickname("   ").ok, false);
  assert.equal(checkNickname("").ok, false);
  assert.equal(checkNickname(7).ok, false);
  assert.equal(checkNickname("two\nlines").ok, false, "a control character got through");
  assert.equal(checkNickname("tab\there").ok, false);
  assert.equal(checkNickname("evil\u202Eeman").ok, false, "a bidi override got through");
  assert.equal(checkNickname("a\u2028b").ok, false, "a line separator got through");
});

test("a moderator and a viewer are refused before anything is read or written", async () => {
  for (const who of ["moderator", "viewer"]) {
    const { deps, calls } = fakeDeps(null);
    const set = await setNicknameResponse(post({ matrixId: "@pat:site.test", nickname: "Pat" }), deps);
    assert.equal(set.status, 403, `a ${who} set a nickname`);
    const clear = await setNicknameResponse(post({ matrixId: "@pat:site.test", nickname: null }), deps);
    assert.equal(clear.status, 403, `a ${who} cleared a nickname`);
    const read = await nicknamesResponse(deps);
    assert.equal(read.status, 403, `a ${who} read the nicknames`);
    assert.equal(calls.length, 0, `a ${who}'s request reached the database`);
  }
});

test("an admin sets, clears, and reads", async () => {
  const { deps, calls } = fakeDeps(ADMIN, (sql) => (sql === NICKNAMES_READ_SQL ? [{ k: "@pat:site.test", nickname: "Pat" }] : []));
  const set = await setNicknameResponse(post({ matrixId: "@pat:site.test", nickname: " Pat " }), deps);
  assert.equal(set.status, 200);
  assert.deepEqual(await set.json(), { ok: true, key: "@pat:site.test", nickname: "Pat" });
  assert.match(calls[0]!.sql, /INSERT INTO site\.admin_nicknames \(matrix_id,/);
  assert.match(calls[0]!.sql, /'nickname_set'/);
  assert.deepEqual(calls[0]!.params, ["@pat:site.test", "Pat", ADMIN]);

  const clear = await setNicknameResponse(post({ matrixId: "@pat:site.test", nickname: null }), deps);
  assert.deepEqual(await clear.json(), { ok: true, key: "@pat:site.test", nickname: null });
  assert.match(calls[1]!.sql, /DELETE FROM site\.admin_nicknames/);
  assert.match(calls[1]!.sql, /'nickname_cleared'/);

  const read = await nicknamesResponse(deps);
  assert.deepEqual(await read.json(), { nicknames: { "@pat:site.test": "Pat" } });
  assert.equal(read.headers.get("Cache-Control"), "no-store");
});

test("a bad nickname or no person is a 400 with nothing written", async () => {
  const { deps, calls } = fakeDeps(ADMIN);
  assert.equal((await setNicknameResponse(post({ matrixId: "@pat:site.test", nickname: "x".repeat(25) }), deps)).status, 400);
  assert.equal((await setNicknameResponse(post({ nickname: "Pat" }), deps)).status, 400);
  assert.equal((await setNicknameResponse(post({ canonicalId: "not-a-canon", nickname: "Pat" }), deps)).status, 400);
  assert.equal((await setNicknameResponse(new Request("http://x", { method: "POST", body: "{" }), deps)).status, 400);
  assert.equal(calls.length, 0);
});

test("a platform identity linked to an account is nicknamed on the account", async () => {
  const { deps, calls } = fakeDeps(ADMIN, (sql) => (/LIMIT 1$/.test(sql.trim()) ? [{ matrix_id: "@pat:site.test" }] : []));
  const r = await setNicknameResponse(post({ canonicalId: "0123456789ab", nickname: "Pat" }), deps);
  assert.equal(((await r.json()) as { key: string }).key, "@pat:site.test");
  assert.match(calls[1]!.sql, /\(matrix_id, nickname, set_by\)/);
});

test("the Mod history hides nickname rows from everyone but admins", () => {
  const raw = readFileSync(join(import.meta.dirname, "../api/mod/log/route.ts"), "utf8");
  const src = stripComments(raw);
  assert.match(src, /requireAdmin\(\)/, "the log route never asks whether the reader is an admin");
  assert.match(src, /ADMIN_ONLY_LOG_ACTIONS/, "the log route does not filter the admin-only actions");
  assert.deepEqual([...ADMIN_ONLY_LOG_ACTIONS], ["nickname_set", "nickname_cleared"]);
  // vacuity anchor: the route was read to its end
  assert.match(src, /nextBefore: rows\.length === limit/);
  assert.match(raw.trimEnd(), /\}$/);
});

test("the route guards both verbs with requireAdmin and hands them to the handlers", () => {
  const raw = readFileSync(join(import.meta.dirname, "../api/admin/nicknames/route.ts"), "utf8");
  const src = stripComments(raw);
  const get = src.slice(src.indexOf("export async function GET"), src.indexOf("export async function POST"));
  const postFn = src.slice(src.indexOf("export async function POST"));
  assert.ok(get.length > 0 && postFn.length > 0, "the route has no GET or no POST");
  assert.match(get, /nicknamesResponse\(/);
  assert.match(postFn, /setNicknameResponse\(/);
  assert.match(src, /admin: \(\) => requireAdmin\(\)/);
  // vacuity anchor: the POST is the file's last export, read to its closing brace
  assert.match(raw.trimEnd(), /\}$/);
});

// ── Real Postgres ────────────────────────────────────────────────────────────────────────────
const url = process.env.SQL_PARSE_DATABASE_URL || "";

test("on a real Postgres: one Mod history row per set and clear, read under every id, erased with the account", async (t) => {
  if (!url) {
    assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
    t.skip("SQL_PARSE_DATABASE_URL not set");
    return;
  }
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const PAT = "@nicktest-pat:x";
  const SAM = "@nicktest-sam:x";
  const PAT_TW = "aaaaaaaa0001";
  const LONER = "aaaaaaaa0002";
  const LATER = "aaaaaaaa0003";
  const clean = async () => {
    await db.query(`DELETE FROM site.admin_nicknames WHERE matrix_id IN ($1, $2) OR canonical_id IN ($3, $4, $5)`, [PAT, SAM, PAT_TW, LONER, LATER]);
    await db.query(`DELETE FROM site.mod_log WHERE target_id IN ($1, $2, $3, $4, $5) AND action LIKE 'nickname_%'`, [PAT, SAM, PAT_TW, LONER, LATER]);
    await db.query(`DELETE FROM site.platform_links WHERE matrix_id IN ($1, $2)`, [PAT, SAM]);
    await db.query(`DELETE FROM site.users WHERE matrix_id IN ($1, $2)`, [PAT, SAM]);
  };
  const deps = (): NicknameDeps => ({ admin: async () => ADMIN, query: (sql, params) => db.query(sql, params) });
  const logRows = async (target: string) =>
    (await db.query(`SELECT action, reason FROM site.mod_log WHERE target_id = $1 AND action LIKE 'nickname_%' ORDER BY id`, [target])).rows;
  const read = async () => ((await (await nicknamesResponse(deps())).json()) as { nicknames: Record<string, string> }).nicknames;
  await clean();
  try {
    await db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Pat'), ($2, 'Sam')`, [PAT, SAM]);
    await db.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', 'nicktest-tw', $2)`, [PAT, PAT_TW]);

    // Original path: set on the account; the linked Twitch identity answers too.
    assert.equal((await setNicknameResponse(post({ matrixId: PAT, nickname: "Big Pat" }), deps())).status, 200);
    assert.deepEqual(await logRows(PAT), [{ action: "nickname_set", reason: "Big Pat" }], "not exactly one Mod history row for the set");
    let all = await read();
    assert.equal(all[PAT], "Big Pat");
    assert.equal(all[PAT_TW], "Big Pat", "the linked Twitch identity does not answer with the account's nickname");

    // Retry: the same set again changes nothing and writes no second row.
    assert.equal((await setNicknameResponse(post({ matrixId: PAT, nickname: "Big Pat" }), deps())).status, 200);
    assert.equal((await logRows(PAT)).length, 1, "a repeated set wrote a second Mod history row");
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM site.admin_nicknames WHERE matrix_id = $1`, [PAT])).rows[0].n, 1);

    // Setting by the linked Twitch identity lands on the account.
    await setNicknameResponse(post({ canonicalId: PAT_TW, nickname: "Patty" }), deps());
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM site.admin_nicknames WHERE canonical_id = $1`, [PAT_TW])).rows[0].n, 0, "a row was keyed by a linked identity");
    assert.deepEqual((await logRows(PAT)).map((r) => r.reason), ["Big Pat", "Patty"]);

    // A platform-only chatter is nicknamed by their canonical; linking them later carries it over.
    await setNicknameResponse(post({ canonicalId: LONER, nickname: "Lone" }), deps());
    all = await read();
    assert.equal(all[LONER], "Lone");
    await db.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'kick', 'nicktest-k', $2)`, [SAM, LONER]);
    all = await read();
    assert.equal(all[SAM], "Lone", "the account a nicknamed identity was linked to does not answer");
    // …and an account row replaces it, so Clear clears what the admin sees.
    await setNicknameResponse(post({ matrixId: SAM, nickname: "Sammy" }), deps());
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM site.admin_nicknames WHERE canonical_id = $1`, [LONER])).rows[0].n, 0);
    all = await read();
    assert.deepEqual([all[SAM], all[LONER]], ["Sammy", "Sammy"]);

    // Clear: one row; a second clear writes none.
    await setNicknameResponse(post({ matrixId: SAM, nickname: null }), deps());
    await setNicknameResponse(post({ matrixId: SAM, nickname: null }), deps());
    assert.deepEqual((await logRows(SAM)).map((r) => r.action), ["nickname_set", "nickname_cleared"], "not exactly one row per set and per clear");
    all = await read();
    assert.equal(all[SAM], undefined);
    assert.equal(all[LONER], undefined, "a cleared account's linked identity still answers");

    // Restart: a fresh handler (a restarted server) reads what was stored.
    const after = (await (await nicknamesResponse({ admin: async () => ADMIN, query: (s, p) => db.query(s, p) })).json()) as { nicknames: Record<string, string> };
    assert.equal(after.nicknames[PAT], "Patty");

    // The database refuses what the handler would: a 25-character nickname, or two keys.
    await assert.rejects(db.query(`INSERT INTO site.admin_nicknames (canonical_id, nickname, set_by) VALUES ($1, $2, 'x')`, [LATER, "x".repeat(25)]));
    await assert.rejects(db.query(`INSERT INTO site.admin_nicknames (matrix_id, canonical_id, nickname, set_by) VALUES ($1, $2, 'x', 'x')`, ["@a:b", LATER]));
    // (An account deletion clearing it: accountDeletion.test.ts, the real-Postgres erase.)
  } finally {
    await clean();
    await db.end();
  }
});
