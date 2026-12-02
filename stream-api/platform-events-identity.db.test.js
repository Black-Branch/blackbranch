// A ban made ON a platform (site.platform_mod_events, v197) and a purge's list (site.platform_purge_items)
// follow the person through an identity merge and leave nothing of them behind after "Delete my
// account" (task 112 fix round), against a REAL Postgres.
//   • merge: the losing canonical's events belong to the survivor (an open offer follows the person,
//     so Ban everywhere bans the real person, not a deleted canonical); a purge list for the loser
//     carries on for the survivor;
//   • erase: the rule for kept rows (account-erase.js): a kept row points at the one erased-person
//     row and keeps no name and no platform id. The events stay (Mod history keeps its record) but
//     name nobody and are never offered; the purge lists for the account and its identities go.
// Fixtures are scoped to ids beginning `e112e` and platform ids beginning `pi-`.
// Run: SQL_PARSE_DATABASE_URL=… node --test platform-events-identity.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createIdentity } = require('./identity');
const { createAccountErase, ERASED_CANONICAL } = require('./account-erase');
const { serially } = require('./testlib/db-serial.js');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const quiet = { log() {}, warn() {}, error() {} };
const hush = (fn) => { const w = console.warn; const l = console.log; console.warn = () => {}; console.log = () => {}; return Promise.resolve().then(fn).finally(() => { console.warn = w; console.log = l; }); };

test('a platform\'s ban and a purge list follow a merge, and keep nothing of a deleted person', async (t) => {
  if (!URL) {
    assert.ok(!process.env.CI, 'SQL_PARSE_DATABASE_URL must be set in CI — this gate must not skip itself there');
    t.skip('SQL_PARSE_DATABASE_URL not set');
    return;
  }
  const pool = new Pool({ connectionString: URL });
  const [S, V, E] = ['e112e0000001', 'e112e0000002', 'e112e0000003'];
  const MODACC = '@pi-kmod:site.test', KM = 'e112e0000004', OTHER = 'e112e0000005';
  const ACCOUNT = '@pi-gone:site.test';
  const B1 = '0e112000-0000-4000-8000-000000000001', B2 = '0e112000-0000-4000-8000-000000000002', B3 = '0e112000-0000-4000-8000-000000000003';
  const clean = () => serially(pool, async () => {
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id IN ($1, $2, $3, $4, $5) OR platform_user_id LIKE 'pi-%' OR username = 'pellgone'`, [S, V, E, KM, OTHER]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id IN ($1, $2)`, [KM, OTHER]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [MODACC]);
    await pool.query(`DELETE FROM stream.links WHERE platform_id IN ('pi-k4', 'pi-k5')`);
    await pool.query(`DELETE FROM stream.user_stats WHERE user_id IN ($1, $2)`, [KM, OTHER]);
    await pool.query(`DELETE FROM stream.nameidx WHERE canonical IN ($1, $2)`, [KM, OTHER]);
    await pool.query(`DELETE FROM stream.users WHERE id IN ($1, $2)`, [KM, OTHER]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [MODACC]);
    await pool.query(`DELETE FROM site.platform_purge_items WHERE batch_id IN ($1, $2, $3)`, [B1, B2, B3]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id IN ($1, $2, $3)`, [S, V, E]);
    await pool.query(`DELETE FROM stream.chat_log WHERE user_id IN ($1, $2, $3)`, [S, V, E]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [ACCOUNT]);
    await pool.query(`DELETE FROM stream.links WHERE canonical IN ($1, $2, $3) OR platform_id LIKE 'pi-%' OR platform_id = $4`, [S, V, E, ACCOUNT]);
    await pool.query(`DELETE FROM stream.user_stats WHERE user_id IN ($1, $2, $3)`, [S, V, E]);
    await pool.query(`DELETE FROM stream.users WHERE id IN ($1, $2, $3)`, [S, V, E]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [ACCOUNT]);
  });
  await clean();
  t.after(async () => { await clean(); await pool.end(); });

  for (const id of [S, V, E]) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Pell')`, [id]);
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('kick', 'pi-k1', $1), ('twitch', 'pi-t2', $2), ('twitch', 'pi-t3', $3)`, [S, V, E]);
  for (let i = 0; i < 3; i++) await pool.query(`INSERT INTO stream.chat_log (user_id, platform, username, message) VALUES ($1, 'kick', 'Pell', 'a made-up line')`, [S]);
  await pool.query(`INSERT INTO stream.user_stats (user_id, name, activity) VALUES ($1, 'Pell', 50), ($2, 'Pell', 0)`, [S, V]);
  const event = async (c, pid, kind) => {
    const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ($1, $2, 'platform:twitch') RETURNING id`, [`platform_${kind}`, c]);
    await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, username, mod_log_id) VALUES ('twitch', $1, $2, $3, 'pellgone', $4)`, [kind, pid, c, m.rows[0].id]);
  };

  // Merge: the loser V's Twitch ban and its purge list belong to the survivor S.
  await event(V, 'pi-t2', 'ban');
  await pool.query(`INSERT INTO site.platform_purge_items (batch_id, platform, message_id, target_id) VALUES ($1, 'youtube', 'LCC.pi-1', $2)`, [B1, V]);
  const identity = createIdentity({ pool, requestAggregateRefresh: () => {} });
  const out = await hush(() => identity.mergeCanonicals([S, V]));
  assert.equal(out.survivor, S, 'precondition: the busier identity survives');
  const ev = await pool.query(`SELECT canonical_id FROM site.platform_mod_events WHERE platform_user_id = 'pi-t2'`);
  assert.deepEqual(ev.rows.map((r) => r.canonical_id), [S], 'the platform\'s ban still names the merged-away canonical (Ban everywhere would ban nobody)');
  const items = await pool.query(`SELECT target_id FROM site.platform_purge_items WHERE batch_id = $1`, [B1]);
  assert.deepEqual(items.rows.map((r) => r.target_id), [S], 'the purge list still names the merged-away canonical');

  // Erase: an account whose identity E a platform banned (and that was on a purge list, by the
  // identity and by the account) is deleted.
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Gone')`, [ACCOUNT]);
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'twitch', 'pi-t3', $2)`, [ACCOUNT, E]);
  await event(E, 'pi-t3', 'ban');
  await pool.query(`INSERT INTO site.platform_purge_items (batch_id, platform, message_id, target_id) VALUES ($1, 'youtube', 'LCC.pi-2', $2), ($3, 'kick', 'pi-msg', $4)`, [B2, E, B3, ACCOUNT]);
  const memory = { forget: async () => ({ deleted: 0 }) };
  const ae = createAccountErase({ pool, memory, identity, log: quiet });
  await ae.erase(ACCOUNT);
  const left = await pool.query(`SELECT canonical_id, platform_user_id, username, answered_at IS NOT NULL AS closed FROM site.platform_mod_events WHERE mod_log_id IN (SELECT id FROM site.mod_log WHERE target_id = $1)`, [E]);
  assert.equal(left.rows.length, 1, 'the platform\'s record (Mod history keeps it) was deleted outright');
  assert.deepEqual(left.rows[0], { canonical_id: ERASED_CANONICAL, platform_user_id: null, username: null, closed: true },
    'a kept row of a deleted person names them, keeps their platform id, or stays offered');
  const lists = await pool.query(`SELECT target_id FROM site.platform_purge_items WHERE batch_id IN ($1, $2)`, [B2, B3]);
  assert.deepEqual(lists.rows, [], 'a purge list still names the deleted person');
  assert.equal(Number((await pool.query(`SELECT count(*)::int AS n FROM site.platform_mod_events WHERE username = 'pellgone' AND canonical_id = $1`, [E])).rows[0].n), 0);
  // A second erase changes nothing (idempotent).
  await ae.erase(ACCOUNT);

  // Second fix round, finding 2: the deleted person as the one who DID a ban on Kick. Their Kick
  // identity's id and name on someone else's event go; the event itself (and Mod history's record of
  // it) stays, naming the platform only.
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Kmod')`, [MODACC]);
  for (const id of [KM, OTHER]) await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'Pell')`, [id]);
  await pool.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('kick', 'pi-k4', $1), ('kick', 'pi-k5', $2)`, [KM, OTHER]);
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'kick', 'pi-k4', $2)`, [MODACC, KM]);
  const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('platform_ban', $1, 'platform:kick') RETURNING id`, [OTHER]);
  await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, username, by_platform_user_id, by_name, mod_log_id)
                    VALUES ('kick', 'ban', 'pi-k5', $1, 'pellother', 'pi-k4', 'kmodname', $2)`, [OTHER, m.rows[0].id]);
  // Third round: Kick sometimes names who did it with no id. A name-only row on Kick whose name is
  // one the site holds for the deleted person's own Kick identity goes; another person's name-only
  // row on Kick, and the same name on another platform, stay.
  await pool.query(`INSERT INTO stream.nameidx (name_lower, canonical) VALUES ('kmodname', $1)`, [KM]);
  const nameOnly = async (platform, byName) => Number((await pool.query(
    `INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, username, by_name, mod_log_id)
     VALUES ($1, 'ban', 'pi-x', $2, 'pellother', $3, $4) RETURNING id`, [platform, OTHER, byName, m.rows[0].id])).rows[0].id);
  const theirs = await nameOnly('kick', 'KModName');
  const someoneElse = await nameOnly('kick', 'otherkick');
  const otherPlatform = await nameOnly('youtube', 'KModName');
  // A Twitch moderator with the same id on another platform is someone else: kept.
  await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, username, by_platform_user_id, by_name, mod_log_id)
                    VALUES ('twitch', 'ban', 'pi-t5', $1, 'pellother', 'pi-k4', 'someoneelse', $2)`, [OTHER, m.rows[0].id]);
  for (let pass = 1; pass <= 2; pass++) {
    await ae.erase(MODACC);
    const by = await pool.query(`SELECT platform, canonical_id, username, by_platform_user_id, by_name FROM site.platform_mod_events WHERE canonical_id = $1 AND platform_user_id <> 'pi-x' ORDER BY platform`, [OTHER]);
    assert.deepEqual(by.rows, [
      { platform: 'kick', canonical_id: OTHER, username: 'pellother', by_platform_user_id: null, by_name: null },
      { platform: 'twitch', canonical_id: OTHER, username: 'pellother', by_platform_user_id: 'pi-k4', by_name: 'someoneelse' },
    ], `erase ${pass}: the deleted person who did a ban on Kick is still named on it`);
    const names = await pool.query(`SELECT id, by_name FROM site.platform_mod_events WHERE id = ANY($1) ORDER BY id`, [[theirs, someoneElse, otherPlatform]]);
    assert.deepEqual(names.rows.map((r) => r.by_name), [null, 'otherkick', 'KModName'],
      `erase ${pass}: a name-only row naming the deleted Kick moderator kept the name (or another's was cleared)`);
    const rec = await pool.query(`SELECT reason FROM site.mod_log WHERE id = $1`, [m.rows[0].id]);
    assert.equal(rec.rows[0].reason, null, 'the Mod history row carries a copy of the name');
  }
});
