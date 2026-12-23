// The viewer's own Twitch copy, reported back (POST /api/chat/copy-outcome). A copy sent from the
// sender's browser (twitchCopy.ts) never passes the server, so without this its result is lost: the
// browser says what Twitch answered, and the server records it on `chat-copy/twitch` (deliveries.ts)
// exactly as it records a copy it sent itself.
//
// What a browser may say is held small, because a person could lie: only their OWN line, only one
// sent in the last few minutes, once per line, at most a few a minute, and only the error words and
// codes the send itself would carry (the server judges the class, never the browser). The worst a lie
// does is one false "failing" push.
//
// `.ts` extensions: exercised under `node --test`.
import { copyOutcome } from "./deliveries.ts";
import type { DeliveryDetail, DeliveryOutcome } from "./deliveries.ts";

/** How old a line may be when its copy's result is reported. The browser reports within seconds. */
const LINE_MAX_AGE_S = 300;
/** The errors a Twitch copy's answer can carry (sendDelivery.ts twitchAnswer, fetchRejection). */
const ERRORS: ReadonlySet<string> = new Set(["refused", "send_failed", "unavailable"]);
const DROP = /^[a-z][a-z0-9_]{0,47}$/;
/** Why Twitch could not be reached, as the send's own code says it (sendDelivery.ts fetchRejection,
 *  httpUnavailable): our timeout, no connection, or the status Twitch answered. */
const UNREACHED = /^(?:(timeout|network)|twitch\.(http_[45]\d\d))$/;
const MAX_REMEMBERED = 2000;

type Query = (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
export type CopyReportDeps = {
  /** The signed-in person's id, or the refusal to answer with. */
  user: () => Promise<string | Response>;
  query: Query;
  record: (path: string, outcome: DeliveryOutcome, d: DeliveryDetail) => Promise<void> | void;
  /** Tells stream-api that this line's copy failed (heldCopyArm.ts heldCopyFailed). */
  failed: (siteMsgId: number) => Promise<unknown>;
  /** True when this person has reported too many in the window. */
  limited: (matrixId: string) => boolean;
};

/** The report's handler over its dependencies: the route wires the real ones. */
export function createCopyReportHandler(deps: CopyReportDeps) {
  // Lines already reported in this process: a line's result is recorded once.
  const reported = new Set<number>();
  return async function handle(req: Request): Promise<Response> {
    const matrixId = await deps.user();
    if (typeof matrixId !== "string") return matrixId;
    if (deps.limited(matrixId)) return new Response("Too Many Requests", { status: 429 });
    const b = (await req.json().catch(() => null)) as { id?: unknown; ok?: unknown; error?: unknown; reason?: unknown; code?: unknown; dropCode?: unknown } | null;
    const id = Number(b?.id);
    if (!b || !Number.isSafeInteger(id) || id <= 0 || typeof b.ok !== "boolean") return new Response("Bad Request", { status: 400 });
    if (!b.ok && (typeof b.error !== "string" || !ERRORS.has(b.error))) return new Response("Bad Request", { status: 400 });
    if (reported.has(id)) return new Response(null, { status: 204 });
    const { rows } = await deps.query(
      `SELECT 1 FROM site.chat_messages WHERE id = $1 AND matrix_id = $2 AND created_at > now() - make_interval(secs => $3)`,
      [id, matrixId, LINE_MAX_AGE_S]);
    if (rows.length === 0) return new Response("Not Found", { status: 404 });
    reported.add(id);
    if (reported.size > MAX_REMEMBERED) { const oldest = reported.values().next().value; if (oldest !== undefined) reported.delete(oldest); }
    if (b.ok) {
      await deps.record("chat-copy/twitch", "ok", { ref: id });
    } else {
      await deps.failed(id); // first, and awaited: the browser's next copy waits for this answer
      const error = b.error as string;
      const reason = typeof b.reason === "string" ? b.reason.slice(0, 80) : undefined;
      const outcome = copyOutcome({ platform: "twitch", error, ...(reason ? { reason } : {}) });
      // Twitch's drop code names why Twitch refused, and UNREACHED why it could not be reached; any
      // other word of the browser's is not stored.
      const dropCode = error === "refused" && typeof b.dropCode === "string" && DROP.test(b.dropCode) ? b.dropCode : null;
      const why = error === "unavailable" && typeof b.code === "string" ? UNREACHED.exec(b.code) : null;
      if (outcome) await deps.record("chat-copy/twitch", outcome, { code: dropCode ?? `browser.${why?.[1] ?? why?.[2] ?? error}`, ref: id });
    }
    return new Response(null, { status: 204 });
  };
}
