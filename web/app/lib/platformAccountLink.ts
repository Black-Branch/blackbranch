// The write step of linking a platform account (OAuth callback
// app/api/auth/link/[platform]/callback): store the tokens in site.accounts and,
// when the account has chatted, bind it in site.platform_links.
//
// A platform account belongs to exactly ONE site account. Both tables can say who
// holds it — site.platform_links only once the account has a stream identity,
// site.accounts from the first link — so ownership is read from BOTH, before any
// write: a claim by anyone else is refused and changes nothing (the holder's
// tokens stay theirs). Re-linking by the holder refreshes the tokens.
//
// Two first claims of one account can race with no row for either to see, and
// `FOR UPDATE` cannot lock a row that does not exist yet, so each claim takes a
// transaction-scoped advisory lock on the provider account BEFORE reading. The
// unique keys stay the backstop: the accounts upsert only updates its own
// holder's row, and a unique violation reads as "already linked".
//
// Two modes, one path. A CONNECT (the Linked accounts flow) carries the platform's tokens. An
// IDENTITY claim (`identityOnly`: a sign-in through that platform, signinPrelink.ts) carries none —
// the same rows and the same stream identity, no posting token. On top of the ownership check it
// refuses when the person unlinked that account on purpose (site.prelink_marks 'unlinked', v180) or
// already holds another account of that platform, and it never changes a row that exists (a
// connected link keeps its tokens). A CONNECT while the person holds an identity-only link of
// ANOTHER account of that platform is refused: two rows would let a token lookup pick either.
//
// Types-only pg import so `node --test` can load it; the caller passes the pool.

import type { Pool } from "pg";

export type LinkClaim = {
  matrixId: string;
  platform: string;
  platformUserId: string;
  /** Already encrypted (tokenCrypto.encToken). */
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number;
  scope: string;
  displayName: string;
  /** A sign-in's proof of the platform identity: no tokens, nothing existing is changed. */
  identityOnly?: boolean;
  /** An identity the person linked by hand (Linked accounts › Link Discord: Discord's sign-in, as
   *  that account, from this site's session) — so a deliberate unlink of it earlier is undone, as a
   *  connect undoes it; a sign-in's identity claim never undoes one. Only with identityOnly. */
  byHand?: boolean;
};

/** Why a claim was refused other than "another site account holds it" (which names the `owner`). */
export type ClaimRefusal = "unlinked" | "other_account_here";

export type LinkResult =
  | { linked: true; canonicalId: string | null; created?: boolean }
  | { linked: false; owner: string | null; reason?: ClaimRefusal };

/** A site.accounts row (alias `a`) that holds no posting token: an identity linked by a sign-in.
 *  The ONE predicate — stream.place rows hold no token either, but are type 'atproto'. */
export const IDENTITY_ONLY_SQL = "(a.type = 'oauth' AND a.access_token IS NULL)";

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "23505";

/** Lock order: `link:<provider>:<account>` and nothing else. */
/** Who else holds a platform account: another site account (an OAuth row or a platform link), or a
 *  deleted account that left it under a ban or an open case (stream.erased_restrictions, v154 — a
 *  new account must not take over a restricted id; a timeout's record ends when the timeout does,
 *  v156). $1 platform, $2 platform id, $3 the claimant.
 *  The caller answers every one the same way ("already linked"), so nothing says it is a ban. */
export const HELD_BY_OTHER_SQL = `SELECT matrix_id FROM site.accounts
        WHERE provider = $1 AND provider_account_id = $2 AND matrix_id <> $3
       UNION ALL
       SELECT matrix_id FROM site.platform_links
        WHERE platform = $1 AND platform_id = $2 AND matrix_id <> $3
       UNION ALL
       SELECT matrix_id FROM stream.erased_restrictions
        WHERE platform = $1 AND platform_id = $2 AND (expires_at IS NULL OR expires_at > NOW())
       LIMIT 1`;

/** Bind a platform account's stream identity (its stream.links canonical, if it has one yet) to the
 *  site account in site.platform_links, inside the caller's transaction and lock. The one place a link
 *  reads both link tables: a connect here, and "Link Patreon" (subscriptions/patreon.ts), whose
 *  earlier credits went to the Patreon user's identity. Returns the canonical, or null (none yet). */
export async function bindStreamIdentity(
  client: { query: <R extends object>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> },
  matrixId: string, platform: string, platformUserId: string,
): Promise<string | null> {
  const stream = await client.query<{ canonical: string }>(
    `SELECT canonical FROM stream.links WHERE platform = $1 AND platform_id = $2 LIMIT 1`,
    [platform, platformUserId],
  );
  const canonicalId = stream.rows[0]?.canonical ?? null;
  if (canonicalId) {
    await client.query(
      `INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (matrix_id, platform) DO UPDATE SET
         platform_id  = EXCLUDED.platform_id,
         canonical_id = EXCLUDED.canonical_id`,
      [matrixId, platform, platformUserId, canonicalId],
    );
  }
  return canonicalId;
}

export async function claimPlatformAccount(pool: Pick<Pool, "connect">, c: LinkClaim): Promise<LinkResult> {
  const client = await pool.connect();
  let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`link:${c.platform}:${c.platformUserId}`]);

    const held = await client.query<{ matrix_id: string }>(HELD_BY_OTHER_SQL, [c.platform, c.platformUserId, c.matrixId]);
    const owner = held.rows[0]?.matrix_id;
    if (owner) {
      await client.query("ROLLBACK");
      return { linked: false, owner };
    }

    const refusal = await refusalFor(client, c);
    if (refusal) {
      await client.query("ROLLBACK");
      return { linked: false, owner: null, reason: refusal };
    }

    if (c.identityOnly) return await claimIdentity(client, c);

    const stored = await client.query(
      `INSERT INTO site.accounts
         (matrix_id, type, provider, provider_account_id,
          access_token, refresh_token, expires_at, token_type, scope,
          linked_at, account_display_name)
       VALUES ($1, 'oauth', $2, $3, $4, $5, $6, 'Bearer', $7, now(), $8)
       ON CONFLICT (provider, provider_account_id) DO UPDATE SET
         access_token          = EXCLUDED.access_token,
         refresh_token         = EXCLUDED.refresh_token,
         expires_at            = EXCLUDED.expires_at,
         scope                 = EXCLUDED.scope,
         linked_at             = now(),
         account_display_name  = EXCLUDED.account_display_name,
         refresh_failed_at     = NULL
       WHERE site.accounts.matrix_id = EXCLUDED.matrix_id`,
      [c.matrixId, c.platform, c.platformUserId, c.accessToken, c.refreshToken, c.expiresAt, c.scope, c.displayName],
    );
    if (stored.rowCount === 0) {
      // Held by someone else after all (a writer outside this lock): never take it.
      await client.query("ROLLBACK");
      return { linked: false, owner: null };
    }

    // Bridge to the stream identity. No row yet = never chatted on this platform;
    // the binding is made when they first do.
    const canonicalId = await bindStreamIdentity(client, c.matrixId, c.platform, c.platformUserId);

    // Linked by hand: a deliberate unlink of THIS account is undone, and a sign-in's refusals for
    // this platform no longer apply.
    await client.query(
      `DELETE FROM site.prelink_marks WHERE matrix_id = $1 AND platform = $2 AND (platform_id = $3 OR kind <> 'unlinked')`,
      [c.matrixId, c.platform, c.platformUserId],
    );

    await client.query("COMMIT");
    return { linked: true, canonicalId };
  } catch (e) {
    await client.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
    if (isUniqueViolation(e)) return { linked: false, owner: null };
    throw e;
  } finally {
    client.release(rollbackErr);
  }
}

type Client = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> };

/** The refusals besides another holder, read under the claim's lock. */
async function refusalFor(client: Client, c: LinkClaim): Promise<ClaimRefusal | null> {
  if (c.identityOnly) {
    const { rows } = await client.query(
      `SELECT 'unlinked' AS r FROM site.prelink_marks
        WHERE matrix_id = $1 AND platform = $2 AND platform_id = $3 AND kind = 'unlinked' AND NOT $4::boolean
       UNION ALL
       SELECT 'other_account_here' FROM site.accounts
        WHERE matrix_id = $1 AND provider = $2 AND provider_account_id <> $3
       UNION ALL
       SELECT 'other_account_here' FROM site.platform_links
        WHERE matrix_id = $1 AND platform = $2 AND platform_id <> $3
       LIMIT 1`,
      [c.matrixId, c.platform, c.platformUserId, c.byHand === true],
    );
    return (rows[0]?.r as ClaimRefusal | undefined) ?? null;
  }
  const { rows } = await client.query(
    `SELECT 1 AS one FROM site.accounts a
      WHERE a.matrix_id = $1 AND a.provider = $2 AND a.provider_account_id <> $3 AND ${IDENTITY_ONLY_SQL}
      LIMIT 1`,
    [c.matrixId, c.platform, c.platformUserId],
  );
  return rows.length ? "other_account_here" : null;
}

/** The identity claim's writes, inside the caller's transaction: insert what is missing, change
 *  nothing that exists, COMMIT. `created`: this call made the stream-identity binding (or, with no
 *  stream identity yet, the account row) — the caller merges identities only then. */
async function claimIdentity(client: Client, c: LinkClaim): Promise<LinkResult> {
  const stored = await client.query(
    `INSERT INTO site.accounts (matrix_id, type, provider, provider_account_id, linked_at, account_display_name)
     VALUES ($1, 'oauth', $2, $3, now(), $4)
     ON CONFLICT (provider, provider_account_id) DO NOTHING`,
    [c.matrixId, c.platform, c.platformUserId, c.displayName],
  );
  const stream = await client.query(
    `SELECT canonical FROM stream.links WHERE platform = $1 AND platform_id = $2 LIMIT 1`,
    [c.platform, c.platformUserId],
  );
  const canonicalId = (stream.rows[0]?.canonical as string | undefined) ?? null;
  let bound = false;
  if (canonicalId) {
    const b = await client.query(
      `INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [c.matrixId, c.platform, c.platformUserId, canonicalId],
    );
    bound = (b.rowCount ?? 0) > 0;
  }
  // A sign-in's refusals for this platform no longer apply; linked by hand, a deliberate unlink of
  // THIS account is undone too (as a connect undoes it).
  await client.query(
    `DELETE FROM site.prelink_marks WHERE matrix_id = $1 AND platform = $2 AND (kind <> 'unlinked' OR ($4::boolean AND platform_id = $3))`,
    [c.matrixId, c.platform, c.platformUserId, c.byHand === true],
  );
  await client.query("COMMIT");
  return { linked: true, canonicalId, created: canonicalId ? bound : (stored.rowCount ?? 0) > 0 };
}
