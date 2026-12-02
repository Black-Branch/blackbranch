// POST and DELETE /api/mod/ban and POST /api/mod/purge, RUN end to end against a real throwaway
// Postgres (task 111): the real routes, the real mod gate, the real ceiling, the real SQL. Stubbed at
// their module seams only: the sign-in session, the platforms (what was asked of them is recorded),
// stream-api and the community reconciler, and the Discord puppet lookup.
//   • a name a moderator types is found on the server whatever its capitals: an account id, a site
//     name, a linked platform name, a chatter with no site account, a pasted id (exactly that id);
//     several → the choices and nothing written; none → the words say what was searched; every
//     answer says who was acted on (modWho.ts);
//   • every refusal (not a mod, no target, nobody by that name, the ceiling, a ban placed above you)
//     answers in words and leaves ONE server log line naming the action, the route and why;
//   • the platform-only branch, a canonical linked to two accounts, a kept stronger ban (applied:false);
//   • a failed mod-log write is logged loudly, never swallowed.
// Run (never the prod DATABASE_URL):
//   ./migrations/replay-into.sh "postgres://…@127.0.0.1:<port>/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/api/mod/ban/banRoute.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { Pool } from "pg";
// First: hooks registered later run first, so the stubs below win over its "@/" resolver.
import "../../../lib/testTsx.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

const SERVER = "site.test";
process.env.INSTALL_VALUES = JSON.stringify({ "matrix.serverName": SERVER });

type Fan = { kind: string; mod: string; target: string; minutes?: number | null };
type State = { who: string | null; pool: Pool | null; failModLog: boolean; fan: Fan[]; stream: string[] };
const S: State = { who: null, pool: null, failModLog: false, fan: [], stream: [] };
(globalThis as unknown as { __t111: State }).__t111 = S;
const G = "globalThis.__t111";

const STUBS: Record<string, string> = {
  auth: `export async function auth() { const s = ${G}; return s.who ? { user: { id: s.who } } : null; }`,
  db: `const s = ${G};
    export default {
      query: (sql, params) => (s.failModLog && /^\\s*INSERT INTO site\\.mod_log\\s+\\(action, target_id, performed_by, duration_minutes, expires_at, reason, batch_id\\)/.test(sql)) ? Promise.reject(new Error("db down")) : s.pool.query(sql, params),
      connect: () => s.pool.connect(),
    };`,
  platformMod: `const s = ${G};
    export function fanOutBan(mod, target, minutes) { s.fan.push({ kind: "ban", mod, target, minutes }); return ["twitch", "kick", "youtube"]; }
    export function fanOutUnban(mod, target) { s.fan.push({ kind: "unban", mod, target }); return ["twitch", "kick", "youtube"]; }
    export function fanOutPurge(mod, target) { s.fan.push({ kind: "purge", mod, target }); }
    export function fanOutDelete() {}`,
  streamApi: `const s = ${G};
    export function streamApiFetch(path) { s.stream.push(path); return Promise.resolve(Response.json({ ok: true })); }
    export function streamApiBase() { return "http://stream-api.test"; }
    export function streamApiWsUrl() { return "ws://stream-api.test"; }
    export function notifyBadgesChanged() { return Promise.resolve(); }`,
  reconcile: `export async function requestReconcile() { return true; }`,
  puppets: `export async function moderationTarget(id) { return id ?? null; }`,
};
const STUB_OF: [RegExp, string][] = [
  [/^@\/auth$/, "auth"],
  [/(^@\/lib\/db$)|(\/lib\/db(\.ts)?$)/, "db"],
  [/(^@\/app\/lib\/platformMod$)|(platformMod(\/index)?(\.ts)?$)/, "platformMod"],
  [/(^@\/app\/lib\/streamApi$)|(\/streamApi(\.ts)?$)/, "streamApi"],
  [/reconcileRequest(\.ts)?$/, "reconcile"],
  [/discordPuppetsServer(\.ts)?$/, "puppets"],
];
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    // The platform modules' own files (./twitch, ./shared) are never reached: the barrel is stubbed.
    const hit = STUB_OF.find(([re]) => re.test(specifier));
    return hit ? { url: `stub:${hit[1]}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

type Route = { POST: (r: Request) => Promise<Response>; DELETE: (r: Request) => Promise<Response> };
const ban = (await import("./route.ts")) as unknown as Route;
const purge = (await import("../purge/route.ts")) as unknown as Route;
const purgeRest = (await import("../purge/continue/route.ts")) as unknown as Route;

const RUN = `t111${process.pid}x${Date.now().toString(36)}`;
const hex = (n: number) => (process.pid.toString(16) + Date.now().toString(16) + n.toString(16)).slice(-12).padStart(12, "0");
const id = (local: string) => `@${RUN}${local}:${SERVER}`;
const req = (body: unknown, method = "POST") => new Request("http://site.test/api/mod/ban", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// What the server logged while `fn` ran.
async function logged<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const keep = { warn: console.warn, error: console.error, log: console.log };
  const grab = (...a: unknown[]) => { lines.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(" ")); };
  console.warn = grab; console.error = grab; console.log = grab;
  try { return { value: await fn(), lines }; } finally { Object.assign(console, keep); }
}
const refusedLines = (lines: string[]) => lines.filter((l) => l.startsWith("[mod-refused]"));

test("ban, timeout, unban and purge by what a moderator types — real Postgres", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  S.pool = pool;
  const OWNER = id("owner"), MOD = id("mod"), MOD2 = id("modtwo"), CASEY = id("casey"), ROBIN = id("robin"), ALT = id("alt"), GONE = id("gone");
  const people = [OWNER, MOD, MOD2, CASEY, ROBIN, ALT, GONE];
  const [cCasey, cRobin, cStranger, cShared, cMod2, cTwin1, cTwin2, cSecond, cOther] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(hex) as [string, string, string, string, string, string, string, string, string];
  const canon = [cCasey, cRobin, cStranger, cShared, cMod2, cTwin1, cTwin2, cSecond, cOther];
  const twitchName = `${RUN}Strider`, sharedName = `${RUN}Echo`, twinName = `${RUN}Twin`, sharedKick = `${RUN}Kestrel`;
  const clean = async () => {
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM site.platform_purge_items WHERE target_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1) OR target_id = ANY($2) OR performed_by = ANY($1)`, [people, canon]);
    await pool.query(`DELETE FROM site.chat_messages WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [canon]);
    await pool.query(`DELETE FROM site.accounts WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [canon]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [canon]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [people]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_admin, is_mod, deleted_at) VALUES
    ($1, 'Owner', true, false, NULL), ($2, 'Mod One', false, true, NULL), ($3, 'Mod Two', false, true, NULL),
    ($4, 'Casey Q', false, false, NULL), ($5, $8, false, false, NULL), ($6, 'Alt', false, false, NULL), ($7, 'Gone', false, false, now())`,
    [...people, sharedName]);
  for (const c of canon) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $1)`, [c]);
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES
    ('native', $1, $2), ('twitch', $3, $4), ('twitch', $5, $6), ('kick', $7, $8), ('twitch', $9, $10), ('youtube', $11, $12), ('native', $13, $8)`,
    [CASEY, cCasey, `${RUN}tw-robin`, cRobin, `${RUN}tw-stranger`, cStranger, `${RUN}kick-shared`, cShared, `${RUN}tw-mod2`, cMod2, `${RUN}yt-twin`, cTwin1, ALT]);
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES
    ($1, 'twitch', $2, $3), ($4, 'kick', $5, $6), ($7, 'twitch', $8, $9)`,
    [ROBIN, `${RUN}tw-robin`, cRobin, CASEY, `${RUN}kick-shared`, cShared, MOD2, `${RUN}tw-mod2`, cMod2]);
  await pool.query(`INSERT INTO site.accounts (matrix_id, type, provider, provider_account_id, account_display_name)
    VALUES ($1, 'oauth', 'twitch', $2, $3)`, [ROBIN, `${RUN}tw-robin`, `${RUN}RobinTV`]);
  const chat = (c: string, platform: string, name: string) => pool.query(
    `INSERT INTO stream.chat_log (user_id, platform, username, message) VALUES ($1, $2, $3, 'a made-up line')`, [c, platform, name]);
  await chat(cStranger, "twitch", twitchName);
  await chat(cStranger, "twitch", twitchName);
  await chat(cTwin1, "youtube", twinName);
  await chat(cTwin2, "kick", twinName);
  await pool.query(`INSERT INTO site.chat_messages (matrix_id, message) VALUES ($1, 'a made-up line'), ($1, 'another one')`, [CASEY]);

  const bansOf = async (who: string) => (await pool.query(`SELECT expires_at FROM site.bans WHERE matrix_id = $1`, [who])).rows;
  const logOf = async (target: string) => (await pool.query(`SELECT action FROM site.mod_log WHERE target_id = $1 ORDER BY id`, [target])).rows.map((r) => r.action);
  const reset = async () => {
    S.fan = []; S.stream = [];
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1) OR target_id = ANY($2)`, [people, canon]);
  };

  await t.test("not a moderator: 403, nothing written, one log line", async () => {
    await reset();
    S.who = CASEY;
    const { value: res, lines } = await logged(() => ban.POST(req({ targetId: ROBIN })));
    assert.equal(res.status, 403);
    assert.deepEqual(await bansOf(ROBIN), []);
    const refused = refusedLines(lines);
    assert.equal(refused.length, 1, lines.join("\n"));
    assert.match(refused[0]!, /action=ban route=\/api\/mod\/ban .*status=403/);
    // Fix 3: a signed-in non-moderator is named by their account id, so the minute's count of such
    // refusals names each different account; a signed-out request has no id to give.
    assert.match(refused[0]!, new RegExp(` by=${CASEY.replace(/[.]/g, "\\.")} `), refused[0]);
    S.who = null;
    const out = await logged(() => purge.POST(req({ targetId: ROBIN, windowMinutes: 60 })));
    assert.equal(out.value.status, 401);
    assert.match(refusedLines(out.lines)[0] ?? "", / by=- .*status=401 why=not_signed_in/, out.lines.join("\n"));
  });

  await t.test("the account id with capitals (\"/ban Casey\") finds @casey — a ban, its words, its fan-out", async () => {
    await reset();
    S.who = OWNER;
    const typed = `${RUN}CASEY`;
    const res = await ban.POST(req({ name: typed, purge: false }));
    assert.equal(res.status, 200, await res.clone().text());
    const d = await res.json() as { applied: boolean; target?: string };
    assert.equal(d.applied, true);
    assert.equal((await bansOf(CASEY)).length, 1, "the site ban row");
    assert.deepEqual(await logOf(CASEY), ["ban"]);
    assert.deepEqual(S.fan.map((f) => [f.kind, f.target]), [["ban", CASEY]]);
  });

  await t.test("a site display name, a linked platform name, and a full id pasted in any case", async () => {
    await reset();
    S.who = MOD;
    assert.equal((await ban.POST(req({ name: "casey q", durationMinutes: 10, purge: false }))).status, 200);
    assert.equal((await bansOf(CASEY)).length, 1, "display name");
    assert.equal((await ban.POST(req({ name: `@${RUN}robintv`, durationMinutes: 10, purge: false }))).status, 200);
    assert.equal((await bansOf(ROBIN)).length, 1, "the linked Twitch name");
    await reset();
    // A pasted id means that id: other capitals are offered as the choice, never substituted.
    const near = await ban.POST(req({ name: ROBIN.toUpperCase(), durationMinutes: 10, purge: false }));
    assert.equal(near.status, 409);
    const n = await near.json() as { error: string; choices: { id: string }[] };
    assert.match(n.error, /No account has exactly the id/);
    assert.deepEqual(n.choices.map((c) => c.id), [ROBIN]);
    assert.deepEqual(await bansOf(ROBIN), [], "nothing written");
    assert.equal((await ban.POST(req({ name: ROBIN, durationMinutes: 10, purge: false }))).status, 200);
    assert.equal((await bansOf(ROBIN)).length, 1, "the exact id");
  });

  await t.test("a chatter with no site account, by their Twitch name: the platform-only branch", async () => {
    await reset();
    S.who = MOD;
    const res = await ban.POST(req({ name: twitchName.toLowerCase(), purge: false }));
    assert.equal(res.status, 200, await res.clone().text());
    const d = await res.json() as { platformOnly?: boolean };
    assert.equal(d.platformOnly, true);
    assert.deepEqual(await logOf(cStranger), ["ban"], "the canonical's own standing row");
    assert.deepEqual(S.fan.map((f) => [f.kind, f.target]), [["ban", cStranger]]);
    // And a pasted canonical id unbans it.
    const un = await ban.DELETE(req({ name: cStranger.toUpperCase() }, "DELETE"));
    assert.equal(un.status, 200, await un.clone().text());
    assert.deepEqual(await logOf(cStranger), ["ban", "unban"]);
  });

  await t.test("several people by one name: the choices, nothing written, one log line", async () => {
    await reset();
    S.who = MOD;
    // sharedName is ROBIN's display name AND nobody else's — but twinName is two platform chatters.
    const { value: res, lines } = await logged(() => ban.POST(req({ name: twinName, purge: false })));
    assert.equal(res.status, 409);
    const d = await res.json() as { error: string; choices: { id: string; label: string }[] };
    assert.deepEqual(d.choices.map((c) => c.id).sort(), [cTwin1, cTwin2].sort());
    assert.match(d.error, /More than one person/);
    assert.deepEqual(S.fan, []);
    assert.deepEqual(await logOf(cTwin1), []);
    assert.equal(refusedLines(lines).length, 1);
    assert.match(refusedLines(lines)[0]!, /status=409 why=several_match/);
    // The next press sends a choice's id and acts.
    assert.equal((await ban.POST(req({ name: d.choices[0]!.id, purge: false }))).status, 200);
  });

  await t.test("nobody by that name: 404 in words that say what was searched; a purge of nobody is not done", async () => {
    await reset();
    S.who = MOD;
    const { value: res, lines } = await logged(() => ban.POST(req({ name: `${RUN}nobody` })));
    assert.equal(res.status, 404);
    assert.match((await res.json() as { error: string }).error, /No one named .* Searched site accounts, site names, and Twitch, YouTube and Kick names/);
    assert.match(refusedLines(lines)[0] ?? "", /status=404 why=no_match/);
    const p = await purge.POST(req({ name: `${RUN}nobody`, windowMinutes: 60 }));
    assert.equal(p.status, 404);
    assert.deepEqual(S.fan, []);
  });

  await t.test("every answer to a typed name says WHO was acted on: name, where from, the id's end", async () => {
    await reset();
    S.who = MOD;
    const tag = `@${RUN}casey`;
    const b = await (await ban.POST(req({ name: "casey q", durationMinutes: 10, purge: false }))).json() as { who?: string };
    assert.match(b.who ?? "", new RegExp(`^Casey Q · site account · ${tag} · `), "the timeout");
    const u = await (await ban.DELETE(req({ name: "Casey Q" }, "DELETE"))).json() as { who?: string };
    assert.match(u.who ?? "", new RegExp(`^Casey Q · site account · ${tag} · `), "the unban");
    const p = await (await purge.POST(req({ name: sharedName, windowMinutes: 60 }))).json() as { who?: string };
    assert.match(p.who ?? "", new RegExp(`^${sharedName} · site account · @${RUN}robin · `), "the purge");
    const tw = await (await ban.POST(req({ name: twitchName, purge: false }))).json() as { who?: string };
    assert.match(tw.who ?? "", new RegExp(`^${twitchName} · Twitch · id …${cStranger.slice(-6)} · last line `), "a platform-only chatter");
  });

  await t.test("fix 3: a typed name whose identity reaches two site accounts asks: each alone, or both; the result names both", async () => {
    await reset();
    S.who = MOD;
    await chat(cShared, "kick", sharedKick);
    try {
      const many = await ban.POST(req({ name: sharedKick, purge: false }));
      assert.equal(many.status, 409, `acted at once on two site accounts: ${await many.clone().text()}`);
      assert.deepEqual(S.fan, [], "nothing sent");
      assert.deepEqual([await bansOf(ALT), await bansOf(CASEY)], [[], []], "nothing written");
      const choices = (await many.json() as { choices: { id: string; label: string; accountIds?: string[] }[] }).choices;
      assert.deepEqual(new Set(choices.filter((c) => !c.accountIds).map((c) => c.id)), new Set([ALT, CASEY]));
      const both = choices.find((c) => c.accountIds);
      assert.ok(both, JSON.stringify(choices));
      const { chosenTarget } = await import("../../../lib/modQuickActions.ts");
      // One of them alone: that account, and nobody else's.
      const one = await ban.POST(req({ ...chosenTarget(choices.find((c) => c.id === CASEY) as never, ""), durationMinutes: 10, purge: false }));
      assert.equal(one.status, 200, await one.clone().text());
      assert.deepEqual([(await bansOf(CASEY)).length, (await bansOf(ALT)).length], [1, 0], "a pick of one account reached the other");
      await reset();
      // Both together: both, and the result says so, naming each.
      const res = await ban.POST(req({ ...chosenTarget(both as never, ""), purge: false }));
      const d = await res.json() as { accountIds?: string[]; target?: string; who?: string; accounts?: number };
      assert.equal(res.status, 200, JSON.stringify(d));
      assert.deepEqual([...(d.accountIds ?? [])].sort(), [ALT, CASEY].sort(), "the accounts the community history is deleted for");
      assert.equal(d.accounts, 2);
      assert.match(d.who ?? "", /^Both site accounts: /, `the result does not say it reached two: ${d.who}`);
      for (const a of [ALT, CASEY]) assert.ok(d.who?.includes(a.split(":")[0]!), `the result does not name ${a}: ${d.who}`);
      const un = await ban.DELETE(req({ ...chosenTarget(both as never, "") }, "DELETE"));
      const u = await un.json() as { who?: string };
      assert.equal(un.status, 200, JSON.stringify(u));
      assert.match(u.who ?? "", /^Both site accounts: /, `the unban does not say it reached two: ${u.who}`);
      const p = await purge.POST(req({ ...chosenTarget(both as never, ""), windowMinutes: 60 }));
      const pd = await p.json() as { who?: string };
      assert.equal(p.status, 200, JSON.stringify(pd));
      assert.match(pd.who ?? "", /^Both site accounts: /, `the purge does not say it reached two: ${pd.who}`);
    } finally {
      await pool.query(`DELETE FROM stream.chat_log WHERE user_id = $1 AND username = $2`, [cShared, sharedKick]);
      // The purge above removed Casey's two made-up lines; a later case counts them.
      await pool.query(`UPDATE site.chat_messages SET is_deleted = false WHERE matrix_id = ANY($1)`, [[ALT, CASEY]]);
    }
  });

  await t.test("an id a control sends matches exactly; with other capitals only when ONE account fits, never a pick between two", async () => {
    await reset();
    S.who = MOD;
    const [UP, LOW] = [`@${RUN}Twinacct:${SERVER}`, `@${RUN}twinacct:${SERVER}`];
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Twin A'), ($2, 'Twin B')`, [UP, LOW]);
    try {
      assert.equal((await ban.POST(req({ targetId: UP, durationMinutes: 5, purge: false }))).status, 200);
      assert.equal((await pool.query(`SELECT 1 FROM site.bans WHERE matrix_id = $1`, [UP])).rows.length, 1, "the exact id");
      assert.equal((await pool.query(`SELECT 1 FROM site.bans WHERE matrix_id = $1`, [LOW])).rows.length, 0, "the other account");
      const res = await ban.POST(req({ targetId: `@${RUN}TWINACCT:${SERVER}`, durationMinutes: 5, purge: false }));
      assert.equal(res.status, 404, "a pick between two accounts that differ only in capitals");
    } finally {
      await pool.query(`DELETE FROM site.bans WHERE matrix_id = ANY($1)`, [[UP, LOW]]);
      await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1)`, [[UP, LOW]]);
      await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [[UP, LOW]]);
    }
  });

  await t.test("a deleted account is nobody", async () => {
    await reset();
    S.who = MOD;
    assert.equal((await ban.POST(req({ name: `${RUN}gone` }))).status, 404);
  });

  await t.test("purge by a typed name reaches their lines", async () => {
    await reset();
    S.who = MOD;
    const res = await purge.POST(req({ name: `${RUN}Casey`, windowMinutes: 60 }));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await res.json() as { purged: number }).purged, 2);
  });

  await t.test("the ceiling: a mod on the owner or another mod (by name, by linked Twitch) is refused and logged", async () => {
    await reset();
    S.who = MOD;
    for (const name of [`${RUN}owner`, "mod two", `${RUN}tw-mod2`]) {
      const { value: res, lines } = await logged(() => ban.POST(req({ name, purge: false })));
      if (name === `${RUN}tw-mod2`) { assert.equal(res.status, 404, "a platform id is not a name"); continue; }
      assert.equal(res.status, 403, name);
      assert.ok((await res.text()).length > 10, "the refusal says why");
      assert.match(refusedLines(lines)[0] ?? "", new RegExp(`by=${MOD.replace(/[.]/g, "\\.")} .*status=403 why=ceiling`));
    }
    assert.deepEqual(S.fan, []);
    assert.deepEqual(await bansOf(OWNER), []);
    const p = await logged(() => purge.POST(req({ name: "mod two", windowMinutes: 60 })));
    assert.equal(p.value.status, 403);
    assert.match(refusedLines(p.lines)[0] ?? "", /action=purge route=\/api\/mod\/purge .*status=403/);
  });

  await t.test("no target at all: 400 in words, logged", async () => {
    await reset();
    S.who = MOD;
    const { value: res, lines } = await logged(() => ban.POST(req({ reason: "x" })));
    assert.equal(res.status, 400);
    assert.match(refusedLines(lines)[0] ?? "", /status=400 why=no_target/);
  });

  await t.test("task 112: the Mod history rows a ban and its unban write for an account with a linked identity (what stream-api's echo match reads)", async () => {
    await reset();
    S.who = MOD;
    // Robin's account is linked to the Twitch identity cRobin. A ban, then an unban, by the real routes.
    assert.equal((await ban.POST(req({ targetId: ROBIN, purge: false }))).status, 200);
    assert.equal((await ban.DELETE(req({ targetId: ROBIN }, "DELETE"))).status, 200);
    const rows = await pool.query(`SELECT action, target_id FROM site.mod_log WHERE target_id = ANY($1) AND action IN ('ban', 'unban') ORDER BY id`, [[ROBIN, cRobin]]);
    const shape = rows.rows.map((r) => `${r.action}@${r.target_id === ROBIN ? "account" : "identity"}`);
    // Each ban row is lifted by an unban row on the SAME target (stream-api/chat-mod.js UNDONE_BY
    // matches by target); pinned in stream-api/platform-events.db.test.js with this exact shape.
    assert.deepEqual(shape, ["ban@identity", "ban@account", "unban@identity", "unban@account"]);
  });

  await t.test("a canonical linked to two accounts bans both", async () => {
    await reset();
    S.who = MOD;
    const res = await ban.POST(req({ canonicalId: cShared, purge: false }));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await bansOf(CASEY)).length, 1);
    assert.equal((await bansOf(ALT)).length, 1);
    assert.deepEqual(S.fan.map((f) => f.target).sort(), [ALT, CASEY].sort());
    // Fix 3: from a chat line too, a result that reached two site accounts says so, naming each.
    const who = (await res.json() as { who?: string }).who ?? "";
    assert.match(who, /^Both site accounts: /, who);
    for (const a of [ALT, CASEY]) assert.ok(who.includes(a.split(":")[0]!), who);
  });

  await t.test("a kept stronger ban: applied:false, no new row, no fan-out, and it is logged", async () => {
    await reset();
    S.who = MOD;
    assert.equal((await ban.POST(req({ targetId: CASEY, purge: false }))).status, 200);
    S.fan = [];
    const { value: res, lines } = await logged(() => ban.POST(req({ targetId: CASEY, durationMinutes: 10, purge: false })));
    assert.equal(res.status, 200);
    const d = await res.json() as { applied: boolean; kept: string };
    assert.equal(d.applied, false);
    assert.equal(d.kept, "permanent");
    assert.deepEqual(await logOf(CASEY), ["ban"]);
    assert.deepEqual(S.fan, []);
    assert.match(refusedLines(lines)[0] ?? "", /status=200 why=kept_permanent/);
  });

  await t.test("a mod cannot lift a ban an admin placed: 403, logged", async () => {
    await reset();
    S.who = OWNER;
    assert.equal((await ban.POST(req({ targetId: CASEY, purge: false }))).status, 200);
    S.who = MOD;
    const { value: res, lines } = await logged(() => ban.DELETE(req({ name: `${RUN}casey` }, "DELETE")));
    assert.equal(res.status, 403);
    assert.equal((await bansOf(CASEY)).length, 1);
    assert.match(refusedLines(lines)[0] ?? "", /action=unban route=\/api\/mod\/ban .*status=403/);
  });

  await t.test("a failed mod-log write is logged loudly, never swallowed", async () => {
    await reset();
    S.who = MOD;
    S.failModLog = true;
    try {
      const { value: res, lines } = await logged(() => ban.POST(req({ targetId: ROBIN, durationMinutes: 5, purge: false })));
      assert.equal(res.status, 200, "the ban itself stands");
      assert.ok(lines.some((l) => /\[mod-log\] write failed action=timeout target=.* db down/.test(l)), lines.join("\n"));
    } finally { S.failModLog = false; }
  });
  // A person whose identities reach THREE site accounts (cShared → Alt and Casey, cSecond → Casey and
  // Robin): a typed name asks (fix 3); the "all of them" choice pressed reaches all three, and says so.
  await t.test("fix 3: a typed name reaching three site accounts through two identities asks; 'all three' bans, unbans and purges each", async () => {
    const corvid = `${RUN}Corvid`;
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'youtube', $3, $5), ($2, 'kick', $4, $5)`,
      [CASEY, ROBIN, `${RUN}yt-second`, `${RUN}kick-second`, cSecond]);
    await chat(cShared, "kick", corvid);
    await chat(cSecond, "youtube", corvid);
    const all = [ALT, CASEY, ROBIN].sort();
    try {
      await reset();
      S.who = MOD;
      const many = await ban.POST(req({ name: corvid, purge: false }));
      assert.equal(many.status, 409, `acted at once on three site accounts: ${await many.clone().text()}`);
      for (const a of all) assert.equal((await bansOf(a)).length, 0, `${a} was banned without a pick`);
      const choices = (await many.json() as { choices: { id: string; label: string; accountIds?: string[] }[] }).choices;
      assert.equal(choices.length, 4, choices.map((c) => c.label).join(" | "));
      const pick = choices.find((c) => c.accountIds);
      assert.deepEqual([...(pick?.accountIds ?? [])].sort(), all, JSON.stringify(choices));
      const { chosenTarget } = await import("../../../lib/modQuickActions.ts");
      const again = await ban.POST(req({ ...chosenTarget(pick as never, ""), purge: false }));
      const d = await again.json() as { accountIds?: string[]; who?: string };
      assert.equal(again.status, 200, JSON.stringify(d));
      for (const a of all) assert.equal((await bansOf(a)).length, 1, `${a} was not banned by the pick`);
      assert.match(d.who ?? "", /^All 3 site accounts: /, `the result: ${d.who}`);
      for (const a of all) assert.ok(d.who?.includes(a.split(":")[0]!), `the result does not name ${a}: ${d.who}`);
      const un = await ban.DELETE(req({ ...chosenTarget(pick as never, "") }, "DELETE"));
      assert.equal(un.status, 200, await un.clone().text());
      for (const a of all) assert.equal((await bansOf(a)).length, 0, `${a} stayed banned`);
      // The purge by the same pick reaches all three accounts' lines.
      await pool.query(`INSERT INTO site.chat_messages (matrix_id, message) SELECT unnest($1::text[]), 'a made-up line'`, [all]);
      const pr = await purge.POST(req({ ...chosenTarget(pick as never, ""), windowMinutes: 60 }));
      const pd = await pr.json() as { purged?: number };
      assert.equal(pr.status, 200, JSON.stringify(pd));
      const left = (await pool.query(`SELECT matrix_id FROM site.chat_messages WHERE matrix_id = ANY($1) AND message = 'a made-up line' AND NOT is_deleted`, [all])).rows;
      assert.deepEqual(left, [], `the purge missed an account's lines (${pd.purged} removed)`);
    } finally {
      await pool.query(`DELETE FROM site.platform_links WHERE canonical_id = $1`, [cSecond]);
      await pool.query(`DELETE FROM stream.chat_log WHERE username = $1`, [corvid]);
    }
  });

  await t.test("fix 2: a pressed choice's accounts are matched exactly: one that is not an account is nobody", async () => {
    await reset();
    S.who = MOD;
    const res = await ban.POST(req({ canonicalId: cShared, accountIds: [CASEY, `@${RUN}nobody:${SERVER}`], purge: false }));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await bansOf(CASEY)).length, 1);
    assert.equal((await pool.query(`SELECT 1 FROM site.bans WHERE matrix_id = $1`, [`@${RUN}nobody:${SERVER}`])).rows.length, 0);
  });

  await t.test("task 112: a together pick carrying an account that is not that person's is refused, nothing done", async () => {
    await reset();
    S.who = MOD;
    for (const [name, call] of [["ban", () => ban.POST(req({ canonicalId: cShared, accountIds: [CASEY, ROBIN], purge: false }))],
      ["unban", () => ban.DELETE(req({ canonicalId: cShared, accountIds: [CASEY, ROBIN] }, "DELETE"))],
      ["purge", () => purge.POST(req({ canonicalId: cShared, accountIds: [CASEY, ROBIN], windowMinutes: 60 }))]] as const) {
      const { value: res, lines } = await logged(call);
      assert.equal(res.status, 409, `${name}: ${await res.clone().text()}`);
      assert.match(refusedLines(lines)[0] ?? "", /status=409 why=not_theirs/, lines.join("\n"));
    }
    assert.deepEqual([await bansOf(CASEY), await bansOf(ROBIN)], [[], []], "acted on an account the identity does not reach");
    assert.deepEqual(S.fan, []);
  });

  await t.test("task 112: a result names what else it reached: one account alone says the shared identity; a together pick that reached one never says Both", async () => {
    await reset();
    S.who = MOD;
    const one = await (await ban.POST(req({ targetId: CASEY, durationMinutes: 10, purge: false }))).json() as { who?: string };
    assert.match(one.who ?? "", / \+ shared Kick account$/, `the result of one account alone does not name the shared Kick identity: ${one.who}`);
    await reset();
    const r = await (await ban.POST(req({ canonicalId: cShared, accountIds: [CASEY, `@${RUN}nobody:${SERVER}`], purge: false }))).json() as { who?: string };
    assert.match(r.who ?? "", /^1 of 2 site accounts \(the other is gone\): /, `a pick that reached one account: ${r.who}`);
  });

  await t.test("task 112: Remove the rest holds the ceiling on every identity of the account: one a moderator shares is refused, nothing sent", async () => {
    await reset();
    S.who = MOD;
    // Robin's Twitch identity is also linked to Mod Two: a purge of Robin's account reaches it.
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('native', $1, $2)`, [MOD2, cRobin]);
    const batch = "0b112000-0000-4000-8000-000000000001";
    await pool.query(`INSERT INTO site.platform_purge_items (batch_id, platform, message_id, target_id) VALUES ($1, 'youtube', 'LCC.t112-rest', $2)`, [batch, ROBIN]);
    try {
      const { value: res, lines } = await logged(() => purgeRest.POST(req({ batchId: batch, platform: "youtube" })));
      assert.equal(res.status, 403, await res.clone().text());
      assert.match(refusedLines(lines)[0] ?? "", /action=purge route=\/api\/mod\/purge\/continue .*status=403/, lines.join("\n"));
      const left = await pool.query(`SELECT state, tries FROM site.platform_purge_items WHERE batch_id = $1`, [batch]);
      assert.deepEqual(left.rows, [{ state: "pending", tries: 0 }], "a message was claimed for sending past the ceiling");
      S.who = CASEY;
      assert.equal((await purgeRest.POST(req({ batchId: batch, platform: "youtube" }))).status, 403, "a non-moderator carried a purge on");
    } finally {
      await pool.query(`DELETE FROM stream.links WHERE platform = 'native' AND platform_id = $1`, [MOD2]);
    }
  });

  await t.test("fix 3: a pick whose accounts are all gone is nobody: said in words, nothing done, never the identity's links of now", async () => {
    await reset();
    S.who = MOD;
    const goneOnly = { canonicalId: cShared, accountIds: [GONE, `@${RUN}nobody:${SERVER}`] };
    for (const [name, call] of [["ban", () => ban.POST(req({ ...goneOnly, purge: false }))], ["unban", () => ban.DELETE(req(goneOnly, "DELETE"))],
      ["purge", () => purge.POST(req({ ...goneOnly, windowMinutes: 60 }))]] as const) {
      const { value: res, lines } = await logged(call);
      assert.equal(res.status, 404, `${name}: ${await res.clone().text()}`);
      assert.match(await res.text(), /That person is no longer there/, name);
      assert.match(refusedLines(lines)[0] ?? "", /status=404 why=gone/, lines.join("\n"));
    }
    assert.deepEqual([await bansOf(ALT), await bansOf(CASEY)], [[], []], "acted on the identity's accounts of now");
    assert.deepEqual(S.fan, []);
  });
});
