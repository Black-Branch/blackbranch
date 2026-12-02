// The one rule that turns a name a moderator TYPED into a person (modTargetName.ts), run against a
// real throwaway Postgres: the real SQL, the real chat-log index, the real link tables. The rule this
// file holds: a moderator who types a name is told exactly who was acted on, and the site never
// picks between two people for them (a ban purges by default, and a purge cannot be put back).
// Made-up people and lines only.
// Run (never the prod DATABASE_URL):
//   ./migrations/replay-into.sh "postgres://…@127.0.0.1:<port>/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/lib/modTargetName.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import * as M from "./modTargetName.ts";
import type { NameResolution } from "./modTargetName.ts";
import { whoText } from "./modWho.ts";

// Read through the module object, so this file runs (and says what is wrong) against an older resolver.
const { resolveTargetName } = M;
const manyText = (name: string, r: NameResolution) => (M.manyText as unknown as (n: string, r: unknown) => string)(name, r);
const CHAT_WINDOW_DAYS: number = (M as unknown as { CHAT_WINDOW_DAYS?: number }).CHAT_WINDOW_DAYS ?? 30;

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

const SERVER = "site.test";
const RUN = `tn${process.pid}x${Date.now().toString(36)}`;
const hex = (n: number) => (process.pid.toString(16) + Date.now().toString(16) + n.toString(16).padStart(2, "0")).slice(-12).padStart(12, "0");
const id = (local: string) => `@${RUN}${local}:${SERVER}`;
const CYR_O = "о"; // a Cyrillic small o, written as its code point

const ids = (r: NameResolution) => r.kind === "many" ? r.choices.map((c) => c.id) : r.kind === "one" ? [Object.values(r.target)[0]] : [];

test("a typed name finds every person who used it, tells them apart, and never picks — real Postgres", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const q = (sql: string, params: unknown[]) => pool.query(sql, params);
  const resolve = (name: string) => resolveTargetName(name, SERVER, q);
  const DUP1 = id("dupone"), DUP2 = id("duptwo"), CAP = id("Cap"), GONE = id("gone"), LINKED = id("linked");
  const PA = id("pa"), PB = id("pb"), PC = id("pc"), OV1 = id("ovone"), OV2 = id("ovtwo");
  const people = [DUP1, DUP2, CAP, GONE, LINKED, PA, PB, PC, OV1, OV2];
  const c = Array.from({ length: 28 }, (_, i) => hex(i + 1));
  const clean = async () => {
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [c]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [people]);
    await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [c]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [c]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [people]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  for (const x of c) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $1)`, [x]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, deleted_at) VALUES
    ($1, $11, NULL), ($2, $11, NULL), ($3, 'Cap', NULL), ($4, 'Gone', now()), ($5, 'Linked Person', NULL),
    ($6, 'Pa', NULL), ($7, 'Pb', NULL), ($8, 'Pc', NULL), ($9, $12, NULL), ($10, $12, NULL)`,
    [...people, `${RUN}Dup`, `${RUN}Overlap`]);
  /** `n` made-up lines by canonical `who` under `name`, the newest `agoMin` minutes ago. */
  const lines = async (who: string, platform: string, name: string, n: number, agoMin: number) => {
    await pool.query(
      `INSERT INTO stream.chat_log (user_id, platform, username, message, created_at)
       SELECT $1, $2, $3, 'a made-up line', now() - make_interval(mins => $5::int + g) FROM generate_series(0, $4::int - 1) g`,
      [who, platform, name, n, agoMin]);
  };

  await t.test("the reviewer's case: 60 recent lines for one YouTube Bob, one older line for another → several", async () => {
    const bob = `${RUN}Bob`;
    await lines(c[0]!, "youtube", bob, 60, 1);
    await lines(c[1]!, "youtube", bob, 1, 3 * 24 * 60);
    const r = await resolve(bob);
    assert.equal(r.kind, "many", JSON.stringify(r));
    assert.deepEqual(ids(r), [c[0], c[1]], "both, the most recently active first");
  });

  await t.test("the window: a namesake who has not used the name in the window is not a choice; alone, they are still found", async () => {
    const old = `${RUN}Old`, gone = `${RUN}Faded`;
    await lines(c[2]!, "twitch", old, 3, 1);
    await lines(c[3]!, "twitch", old, 5, (CHAT_WINDOW_DAYS + 10) * 24 * 60);
    const r = await resolve(old);
    assert.equal(r.kind, "one", JSON.stringify(r));
    assert.deepEqual(ids(r), [c[2]]);
    // Nobody used this one in the window: the older lines are searched, and everyone there is a choice.
    await lines(c[4]!, "twitch", gone, 1, (CHAT_WINDOW_DAYS + 5) * 24 * 60);
    await lines(c[5]!, "kick", gone, 1, (CHAT_WINDOW_DAYS + 50) * 24 * 60);
    const g = await resolve(gone);
    assert.equal(g.kind, "many", JSON.stringify(g));
    assert.deepEqual(ids(g), [c[4], c[5]]);
    // ONE person found only in older chat is offered, never acted on at once: a mistyped name, or a
    // troll whose look-alike the fold does not know, must not land a ban and a purge on a regular
    // who last chatted weeks ago.
    const lone = `${RUN}Lone`;
    await lines(c[13]!, "youtube", lone, 1, (CHAT_WINDOW_DAYS + 20) * 24 * 60);
    const l = await resolve(lone);
    assert.equal(l.kind, "many", JSON.stringify(l));
    assert.deepEqual(ids(l), [c[13]]);
    assert.equal(manyText(lone, l), `No one used “${lone}” in the last ${CHAT_WINDOW_DAYS} days; found in older chat.`);
    assert.match(manyText(`${RUN}gone`, g), /found in older chat/);
  });

  await t.test("who: one match says the name as they show it, where from, their id's end and their last line", async () => {
    const r = await resolve(`${RUN}old`);
    assert.equal(r.kind, "one");
    if (r.kind !== "one") return;
    assert.equal(r.who.name, `${RUN}Old`);
    assert.equal(r.who.from, "twitch");
    assert.equal(r.who.tag, `id …${c[2]!.slice(-6)}`);
    assert.ok(r.who.lastSeen && Date.now() - new Date(r.who.lastSeen).getTime() < 10 * 60_000, "their last line");
    assert.match(whoText(r.who), new RegExp(`^${RUN}Old · Twitch · id …${c[2]!.slice(-6)} · last line \\d+ min ago$`));
  });

  await t.test("two site accounts with one display name, two YouTube chatters with one name: choices that differ", async () => {
    const r = await resolve(`${RUN}dup`);
    assert.equal(r.kind, "many");
    if (r.kind !== "many") return;
    assert.deepEqual(new Set(r.choices.map((x) => x.id)), new Set([DUP1, DUP2]));
    assert.equal(new Set(r.choices.map((x) => x.label)).size, 2, r.choices.map((x) => x.label).join(" | "));
    for (const x of r.choices) assert.ok(x.label.includes(x.id.split(":")[0]!), `the label names the account: ${x.label}`);
    const yt = await resolve(`${RUN}Bob`);
    assert.equal(yt.kind, "many");
    if (yt.kind !== "many") return;
    assert.equal(new Set(yt.choices.map((x) => x.label)).size, 2, yt.choices.map((x) => x.label).join(" | "));
    // The words carry no list of ids: the people are the choices, one button each (fix round 2).
    const text = manyText(`${RUN}Bob`, yt);
    assert.equal(text, `More than one person is named “${RUN}Bob”.`);
  });

  await t.test("a pasted id means that id: exact → it; only a differently-capitalized one → a choice, never a substitute", async () => {
    const exact = await resolve(CAP);
    assert.equal(exact.kind, "one");
    assert.deepEqual(ids(exact), [CAP]);
    const lower = await resolve(CAP.toLowerCase());
    assert.notEqual(lower.kind, "one", JSON.stringify(lower));
    if (lower.kind === "many") {
      assert.equal(lower.near, true);
      assert.deepEqual(ids(lower), [CAP]);
      assert.match(manyText(CAP.toLowerCase(), lower), /No account has exactly the id/);
    }
    assert.equal((await resolve(`@${RUN}nobody:${SERVER}`)).kind, "none");
  });

  await t.test("look-alike names: a troll's Cyrillic o makes the Latin name ask; alone, the Latin name still finds the troll", async () => {
    const latin = `${RUN}Mallo`, look = `${RUN}Mall${CYR_O}`;
    await lines(c[6]!, "twitch", latin, 2, 30);
    await lines(c[7]!, "youtube", look, 2, 1);
    const both = await resolve(latin);
    assert.equal(both.kind, "many", JSON.stringify(both));
    assert.deepEqual(ids(both), [c[7], c[6]]);
    assert.equal(both.kind === "many" && both.choices[0]!.who.name, look, "shown as they show it, never folded");
    // A moderator who pastes the troll's own spelling meets the same two.
    const pasted = await resolve(look);
    assert.equal(pasted.kind, "many", JSON.stringify(pasted));
    assert.deepEqual(ids(pasted), [c[7], c[6]]);
    const trollOnly = `${RUN}Zed${CYR_O}`;
    await lines(c[8]!, "kick", trollOnly, 1, 1);
    const one = await resolve(`${RUN}zedo`);
    assert.equal(one.kind, "one");
    assert.deepEqual(ids(one), [c[8]]);
  });

  await t.test("fix 2: a name plus one invisible or blank-looking character is the same person-search as the bare name", async () => {
    // A tag character, the Braille blank, a shorthand format control: each troll copies the regular's
    // name with one added; the bare name then asks (several), and each spelling finds both.
    const bare = `${RUN}Plover`;
    await lines(c[16]!, "twitch", bare, 2, 40);
    const marks = ["\u{E0020}", "\u2800", "\u{1BCA1}"];
    const trolls = [c[17]!, c[18]!, c[19]!];
    for (const [i, m] of marks.entries()) await lines(trolls[i]!, "youtube", `${bare.slice(0, 4)}${m}${bare.slice(4)}`, 1, 2 + i);
    const r = await resolve(bare);
    assert.equal(r.kind, "many", JSON.stringify(r));
    assert.deepEqual(new Set(ids(r)), new Set([c[16], ...trolls]));
    for (const m of marks) assert.deepEqual(new Set(ids(await resolve(`${bare}${m}`))), new Set([c[16], ...trolls]), `with ${m.codePointAt(0)!.toString(16)}`);
  });

  // Fix round 3: a typed name acts at once on AT MOST ONE site account. A person whose identities reach
  // two or more site accounts (two real people sharing one linked platform login) is asked about: each
  // account on its own, and one more choice that is all of them together, named as what it is.
  /** The choices' ids and their accounts, in order. */
  const shape = (r: NameResolution) => r.kind === "many" ? r.choices.map((x) => [x.id, x.accountIds ? [...x.accountIds].sort() : null]) : r.kind;

  await t.test("fix 3, the reviewer's case 1: two site accounts of one name, one Kick identity of that name linked to both → asks; each alone, and both together", async () => {
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'kick', $3, $4), ($2, 'twitch', $3, $4)`,
      [OV1, OV2, `${RUN}ov`, c[23]]);
    await lines(c[23]!, "kick", `${RUN}Overlap`, 1, 4);
    const r = await resolve(`${RUN}Overlap`);
    assert.equal(r.kind, "many", `acted at once on two site accounts: ${JSON.stringify(r)}`);
    if (r.kind !== "many") return;
    const accounts = r.choices.filter((x) => !x.accountIds);
    assert.deepEqual(new Set(accounts.map((x) => x.id)), new Set([OV1, OV2]), "each site account is a choice of its own");
    const together = r.choices.filter((x) => x.accountIds);
    assert.equal(together.length, 1, JSON.stringify(r.choices));
    assert.equal(r.choices.length, 3, "no overlap beyond the one 'together' choice");
    assert.deepEqual([...together[0]!.accountIds!].sort(), [OV1, OV2].sort());
    assert.equal(together[0]!.id, c[23], "acted under the identity that joins them");
    assert.match(together[0]!.label, /^Both site accounts: /, together[0]!.label);
    for (const a of [OV1, OV2]) assert.ok(together[0]!.label.includes(a.split(":")[0]!), `the together choice does not name ${a}: ${together[0]!.label}`);
    assert.equal(new Set(r.choices.map((x) => x.label)).size, 3, r.choices.map((x) => x.label).join(" | "));
  });

  await t.test("fix 3, the reviewer's case 2: A on Twitch, B on her own YouTube identity, a third Kick identity linked to both → asks", async () => {
    const name = `${RUN}Heron`;
    // PA chats on Twitch under the name (identity c[20]); PB under her YouTube identity (c[21]); a
    // Kick identity of that name (c[22]) is linked to both accounts (one link row per account and
    // platform: B's row for it is filed under another platform, as the reviewer's case had it).
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES
      ($1, 'twitch', $3 || 'tw', $4), ($2, 'youtube', $3 || 'yt', $5), ($1, 'kick', $3 || 'k', $6), ($2, 'twitch', $3 || 'k', $6)`,
      [PA, PB, `${RUN}heron-`, c[20], c[21], c[22]]);
    await lines(c[20]!, "twitch", name, 2, 3);
    await lines(c[21]!, "youtube", name, 1, 9);
    await lines(c[22]!, "kick", name, 1, 20);
    const r = await resolve(name);
    assert.equal(r.kind, "many", `acted at once on two site accounts: ${JSON.stringify(r)}`);
    if (r.kind !== "many") return;
    assert.equal(r.choices.length, 3, r.choices.map((x) => x.label).join(" | "));
    assert.deepEqual(new Set(r.choices.filter((x) => !x.accountIds).map((x) => x.id)), new Set([PA, PB]));
    const together = r.choices.find((x) => x.accountIds)!;
    assert.deepEqual([...together.accountIds!].sort(), [PA, PB].sort());
    // A's own line is newest: her account comes first.
    assert.equal(r.choices[0]!.id, PA, JSON.stringify(shape(r)));
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [[PA, PB]]);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [[c[20], c[21], c[22]]]);
  });

  await t.test("fix 3: one site account with several linked identities is still one person, acted on at once", async () => {
    const name = `${RUN}Starling`;
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', $2 || 'tw', $3), ($1, 'youtube', $2 || 'yt', $4)`,
      [PC, `${RUN}starling-`, c[14], c[15]]);
    await lines(c[14]!, "twitch", name, 1, 2);
    await lines(c[15]!, "youtube", name, 1, 5);
    const r = await resolve(name);
    assert.equal(r.kind, "one", JSON.stringify(r));
    if (r.kind !== "one") return;
    assert.deepEqual(r.target, { targetId: PC });
    assert.equal(r.who.tag, `@${RUN}pc`, "named as the account");
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [PC]);
  });

  await t.test("fix 3: three site accounts joined through two identities: each alone and all three together; with a namesake, still no overlap", async () => {
    // Identity X is linked to accounts PA and PB, identity Y to PB and PC.
    const name = `${RUN}Corvid`;
    // A case above that failed leaves its rows: start clean.
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [[PA, PB, PC]]);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [[c[20], c[21], c[22]]]);
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES
      ($1, 'twitch', $4 || 'a', $6), ($2, 'kick', $4 || 'b', $6), ($2, 'youtube', $5 || 'b', $7), ($3, 'kick', $5 || 'c', $7)`,
      [PA, PB, PC, `${RUN}corvid-x-`, `${RUN}corvid-y-`, c[20], c[21]]);
    await lines(c[20]!, "twitch", name, 2, 3);
    await lines(c[21]!, "youtube", name, 1, 9);
    const r = await resolve(name);
    assert.equal(r.kind, "many", JSON.stringify(r));
    if (r.kind !== "many") return;
    assert.equal(r.choices.length, 4, r.choices.map((x) => x.label).join(" | "));
    assert.deepEqual(new Set(r.choices.filter((x) => !x.accountIds).map((x) => x.id)), new Set([PA, PB, PC]));
    const together = r.choices.find((x) => x.accountIds)!;
    assert.deepEqual([...together.accountIds!].sort(), [PA, PB, PC].sort());
    assert.ok(together.id === c[20] || together.id === c[21], together.id);
    assert.match(together.label, /^All 3 site accounts: /, together.label);
    await lines(c[22]!, "kick", name, 1, 1);
    const m = await resolve(name);
    assert.equal(m.kind, "many");
    if (m.kind !== "many") return;
    assert.equal(m.choices.length, 5, m.choices.map((x) => x.label).join(" | "));
    assert.equal(new Set(m.choices.map((x) => x.id)).size, 5, "a choice listed twice");
    assert.equal(m.choices[0]!.id, c[22], "the namesake's line is newest");
  });

  await t.test("fix 2 (the lead's check): a letter newer than the database's Unicode never lands on the other person, in any order", async () => {
    // U+A7CE (new in Unicode 17.0) lowers to U+A7CF in this engine; Postgres 18 (Unicode 16.0) keeps it.
    // Two different people, one spelling each: whatever is typed, an answer of ONE is the person who
    // wrote exactly that spelling, never the other.
    const up = `${RUN}Ha\uA7CE`, low = `${RUN}Ha\uA7CF`;
    for (const [first, second] of [[up, low], [low, up]] as const) {
      await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [[c[24], c[25]]]);
      await lines(c[24]!, "twitch", first, 1, 2);
      await lines(c[25]!, "youtube", second, 1, 1);
      for (const [typed, writer] of [[first, c[24]], [second, c[25]]] as const) {
        const r = await resolve(typed);
        if (r.kind === "one") assert.deepEqual(ids(r), [writer], `typed ${JSON.stringify(typed)}: acted at once on the other person`);
        else assert.equal(r.kind, "many", `typed ${JSON.stringify(typed)}: ${JSON.stringify(r)}`);
      }
    }
    // Alone, the exact spelling still finds its person.
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id = ANY($1)`, [[c[24], c[25]]]);
    await lines(c[26]!, "kick", `${RUN}Ox\uA7CE`, 1, 1);
    assert.deepEqual(ids(await resolve(`${RUN}Ox\uA7CE`)), [c[26]]);
  });

  await t.test("a chatter linked to a site account is that account: one person, named as the account", async () => {
    const tw = `${RUN}LinkTw`;
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', $2, $3)`, [LINKED, `${RUN}tw-linked`, c[9]]);
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('native', $1, $2)`, [LINKED, c[10]]);
    await lines(c[9]!, "twitch", tw, 2, 5);
    await lines(c[10]!, "native", "Linked Person", 1, 2);
    const r = await resolve(tw);
    assert.equal(r.kind, "one", JSON.stringify(r));
    if (r.kind !== "one") return;
    assert.deepEqual(r.target, { targetId: LINKED });
    assert.equal(r.who.from, "site");
    assert.equal(r.who.name, "Linked Person");
    assert.equal(r.who.tag, `@${RUN}linked`);
    assert.ok(r.who.lastSeen && Date.now() - new Date(r.who.lastSeen).getTime() < 4 * 60_000, "the newest line of any of their identities");
  });

  await t.test("a deleted linked account is nobody: its chatter stands alone, and two chatters it linked stay two people", async () => {
    const name = `${RUN}Ghost`;
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('native', $1, $2)`, [GONE, c[11]]);
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'kick', $2, $3)`, [GONE, `${RUN}kick-gone`, c[12]]);
    await lines(c[11]!, "twitch", name, 1, 3);
    await lines(c[12]!, "kick", name, 1, 6);
    const r = await resolve(name);
    assert.equal(r.kind, "many", JSON.stringify(r));
    if (r.kind !== "many") return;
    assert.deepEqual(r.choices.map((x) => x.id), [c[11], c[12]]);
    for (const x of r.choices) assert.notEqual(x.who.from, "site", x.label);
  });
});
