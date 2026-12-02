import { NATIVE_SQL } from "./nativePlatform.ts";
// A canonical stream id (12 hex — stream.users.id, the identity a platform
// chatter resolves to) versus a matrix id (a site account). The two are not
// interchangeable, and handing one where the other is expected fails only at
// the database: awarding upvote points to a platform message's AUTHOR — a
// canonical id read from stream.chat_log.user_id — as if it were a matrix id
// violates `coin_earn_stream_matrix_id_fkey`, and linked people are silently
// owed points.
//
// The query is injected so the rule is testable without the pg pool (the same
// reason chatIdentity's tests mirror its policy).

const CANONICAL_RE = /^[0-9a-f]{12}$/i;

export type LinkQuery = (
  sql: string, params: unknown[]
) => Promise<{ rows: { matrix_id: string }[] }>;

/**
 * EVERY site account a canonical id belongs to — [] for an unlinked chatter
 * (no account — nothing keyed on matrix_id can be written for them). A matrix
 * id passes straight through as [id].
 *
 * Two places tie a canonical to an account, and both are read:
 *   - site.platform_links — identity linking (a platform account linked to a
 *     site account), listed first;
 *   - stream.links on the site's own platform — the account's OWN canonical,
 *     the one its native chat is logged under (and that native chat frames
 *     carry publicly). Reading only platform_links made an owner who never
 *     linked a platform account look like an unlinked chatter to the
 *     moderation ceiling.
 *
 * A failed lookup THROWS: use this where "unlinked" would grant something
 * (the moderation ceiling), so an outage can never read as "not the owner".
 */
export async function linkedMatrixIds(id: string, query: LinkQuery): Promise<string[]> {
  if (!CANONICAL_RE.test(id)) return [id];
  const { rows } = await query(
    `SELECT matrix_id FROM (
       SELECT matrix_id, 0 AS src FROM site.platform_links WHERE canonical_id = $1
       UNION ALL
       SELECT platform_id AS matrix_id, 1 AS src FROM stream.links
        WHERE platform IN ${NATIVE_SQL} AND canonical = $1
     ) ids ORDER BY src`,
    [id.toLowerCase()]
  );
  return [...new Set(rows.map((r) => r.matrix_id).filter((m): m is string => typeof m === "string" && m !== ""))];
}

/**
 * The one account to credit for a canonical (the first linkedMatrixIds finds),
 * for callers where unlinked means "skip": never throws, a lookup hiccup reads
 * as "unlinked".
 */
export async function matrixIdForCanonical(id: string, query: LinkQuery): Promise<string | null> {
  return linkedMatrixIds(id, query).then((ids) => ids[0] ?? null, () => null);
}

/**
 * The site accounts a mod action on `id` lands on, in a stable order: every account linkedMatrixIds
 * finds for a canonical ([] for a platform-only chatter), or the matrix id itself. THE one expansion
 * the ban/unban and purge routes share — a canonical two accounts are linked to is one person (a
 * link is proof), so acting on an arbitrary one of them would leave the other chatting. Throws on a
 * failed read (the routes answer 503): read as "unlinked", it would narrow the action.
 */
export async function siteAccountsOf(id: string, query: LinkQuery): Promise<string[]> {
  return [...await linkedMatrixIds(id, query)].sort();
}

/**
 * The canonicals linked to the site account `$1` at this moment — the reverse of linkedMatrixIds,
 * read from the same two link tables. A FROM item (`FROM ${ACCOUNT_CANONICALS_SQL}`, alias `linked`,
 * column `canonical`) for the statements that write an account's ban, timeout or unban onto its
 * canonicals in the same statement (community/accountBans.ts, community/unbans.ts,
 * community/modTimeout.ts): a canonical's standing is its own mod_log rows
 * (config/canonical-standing.mjs), so a site action reaches the canonicals linked when it is taken,
 * and a later link rewrites nothing.
 */
export const ACCOUNT_CANONICALS_SQL = `(
    SELECT canonical_id AS canonical FROM site.platform_links WHERE matrix_id = $1
    UNION
    SELECT canonical FROM stream.links WHERE platform IN ${NATIVE_SQL} AND platform_id = $1
  ) linked`;

/** The canonicals linked to any of the site accounts in the text[] parameter `p` (both link tables):
 *  a FROM item, column `c`. */
export const accountsCanonicalsSql = (p: string) => `(
    SELECT canonical_id AS c FROM site.platform_links WHERE matrix_id = ANY(${p}::text[])
    UNION
    SELECT canonical FROM stream.links WHERE platform IN ${NATIVE_SQL} AND platform_id = ANY(${p}::text[])
  )`;

/** The site accounts linked to any of the canonicals in the text[] parameter `p` (both link tables):
 *  a FROM item, column `m`. */
export const canonicalsAccountsSql = (p: string) => `(
    SELECT matrix_id AS m FROM site.platform_links WHERE canonical_id = ANY(${p}::text[])
    UNION
    SELECT platform_id FROM stream.links WHERE platform IN ${NATIVE_SQL} AND canonical = ANY(${p}::text[])
  )`;

/** The platforms of the identities linked to the site accounts in `$1` (text[]) that a live site
 *  account OUTSIDE them also holds — what an action on those accounts alone also lands on (its
 *  standing, and with purge on its lines; task 112). An identity is named by the platform accounts
 *  it holds (stream.links, and the link rows that tie it to an account). Column `platform`. */
export const SHARED_IDENTITY_PLATFORMS_SQL = `
  WITH shared AS (
    SELECT mine.c FROM ${accountsCanonicalsSql("$1")} mine
     WHERE EXISTS (SELECT 1 FROM ${canonicalsAccountsSql("ARRAY[mine.c]")} o
                     JOIN site.users u ON u.matrix_id = o.m AND u.deleted_at IS NULL
                    WHERE NOT (o.m = ANY($1::text[])))
  )
  SELECT lower(l.platform) AS platform FROM shared JOIN stream.links l ON l.canonical = shared.c WHERE l.platform NOT IN ${NATIVE_SQL}
  UNION
  SELECT lower(pl.platform) FROM shared JOIN site.platform_links pl ON pl.canonical_id = shared.c`;

