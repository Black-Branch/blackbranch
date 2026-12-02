// A choice says everything it will reach (task 112, from task 111's last review), against a real
// throwaway Postgres:
//   • two site accounts that share one linked Kick identity: picking one ALONE also lands on that
//     shared identity (its standing and, with purge on, its lines), so each "alone" choice says
//     "+ shared Kick account"; "Both site accounts" lists the accounts in the same order the result does;
//   • a chain: a typed name that finds one account whose identity is shared with an account the name
//     did not find acts at once — and says "+ shared Kick account";
//   • the words a result carries (reachedText): the shared identity for one account; "1 of 2 site
//     accounts" when one of a "together" pick's accounts is gone; never "Both" for an action that
//     reached one;
//   • a "together" pick's accounts must all be that person's (personAccounts): an account from
//     anywhere else is refused before anything is done;
//   • the choice limit counts people: a person's own "together" choice is never cut off from theirs.
// Made-up people only.
// Run (never the prod DATABASE_URL):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/lib/modSharedIdentity.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import * as M from "./modTargetName.ts";
import type { NameResolution } from "./modTargetName.ts";

const { resolveTargetName } = M;
const personAccounts = (M as unknown as { personAccounts?: (c: string, q: M.NameQuery) => Promise<string[]> }).personAccounts;
const reachedWords = (M as unknown as { reachedWords?: (accounts: string[], q: M.NameQuery, asked?: number) => Promise<string | null> }).reachedWords;

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

const SERVER = "site.test";
const RUN = `si${process.pid}x${Date.now().toString(36)}`;
const hex = (n: number) => `e3${(process.pid % 0xffff).toString(16).padStart(4, "0")}${n.toString(16).padStart(6, "0")}`;
const id = (local: string) => `@${RUN}${local}:${SERVER}`;
const labels = (r: NameResolution) => (r.kind === "many" ? r.choices.map((c) => c.label) : []);

test("a choice and a result name the shared identity they also reach — real Postgres", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const q = (sql: string, params: unknown[]) => pool.query(sql, params);
  const A = id("marta"), B = id("martb"), SOLO = id("solo"), OTHER = id("other"), STRANGER = id("stranger");
  const MANY = Array.from({ length: 9 }, (_, i) => id(`crowd${i}`));
  const people = [A, B, SOLO, OTHER, STRANGER, ...MANY];
  const C = Array.from({ length: 6 }, (_, i) => hex(i + 1));
  const clean = async () => {
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [C]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [people]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  for (const c of C) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $1)`, [c]);
  const NAME = `${RUN}Marten`, SOLONAME = `${RUN}Solo`, CROWD = `${RUN}Crowd`;
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $4), ($2, $4), ($3, $5), ($6, 'Otto'), ($7, 'Stran')`,
    [A, B, SOLO, NAME, SOLONAME, OTHER, STRANGER]);
  for (const m of MANY) await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, $2)`, [m, CROWD]);
  // A and B share one Kick identity (C0); B has its own Twitch (C1). SOLO shares a Kick identity (C2)
  // with OTHER, whom the name "Solo" does not find.
  const link = (m: string, platform: string, c: string) => pool.query(
    `INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, $2, $3, $4)`, [m, platform, `${m}${c}`, c]);
  await link(A, "kick", C[0]!); await link(B, "kick", C[0]!); await link(B, "twitch", C[1]!);
  await link(SOLO, "kick", C[2]!); await link(OTHER, "kick", C[2]!);
  // Two crowd accounts share a Twitch identity (C3): one person of two accounts among nine names.
  await link(MANY[0]!, "twitch", C[3]!); await link(MANY[1]!, "twitch", C[3]!);
  await pool.query(`INSERT INTO stream.chat_log (user_id, platform, username, message, created_at) VALUES ($1, 'kick', $2, 'a made-up line', now() - interval '1 hour'), ($3, 'twitch', $4, 'a made-up line', now())`,
    [C[0], NAME, C[3], CROWD]);
  // B also chats on its own Twitch identity, more recently: the "alone" choices list B first (newest),
  // while "together" (and the result) list the accounts in the action's own order.
  await pool.query(`INSERT INTO stream.chat_log (user_id, platform, username, message) VALUES ($1, 'twitch', 'Bee', 'a made-up line')`, [C[1]]);

  // Two accounts behind one name, sharing a Kick identity: each "alone" says what else it reaches.
  const r = await resolveTargetName(NAME, SERVER, q);
  assert.equal(r.kind, "many");
  const ls = labels(r);
  assert.equal(ls.length, 3, ls.join("\n"));
  const alone = ls.filter((l) => !/site accounts:/.test(l));
  assert.equal(alone.length, 2);
  assert.match(alone[0]!, new RegExp(`@${RUN}martb`), "the alone choices are newest first (B chatted last)");
  for (const l of alone) assert.match(l, / \+ shared Kick account$/, `an "alone" choice did not say the shared identity it reaches: ${l}`);
  const together = r.kind === "many" ? r.choices.find((c) => c.accountIds)! : null;
  assert.ok(together);
  const tags = [...together!.label.matchAll(/@[^\s,]+/g)].map((m) => m[0]);
  assert.deepEqual(tags, together!.accountIds!.map((a) => a.split(":")[0]), "the together label lists accounts in the order the action (and its result) does");
  assert.doesNotMatch(together!.label, /shared/, "together, the Kick identity is theirs alone: nothing else is reached");

  // The chain: "Solo" finds one account and acts at once; it says the shared identity.
  const s = await resolveTargetName(SOLONAME, SERVER, q);
  assert.equal(s.kind, "one");
  assert.ok(s.kind === "one");
  assert.match((await import("./modWho.ts")).whoText(s.who), / \+ shared Kick account$/);

  // The words of a result.
  assert.ok(reachedWords, "reachedWords is missing");
  assert.match((await reachedWords!([SOLO], q))!, new RegExp(`^${SOLONAME} · @${RUN}solo \\+ shared Kick account$`));
  assert.equal(await reachedWords!([STRANGER], q), null, "one account, nothing shared: the caller's own words stand");
  const both = (await reachedWords!([B, A], q))!;
  assert.match(both, /^Both site accounts: /);
  assert.deepEqual([...both.matchAll(/@[^\s,]+/g)].map((m) => m[0]), [A, B].sort().map((a) => a.split(":")[0]), "listed in one order");
  assert.equal(await reachedWords!([A], q, 2), `1 of 2 site accounts (the other is gone): ${NAME} · @${RUN}marta + shared Kick account`,
    "a together pick that reached one: never 'Both'");

  // A together pick's accounts must be that person's.
  assert.ok(personAccounts, "personAccounts is missing");
  assert.deepEqual(await personAccounts!(C[0]!, q), [A, B].sort());
  assert.ok(!(await personAccounts!(C[0]!, q)).includes(STRANGER));
  assert.deepEqual(await personAccounts!(C[2]!, q), [OTHER, SOLO].sort());

  // The choice limit counts people: nine names, one of them two accounts (its together choice kept).
  const crowd = await resolveTargetName(CROWD, SERVER, q);
  assert.equal(crowd.kind, "many");
  if (crowd.kind === "many") {
    const two = crowd.choices.filter((c) => c.id === MANY[0] || c.id === MANY[1] || c.id === C[3]);
    assert.equal(two.length, 3, "the two-account person's three choices are all listed together");
    assert.equal(crowd.more, 0, "eight people listed, none more (the counts are people)");
    const persons = new Set(crowd.choices.map((c) => c.accountIds ? c.id : c.id === MANY[0] || c.id === MANY[1] ? C[3] : c.id));
    assert.equal(persons.size, 8);
  }
});
