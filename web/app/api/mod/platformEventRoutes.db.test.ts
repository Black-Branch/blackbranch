// Two routes over the platforms' own bans (task 112, second fix round), run end to end against a real
// throwaway Postgres, stubbed at their module seams only (the sign-in session and stream-api):
// • the moderators' hold-bar poll (GET /api/mod/automod) asks the database a FIXED number of times,
//   however many bans made on a platform are open: the ceiling is decided for the whole list in one
//   query, never once per offer;
// • Mod history (GET /api/mod/log) says who did a platform's ban from the event row itself (one place
//   for the name: "Delete my account" clears it there), never from a copy in site.mod_log.reason.
// Run (never the prod DATABASE_URL):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/api/mod/platformEventRoutes.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { Pool } from "pg";
// First: hooks registered later run first, so the stubs below win over its "@/" resolver.
import "../../lib/testTsx.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

type State = { who: string | null; pool: Pool | null; queries: number };
const S: State = { who: null, pool: null, queries: 0 };
(globalThis as unknown as { __t112poll: State }).__t112poll = S;
const G = "globalThis.__t112poll";

const STUBS: Record<string, string> = {
  auth: `export async function auth() { const s = ${G}; return s.who ? { user: { id: s.who } } : null; }`,
  db: `const s = ${G};
    export default {
      query: (sql, params) => { s.queries++; return s.pool.query(sql, params); },
      connect: () => s.pool.connect(),
    };`,
  streamApi: `export function streamApiFetch() { return Promise.resolve(Response.json({ ok: true })); }
    export function streamApiBase() { return "http://stream-api.test"; }
    export function streamApiWsUrl() { return "ws://stream-api.test"; }
    export function notifyBadgesChanged() { return Promise.resolve(); }`,
};
const STUB_OF: [RegExp, string][] = [
  [/^@\/auth$/, "auth"],
  [/(^@\/lib\/db$)|(\/lib\/db(\.ts)?$)/, "db"],
  [/(^@\/app\/lib\/streamApi$)|(\/streamApi(\.ts)?$)/, "streamApi"],
];
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    const hit = STUB_OF.find(([re]) => re.test(specifier));
    return hit ? { url: `stub:${hit[1]}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

const route = (await import("./automod/route.ts")) as unknown as { GET: () => Promise<Response> };
const log = (await import("./log/route.ts")) as unknown as { GET: (r: Request) => Promise<Response> };

const RUN = `t112p${process.pid}x${Date.now().toString(36)}`;
const MOD = `@${RUN}mod:site.test`;

test("one moderator's poll: the same number of queries at 0, 1 and 20 open offers — real Postgres", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  S.pool = pool;
  const C = Array.from({ length: 20 }, (_, i) => `e6${(process.pid % 0xffff).toString(16).padStart(4, "0")}${i.toString(16).padStart(6, "0")}`);
  const A = C.map((_, i) => `@${RUN}a${i}:site.test`);
  const clean = async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [A]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1) OR matrix_id = $2`, [A, MOD]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_mod) VALUES ($1, 'Mo', true)`, [MOD]);
  // Each offered person is linked to a site account (the case that cost two ceiling queries each).
  for (const [i, c] of C.entries()) {
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Poll')`, [c]);
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Fan')`, [A[i]]);
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', $2, $3)`, [A[i], `${RUN}tw${i}`, c]);
  }
  S.who = MOD;
  const counts: number[] = [];
  const seen: number[] = [];
  let made = 0;
  for (const want of [0, 1, 20]) {
    for (; made < want; made++) {
      const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('platform_ban', $1, 'platform:twitch') RETURNING id`, [C[made]]);
      await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, mod_log_id) VALUES ('twitch', 'ban', $1, $2, $3)`, [`${RUN}tw${made}`, C[made], m.rows[0].id]);
    }
    S.queries = 0;
    const res = await route.GET();
    assert.equal(res.status, 200);
    const d = (await res.json()) as { platformBans: { canonicalId: string }[]; platformBansTotal: number };
    counts.push(S.queries);
    // Other test files share this database and may add offers of their own at the same time: the total
    // (every open person) shows these were open, whatever the newest 20 are.
    seen.push(d.platformBansTotal >= want ? want : -1);
  }
  assert.deepEqual(seen, [0, 1, 20], `precondition: the offers are open (${seen.join(", ")})`);
  assert.equal(counts[0], counts[2], `queries per poll at 0, 1 and 20 open offers: ${counts.join(", ")} (one ceiling check per offer)`);
  assert.equal(counts[0], counts[1]);
  t.diagnostic(`queries per poll at 0, 1 and 20 open offers: ${counts.join(", ")}`);
});

test("Mod history says who did a platform's ban from the event row; once the name is cleared there it is gone everywhere", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  S.pool = pool;
  const c = `e7${(process.pid % 0xffff).toString(16).padStart(4, "0")}000001`;
  const clean = async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = $1`, [c]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = $1`, [c]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [MOD]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_mod) VALUES ($1, 'Mo', true)`, [MOD]);
  // As stream-api writes it now: no reason on the Mod history row; who did it on the event row.
  const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('platform_ban', $1, 'platform:kick') RETURNING id`, [c]);
  await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, by_platform_user_id, by_name, mod_log_id)
                    VALUES ('kick', 'ban', $1, $2, '77', 'Gadget', $3)`, [`${RUN}k1`, c, m.rows[0].id]);
  S.who = MOD;
  const read = async (q?: string) => {
    const u = new URL("http://site.test/api/mod/log");
    if (q) u.searchParams.set("q", q);
    const res = await log.GET(Object.assign(new Request(u), { nextUrl: u }) as unknown as Request);
    return ((await res.json()) as { entries: { id: number; reason: string | null }[] }).entries.find((e) => e.id === Number(m.rows[0].id));
  };
  assert.equal((await read())?.reason, "by Gadget", "Mod history does not say who did the ban on Kick");
  assert.equal((await read("Gadget"))?.reason, "by Gadget", "a search for who did it does not find the row");
  // "Delete my account" of that Kick moderator clears the event row's name: Mod history follows.
  await pool.query(`UPDATE site.platform_mod_events SET by_name = NULL, by_platform_user_id = NULL WHERE mod_log_id = $1`, [m.rows[0].id]);
  assert.equal((await read())?.reason ?? null, null, "Mod history kept a name the event row no longer holds");
});
