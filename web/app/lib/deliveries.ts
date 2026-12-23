// Deliveries (server only): every outward action's result, recorded in one place (migration v204,
// stream.record_delivery). A path is an action and where it goes — `chat-copy/kick`, `token/patreon`,
// `stream-info/youtube`, `caption-upload/youtube`, `automod/twitch`, `mod/twitch`, `golive/matrix`,
// `push/web` — and each send reports one outcome:
//   ok          delivered;
//   refused     the platform declined and the person was told (a revoked link, banned or timed out
//               there, the line too long, "already done"): never counts toward an alarm;
//   unexplained anything else.
// The function holds the alarm rules; stream-api's minute sweep pushes (stream-api/deliveries.js).
// Callers keep their own logs as the detail: this table answers "is this path working".
//
// Best effort: a failed write is one log line, never the action's failure. `code` is ours or the
// platform's identifier and `error` a short cause in our words — never a person's name, never message
// text (the function cuts `error` to 120 characters).
//
// `.ts` extensions: the class rule below is exercised under `node --test`.
import { deliveryFailureKind, type DeliveryFailure } from "./sendDelivery.ts";

export type DeliveryOutcome = "ok" | "refused" | "unexplained";
export type DeliveryDetail = { code?: string | null; error?: string | null; ref?: string | number | null; noRetry?: boolean };
type Query = (sql: string, params: unknown[]) => Promise<unknown>;

/** A recorder over its own query function (tests); the app uses `recordDelivery` below. */
export function deliveryRecorder(query: Query, warn: (line: string) => void = (l) => console.warn(l)) {
  return (path: string, outcome: DeliveryOutcome, d: DeliveryDetail = {}): Promise<void> =>
    query("SELECT stream.record_delivery($1, $2, $3, $4, $5, $6)", [
      path, outcome, d.code ?? null, d.error ?? null, d.ref != null ? String(d.ref) : null, d.noRetry === true,
    ]).then(() => undefined, (e: unknown) => { warn(`[deliveries] record failed path=${path}: ${e instanceof Error ? e.message : String(e)}`); });
}

let lazy: ReturnType<typeof deliveryRecorder> | null = null;
/** Record one outcome on the site's pool. Never rejects. */
export function recordDelivery(path: string, outcome: DeliveryOutcome, d?: DeliveryDetail): Promise<void> {
  if (!lazy) {
    lazy = deliveryRecorder(async (sql, params) => {
      const { default: pool } = await import("@/lib/db");
      return pool.query(sql, params);
    });
  }
  return lazy(path, outcome, d);
}

/**
 * A chat copy's failure as a delivery outcome: THE mapping from the send's three viewer-facing
 * classes (sendDelivery.ts deliveryFailureKind) to the ledger's. Null: nothing was sent (our own
 * policy held it back), so there is no result to record.
 *
 *   infrastructure (unavailable: quota, rate limit, 5xx, network, our timeout or throw) → unexplained
 *   persistent and transient refusals in the platform's own words (followers-only, banned or timed
 *     out there, AutoMod, duplicate, slow mode, …), needs_reconnect, missing_scope    → refused
 *   send_failed (a 4xx with no words, a 401), not_live (the site offered a platform that is not
 *     live), not_linked (the site aimed at a link it holds no token for)              → unexplained
 *   crosspost_locked, command_native_only (never sent)                                → null
 */
export function copyOutcome(f: DeliveryFailure): Exclude<DeliveryOutcome, "ok"> | null {
  if (f.error === "crosspost_locked" || f.error === "command_native_only") return null;
  if (deliveryFailureKind(f) === "infrastructure") return "unexplained";
  if (f.error === "refused" || f.error === "needs_reconnect" || f.error === "missing_scope") return "refused";
  return "unexplained";
}

/** One path's last 24 hours for the Doctor's Deliveries section: counts, whether it is alarmed and for
 *  how many minutes, and its last unexplained code. Never an error text. */
export type DeliveryFact = { path: string; ok: number; refused: number; unexplained: number; alarmedMinutes: number | null; lastCode: string | null };

/** Every path's last 24 hours (the Doctor's facts). */
export async function deliveryFacts(query: (sql: string) => Promise<{ rows: unknown[] }>): Promise<DeliveryFact[]> {
  const { rows } = await query(
    `SELECT p.path, coalesce(sum(c.ok), 0)::int AS ok, coalesce(sum(c.refused), 0)::int AS refused,
            coalesce(sum(c.unexplained), 0)::int AS unexplained, p.last_code,
            floor(extract(epoch FROM now() - p.alarmed_since) / 60)::int AS alarmed_minutes
       FROM stream.delivery_paths p
       LEFT JOIN stream.delivery_counts c ON c.path = p.path AND c.bucket > now() - interval '24 hours'
      GROUP BY p.path ORDER BY p.path`);
  return (rows as { path: string; ok: number; refused: number; unexplained: number; last_code: string | null; alarmed_minutes: number | null }[])
    .map((r) => ({ path: r.path, ok: r.ok, refused: r.refused, unexplained: r.unexplained, alarmedMinutes: r.alarmed_minutes, lastCode: r.last_code }));
}

/** A copy's result as the send reports it (a server send, or the browser's own Twitch copy). */
type CopyResult = { ok: true } | { ok: false; error: string; reason?: string; code?: string; dropCode?: string };

/** Record one chat copy's result on `chat-copy/<platform>`, with the site line's id as the reference.
 *  The code is the provider's or ours (`kick.http_403`, Twitch's drop code), never the refusal's words. */
export function recordCopy(platform: string, r: CopyResult, siteMsgId?: number): void {
  const ref = siteMsgId != null && Number.isInteger(siteMsgId) ? siteMsgId : null;
  if (r.ok) { void recordDelivery(`chat-copy/${platform}`, "ok", { ref }); return; }
  const outcome = copyOutcome({ platform, error: r.error, ...(r.reason ? { reason: r.reason } : {}) });
  if (!outcome) return;
  void recordDelivery(`chat-copy/${platform}`, outcome, { code: r.dropCode ?? r.code ?? r.error, ref });
}
