// Deactivate a person's Matrix account, with erase, and remove its sign-in links — the Matrix half
// of "Delete my account".
// SERVER ONLY.
//
// Through the homeserver's account server (MAS) admin API, as this site's own confidential
// client with the `urn:mas:admin` scope (client_credentials). The operator has to allow that:
// the client listed in MAS's `policy.data.admin_clients`, and the `adminapi` resource on a
// listener. Without it the token request is refused, `available()` says so, the confirm screen
// says the Matrix account is removed by the operator instead, and the deletion row records
// the error — never a silent half-deletion.
//
// Only accounts on THIS homeserver are deactivated (a federated account belongs to its own
// server). Codes only leave this module, never the server's text.

import { matrixServerName } from "./matrixConfig.ts";
import { masAdmin, masAdminToken, masUserByName, masUpstreamLinks, masDeleteUpstreamLink } from "./matrixMasAdmin.ts";

/** Is this account one this homeserver owns? Its localpart, or null. Pure over the config. */
export function localpartOf(matrixId: string, serverName = matrixServerName()): string | null {
  const m = /^@([^:]+):(.+)$/.exec(matrixId);
  return m && m[2] === serverName ? m[1]! : null;
}

/** Can this site deactivate accounts here? (A token with the admin scope can be had.) */
export async function matrixEraseAvailable(): Promise<boolean> {
  const t = await masAdminToken(AbortSignal.timeout(5_000));
  return t.ok;
}

/** Deactivate + erase. `{ ok: true }`, or `{ ok: false, code }` with a fixed code. */
export async function eraseMatrixAccount(matrixId: string, admin = masAdmin(), serverName = matrixServerName()): Promise<{ ok: true } | { ok: false; code: string }> {
  const localpart = localpartOf(matrixId, serverName);
  if (!localpart) return { ok: false, code: "not_this_server" };
  const t = await admin.token(AbortSignal.timeout(8_000));
  if (!t.ok) return t;
  const found = await masUserByName(admin, t.token, localpart);
  if (!found.ok) return found;
  if (!found.user) return { ok: false, code: "no_such_user" };
  if (!found.user.deactivated) {
    try {
      const d = await admin.fetch(`${admin.base}/users/${encodeURIComponent(found.user.id)}/deactivate`, {
        method: "POST", headers: { Authorization: `Bearer ${t.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ skip_erase: false }), signal: AbortSignal.timeout(15_000),
      });
      if (!d.ok) return { ok: false, code: `deactivate_http_${d.status}` };
    } catch {
      return { ok: false, code: "unreachable" };
    }
  }
  return removeSignInLinks(admin, t.token, found.user.id);
}

/** The amnesty for accounts deleted BEFORE deletions removed sign-in links: the links of an account
 *  this site deleted (the caller passes the matrix id from its own site.account_deletions row,
 *  never a name from anywhere else), and only while MAS shows that account deactivated — a live
 *  account is never touched. Nothing to do when MAS has no such account. Idempotent. */
export async function removeLinksOfDeletedAccount(matrixId: string, admin = masAdmin(), serverName = matrixServerName()): Promise<{ ok: true } | { ok: false; code: string }> {
  const localpart = localpartOf(matrixId, serverName);
  if (!localpart) return { ok: true };
  const t = await admin.token(AbortSignal.timeout(8_000));
  if (!t.ok) return t;
  const found = await masUserByName(admin, t.token, localpart);
  if (!found.ok) return found;
  if (!found.user) return { ok: true };
  if (!found.user.deactivated) return { ok: false, code: "still_active" };
  return removeSignInLinks(admin, t.token, found.user.id);
}

/** After the deactivation: the deleted account's sign-in links go too. MAS keeps them on a
 *  deactivated account, and a person who came back through the same provider met "Account deleted"
 *  for ever (measured on a private MAS 1.26, task 90). Without them the provider is a stranger to MAS
 *  again: they may make a fresh account with it, or link it to one they have. Only THIS account's
 *  links (MAS listed them for its id) are removed. A failure is the erase's failure: the row keeps
 *  `matrix_error`, and the hourly retry (matrixEraseRetry.ts) runs this again — the deactivation is
 *  skipped then, the links that are left are removed. */
async function removeSignInLinks(admin: ReturnType<typeof masAdmin>, token: string, userId: string): Promise<{ ok: true } | { ok: false; code: string }> {
  const links = await masUpstreamLinks(admin, token, userId);
  if (!links.ok) return links;
  for (const l of links.links) {
    if (l.userId !== userId) continue;
    const d = await masDeleteUpstreamLink(admin, token, l.id);
    if (!d.ok) return d;
  }
  return { ok: true };
}
