// One person's stored links for one platform (site.accounts rows), and the ONE order they are
// tried in. A site account can hold two links for a platform (the unique key is the platform
// account), so "the" link is a choice: callers take a row from this order and then ask for THAT
// row's token (platformTokens.getAccessToken's account), never a lookup of their own.
//
// Relative imports only: node --test loads this with no "@/" alias.

export type LinkRow = { accountId: string; scope: string | null; refreshFailed: boolean; linkedAt: number;
  /** Linked by a sign-in, no posting token yet (platformAccountLink.ts IDENTITY_ONLY_SQL). */
  identityOnly?: boolean };

/** `prefer` first (the configured channel's own account, when the caller has one), then links that
 *  still sign in, then the newest link, then by account id, so every process picks the same row. */
export function orderLinks(rows: readonly LinkRow[], prefer: string | null = null): LinkRow[] {
  return [...rows].sort((a, b) =>
    Number(b.accountId === prefer) - Number(a.accountId === prefer)
    || Number(a.refreshFailed) - Number(b.refreshFailed)
    || b.linkedAt - a.linkedAt
    || (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0));
}

/** Whether a stored scope grant (space- or comma-separated) includes `needed`. */
export function grants(scope: string | null, needed: string): boolean {
  return !!scope && scope.split(/[\s,]+/).includes(needed);
}
