// What moderators do with a ban made ON a platform (platformEvents.ts, task 112), against a real
// throwaway Postgres: the real SQL over the rows stream-api writes (site.platform_mod_events and its
// site.mod_log record; stream-api/platform-events.db.test.js proves the writing).
//   • a ban there (or YouTube's by-author removal) is OFFERED, one line per person naming every
//     platform; a timeout or an unban there offers nothing;
//   • never offered: the owner, Staff or a moderator here (the ceiling); a person banned here already;
//   • it waits: an offer nobody answered is still there hours later; it goes when a moderator
//     dismisses it (one Mod history row, platform_ban_dismissed, naming who), when the site acts on
//     the person (a ban, timeout or unban here after it), or when the platform lifts it;
//   • what each platform reported, for the card: the newest per platform; an ended timeout and an
//     unban there show nothing.
// Made-up people only.
// Run (never the prod DATABASE_URL):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/lib/platformEvents.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { openOffers, dismissOffers, platformStates } from "./platformEvents.ts";
import { checkModerationCeiling } from "./modCeiling.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

const RUN = `pe${process.pid}x${Date.now().toString(36)}`;
const hex = (n: number) => `e2${(process.pid % 0xffff).toString(16).padStart(4, "0")}${n.toString(16).padStart(6, "0")}`;
const acct = (local: string) => `@${RUN}${local}:site.test`;

test("a ban made on a platform is offered to moderators, waits, and goes when answered — real Postgres", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const q = (sql: string, params: unknown[]) => pool.query(sql, params);
  const C = Array.from({ length: 13 }, (_, i) => hex(i + 1));
  const MOD = acct("mod"), OWNER = acct("owner"), STAFF = acct("staff"), FAN = acct("fan"), BANNED = acct("banned");
  const accounts = [MOD, OWNER, STAFF, FAN, BANNED];
  const clean = async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE target_platform_id LIKE $1`, [`${RUN}%`]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1) OR target_id = ANY($2) OR performed_by = ANY($2)`, [C, accounts]);
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = ANY($1)`, [accounts]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [accounts]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [accounts]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  for (const [i, c] of C.entries()) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $2)`, [c, `Chatter${i + 1}`]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_mod, is_admin, is_staff) VALUES
    ($1, 'Mo', true, false, false), ($2, 'Owner', false, true, false), ($3, 'Stef', false, false, true),
    ($4, 'Fenn', false, false, false), ($5, 'Barr', false, false, false)`, accounts);
  const link = (m: string, c: string, platform: string) => pool.query(
    `INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, $2, $3, $4)`, [m, platform, `${RUN}${c}`, c]);
  await link(MOD, C[2]!, "twitch"); await link(OWNER, C[3]!, "twitch"); await link(STAFF, C[4]!, "kick");
  await link(FAN, C[5]!, "twitch"); await link(BANNED, C[6]!, "twitch");
  await pool.query(`INSERT INTO site.bans (matrix_id, banned_by, expires_at) VALUES ($1, $2, NULL)`, [BANNED, MOD]);

  /** A platform's event as stream-api writes it: the Mod history row, then the event pointing at it. */
  const event = async (c: string, platform: string, kind: string, o: { by?: string; ago?: string; secs?: number } = {}) => {
    const ago = o.ago ?? "0 seconds";
    const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ($1, $2, $3, now() - $4::interval) RETURNING id`,
      [`platform_${kind}`, c, `platform:${platform}`, ago]);
    const e = await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, username, by_name, duration_seconds, expires_at, created_at, mod_log_id)
      VALUES ($1, $2, $3, $4, 'login', $5, $6, CASE WHEN $6::int IS NULL THEN NULL ELSE now() - $7::interval + make_interval(secs => $6::int) END, now() - $7::interval, $8) RETURNING id`,
      [platform, kind, `${RUN}${c}`, c, o.by ?? null, o.secs ?? null, ago, m.rows[0].id]);
    return Number(e.rows[0].id);
  };
  const offered = async () => (await openOffers(q)).offers.filter((o) => C.includes(o.canonicalId));
  const names = async () => (await offered()).map((o) => `${o.name}:${o.platforms.map((p) => `${p.platform}/${p.kind}`).join("+")}`);

  // A chatter banned on Twitch, then on Kick: ONE line naming both. Kick says who did it.
  await event(C[0]!, "twitch", "ban", { ago: "3 hours" });
  await event(C[0]!, "kick", "ban", { by: "Gadget", ago: "2 hours" });
  // A YouTube removal is offered too (YouTube does not say ban, timeout or hide).
  await event(C[1]!, "youtube", "removed");
  // Never offered: a moderator, the owner, Staff (the ceiling); a person banned here already.
  await event(C[2]!, "twitch", "ban"); await event(C[3]!, "twitch", "ban"); await event(C[4]!, "kick", "ban"); await event(C[6]!, "twitch", "ban");
  // A linked fan: offered under their site name, with their account to open the card on.
  await event(C[5]!, "twitch", "ban");
  // A timeout there offers nothing; an unban there offers nothing.
  await event(C[7]!, "twitch", "timeout", { secs: 600 });
  await event(C[8]!, "kick", "unban");
  assert.deepEqual(await names(), ["Fenn:twitch/ban", "Chatter2:youtube/removed", "Chatter1:twitch/ban+kick/ban"],
    "offered: one line per person, newest first; nobody above the ceiling, nobody banned here, no timeout or unban");
  // A chatter with no site account the site banned BEFORE (the identity's own record), then banned on
  // Twitch: banned here already, never offered.
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('ban', $1, $2)`, [C[12]!, MOD]);
  await event(C[12]!, "twitch", "ban");
  assert.ok(!(await names()).some((n) => n.startsWith("Chatter13:")), "a chatter banned here by their own record was offered");
  const fenn = (await offered())[0]!;
  assert.equal(fenn.matrixId, FAN);
  assert.equal((await offered())[2]!.platforms[1]!.byName, "Gadget");

  // It waits: three hours later the Twitch ban is still offered (nothing expires it during a stream).
  // Dismiss: gone, with ONE Mod history row naming the moderator and both platforms' events.
  assert.equal(await dismissOffers(q, C[0]!, MOD), 2);
  assert.equal(await dismissOffers(q, C[0]!, MOD), 0, "a second Dismiss finds nothing open");
  const dismissed = await pool.query(`SELECT action, performed_by, reason FROM site.mod_log WHERE target_id = $1 AND action = 'platform_ban_dismissed'`, [C[0]!]);
  assert.equal(dismissed.rows.length, 1);
  assert.equal(dismissed.rows[0].performed_by, MOD);
  assert.match(String(dismissed.rows[0].reason), /^twitch #\d+, kick #\d+$/);
  assert.deepEqual(await names(), ["Fenn:twitch/ban", "Chatter2:youtube/removed"]);
  const kept = await pool.query(`SELECT count(*)::int AS n FROM site.mod_log WHERE target_id = $1 AND action LIKE 'platform_%'`, [C[0]!]);
  assert.equal(kept.rows[0].n, 3, "both platforms' records stay in Mod history beside the Dismiss");

  // The site acts on the person after the platform did (Ban everywhere is the ordinary ban: its
  // mod-log row on the account): the offer is answered.
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('ban', $1, $2)`, [FAN, MOD]);
  assert.deepEqual(await names(), ["Chatter2:youtube/removed"]);

  // The platform lifts it: the offer goes.
  await event(C[9]!, "kick", "ban");
  assert.ok((await names()).some((n) => n.startsWith("Chatter10:")));
  await event(C[9]!, "kick", "unban");
  assert.ok(!(await names()).some((n) => n.startsWith("Chatter10:")), "an unban there ends the offer");

  // The card's states: the newest per platform; an ended timeout and an unban show nothing.
  await event(C[11]!, "twitch", "timeout", { secs: 60, ago: "5 minutes" });
  await event(C[11]!, "kick", "ban", { by: "Gadget" });
  const states = await platformStates(q, C[11]!);
  assert.deepEqual(states.map((s) => [s.platform, s.kind, s.byName]), [["kick", "ban", "Gadget"]]);
  assert.deepEqual((await platformStates(q, C[7]!)).map((s) => s.kind), ["timeout"], "a running timeout there is shown");
  assert.deepEqual((await platformStates(q, FAN)).map((s) => [s.platform, s.kind]), [["twitch", "ban"]], "a site account: every identity linked to it");
  assert.deepEqual(await platformStates(q, C[9]!), [], "an unban there leaves nothing to show");

  // The poll stays cheap after a year of events (lead, task 112 finishing): an event the site has
  // answered (it acted on the person afterwards) or the platform lifted is stamped answered once and
  // never looked at again; one nobody answered stays open; Mod history keeps every row regardless.
  const openSet = async () => (await pool.query(
    `SELECT canonical_id FROM site.platform_mod_events
      WHERE canonical_id = ANY($1) AND dismissed_at IS NULL AND answered_at IS NULL AND kind IN ('ban', 'removed')
      ORDER BY id`, [C])).rows.map((r) => String(r.canonical_id));
  await offered();
  assert.deepEqual(await openSet(), [C[1]!, C[2]!, C[3]!, C[4]!, C[6]!, C[12]!, C[11]!],
    "answered (Fenn: a site ban after; Chatter10: lifted there) are stamped; the unanswered stay open (the ceiling and a ban here are asked each poll: they can change)");
  assert.deepEqual(await names(), ["Chatter12:kick/ban", "Chatter2:youtube/removed"], "what a moderator sees did not change");
  const history = await pool.query(`SELECT count(*)::int AS n FROM site.mod_log WHERE target_id = ANY($1) AND action LIKE 'platform_%'`, [C]);
  assert.equal(history.rows[0].n, 16, "every platform's record stays in Mod history");
  // An answer is final: a later site unban of Fenn never brings the offer back.
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('unban', $1, $2)`, [FAN, MOD]);
  assert.deepEqual(await names(), ["Chatter12:kick/ban", "Chatter2:youtube/removed"]);
  // Dismiss closes only what is open: an answered event is not listed in the Dismiss row.
  await event(C[10]!, "twitch", "ban");
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('timeout', $1, $2)`, [C[10]!, MOD]);
  await offered();
  await event(C[10]!, "kick", "ban");
  assert.equal(await dismissOffers(q, C[10]!, MOD), 1, "Dismiss counted an event the site had already answered");
});

// ── Fix round (review of d8c0f98a..5f9a6272) ─────────────────────────────────
test("fix round: the card after a site unban there; identity read through both link tables; answered by time; who Ban everywhere reaches; the true count; old offers leave", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  const q = (sql: string, params: unknown[]) => pool.query(sql, params);
  const F = (n: number) => `e3${(process.pid % 0xffff).toString(16).padStart(4, "0")}${n.toString(16).padStart(6, "0")}`;
  const C = Array.from({ length: 40 }, (_, i) => F(i + 1));
  const A = (local: string) => `@${RUN}f${local}:site.test`;
  const MODX = A("modx"), FANX = A("fanx"), TWIN1 = A("twin1"), TWIN2 = A("twin2");
  const accounts = [MODX, FANX, TWIN1, TWIN2];
  const clean = async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE target_platform_id LIKE $1`, [`${RUN}f%`]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1) OR target_id = ANY($2)`, [C, accounts]);
    await pool.query(`DELETE FROM stream.links WHERE canonical = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = ANY($1)`, [accounts]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [accounts]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  for (const [i, c] of C.entries()) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $2)`, [c, `Fix${i + 1}`]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_mod) VALUES ($1, 'Moxie', true), ($2, 'Fable', false), ($3, 'Twin', false), ($4, 'Twin', false)`, accounts);
  const event = async (c: string, platform: string, kind: string, o: { ago?: string; pid?: string } = {}) => {
    const ago = o.ago ?? "0 seconds";
    const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ($1, $2, $3, now() - $4::interval) RETURNING id`,
      [`platform_${kind}`, c, `platform:${platform}`, ago]);
    await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, username, created_at, mod_log_id)
      VALUES ($1, $2, $3, $4, 'login', now() - $5::interval, $6)`, [platform, kind, o.pid ?? `${RUN}f${c}`, c, ago, m.rows[0].id]);
  };
  const mine = async () => {
    const r = await openOffers(q);
    return { ...r, offers: r.offers.filter((o) => C.includes(o.canonicalId)) };
  };

  // Finding 2: a site unban that went through there lifts what the card says (Twitch sends no unban;
  // Kick's unban comes back as the site's echo and is never recorded).
  await event(C[0]!, "kick", "ban", { ago: "10 minutes" });
  await event(C[1]!, "twitch", "ban", { ago: "10 minutes" });
  assert.deepEqual((await platformStates(q, C[0]!)).map((s) => s.kind), ["ban"], "precondition");
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok)
    VALUES ('unban', 'kick', '@m:site.test', $1, $2, true), ('unban', 'twitch', '@m:site.test', $3, $4, true)`, [C[0], `${RUN}f${C[0]}`, C[1], `${RUN}f${C[1]}`]);
  assert.deepEqual(await platformStates(q, C[0]!), [], "Kick: the card says banned there after the site lifted it there");
  assert.deepEqual(await platformStates(q, C[1]!), [], "Twitch: the card says banned there after the site lifted it there");
  // A site unban that FAILED there lifts nothing.
  await event(C[2]!, "twitch", "ban", { ago: "10 minutes" });
  await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, target_platform_id, ok) VALUES ('unban', 'twitch', '@m:site.test', $1, $2, false)`, [C[2], `${RUN}f${C[2]}`]);
  assert.deepEqual((await platformStates(q, C[2]!)).map((s) => s.kind), ["ban"]);

  // Finding 3: a moderator linked ONLY through stream.links (the site's own platform) is never offered;
  // a fan linked only that way is offered on their account, under their site name.
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('native', $1, $2), ('native', $3, $4)`, [MODX, C[3], FANX, C[4]]);
  await event(C[3]!, "twitch", "ban");
  await event(C[4]!, "twitch", "ban");
  let r = await mine();
  assert.ok(!r.offers.some((o) => o.canonicalId === C[3]), "a moderator linked through stream.links was offered up for a ban");
  const fan = r.offers.find((o) => o.canonicalId === C[4]);
  assert.equal(fan?.matrixId, FANX, "the offer does not open on the account linked through stream.links");
  assert.equal(fan?.name, "Fable", "the offer does not show the site name of an account linked through stream.links");
  // Nobody is shown an offer they cannot clear: every offer shown passes the real ceiling for a plain
  // moderator (the strictest caller), decided for the whole list in the query, before its 20.
  for (const o of (await openOffers(q)).offers) {
    assert.equal(await checkModerationCeiling(MODX, o.canonicalId, q as never), null, `an offer a moderator cannot clear was shown: ${o.canonicalId}`);
  }

  // Finding 5: a site action AFTER the platform's event answers it by time, even when its row was
  // written before the event's (the record waits 20 s for the echo).
  await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, created_at) VALUES ('timeout', $1, '@m:site.test', now())`, [C[5]]);
  await event(C[5]!, "twitch", "ban", { ago: "5 seconds" });
  assert.ok(!(await mine()).offers.some((o) => o.canonicalId === C[5]), "a site timeout 5 s after the platform's ban did not answer it");

  // Finding 6: an identity two site accounts share: the offer names both (Ban everywhere reaches both).
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'kick', $2, $3), ($4, 'youtube', $5, $3)`,
    [TWIN1, `${RUN}fk-twin`, C[6], TWIN2, `${RUN}fy-twin`]);
  await event(C[6]!, "kick", "ban");
  const twin = (await mine()).offers.find((o) => o.canonicalId === C[6]);
  assert.deepEqual(twin?.accounts?.map((a) => a.id).sort(), [TWIN1, TWIN2].sort(), "the offer does not say Ban everywhere reaches two site accounts");

  // Finding 7: the count is every open person, not the 20 shown.
  for (let i = 10; i < 35; i++) await event(C[i]!, "twitch", "ban");
  r = await mine();
  assert.equal(r.offers.length <= 20, true);
  assert.ok(r.total >= 25 + 3, `the count stopped at the list's 20 (${r.total})`);
  // An offer leaves the bar 7 days after the platform's event, stamped (no stream lasts 7 days, so
  // never during the stream it happened in); one from yesterday stays.
  await event(C[35]!, "twitch", "ban", { ago: "8 days" });
  await event(C[37]!, "twitch", "ban", { ago: "29 hours" });
  r = await mine();
  assert.ok(!r.offers.some((o) => o.canonicalId === C[35]), "an offer from 8 days ago is still on the bar");
  const stamped = await pool.query(`SELECT canonical_id, answered_at IS NOT NULL AS s FROM site.platform_mod_events WHERE canonical_id = ANY($1) ORDER BY canonical_id`, [[C[35], C[37]]]);
  assert.deepEqual(stamped.rows.map((x) => x.s), [true, false], "an expired offer is not stamped (the poll keeps walking it), or a recent one was");
  const history = await pool.query(`SELECT count(*)::int AS n FROM site.mod_log WHERE target_id = $1 AND action = 'platform_ban'`, [C[35]]);
  assert.equal(history.rows[0].n, 1, "Mod history keeps the expired one");
});

test("the moderators' poll asks the database a fixed number of times, however many offers are open", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 2 });
  let n = 0;
  const q = (sql: string, params: unknown[]) => { n++; return pool.query(sql, params); };
  const C = Array.from({ length: 20 }, (_, i) => `e5${(process.pid % 0xffff).toString(16).padStart(4, "0")}${i.toString(16).padStart(6, "0")}`);
  const clean = async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1)`, [C]);
    await pool.query(`DELETE FROM stream.users WHERE id = ANY($1)`, [C]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  for (const c of C) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Poll')`, [c]);
  const counts: number[] = [];
  let made = 0;
  for (const want of [0, 1, 20]) {
    for (; made < want; made++) {
      const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('platform_ban', $1, 'platform:twitch') RETURNING id`, [C[made]]);
      await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, mod_log_id) VALUES ('twitch', 'ban', $1, $2, $3)`, [`${RUN}poll${made}`, C[made], m.rows[0].id]);
    }
    n = 0;
    await openOffers(q);
    counts.push(n);
  }
  assert.deepEqual(counts, [2, 2, 2], `queries per poll at 0, 1 and 20 open offers: ${counts.join(", ")}`);
});
