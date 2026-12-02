// Link Discord / Unlink on a REAL Postgres (the replayed schema), through the one claim path
// (platformAccountLink.ts, identity mode BY HAND) and the one unlink (platformUnlink.ts):
//   • the link is the same identity-only row a sign-in through Discord leaves — no token;
//   • a RETRY of the same link is a no-op; one Discord account belongs to one site account (a second
//     account's claim is refused and changes nothing; no silent move, no merge);
//   • an account already holding another Discord account is refused;
//   • Unlink asks nothing of the chat service (a Discord link joins no stream identity), drops the
//     bridge's puppet row, and is remembered: a later SIGN-IN never links it again, linking by hand does;
//     a RESTART (a new pool) keeps that; refused while a ban runs.
// Run: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=… node --test app/lib/discordLinkClaim.db.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { claimPlatformAccount, type LinkClaim } from "./platformAccountLink.ts";
import { unlinkPlatformAccount, transactionOn, UNLINK_WHILE_BANNED } from "./platformUnlink.ts";
import { PERSON_OF_PUPPET_SQL, PUPPET_HOLDERS_SQL, SHOWN_PUPPETS_SQL } from "./discordPuppets.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;
const RUN = `dlc${process.pid}x${Date.now().toString(36)}`;
const DC = (n: number) => `7${String(process.pid).padStart(8, "0").slice(-8)}${String(n).padStart(9, "0")}`;

const byHand = (matrixId: string, id: string): LinkClaim => ({
  matrixId, platform: "discord", platformUserId: id, displayName: "Casey",
  accessToken: null, refreshToken: null, expiresAt: 0, scope: "", identityOnly: true, byHand: true,
});
const bySignIn = (matrixId: string, id: string): LinkClaim => ({ ...byHand(matrixId, id), byHand: false });

// Prod holds 6 old `stream.links` rows with platform 'discord' (checked 2026-11-11, read-only): chat lines
// relayed into stream chat 2026-05-26 … 06-04 (before the in-house ingest), keyed by a NAME, never a
// Discord id; two of those canonicals belong to site accounts. A Discord link is keyed by the
// Discord id, so it must join nothing through them, leave them as they are at unlink, and no ban or
// "both sides" join may ever key on such a name.
test("old_name_keyed_discord_rows: a link joins nothing through them, an unlink leaves them as they were, no join keys on a name", { skip }, async () => {
  const pool = new Pool({ connectionString: DB_URL, max: 4 });
  const P = `@${RUN}-old:site.test`, MOD = `@${RUN}-oldmod:site.test`;
  const CANON = `o${String(process.pid).padStart(11, "0").slice(-11)}`;
  const NAME = `${RUN}name`;
  const dc = DC(9);
  const GHOST = `@_ooye_${RUN}old:site.test`;
  const ghostPattern = "^@_ooye_[a-z0-9._=-]+:";
  const streamCalls: unknown[] = [];
  const merges: string[] = [];
  try {
    await pool.query(`INSERT INTO site.users (matrix_id, show_links) VALUES ($1, true), ($2, false)`, [P, MOD]);
    await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, $2)`, [CANON, NAME]);
    // The person's own canonical, carrying an old name-keyed Discord row (and their twitch link, as on prod).
    await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('native', $1, $3), ('discord', $2, $3), ('twitch', $4, $3)`,
      [P, NAME, CANON, `${RUN}tw`]);
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', $2, $3)`, [P, `${RUN}tw`, CANON]);
    const streamBefore = (await pool.query(`SELECT platform, platform_id, canonical FROM stream.links WHERE canonical = $1 ORDER BY 1, 2`, [CANON])).rows;

    // Link Discord: linked, with NO stream identity (the snowflake is in no stream.links row) — so the
    // callback's caller has nothing to merge, and no platform_links row is made.
    const r = await claimPlatformAccount(pool, byHand(P, dc));
    assert.deepEqual(r, { linked: true, canonicalId: null, created: true });
    if (r.linked && r.canonicalId) merges.push(r.canonicalId);
    assert.deepEqual(merges, [], "a merge would have run");
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.platform_links WHERE matrix_id = $1 AND platform = 'discord'`, [P])).rows[0].n, 0);
    assert.deepEqual((await pool.query(`SELECT platform, platform_id, canonical FROM stream.links WHERE canonical = $1 ORDER BY 1, 2`, [CANON])).rows, streamBefore,
      "the link changed the person's stream identity");
    // The NAME is no Discord id: another account claiming it as a Discord id is refused by shape at the
    // callback (discordIdentity.ts) and, at the table, a puppet row keyed by it cannot exist.
    await assert.rejects(pool.query(`INSERT INTO site.discord_puppets (discord_id, puppet_mxid) VALUES ($1, $2)`, [NAME, GHOST]), /check/i);

    // The join keys on the Discord id only: with the puppet known, a ban covers it through the link…
    await pool.query(`INSERT INTO site.discord_puppets (discord_id, puppet_mxid) VALUES ($1, $2)`, [dc, GHOST]);
    await pool.query(`INSERT INTO site.bans (matrix_id, banned_by, expires_at) VALUES ($1, $2, NULL)`, [P, MOD]);
    const holders = async () => (await pool.query(`SELECT matrix_id, puppet_mxid FROM ${PUPPET_HOLDERS_SQL} WHERE matrix_id = $2`, [ghostPattern, P])).rows;
    assert.deepEqual(await holders(), [{ matrix_id: P, puppet_mxid: GHOST }]);
    // …and a deleted account's restriction recorded on the old NAME (the stream erase records every
    // platform id of the canonical) covers no puppet: a name never equals a Discord id.
    await pool.query(`INSERT INTO stream.erased_restrictions (platform, platform_id, matrix_id, reason) VALUES ('discord', $1, $2, 'ban')`, [NAME, MOD]);
    assert.deepEqual((await pool.query(`SELECT puppet_mxid FROM ${PUPPET_HOLDERS_SQL} WHERE matrix_id = $2`, [ghostPattern, MOD])).rows, []);
    // The looks follow the holder's own switch (accountShowsLinkSql): the old unclaimed row on the
    // canonical does not bear on the one link the person made through Discord's sign-in.
    assert.deepEqual((await pool.query(SHOWN_PUPPETS_SQL, [[GHOST, P], ghostPattern])).rows.map((r) => [r.puppet_mxid, r.person]), [[GHOST, P]]);
    // Moderation does not follow consent: a mod's action on the puppet is the person's.
    assert.equal((await pool.query(PERSON_OF_PUPPET_SQL, [GHOST, ghostPattern])).rows[0]?.matrix_id, P);

    // Unlink (after the ban ends): no chat-service call, the old row stays exactly as it was, and the
    // link leaves nothing behind (no account row, no platform link, no puppet row).
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [P]);
    const res = await unlinkPlatformAccount(P, "discord", {
      query: (sql, params) => pool.query(sql, params), transaction: transactionOn(pool),
      streamUnlink: async (b) => { streamCalls.push(b); return 200; }, revoke: async () => {}, decrypt: (s) => s,
    });
    assert.deepEqual(res, { ok: true });
    assert.deepEqual(streamCalls, []);
    assert.deepEqual((await pool.query(`SELECT platform, platform_id, canonical FROM stream.links WHERE canonical = $1 ORDER BY 1, 2`, [CANON])).rows, streamBefore,
      "the unlink touched the old row (or the stream identity)");
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.accounts WHERE matrix_id = $1 AND provider = 'discord'`, [P])).rows[0].n, 0);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.discord_puppets WHERE discord_id = $1`, [dc])).rows[0].n, 0);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.platform_links WHERE matrix_id = $1 AND platform = 'twitch'`, [P])).rows[0].n, 1, "another platform's link went with it");
  } finally {
    await pool.query(`DELETE FROM stream.erased_restrictions WHERE matrix_id = ANY($1)`, [[P, MOD]]).catch(() => {});
    await pool.query(`DELETE FROM site.discord_puppets WHERE discord_id = $1 OR puppet_mxid = $2`, [dc, GHOST]).catch(() => {});
    await pool.query(`DELETE FROM site.prelink_marks WHERE matrix_id = $1`, [P]).catch(() => {});
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [P]).catch(() => {});
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [P]).catch(() => {});
    await pool.query(`DELETE FROM stream.links WHERE canonical = $1`, [CANON]).catch(() => {});
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [CANON]).catch(() => {});
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [[P, MOD]]).catch(() => {});
    await pool.end();
  }
});

test("Link Discord and Unlink on the real schema", { skip }, async (t) => {
  let pool = new Pool({ connectionString: DB_URL, max: 4 });
  const A = `@${RUN}-a:site.test`, B = `@${RUN}-b:site.test`, MOD = `@${RUN}-mod:site.test`;
  const one = DC(1), two = DC(2);
  const rows = async (id: string) => (await pool.query(
    `SELECT matrix_id, access_token, refresh_token FROM site.accounts WHERE provider = 'discord' AND provider_account_id = $1`, [id])).rows;
  const streamCalls: unknown[] = [];
  const unlink = (m: string) => unlinkPlatformAccount(m, "discord", {
    query: (sql, params) => pool.query(sql, params),
    transaction: transactionOn(pool),
    streamUnlink: async (b) => { streamCalls.push(b); return 200; },
    revoke: async () => {},
    decrypt: (s) => s,
  });
  try {
    for (const m of [A, B, MOD]) await pool.query(`INSERT INTO site.users (matrix_id) VALUES ($1)`, [m]);

    await t.test("link by hand: the identity-only row, no token; a retry is a no-op", async () => {
      assert.deepEqual(await claimPlatformAccount(pool, byHand(A, one)), { linked: true, canonicalId: null, created: true });
      assert.deepEqual(await rows(one), [{ matrix_id: A, access_token: null, refresh_token: null }]);
      assert.deepEqual(await claimPlatformAccount(pool, byHand(A, one)), { linked: true, canonicalId: null, created: false }, "retry");
      assert.equal((await rows(one)).length, 1);
    });

    await t.test("one Discord account, one site account: another account's claim is refused and changes nothing", async () => {
      const r = await claimPlatformAccount(pool, byHand(B, one));
      assert.equal(r.linked, false);
      assert.deepEqual(await rows(one), [{ matrix_id: A, access_token: null, refresh_token: null }], "moved to another account");
      assert.deepEqual(await claimPlatformAccount(pool, byHand(A, two)), { linked: false, owner: null, reason: "other_account_here" });
      assert.deepEqual(await rows(two), []);
    });

    await t.test("unlink: refused while a ban runs; then no chat-service call, the puppet row goes, and the unlink is remembered", async () => {
      await pool.query(`INSERT INTO site.discord_puppets (discord_id, puppet_mxid) VALUES ($1, $2)`, [one, `@_ooye_${RUN}:site.test`]);
      await pool.query(`INSERT INTO site.bans (matrix_id, banned_by, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [A, MOD]);
      assert.deepEqual(await unlink(A), { ok: false, status: 409, error: UNLINK_WHILE_BANNED });
      assert.equal((await rows(one)).length, 1);
      await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [A]);
      assert.deepEqual(await unlink(A), { ok: true });
      assert.deepEqual(streamCalls, [], "a Discord link has no stream identity to separate");
      assert.deepEqual(await rows(one), []);
      assert.equal((await pool.query(`SELECT 1 FROM site.discord_puppets WHERE discord_id = $1`, [one])).rows.length, 0, "the puppet row outlived the link");
      assert.deepEqual(await claimPlatformAccount(pool, bySignIn(A, one)), { linked: false, owner: null, reason: "unlinked" },
        "a sign-in through Discord linked an account its person unlinked");
    });

    await t.test("restart: a new pool still remembers the unlink; linking by hand undoes it", async () => {
      await pool.end();
      pool = new Pool({ connectionString: DB_URL, max: 4 });
      assert.equal((await claimPlatformAccount(pool, bySignIn(A, one))).linked, false);
      assert.deepEqual(await claimPlatformAccount(pool, byHand(A, one)), { linked: true, canonicalId: null, created: true });
      assert.equal((await pool.query(`SELECT 1 FROM site.prelink_marks WHERE matrix_id = $1 AND platform = 'discord'`, [A])).rows.length, 0);
      // …and a sign-in after it is the no-op it always was.
      assert.deepEqual(await claimPlatformAccount(pool, bySignIn(A, one)), { linked: true, canonicalId: null, created: false });
    });

    await t.test("a deleted account's restriction on the Discord id: nobody new may link it while it lasts", async () => {
      await pool.query(`INSERT INTO stream.erased_restrictions (platform, platform_id, matrix_id, reason) VALUES ('discord', $1, $2, 'ban')`, [two, MOD]);
      const r = await claimPlatformAccount(pool, byHand(B, two));
      assert.equal(r.linked, false);
      assert.deepEqual(await rows(two), []);
    });
  } finally {
    await pool.query(`DELETE FROM stream.erased_restrictions WHERE platform = 'discord' AND platform_id = ANY($1)`, [[one, two]]).catch(() => {});
    await pool.query(`DELETE FROM site.discord_puppets WHERE discord_id = ANY($1)`, [[one, two]]).catch(() => {});
    await pool.query(`DELETE FROM site.prelink_marks WHERE matrix_id LIKE $1`, [`@${RUN}%`]).catch(() => {});
    await pool.query(`DELETE FROM site.bans WHERE matrix_id LIKE $1`, [`@${RUN}%`]).catch(() => {});
    await pool.query(`DELETE FROM site.users WHERE matrix_id LIKE $1`, [`@${RUN}%`]).catch(() => {});
    await pool.end();
  }
});
