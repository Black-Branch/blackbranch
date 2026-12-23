// Unlinking a platform account from a site account (Linked Accounts → Unlink; DELETE
// /api/account-links). SERVER ONLY; dependency-free so `node --test` can load it — the route hands
// it the pool and the calls.
//
// Linking MERGES the platform account's stream identity into the person's (stream-api
// mergeCanonicals). Removing only our rows (site.accounts, site.platform_links) left that merge in
// place: the unlinked account's chat, support and stats kept adding to the person, polls, pronouns
// and the first-message badge stayed shared, and when ANOTHER site account later linked the same
// platform account, its merge folded two different people into one. stream-api's
// POST /identity/unlink undoes the merge for that one platform account: a fresh identity, which
// carries any open mark or ban (identity.js).
//
// ORDER, and why:
//   1. stream-api's unlink FIRST. Its ownership check reads site.platform_links, so the row must
//      still be there. If the call fails (stream-api down, a 5xx, no answer) NOTHING is removed and
//      the person is told to try again (503): our rows gone with the merge in place is the bug
//      this exists to fix, and it could never be retried.
//   2. Then the provider revoke and our rows, as before.
// Before either: refused (409) while a site ban runs — the ban follows the platform account through
// its link, and an unlink would let it chat on site again (A3-01).
// stream-api's 404 (the platform account never chatted — no identity to separate) and 409 (its
// identity is not tied to THIS account, so there is no merge of ours to undo) are answers, not
// failures: the unlink goes on, so a person can always take back their grant.
import { isLockTimeout, lockTimeoutSql, LOCK_WAIT_MS } from "./lockWait.ts";

export type UnlinkQuery = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export type UnlinkDeps = {
  query: UnlinkQuery;
  /** Run `fn` in one database transaction (transactionOn below for a pg pool). */
  transaction: <T>(fn: (q: UnlinkQuery) => Promise<T>) => Promise<T>;
  /** POST /identity/unlink on stream-api; the HTTP status, or a throw when there was no answer. */
  streamUnlink: (body: { matrixId: string; platform: string; platformId: string }) => Promise<number>;
  /** Revoke the grant at the provider (best effort; never throws). */
  revoke: (platform: string, tokens: { access: string | null; refresh: string | null }) => Promise<void>;
  decrypt: (stored: string | null) => string | null;
  /** Under the removals' locks: is this unlink still wanted? false = overtaken (a re-link), nothing removed. */
  stillWanted?: (q: UnlinkQuery) => Promise<boolean>;
  /** Remove the subscription records held through this link, in the removals' transaction and before
   *  its `link:` locks: it takes the viewer's billing lock, which comes first (subscriptions/state.ts). */
  releaseRecords?: (q: UnlinkQuery) => Promise<void>;
  /** The caller asked unlinkRefusal ITSELF before it wrote anything, and this is an unlink it accepted
   *  (Patreon's mark, subscriptions/patreon.ts): not asked again, so a ban placed after acceptance never
   *  leaves it half done (stream-api carries an active ban onto the identity it separates). */
  refusalAsked?: true;
};

export type UnlinkResult = { ok: true } | { ok: false; status: 409 | 503; error: string };

/** What a person is told when they try to unlink while a site ban (or timeout) runs.
 *  @test-only exported so platformUnlink.test.ts pins the exact words; unlinkPlatformAccount (this
 *  file) answers with it. */
export const UNLINK_WHILE_BANNED = "You can unlink this account when your ban ends.";

/** After a `gone (id)` CTE of removed platform account ids: mark each 'unlinked' ($1 person, $2 platform). */
const UNLINKED_MARK_SQL = `INSERT INTO site.prelink_marks (matrix_id, platform, platform_id, kind)
     SELECT DISTINCT $1::text, $2::text, id, 'unlinked' FROM gone
     ON CONFLICT (matrix_id, platform, platform_id) DO UPDATE SET kind = 'unlinked', marked_at = now()`;

/** The bridge puppet row of this person's Discord link ($1), unless a live restriction a deleted
 *  account left still names that Discord id. Also run by the account deletion (accountDeletion.ts). */
export const DROP_PUPPET_SQL = `DELETE FROM site.discord_puppets p USING site.accounts a
   WHERE a.matrix_id = $1 AND a.provider = 'discord' AND p.discord_id = a.provider_account_id
     AND NOT EXISTS (SELECT 1 FROM stream.erased_restrictions r
                      WHERE r.platform = 'discord' AND r.platform_id = p.discord_id
                        AND (r.expires_at IS NULL OR r.expires_at > now()))`;

/** The platform account's own id on that platform, for the stream-side unlink: the identity link
 *  (site.platform_links) when it exists, else the OAuth row's account id (linked, maybe never bound). */
async function platformAccountId(matrixId: string, platform: string, query: UnlinkQuery): Promise<string | null> {
  const { rows } = await query(
    `SELECT id FROM (
       SELECT platform_id AS id, 0 AS src FROM site.platform_links WHERE matrix_id = $1 AND platform = $2
       UNION ALL
       SELECT provider_account_id AS id, 1 AS src FROM site.accounts
        WHERE matrix_id = $1 AND provider = $2 AND type IN ('oauth', 'atproto')
     ) ids ORDER BY src LIMIT 1`,
    [matrixId, platform],
  );
  const id = rows[0]?.id;
  return typeof id === "string" && id !== "" ? id : null;
}

const RETRY: UnlinkResult = { ok: false, status: 503, error: "Couldn't unlink right now — nothing was changed. Try again in a moment." };

/** What refuses an unlink before anything changes, or null. Not while a site ban runs: the ban holds
 *  the account's platform ids through these links (stream-api ban-hold.js); unlinking would put the
 *  platform account on a fresh identity the ban does not name, and its lines would reach site chat
 *  again. An unreadable ban refuses too (503), never reads as "not banned". A caller that writes
 *  something before the unlink (Patreon's mark, subscriptions/patreon.ts) asks this first. */
export async function unlinkRefusal(matrixId: string, query: UnlinkQuery): Promise<UnlinkResult | null> {
  try {
    const banned = (await query(
      `SELECT 1 AS one FROM site.bans WHERE matrix_id = $1 AND (expires_at IS NULL OR expires_at > now()) LIMIT 1`, [matrixId])).rows.length > 0;
    return banned ? { ok: false, status: 409, error: UNLINK_WHILE_BANNED } : null;
  } catch {
    return RETRY;
  }
}

export async function unlinkPlatformAccount(matrixId: string, platform: string, deps: UnlinkDeps): Promise<UnlinkResult> {
  const retry = RETRY;

  // 0. Refused before anything changes (unlinkRefusal: a ban) — unless the caller already asked it.
  if (!deps.refusalAsked) {
    const refused = await unlinkRefusal(matrixId, deps.query);
    if (refused) return refused;
  }

  // 1. Separate the stream identity while the link row still proves ownership. A Discord link joins
  //    no stream identity (ADR 0158: what it joins is the bridge's puppet, below), so there is
  //    nothing to separate and the chat service is not asked.
  const platformId = platform === "discord" ? null : await platformAccountId(matrixId, platform, deps.query);
  if (platformId) {
    let status: number;
    try {
      status = await deps.streamUnlink({ matrixId, platform, platformId });
    } catch {
      return retry;
    }
    if (status === 409) {
      console.warn(`[account-links] stream identity of ${platform}:${platformId} is not tied to ${matrixId}; unlinking the site rows only`);
    } else if (!(status >= 200 && status < 300) && status !== 404) {
      return retry;
    }
  }

  // 2. Revoke the grant AT THE PROVIDER before deleting our copy — otherwise the authorization stays
  //    listed in the person's provider account. Best effort; the privacy policy promises unlink = revoke.
  const { rows: tok } = await deps.query(
    `SELECT access_token, refresh_token FROM site.accounts
     WHERE matrix_id = $1 AND provider = $2 AND type = 'oauth' LIMIT 1`,
    [matrixId, platform],
  );
  if (tok[0]) {
    await deps.revoke(platform, {
      access: deps.decrypt((tok[0].access_token as string | null) ?? null),
      refresh: deps.decrypt((tok[0].refresh_token as string | null) ?? null),
    });
  }

  // stream.place: drop the ATProto DPoP session (keyed by DID) too.
  if (platform === "streamplace") {
    await deps.query(
      `DELETE FROM site.atproto_sessions WHERE did IN (
         SELECT provider_account_id FROM site.accounts
         WHERE matrix_id = $1 AND provider = 'streamplace')`,
      [matrixId],
    );
  }

  // The removals, in ONE transaction under the claim's own per-account lock
  // (platformAccountLink.ts `link:<platform>:<account>`): a sign-in linking the same account at the
  // same moment either finishes first (and this removes what it found) or waits and then reads the
  // mark — it can never link the account back after the unlink answered.
  // Its lock wait is bounded (transactionOn, lockWait.ts): a holder past the bound leaves nothing
  // removed, and the unlink is answered the existing "try again" (Patreon's: "under way", its loop
  // finishes it — subscriptions/patreon.ts).
  const removed = await deps.transaction(async (q): Promise<{ overtaken: true } | void> => {
    await deps.releaseRecords?.(q);
    const { rows: held } = await q(
      `SELECT provider_account_id AS id FROM site.accounts WHERE matrix_id = $1 AND provider = $2 AND type IN ('oauth', 'atproto')
       UNION SELECT platform_id FROM site.platform_links WHERE matrix_id = $1 AND platform = $2
       ORDER BY 1`,
      [matrixId, platform],
    );
    for (const { id } of held) {
      await q(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`link:${platform}:${String(id)}`]);
    }
    // A caller whose unlink can be overtaken (a re-link meanwhile) says whether it is still wanted.
    if (deps.stillWanted && !(await deps.stillWanted(q))) return { overtaken: true };
    // Discord: the site stops holding the bridge's account for this Discord id — unless a deleted
    // account's restriction still names it (then it is that restriction's, discordPuppets.ts).
    if (platform === "discord") await q(DROP_PUPPET_SQL, [matrixId]);
    // Each removed account is remembered as unlinked ON PURPOSE (site.prelink_marks, v180): a later
    // sign-in through that platform never links it again; linking it by hand does.
    await q(
      `WITH gone AS (
         DELETE FROM site.accounts WHERE matrix_id = $1 AND provider = $2 AND type IN ('oauth', 'atproto')
         RETURNING provider_account_id AS id)
       ${UNLINKED_MARK_SQL}`,
      [matrixId, platform],
    );
    // The missing site.platform_links row also ends the shown link: the one consent predicate needs
    // every platform account on a canonical to be live-linked (config/public-id.mjs noOptOutSql).
    await q(
      `WITH gone AS (DELETE FROM site.platform_links WHERE matrix_id = $1 AND platform = $2 RETURNING platform_id AS id)
       ${UNLINKED_MARK_SQL}`,
      [matrixId, platform],
    );
  }).catch((e: unknown) => { if (isLockTimeout(e)) return "busy" as const; throw e; });
  if (removed === "busy") return retry;
  if (removed && removed.overtaken) return { ok: false, status: 409, error: "Linked again meanwhile — nothing was unlinked." };
  return { ok: true };
}

/** `UnlinkDeps.transaction` on a pg pool: BEGIN … COMMIT on one client, ROLLBACK on a throw. Its lock
 *  waits are bounded (lockWait.ts): a wait that runs out throws 55P03 with nothing written, and that
 *  connection is destroyed, never returned mid-transaction. `lockWaitMs` @test-only a test shortens it. */
export function transactionOn(pool: { connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<unknown>; release: (err?: Error) => void }> }, lockWaitMs: number = LOCK_WAIT_MS) {
  return async <T,>(fn: (q: UnlinkQuery) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
    try {
      await client.query("BEGIN");
      await client.query(lockTimeoutSql(lockWaitMs));
      const out = await fn((sql, params) => client.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
      if (isLockTimeout(e)) rollbackErr ??= e as Error;
      throw e;
    } finally {
      client.release(rollbackErr);
    }
  };
}
