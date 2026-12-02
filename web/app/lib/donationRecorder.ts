// A one-time card donation from a completed payment-mode Checkout session (the Stripe webhook's
// recordDonation, stripeWebhookApply.ts). Its own module, with relative imports and its database,
// identity and ledger as dependencies, so ledgerCredits.db.test.ts runs it against a real database.
import type { Pool } from "pg";
import type Stripe from "stripe";
import pool from "../../lib/db.ts";
import { moneyCredits, type MoneyCredits } from "./coinsServer.ts";
import { tipCreditFromSession } from "./tipCredit.ts";
import { tipCardIdentity } from "./tipCardIdentity.ts";
import { ledgerCredits, type LedgerCredits } from "./ledgerCredits.ts";

type Look = { username: string; usernameColor: string | null; usernameStyle: object | null };

async function realGetChatIdentity(matrixId: string): Promise<Look> {
  const { getChatIdentity } = await import("./chatIdentity.ts");
  return getChatIdentity(matrixId);
}

/** @test-only the production binding below is its caller; exported so ledgerCredits.db.test.ts runs
 *  the real recorder against a real database with a fake stream-api (and a real kill -9). */
export function createDonationRecorder(deps: {
  pool: Pool;
  credits: Pick<MoneyCredits, "recordTipCredit">;
  getChatIdentity: (matrixId: string) => Promise<Look | null>;
  ledger: LedgerCredits;
}) {
  // Record a one-time donation. Idempotent on the session id so webhook retries never double-count.
  async function recordDonation(cs: Stripe.Checkout.Session, paidAt: Date): Promise<void> {
    if (cs.payment_status !== "paid") return; // only count settled payments
    const amount = cs.amount_total ?? 0;
    if (amount <= 0) return;

    const matrixId = cs.metadata?.matrix_id || null;
    const anonymous = cs.metadata?.anonymous === "1";
    // An anonymous donor keeps matrix_id on the row (a refund finds the payer by it); only the card
    // carries no label — it shows "Anonymous".
    const displayName = anonymous ? null : cs.metadata?.display_name || null;
    const message = cs.metadata?.message || null;
    // "Hide my username styling" (ADR 0150), stamped by donate/route.ts: the card is plain even under
    // the account's own name. Presentation only — nothing below but the card reads it.
    const hideStyling = cs.metadata?.hide_styling === "1";
    const paymentIntent =
      typeof cs.payment_intent === "string" ? cs.payment_intent : cs.payment_intent?.id ?? null;

    // The site currency for the tip FIRST, before the donations INSERT, on purpose: it is idempotent on
    // its own ref (`stripe:<session id>`) and needs no donations row. After the INSERT, a throw here
    // would 500 the webhook, and Stripe's retry would find the row there — which (before task 96)
    // returned early and skipped the credit to the support ledger for good. The early return is now
    // "send the credit if it is still owed", but crediting first still means a retry always finishes
    // whatever failed before it.
    const tipCredit = tipCreditFromSession(cs);
    if (tipCredit) await deps.credits.recordTipCredit(tipCredit);

    const identity = !anonymous && matrixId ? await deps.getChatIdentity(matrixId) : null;
    const spendId = `donation:${cs.id}`;
    // `gone`: the payer's account was deleted (it committed first, below): recorded as its erase
    // leaves a donation — no name, no message, anonymous, the payer kept for refunds.
    const creditFor = (gone: boolean) => ({
      spendId, kind: "donation" as const, amountCents: amount, currency: cs.currency ?? "usd", paidAt,
      payload: {
        kind: "donation",
        // Session-derived: stream-api's ledger dedups on it for ever, which is what makes every
        // re-send of this credit (a redelivery, the sweep) safe.
        spendId,
        ...tipCardIdentity({ anonymous: anonymous || gone, matrixId, shownName: gone ? null : displayName, identity: gone ? null : identity, hideStyling }),
        amount,
        currency: cs.currency ?? "usd",
        message: gone ? null : message,
      },
    });

    // The row and the credit it owes commit together. `external_id` carries the SAME value as
    // stripe_session_id, and writing it is not optional (v124): the table's UNIQUE (provider,
    // external_id) is what stops a second provider double-recording a tip. ON CONFLICT stays on
    // (stripe_session_id), the key that makes THIS path idempotent under a webhook retry.
    const fresh = await deps.ledger.inTransaction(async (db) => {
      // FIRST the payer's deletion lock (ledgerCredits.ts lockAccounts; "Delete my account" takes it
      // first too): a tip recorded in the same instant as the deletion waits for it, or makes it wait,
      // and either way ends with no name on this row or its credit (task 108). Then, under it: was
      // the account deleted already?
      if (matrixId) await deps.ledger.lockAccounts(db, [matrixId]);
      const gone = matrixId ? ((await db.query(
        `SELECT 1 FROM site.users WHERE matrix_id = $1 AND deleted_at IS NOT NULL`, [matrixId])).rowCount ?? 0) > 0 : false;
      const ins = await db.query(
        `INSERT INTO site.donations
           (stripe_session_id, external_id, stripe_payment_intent, matrix_id, display_name, message, amount_cents, currency, anonymous)
         VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (stripe_session_id) DO NOTHING
         RETURNING id`,
        [cs.id, paymentIntent, matrixId, gone ? null : displayName, gone ? null : message, amount, cs.currency ?? "usd", anonymous || gone]
      );
      if ((ins.rowCount ?? 0) === 0) return null;
      // What is stored is what is sent (owe() keeps the first payload, and an erase edits it).
      return deps.ledger.owe(db, creditFor(gone));
    });

    // A fresh row: send its credit now. A redelivery (the row was there): send the credit only if it
    // is still owed — a process that died before stream-api took it left it so (task 96); one that
    // was delivered is never sent again, and a donation from before v193 has no owed row at all.
    if (fresh) { if (fresh.owed) await deps.ledger.deliver(fresh); }
    else await deps.ledger.settle(spendId);
  }
  return { recordDonation };
}

const recorder = createDonationRecorder({ pool, credits: moneyCredits, getChatIdentity: realGetChatIdentity, ledger: ledgerCredits });
export const recordDonation = recorder.recordDonation;
