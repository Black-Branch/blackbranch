// What a Discord link joins (discordPuppets.ts), against a real Postgres built by the migration chain:
// the reconciler feed's ban coverage of a person's bridge puppet, the consent-gated looks, the
// mod-action resolution, and the refresh that records what the bridge names. Every write is rolled back.
//
// Run locally against a throwaway database built by the chain (never the prod DATABASE_URL):
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/discordPuppets.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { buildDesiredFeed, type FeedEnv } from "./community/desiredServer.ts";
import { OWN_PUPPET_KNOWN_SQL, PERSON_OF_PUPPET_SQL, puppetLooks, recordPuppets, refreshPuppets, SHOWN_PUPPETS_SQL, type PuppetDeps } from "./discordPuppets.ts";
import { bridgeMatchers } from "./discordSender.ts";
import { noOptOutSql } from "./linkConsent.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const GHOST = bridgeMatchers("_ooye_{{.Username}}", "{{or .Nick .GlobalName .Username}}").ghostPattern!;
const site = (name: string) => `@dpup-${name}:example.test`;
const puppet = (name: string) => `@_ooye_dpup${name}:example.test`;
const ENV: FeedEnv = {
  serverName: "example.test", serviceUserId: site("service"), readerUserId: null, hubRoomId: null,
  streamerId: null, botIds: [], sources: ["stripe"], putBack: true, retentionCapDays: 365, bridgeAccounts: [], ghostPattern: GHOST,
};

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (!DB_URL) {
    assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
    t.skip("SQL_PARSE_DATABASE_URL not set");
    return null;
  }
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  return db;
}

/** A site account, optionally with a Discord link (identity only, as Link Discord leaves it) and the
 *  bridge's puppet for that Discord id. */
async function person(db: Client, name: string, o: { discord?: string; puppetOf?: string; showLinks?: boolean } = {}) {
  await db.query(`INSERT INTO site.users (matrix_id, display_name, show_links) VALUES ($1, $2, $3)`, [site(name), `Site ${name}`, o.showLinks ?? false]);
  if (o.discord) {
    await db.query(`INSERT INTO site.accounts (matrix_id, type, provider, provider_account_id, account_display_name) VALUES ($1, 'oauth', 'discord', $2, $3)`,
      [site(name), o.discord, `dc-${name}`]);
  }
  if (o.discord && o.puppetOf) await db.query(`INSERT INTO site.discord_puppets (discord_id, puppet_mxid) VALUES ($1, $2)`, [o.discord, o.puppetOf]);
}
const ban = (db: Client, who: string, until: string | null) =>
  db.query(`INSERT INTO site.bans (matrix_id, banned_by, expires_at) VALUES ($1, $2, $3::timestamptz)`, [site(who), site("mod"), until]);

test("a_site_ban_covers_the_puppet: a person's ban and timeout reach their bridge puppet in the reconciler's feed; nobody else's", async (t) => {
  const db = await connect(t);
  if (!db) return;
  try {
    await db.query("BEGIN");
    await db.query(`INSERT INTO site.users (matrix_id, is_mod) VALUES ($1, true)`, [site("mod")]);
    await person(db, "banned", { discord: "400000000000000001", puppetOf: puppet("banned") });
    await person(db, "quiet", { discord: "400000000000000002", puppetOf: puppet("quiet") });
    await person(db, "free", { discord: "400000000000000003", puppetOf: puppet("free") });
    // The bridge fact alone names nobody: a puppet row with no link is not covered by anyone's ban.
    await db.query(`INSERT INTO site.discord_puppets (discord_id, puppet_mxid) VALUES ('400000000000000004', $1)`, [puppet("stray")]);
    // A row the site would not call a ghost (a real person's account) is never covered, even if a door named it.
    await person(db, "real");
    await person(db, "liar", { discord: "400000000000000005" });
    await db.query(`INSERT INTO site.discord_puppets (discord_id, puppet_mxid) VALUES ('400000000000000005', $1)`, [site("real")]);
    await ban(db, "banned", null);
    await ban(db, "quiet", new Date(Date.now() + 3_600_000).toISOString());
    await ban(db, "liar", null);

    const feed = await buildDesiredFeed(db, ENV);
    const mine = (s: string) => s.includes("dpup");
    assert.deepEqual(feed.banned.filter(mine), [puppet("banned"), site("banned"), site("liar")].sort());
    assert.deepEqual(feed.timedOut.filter((x) => mine(x.userId)).map((x) => x.userId), [puppet("quiet"), site("quiet")].sort());
    assert.equal(feed.timedOut.find((x) => x.userId === puppet("quiet"))!.until, feed.timedOut.find((x) => x.userId === site("quiet"))!.until,
      "the puppet's timeout ends when the person's does");
    assert.ok(!feed.banned.includes(site("real")), "a door's answer never bans a real account");

    // The bridge module off: no ghost pattern, so no puppet is covered (and nothing else changes).
    const off = await buildDesiredFeed(db, { ...ENV, ghostPattern: null });
    assert.deepEqual(off.banned.filter(mine), [site("banned"), site("liar")]);

    // unlink: the link row goes (platformUnlink refuses while a ban runs; here the ban has ended first).
    await db.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [site("quiet")]);
    await db.query(`DELETE FROM site.accounts WHERE matrix_id = $1 AND provider = 'discord'`, [site("banned")]);
    const after = await buildDesiredFeed(db, ENV);
    assert.deepEqual(after.banned.filter(mine), [site("banned"), site("liar")], "no link, no join");
    assert.deepEqual(after.timedOut.filter((x) => mine(x.userId)), []);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("a_deleted_account_keeps_its_puppet_banned: the restriction its deletion left on the Discord id still covers the puppet", async (t) => {
  const db = await connect(t);
  if (!db) return;
  try {
    await db.query("BEGIN");
    await db.query(`INSERT INTO site.users (matrix_id, is_mod) VALUES ($1, true)`, [site("mod")]);
    await person(db, "gone", { discord: "400000000000000011", puppetOf: puppet("gone") });
    await ban(db, "gone", null);
    // What the deletion leaves: the account erased (its links deleted), its site ban kept, the restriction on its ids.
    await db.query(`INSERT INTO stream.erased_restrictions (platform, platform_id, matrix_id, reason) VALUES ('discord', '400000000000000011', $1, 'ban')`, [site("gone")]);
    await db.query(`DELETE FROM site.accounts WHERE matrix_id = $1`, [site("gone")]);
    await db.query(`UPDATE site.users SET deleted_at = now() WHERE matrix_id = $1`, [site("gone")]);
    const feed = await buildDesiredFeed(db, ENV);
    assert.ok(feed.banned.includes(puppet("gone")), "deleting the account never frees the puppet");
    // The restriction ended (a mod lifted the ban): the puppet goes free with the account.
    await db.query(`UPDATE stream.erased_restrictions SET expires_at = now() - interval '1 minute' WHERE platform = 'discord' AND platform_id = '400000000000000011'`);
    await db.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [site("gone")]);
    assert.ok(!(await buildDesiredFeed(db, ENV)).banned.includes(puppet("gone")));
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("looks_follow_consent: a puppet wears the person only while THE PERSON shows their links — unclaimed rows on the canonical and another account's choice do not bear on it; a mod action resolves either way", async (t) => {
  const db = await connect(t);
  if (!db) return;
  try {
    await db.query("BEGIN");
    await person(db, "shown", { discord: "400000000000000021", puppetOf: puppet("shown"), showLinks: true });
    await person(db, "hidden", { discord: "400000000000000022", puppetOf: puppet("hidden"), showLinks: false });
    const ask = async (ids: string[]) => puppetLooks(ids, (await db.query(SHOWN_PUPPETS_SQL, [ids, GHOST])).rows);
    const all = [puppet("shown"), puppet("hidden"), site("shown"), site("hidden"), puppet("nobody")];
    assert.deepEqual(await ask(all), {
      [puppet("shown")]: { a: site("shown"), n: "Site shown" },
      [site("shown")]: { d: puppet("shown") },
    });
    // The owner's shape on prod: the person's canonical carries UNCLAIMED legacy rows (name-keyed
    // twitch/youtube, a streamplace row) that no site account ever linked. The canonical-wide rule
    // reads that as "not every account linked" and hid the look; the Discord look shows none of those
    // identities — only the one link the person made through Discord's own sign-in — so it follows the
    // holder's own switch (accountShowsLinkSql).
    await db.query(`INSERT INTO stream.users (id, name) VALUES ('dpup00000001', 'dpup')`);
    await db.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('native', $1, 'dpup00000001'),
      ('twitch', 'dpup-legacy-name', 'dpup00000001'), ('youtube', 'dpup-legacy-yt', 'dpup00000001'), ('streamplace', 'dpup-legacy-sp', 'dpup00000001')`, [site("shown")]);
    const shownOnly = { [puppet("shown")]: { a: site("shown"), n: "Site shown" }, [site("shown")]: { d: puppet("shown") } };
    assert.deepEqual(await ask(all), shownOnly, "unclaimed legacy rows on the canonical hid the person's own Discord link");
    // Another site account on the SAME canonical that hides its links: nothing of that account (nor of
    // the canonical) is shown by this look, so its choice does not bear on it.
    await person(db, "other", { showLinks: false });
    await db.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', 'dpup-legacy-name', 'dpup00000001')`, [site("other")]);
    assert.deepEqual(await ask([...all, site("other")]), shownOnly, "the other account is exposed, or its choice silenced this one's");
    // The person's own row knows whether the bridge has met them (the Linked accounts words).
    const known = async (m: string) => (await db.query(OWN_PUPPET_KNOWN_SQL, [m, GHOST])).rows[0].known;
    assert.equal(await known(site("shown")), true);
    await person(db, "unmet", { discord: "400000000000000023", showLinks: true });
    assert.equal(await known(site("unmet")), false, "a link the bridge has not met yet");
    assert.equal(await known(site("other")), false, "no Discord link at all");
    assert.equal((await db.query(OWN_PUPPET_KNOWN_SQL, [site("shown"), null])).rows[0].known, false, "the bridge module off");
    // The holder's own switch off: nothing.
    await db.query(`UPDATE site.users SET show_links = false WHERE matrix_id = $1`, [site("shown")]);
    assert.deepEqual(await ask(all), {}, "the look ignored the holder's own switch");
    await db.query(`UPDATE site.users SET show_links = true WHERE matrix_id = $1`, [site("shown")]);
    // The canonical-wide rule itself is unchanged for its readers: that canonical stays hidden there.
    assert.equal((await db.query(`SELECT ${noOptOutSql("'dpup00000001'")} AS ok`)).rows[0].ok, false);
    // Moderation is not consent-gated: both puppets resolve to their person; a stray or a non-ghost does not.
    const of = async (m: string) => (await db.query(PERSON_OF_PUPPET_SQL, [m, GHOST])).rows[0]?.matrix_id ?? null;
    assert.equal(await of(puppet("shown")), site("shown"));
    assert.equal(await of(puppet("hidden")), site("hidden"));
    assert.equal(await of(puppet("nobody")), null);
    assert.equal(await of(site("shown")), null);
    assert.equal((await db.query(PERSON_OF_PUPPET_SQL, [puppet("shown"), null])).rows.length, 0, "the bridge module off: nobody");
    // A deleted person is nobody's puppet to act on.
    await db.query(`UPDATE site.users SET deleted_at = now() WHERE matrix_id = $1`, [site("hidden")]);
    assert.equal(await of(puppet("hidden")), null);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("new_puppet_of_a_banned_person_asks_a_run: a NEW puppet for someone whose ban runs asks the reconciler at once; an unchanged one, or an unbanned person's, does not", async (t) => {
  const db = await connect(t);
  if (!db) return;
  try {
    await db.query("BEGIN");
    await db.query(`INSERT INTO site.users (matrix_id, is_mod) VALUES ($1, true)`, [site("mod")]);
    await person(db, "bannedlate", { discord: "400000000000000041" });
    await person(db, "fine", { discord: "400000000000000042" });
    await ban(db, "bannedlate", null);
    let runs = 0;
    const deps = (answer: { userId: string; mxid: string }[]): PuppetDeps => ({
      query: (sql, params) => db.query(sql, params), askSims: async () => answer, ghostPattern: GHOST,
      reconcile: async () => { runs++; },
    });
    await recordPuppets(["400000000000000042"], deps([{ userId: "400000000000000042", mxid: puppet("fine") }]));
    assert.equal(runs, 0, "nobody banned: no run asked");
    await recordPuppets(["400000000000000041"], deps([{ userId: "400000000000000041", mxid: puppet("bannedlate") }]));
    assert.equal(runs, 1, "a banned person's new puppet waited for the timer");
    // retry: the same answer again is no new puppet — no second run.
    await recordPuppets(["400000000000000041"], deps([{ userId: "400000000000000041", mxid: puppet("bannedlate") }]));
    assert.equal(runs, 1);
    // A timeout is the same site.bans row with an end: a timed-out person's new puppet asks a run too.
    await person(db, "quiet", { discord: "400000000000000043" });
    await ban(db, "quiet", new Date(Date.now() + 3_600_000).toISOString());
    await recordPuppets(["400000000000000043"], deps([{ userId: "400000000000000043", mxid: puppet("quiet") }]));
    assert.equal(runs, 2, "a timed-out person's new puppet waited for the timer");
    // An ENDED timeout is no reason to ask.
    await person(db, "served", { discord: "400000000000000044" });
    await ban(db, "served", new Date(Date.now() - 60_000).toISOString());
    await recordPuppets(["400000000000000044"], deps([{ userId: "400000000000000044", mxid: puppet("served") }]));
    assert.equal(runs, 2);
    // The other holder: a deleted, banned account whose deletion restricted the Discord id (no link row
    // any more). The bridge meets that Discord user for the first time → a run at once.
    await person(db, "gone");
    await ban(db, "gone", null);
    await db.query(`INSERT INTO stream.erased_restrictions (platform, platform_id, matrix_id, reason) VALUES ('discord', '400000000000000045', $1, 'ban')`, [site("gone")]);
    await db.query(`UPDATE site.users SET deleted_at = now() WHERE matrix_id = $1`, [site("gone")]);
    await recordPuppets(["400000000000000045"], deps([{ userId: "400000000000000045", mxid: puppet("gone") }]));
    assert.equal(runs, 3, "a deleted banned account's new puppet waited for the timer");
    // A reconcile that fails never fails the read.
    const failing: PuppetDeps = { ...deps([{ userId: "400000000000000041", mxid: puppet("bannedlate2") }]), reconcile: async () => { throw new Error("host down"); } };
    assert.equal(await recordPuppets(["400000000000000041"], failing), 1);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

test("refresh_records_what_the_bridge_names: only linked ids are asked, only ghosts are kept, a retry and a restart change nothing", async (t) => {
  const db = await connect(t);
  if (!db) return;
  try {
    await db.query("BEGIN");
    await person(db, "linked", { discord: "400000000000000031" });
    await person(db, "later", { discord: "400000000000000032" });
    await person(db, "liar", { discord: "400000000000000033" });
    const asked: string[][] = [];
    const deps = (answer: { userId: string; mxid: string }[] | null): PuppetDeps => ({
      query: (sql, params) => db.query(sql, params),
      askSims: async (ids) => { asked.push([...ids].sort()); return answer; },
      ghostPattern: GHOST,
    });
    const named = [
      { userId: "400000000000000031", mxid: puppet("linked") },
      { userId: "400000000000000033", mxid: site("real") }, // not a ghost: never recorded
      { userId: "400000000000000099", mxid: puppet("notasked") }, // not asked: never recorded
    ];
    const mine = async () => (await db.query(`SELECT discord_id, puppet_mxid FROM site.discord_puppets WHERE discord_id LIKE '4000000000000000%' ORDER BY 1`)).rows;
    assert.equal(await refreshPuppets(deps(named)), 1);
    assert.deepEqual(asked.at(-1)!.filter((x) => x.startsWith("4000")), ["400000000000000031", "400000000000000032", "400000000000000033"]);
    assert.deepEqual(await mine(), [{ discord_id: "400000000000000031", puppet_mxid: puppet("linked") }]);
    // The bridge unreachable: nothing changes, nothing thrown.
    assert.equal(await refreshPuppets(deps(null)), null);
    assert.deepEqual(await mine(), [{ discord_id: "400000000000000031", puppet_mxid: puppet("linked") }]);
    // retry / restart: the next pass asks only for the ids still unknown (a fresh one is a day old later), and records the late one.
    assert.equal(await refreshPuppets(deps([{ userId: "400000000000000032", mxid: puppet("later") }])), 1);
    assert.ok(!asked.at(-1)!.includes("400000000000000031"), "a puppet read today is not asked again");
    assert.deepEqual((await mine()).map((r) => r.discord_id), ["400000000000000031", "400000000000000032"]);
    // The module off: nothing is asked at all.
    const before = asked.length;
    assert.equal(await refreshPuppets({ ...deps(named), ghostPattern: null }), null);
    assert.equal(await recordPuppets(["400000000000000031"], { ...deps(named), ghostPattern: null }), null);
    assert.equal(asked.length, before);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
