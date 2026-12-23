// A chat copy to stream.place: a place.stream.chat.message record written to the person's repo
// through their saved AT Protocol session (platformChat.ts wires it).
//
// A DEAD SESSION is permanent until they link again, like a refused refresh on the OAuth platforms
// (platformTokens.ts): the library throws one of its token error classes (the refresh was refused
// or the token revoked or not accepted, and the session is deleted from the store), and every
// later restore throws "The session was deleted by another process", also a TokenRefreshError.
// It is stamped on the row (site.accounts refresh_failed_at) and answered `needs_reconnect`: one
// note with a Reconnect action, Linked accounts shows the link as disconnected, and the library is
// not called again. On 2026-12-07 one link failed 105 copies in a row as `send_failed`, retried on
// every message, and nobody was told. Linking again (the stream.place callback) clears the stamp.
// Any other throw (a network failure, a 5xx) stamps nothing and stays `send_failed`.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { TokenInvalidError, TokenRefreshError, TokenRevokedError } from "@atproto/oauth-client-node";
import { NEEDS_RECONNECT } from "./sendDelivery.ts";

type Query = <R>(sql: string, params: unknown[]) => Promise<{ rows: R[] }>;

export type StreamplaceDeps = {
  query: Query;
  /** Restore `did`'s saved session and write the record; the new record's AT-URI when given. */
  post: (did: string, text: string) => Promise<string | undefined>;
  log: Pick<Console, "error" | "warn">;
};

export type StreamplaceResult =
  | { ok: true; platformMsgId?: string }
  | { ok: false; error: "not_linked" | typeof NEEDS_RECONNECT | "send_failed" };

/** The library's own word that the saved session cannot be used again: by class, never by message. */
function isDeadSession(e: unknown): boolean {
  return e instanceof TokenRefreshError || e instanceof TokenRevokedError || e instanceof TokenInvalidError;
}

export function createStreamplaceSender(deps: StreamplaceDeps) {
  return async function sendStreamplace(matrixId: string, message: string): Promise<StreamplaceResult> {
    // A live link before a disconnected one, then the newest.
    const { rows } = await deps.query<{ provider_account_id: string; refresh_failed_at: Date | null }>(
      `SELECT provider_account_id, refresh_failed_at FROM site.accounts
        WHERE matrix_id = $1 AND provider = 'streamplace' AND type = 'atproto'
        ORDER BY refresh_failed_at IS NOT NULL, linked_at DESC NULLS LAST, provider_account_id LIMIT 1`,
      [matrixId],
    );
    const row = rows[0];
    if (!row) return { ok: false, error: "not_linked" };
    if (row.refresh_failed_at) return { ok: false, error: NEEDS_RECONNECT };

    try {
      const uri = await deps.post(row.provider_account_id, message);
      return { ok: true, ...(uri ? { platformMsgId: uri } : {}) };
    } catch (e) {
      if (!isDeadSession(e)) {
        deps.log.error("[platformChat:streamplace]", e);
        return { ok: false, error: "send_failed" };
      }
      await deps.query(
        `UPDATE site.accounts SET refresh_failed_at = now()
          WHERE matrix_id = $1 AND provider = 'streamplace' AND type = 'atproto' AND provider_account_id = $2
            AND refresh_failed_at IS NULL`,
        [matrixId, row.provider_account_id],
      );
      // One line when the link is marked; the marked row is never asked again, so nothing repeats.
      deps.log.warn("[platformChat:streamplace] session ended:", (e as Error).constructor.name, "→", NEEDS_RECONNECT);
      return { ok: false, error: NEEDS_RECONNECT };
    }
  };
}
