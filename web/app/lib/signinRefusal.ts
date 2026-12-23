import { revokeAt } from "./matrixOAuthClient.ts";
import type { SignupDecision } from "./lockdown.ts";

// A sign-in the site refuses after the account server already issued tokens (a deleted account, the
// raid switch refusing a new one): the tokens are thrown away at the account server, so nothing is
// left signed in there on the site's behalf. Best effort and never throws — the refusal stands
// either way; each token is asked about separately so one failure does not keep the other alive.
export async function revokeIssued(
  tokens: { access_token: string; refresh_token?: string | null },
  revoke: (token: string, hint: "access_token" | "refresh_token") => Promise<boolean>,
): Promise<void> {
  await Promise.allSettled([
    revoke(tokens.access_token, "access_token"),
    ...(tokens.refresh_token ? [revoke(tokens.refresh_token, "refresh_token")] : []),
  ]);
}

/** Revoke only on a DECISION, never on a fault. The tokens just issued are bound to the browser's
 *  existing device: on a MAS-like server revoking them ends that session and deletes the device,
 *  the next boot finds no keys for it and discards the crypto store — so a transient failure (an
 *  unreadable database) refuses the sign-in and revokes nothing (auth-session rules: an outage is
 *  transient, keep the row and the store). */
export function revokesOnDeleted(deleted: boolean | null): boolean {
  return deleted === true;
}

/** The raid switch refusing a NEWCOMER is a decision; `unavailable` is the check failing before it
 *  knows whether the account exists, so it can reach an existing user — nothing is revoked then. */
export function revokesOnGate(gate: SignupDecision): boolean {
  return !gate.allowed && gate.reason === "signups_disabled";
}

/** revokeIssued's `revoke` for an OUTSIDE account server (the federated callback): its own
 *  revocation endpoint — the one the callback re-discovered from the vouching server — as the client this
 *  sign-in registered, through the caller's SSRF-guarded fetch (revokeAt: a 5 s deadline, a capped
 *  reply). No endpoint published: nothing is sent, the tokens expire on their own. */
export function revokeAtIssuer(
  endpoint: string | null,
  clientId: string,
  fetchFn: (url: string, init: RequestInit) => Promise<Response>,
): (token: string, hint: "access_token" | "refresh_token") => Promise<boolean> {
  return async (token, hint) => (endpoint ? revokeAt(endpoint, null, token, hint, { client_id: clientId }, fetchFn) : false);
}
