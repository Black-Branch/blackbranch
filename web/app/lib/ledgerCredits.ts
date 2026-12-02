// A recorded payment's support-ledger credit, OWED until stream-api has taken it (task 96, v193).
//
// A card or PayPal payment reaches the support ledger (stream.support_events, the bar, the alert)
// only through one POST to stream-api /chat/event (chatEventDelivery.ts broadcastChatEvent), with
// a spendId stream-api's ledger dedups on for ever (support_events.event_id is unique; a duplicate
// fires nothing and posts no card — alert.js fireStreamEffects, money.js `ledgerDuplicate`). That
// POST used to be retried only in this process's memory, so a restart or a crash between
// "recorded" and "taken", or an outage longer than the retries, lost the credit: every
// redelivery of the payment returned early on its own replay guard.
//
// Now each credit is a site.ledger_credits row, keyed by that spendId:
//   - written BEFORE the provider is answered, inside the same transaction as the record whose
//     replay guard would otherwise hide it (the donation's INSERT, the PayPal row's completing
//     UPDATE) — so a credit the site recorded is either here, or the provider redelivers it;
//   - marked delivered only when stream-api answered 2xx (or a deduped replay of it), and its
//     payload (names, the message) dropped then;
//   - re-sent, with the SAME payload and spendId, by a redelivery of the payment and by the sweep
//     (at start and every two minutes) once it is past its grace. Re-sending can never credit
//     twice: stream-api's ledger dedups on the spendId whatever its in-memory store remembers;
//   - a refusal of the card itself (a 4xx other than 401/403) is final: not re-sent by itself, kept
//     (with its payload) and shown in the Admin Panel → Payments, where an admin sends it again
//     (resend) or marks it settled by hand (settleByHand, v194: never sent again, never "delivered");
//   - every attempt of a send sends what the row holds NOW (`current`, task 108): an erase that lands
//     between two attempts is never undone by a body read before it.
// A credit sent long after it was paid (QUIET_AFTER_MS) is sent `quiet`: stream-api credits the
// ledger and the paid-at stream's history without an alert, a sound, TTS or a chat card.
//
// Rows from before v193 do not exist: those payments count as delivered (no backfill).
//
// Injectable (pool, send) so ledgerCredits.db.test.ts drives it against a real database.
import type { Pool, PoolClient } from "pg";
import pool from "../../lib/db.ts";
import { broadcastChatEvent, type CelebrationOutcome } from "./chatEventDelivery.ts";
import { ERASED_PAYER } from "./erasedPayer.generated.mjs";
import { DELETION_IN_PROGRESS } from "./deletionInProgress.generated.mjs";

export type CreditKind = "donation" | "gift" | "sub";
export type OwedCredit = {
  spendId: string;
  kind: CreditKind;
  /** The exact /chat/event body (its own kind and spendId included). */
  payload: Record<string, unknown> & { kind: string; spendId: string };
  amountCents: number;
  currency: string;
  /** When the provider says it was paid: decides a late credit's quiet, and its stream. */
  paidAt: Date;
};
type Db = Pick<PoolClient, "query">;
/** A credit as stored: what is sent (the stored payload, never a rebuilt one) and whether it is still owed. */
export type StoredCredit = Pick<OwedCredit, "spendId" | "payload" | "paidAt"> & { owed: boolean };
type Body = Record<string, unknown> & { kind: string; spendId: string };
type Send = (payload: Body,
  opts: { owed: true; onLate: (o: CelebrationOutcome) => void; current: () => Promise<Body | null> }) => Promise<CelebrationOutcome>;
/** Where a credit stands, as an admin action is told it: "owed" includes one being sent now. */
export type CreditState = "owed" | "refused" | "delivered" | "settled" | "missing";

/** A credit sent this long after it was paid is credited without a celebration: minutes late is
 *  still the viewer's moment, an hour or days late (an outage, a backfill) is an alert out of
 *  nowhere.
 *  @test-only read by deliver() below; exported so ledgerCredits.db.test.ts dates a payment past it. */
export const QUIET_AFTER_MS = 60 * 60_000;
/** How long an owed credit may stay owed before the Admin Panel shows it (the inline attempt and its
 *  in-flight follow-up take up to about six minutes; the sweep's first try is at ten). */
const SHOWN_AFTER = "15 minutes";
const SWEEP_EVERY_MS = 2 * 60_000;

/** A refusal stream-api made of the card itself: final. 401/403 are a stream-api whose secret is
 *  not loaded yet (mid-restart), so they are tried again, as subscriptions/paypal.ts does. */
function finalRefusal(outcome: string): boolean {
  const m = /^refused_(\d{3})$/.exec(outcome);
  if (!m) return false;
  const status = Number(m[1]);
  return status >= 400 && status < 500 && status !== 401 && status !== 403;
}

/** Take one person off every credit still owed or refused ("Delete my account", accountDeletion.ts,
 *  in its transaction; and owe() below for a payment first owed after the deletion), by the one rule
 *  stream-api applies too (config/erased-payer.mjs). The money stays, so the credit still lands once,
 *  as an anonymous one. A credit is theirs when its body names them, OR when it is the credit of one
 *  of their own payments (site.donations.matrix_id, which the erase keeps for refunds): an anonymous
 *  tip carries their words without their id (task 108 fix round). A delivered or settled row carries
 *  no payload. Returns the rows changed. */
export async function eraseFromLedgerCredits(db: Db, matrixId: string): Promise<number> {
  const theirPayments = `SELECT 'donation:' || d.stripe_session_id FROM site.donations d WHERE d.matrix_id = $1 AND d.stripe_session_id IS NOT NULL
     UNION ALL SELECT 'donation:paypal:' || d.provider_ref FROM site.donations d WHERE d.matrix_id = $1 AND d.provider = 'paypal' AND d.provider_ref IS NOT NULL`;
  const r = await db.query<{ spend_id: string; payload: Record<string, unknown>; paid_by: boolean }>(
    `SELECT lc.spend_id, lc.payload, lc.spend_id IN (${theirPayments}) AS paid_by
       FROM site.ledger_credits lc
      WHERE lc.delivered_at IS NULL AND lc.payload IS NOT NULL
        AND (lc.payload->>'donorMatrixId' = $1 OR lc.payload->>'payerMatrixId' = $1 OR lc.payload->>'gifterMatrixId' = $1
          OR lc.payload->>'subscriberMatrixId' = $1
          OR (jsonb_typeof(lc.payload->'recipients') = 'array' AND lc.payload->'recipients' @> jsonb_build_array(jsonb_build_object('matrixId', $1::text)))
          OR lc.spend_id IN (${theirPayments}))
      ORDER BY lc.spend_id
      FOR UPDATE OF lc`, [matrixId]);
  let n = 0;
  for (const row of r.rows) {
    const next = ERASED_PAYER.scrub(row.payload, matrixId, row.paid_by === true);
    if (JSON.stringify(next) === JSON.stringify(row.payload)) continue;
    await db.query(`UPDATE site.ledger_credits SET payload = $2::jsonb WHERE spend_id = $1`, [row.spend_id, JSON.stringify(next)]);
    n++;
  }
  return n;
}

/** Of `ids`, the accounts deleted, or being deleted right now (config/deletion-in-progress.mjs: the
 *  deletion's current attempt — it begins before the stream-side erase, so a send in that window goes
 *  out without them; a failed attempt ends it, and they are themselves again). */
async function goneOrGoing(db: Db, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await db.query<{ matrix_id: string }>(
    `SELECT u.matrix_id FROM site.users u WHERE u.matrix_id = ANY($1::text[])
        AND (u.deleted_at IS NOT NULL OR ${DELETION_IN_PROGRESS.predicate("u.matrix_id")})`, [ids]);
  return r.rows.map((x) => x.matrix_id);
}

/** The deletion's own lock (`billing:viewer:<id>`, accountDeletion.ts eraseSiteData takes it FIRST),
 *  for every account a credit names, in one sorted order (two credits naming the same accounts cannot
 *  deadlock), in the caller's transaction. A credit writer takes it before anything else it locks —
 *  a row, an index entry — so a payment recorded in the same instant as its payer's deletion and the
 *  deletion serialise one way or the other (task 108). Taking it again in one transaction is free. */
async function lockAccounts(db: Db, ids: readonly (string | null | undefined)[]): Promise<void> {
  for (const id of [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== ""))].sort()) {
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${id}`]);
  }
}

/** Every account a credit's payload names (donor, payer, gifter, subscriber, recipients). */
const namedAccounts = (p: Record<string, unknown>): string[] => ERASED_PAYER.named(p);

export type OwedRow = {
  spendId: string; kind: string; amountCents: number; currency: string; since: string;
  state: "retrying" | "refused"; lastOutcome: string | null; attempts: number;
};
/** A refused credit an admin marked settled by hand (v194), as the Payment history lists it. */
export type SettledRow = {
  spendId: string; kind: string; amountCents: number; currency: string; settledAt: string;
  settledBy: string; settledByName: string | null;
  /** A send in flight landed after it was settled: stream-api credited it too. */
  deliveredAt: string | null;
};

export function createLedgerCredits(deps: { pool: Pool; send?: Send; now?: () => number }) {
  const send: Send = deps.send ?? ((payload, opts) => broadcastChatEvent(payload, opts));
  const now = deps.now ?? Date.now;

  /** Run `work` in one transaction (the record and its owed credit commit together, or neither). */
  async function inTransaction<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    const client = await deps.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await work(client);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  /** Record the credit as owed, idempotent on its spendId, and return the STORED row. The first
   *  payload written for a spendId is the one kept, never replaced by a later rebuild: the stored row
   *  is the single truth of what is sent, and "Delete my account" edits it (eraseFromLedgerCredits) —
   *  a redelivery that rebuilt the card from the provider's ids must not put the person back. A
   *  payload naming an account that is already deleted (site.users.deleted_at: a provider event
   *  redelivered after the deletion, first owed now) is erased the same way before it is returned. */
  async function owe(db: Db, c: OwedCredit): Promise<StoredCredit> {
    // First, before the row: the deletion's lock of every account the credit names (lockAccounts).
    await lockAccounts(db, namedAccounts(c.payload));
    const r = await db.query<{ payload: OwedCredit["payload"] | null; paid_at: Date; delivered_at: Date | null; refused_at: Date | null; inserted: boolean }>(
      `INSERT INTO site.ledger_credits (spend_id, kind, payload, amount_cents, currency, paid_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6)
       ON CONFLICT (spend_id) DO UPDATE SET spend_id = site.ledger_credits.spend_id
       RETURNING payload, paid_at, delivered_at, refused_at, (xmax = 0) AS inserted`,
      [c.spendId, c.kind, JSON.stringify(c.payload), c.amountCents, c.currency, c.paidAt]);
    let row = r.rows[0];
    if (row?.inserted && row.payload) {
      const ids = namedAccounts(row.payload);
      const gone = ids.length ? (await db.query<{ matrix_id: string }>(
        `SELECT matrix_id FROM site.users WHERE matrix_id = ANY($1::text[]) AND deleted_at IS NOT NULL`, [ids])).rows : [];
      for (const g of gone) await eraseFromLedgerCredits(db, g.matrix_id);
      if (gone.length) {
        row = (await db.query<typeof row>(
          `SELECT payload, paid_at, delivered_at, refused_at, true AS inserted FROM site.ledger_credits WHERE spend_id = $1`, [c.spendId])).rows[0];
      }
    }
    // INSERT … ON CONFLICT DO UPDATE … RETURNING always answers a row; none means the write did not happen.
    if (!row) throw new Error(`ledger_credits: no row (${c.spendId})`);
    return { spendId: c.spendId, payload: row.payload ?? c.payload, paidAt: row.paid_at ?? c.paidAt,
      owed: !(row.delivered_at || row.refused_at) && row.payload !== null };
  }

  /** What stream-api's answer means for the row. Never throws: a mark that could not be written
   *  leaves the credit owed, and the next send is a deduped replay. */
  async function record(spendId: string, outcome: CelebrationOutcome): Promise<void> {
    try {
      if (outcome === "delivered" || outcome === "delivered_late") {
        const r = await deps.pool.query<{ settled_by: string | null }>(
          `UPDATE site.ledger_credits SET delivered_at = now(), payload = NULL, last_outcome = $2
            WHERE spend_id = $1 AND delivered_at IS NULL RETURNING settled_by`, [spendId, outcome]);
        // A send that was already in flight when another path refused the credit and an admin settled
        // it by hand (review L2): stream-api took it after all. Both are true and both stay on the row
        // (delivered_at beside settled_at, v194); the history shows it, and this line says it.
        const settledBy = r.rows[0]?.settled_by;
        if (settledBy) {
          console.error("[billing] money credit DELIVERED AFTER it was marked settled by hand — stream-api credited it to the support bar; if the streamer also added it by hand, the bar holds it twice. spendId=%s settled by=%s (Admin Panel → Payments → Payment history)", spendId, settledBy);
        }
      } else if (finalRefusal(outcome)) {
        await deps.pool.query(
          `UPDATE site.ledger_credits SET refused_at = now(), last_outcome = $2
            WHERE spend_id = $1 AND delivered_at IS NULL AND refused_at IS NULL`, [spendId, outcome]);
        console.error("[billing] stream-api REFUSED a money credit (%s) — spendId=%s; not sent again, shown in Admin Panel → Payments", outcome, spendId);
      } else if (outcome === "busy") {
        // stream-api held an account lock this credit names (a deletion in progress, or its queue for
        // those accounts full) past its bound: nothing was done and the spendId is free. Such a lock frees
        // in seconds — due again a minute on, so the sweep (every two minutes) sends it within three, and
        // the outage back-off does not grow (fix round 2; the words made true in fix round 3).
        await deps.pool.query(
          `UPDATE site.ledger_credits SET last_outcome = $2, next_attempt_at = now() + interval '1 minute'
            WHERE spend_id = $1 AND delivered_at IS NULL AND refused_at IS NULL`, [spendId, outcome]);
      } else {
        // Backed off: 5, 10, 15 … minutes, at most 30, so an hour's outage lands within half an hour
        // of stream-api's return. ("superseded" — current() found the row taken, refused or settled
        // meanwhile — matches no row here: what that one wrote stands.)
        await deps.pool.query(
          `UPDATE site.ledger_credits
              SET last_outcome = $2, attempts = attempts + 1,
                  next_attempt_at = now() + LEAST(attempts + 1, 6) * interval '5 minutes'
            WHERE spend_id = $1 AND delivered_at IS NULL AND refused_at IS NULL`, [spendId, outcome]);
      }
    } catch (e) {
      console.error("[billing] could not mark money credit %s as %s (%s) — it stays owed and is sent again", spendId, outcome,
        e instanceof Error ? e.message : String(e));
    }
  }

  /** The /chat/event body of a stored credit: its payload, its spendId, when it was paid, and quiet
   *  when it is sent long after (decided at each attempt). */
  function bodyOf(spendId: string, payload: OwedCredit["payload"], paidAt: Date): Body {
    const late = now() - paidAt.getTime() > QUIET_AFTER_MS;
    return { ...payload, kind: payload.kind, spendId, paidAt: paidAt.toISOString(), ...(late ? { quiet: true } : {}) };
  }

  /** What to send for `spendId` at this attempt: the row as it is NOW — an erase since the send
   *  began is in it — or null when it is not owed (no row; delivered, refused or settled meanwhile):
   *  stop. */
  async function current(spendId: string): Promise<Body | null> {
    const r = await deps.pool.query<{ payload: OwedCredit["payload"] | null; paid_at: Date; delivered_at: Date | null; refused_at: Date | null; settled_at: Date | null }>(
      `SELECT payload, paid_at, delivered_at, refused_at, settled_at FROM site.ledger_credits WHERE spend_id = $1`, [spendId]);
    const row = r.rows[0];
    // No row: nothing is owed under this spendId, so nothing is sent (lead, task 108 fix round).
    if (!row) return null;
    if (row.delivered_at || row.refused_at || row.settled_at || !row.payload) return null;
    // Their deletion has begun (or is done): what goes out carries none of them, whatever is stored
    // yet (the site erase edits the row later; a failed deletion leaves it theirs). stream-api applies
    // the same rule under the deletion's lock, for a body already on its way (task 108 fix round).
    let payload = row.payload;
    for (const id of await goneOrGoing(deps.pool, namedAccounts(payload))) payload = ERASED_PAYER.scrub(payload, id);
    return bodyOf(spendId, payload, row.paid_at);
  }

  /** Send one owed credit through broadcastChatEvent and record the answer. Every attempt of it
   *  (the first, the inline retries, the in-flight follow-up) sends current(): never a body read
   *  before an erase. */
  async function deliver(c: Pick<OwedCredit, "spendId" | "payload" | "paidAt">): Promise<CelebrationOutcome> {
    const body = bodyOf(c.spendId, c.payload, c.paidAt);
    const out = await send(body, { owed: true, onLate: (o) => void record(c.spendId, o), current: () => current(c.spendId) });
    if (out !== "in_flight") await record(c.spendId, out);
    return out;
  }

  /** Owe a credit and send what is STORED for it now, unless it was delivered (or refused) already. */
  async function oweAndDeliver(c: OwedCredit): Promise<void> {
    // In a transaction of its own: the accounts' locks (owe → lockAccounts) hold until the row commits.
    const stored = await inTransaction((db) => owe(db, c));
    if (stored.owed) await deliver(stored);
  }

  /** Send the credit owed under `spendId`, if one is (a redelivery of its payment). */
  async function settle(spendId: string): Promise<void> {
    const r = await deps.pool.query<{ payload: OwedCredit["payload"]; paid_at: Date }>(
      `SELECT payload, paid_at FROM site.ledger_credits
        WHERE spend_id = $1 AND delivered_at IS NULL AND refused_at IS NULL AND payload IS NOT NULL`, [spendId]);
    const row = r.rows[0];
    if (row) await deliver({ spendId, payload: row.payload, paidAt: row.paid_at });
  }

  /** Send every owed credit that is due. A due row is CLAIMED first (its next try moved ten
   *  minutes on, under SKIP LOCKED), so two processes sweeping at once never send the same one. The
   *  longest-due are claimed, and what was claimed is sent oldest-owed first (an UPDATE's RETURNING
   *  keeps no order of its own, so the order is asked for, task 108). */
  async function sweep(limit = 25): Promise<number> {
    const claimed = await deps.pool.query<{ spend_id: string; payload: OwedCredit["payload"]; paid_at: Date }>(
      `WITH claimed AS (
         UPDATE site.ledger_credits SET next_attempt_at = now() + interval '10 minutes'
          WHERE spend_id IN (
            SELECT spend_id FROM site.ledger_credits
             WHERE delivered_at IS NULL AND refused_at IS NULL AND payload IS NOT NULL AND next_attempt_at <= now()
             ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED)
          RETURNING spend_id, payload, paid_at, created_at)
       SELECT spend_id, payload, paid_at FROM claimed ORDER BY created_at, spend_id`, [limit]);
    for (const row of claimed.rows) await deliver({ spendId: row.spend_id, payload: row.payload, paidAt: row.paid_at });
    return claimed.rows.length;
  }

  /** The credits the Admin Panel shows: refused ones at once, owed ones once past their grace — and a
   *  PayPal subscription payment whose card stream-api has not confirmed for an hour (its own
   *  `credit = 'pending'`, subscriptions/paypal.ts: PayPal redelivers it, for about three days). */
  async function listOwed(): Promise<OwedRow[]> {
    const sales = await deps.pool.query<{ spend_id: string; amount_cents: number; currency: string; paid_at: Date }>(
      `SELECT spend_id, amount_cents, currency, paid_at FROM site.subscription_payments
        WHERE provider = 'paypal' AND credit = 'pending' AND spend_id IS NOT NULL AND paid_at < now() - interval '1 hour'
        ORDER BY paid_at ASC LIMIT 100`);
    const r = await deps.pool.query<{ spend_id: string; kind: string; amount_cents: number; currency: string; created_at: Date;
      refused_at: Date | null; last_outcome: string | null; attempts: number }>(
      `SELECT spend_id, kind, amount_cents, currency, created_at, refused_at, last_outcome, attempts
         FROM site.ledger_credits
        WHERE delivered_at IS NULL AND settled_at IS NULL
          AND (refused_at IS NOT NULL OR created_at < now() - interval '${SHOWN_AFTER}')
        ORDER BY created_at ASC LIMIT 200`);
    return [
      ...r.rows.map((x) => ({
        spendId: x.spend_id, kind: x.kind, amountCents: x.amount_cents, currency: x.currency, since: x.created_at.toISOString(),
        state: x.refused_at ? "refused" as const : "retrying" as const, lastOutcome: x.last_outcome, attempts: x.attempts,
      })),
      ...sales.rows.map((x) => ({
        spendId: x.spend_id, kind: "sub", amountCents: x.amount_cents, currency: x.currency, since: x.paid_at.toISOString(),
        state: "retrying" as const, lastOutcome: "paypal_redelivers", attempts: 0,
      })),
    ];
  }

  /** Where one credit stands now (what an admin whose action lost the race is told). */
  async function stateOf(spendId: string): Promise<CreditState> {
    const r = await deps.pool.query<{ delivered_at: Date | null; refused_at: Date | null; settled_at: Date | null }>(
      `SELECT delivered_at, refused_at, settled_at FROM site.ledger_credits WHERE spend_id = $1`, [spendId]);
    const row = r.rows[0];
    if (!row) return "missing";
    return row.delivered_at ? "delivered" : row.settled_at ? "settled" : row.refused_at ? "refused" : "owed";
  }

  /** "Send again" (Admin Panel → Payments): a REFUSED credit is sent again exactly as the sweep sends
   *  it — its stored payload, its spendId (stream-api's ledger still dedups on it). One UPDATE claims
   *  it: refused no longer, and its next sweep ten minutes on (this send is the one in flight; a
   *  process that dies before it leaves it owed, and the sweep finishes it). A second press, a second
   *  admin, or a row that is not refused gets no row back and is told where the credit stands. If
   *  stream-api refuses it again, record() marks it refused again, with what it answered. */
  async function resend(spendId: string): Promise<{ ok: true; outcome: CelebrationOutcome } | { ok: false; now: CreditState }> {
    const claimed = await deps.pool.query<{ payload: OwedCredit["payload"]; paid_at: Date }>(
      `UPDATE site.ledger_credits SET refused_at = NULL, last_outcome = 'sent_again', next_attempt_at = now() + interval '10 minutes'
        WHERE spend_id = $1 AND refused_at IS NOT NULL AND delivered_at IS NULL AND settled_at IS NULL AND payload IS NOT NULL
        RETURNING payload, paid_at`, [spendId]);
    const row = claimed.rows[0];
    if (!row) return { ok: false, now: await stateOf(spendId) };
    console.warn("[billing] a refused money credit was sent again from the Admin Panel — spendId=%s", spendId);
    return { ok: true, outcome: await deliver({ spendId, payload: row.payload, paidAt: row.paid_at }) };
  }

  /** "Settled by hand" (Admin Panel → Payments, v194): the streamer dealt with a REFUSED credit
   *  outside the site. Marked who and when — never delivered_at, the history and the box must not
   *  claim a delivery — and it stays refused, so no sender picks it up (they all require refused_at
   *  IS NULL). Its payload goes, as a delivered row's does: nothing will send it, the history shows
   *  its money columns only, and an erase finds nothing of the person on it. */
  async function settleByHand(spendId: string, adminId: string): Promise<{ ok: true } | { ok: false; now: CreditState }> {
    const r = await deps.pool.query(
      `UPDATE site.ledger_credits SET settled_at = now(), settled_by = $2, payload = NULL
        WHERE spend_id = $1 AND refused_at IS NOT NULL AND delivered_at IS NULL AND settled_at IS NULL`, [spendId, adminId]);
    if ((r.rowCount ?? 0) === 0) return { ok: false, now: await stateOf(spendId) };
    console.warn("[billing] a refused money credit was marked settled by hand — spendId=%s by=%s", spendId, adminId);
    return { ok: true };
  }

  /** The credits settled by hand, newest first, for the Payment history (older than `before`). */
  async function listSettled(o: { before: string | null; limit: number }): Promise<SettledRow[]> {
    const r = await deps.pool.query<{ spend_id: string; kind: string; amount_cents: number; currency: string; settled_at: Date; settled_by: string; display_name: string | null; delivered_at: Date | null }>(
      `SELECT lc.spend_id, lc.kind, lc.amount_cents, lc.currency, lc.settled_at, lc.settled_by, u.display_name, lc.delivered_at
         FROM site.ledger_credits lc LEFT JOIN site.users u ON u.matrix_id = lc.settled_by
        WHERE lc.settled_at IS NOT NULL AND ($1::timestamptz IS NULL OR lc.settled_at < $1)
        ORDER BY lc.settled_at DESC LIMIT $2`, [o.before, o.limit]);
    return r.rows.map((x) => ({ spendId: x.spend_id, kind: x.kind, amountCents: x.amount_cents, currency: x.currency,
      settledAt: x.settled_at.toISOString(), settledBy: x.settled_by, settledByName: x.display_name,
      deliveredAt: x.delivered_at ? x.delivered_at.toISOString() : null }));
  }

  return { inTransaction, lockAccounts, owe, deliver, oweAndDeliver, settle, sweep, listOwed, resend, settleByHand, listSettled };
}

export type LedgerCredits = ReturnType<typeof createLedgerCredits>;

export const ledgerCredits = createLedgerCredits({ pool });

let sweepStarted = false;
/** At start and every two minutes: send what a dead process, or an outage, left owed. */
export function startLedgerCreditSweep(): void {
  if (sweepStarted) return;
  sweepStarted = true;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const n = await ledgerCredits.sweep();
      if (n > 0) console.log(`[billing] sent ${n} owed money credit(s) again`);
    } catch (e) {
      console.error("[billing] owed-credit sweep failed:", e instanceof Error ? e.message : String(e));
    } finally {
      running = false;
    }
  };
  void run();
  const t = setInterval(() => void run(), SWEEP_EVERY_MS);
  t.unref?.();
}
