// Paid payments that matched no account, for Admin Panel › Payments: what was paid, when, the
// provider's id for it, and the email the provider holds for the payer, so the owner can find them.
//   • a subscription month: its row in site.subscription_payments whose record is unclaimed
//     (subscriptionSync.ts keepUnclaimed; a PayPal sale recorded on an unclaimed record reads the same);
//   • a one-time Checkout session: its site.payment_events row with outcome `unmatched`
//     (paymentEventHandlers.ts recordUnmatchedSession).
// Listing only: nothing here attaches a payment to anyone. The email is read from Stripe when the
// list is shown (it is not stored); a read that fails, or Stripe switched off, shows none.
// Injectable pool and Stripe getter, so a test runs it against a real database.
import type { Pool } from "pg";
import type Stripe from "stripe";
import pool from "../../lib/db.ts";
import { getStripe, stripeConfigured } from "./stripe.ts";

export type UnmatchedPayment = {
  provider: string;
  /** The provider's id: a Stripe invoice (in_…) or Checkout session (cs_…), a PayPal sale. */
  paymentId: string;
  amountCents: number | null;
  currency: string | null;
  paidAt: string;
  email: string | null;
};

const LIMIT = 50;

/** @parked consumed by the production binding below and by unmatchedPayments.db.test.ts; exported so
 *  the test can drive a real throwaway pool and a fake Stripe. */
export function createUnmatchedPayments(deps: { pool: Pick<Pool, "query">; stripe: () => Stripe | null }) {
  async function emailOf(provider: string, id: string): Promise<string | null> {
    if (provider !== "stripe") return null;
    const stripe = deps.stripe();
    if (!stripe) return null;
    try {
      if (id.startsWith("in_")) return (await stripe.invoices.retrieve(id)).customer_email ?? null;
      if (id.startsWith("cs_")) {
        const cs = await stripe.checkout.sessions.retrieve(id);
        return cs.customer_details?.email ?? cs.customer_email ?? null;
      }
    } catch (e) {
      console.warn("[billing] could not read the payer's email for unmatched %s: %s", id, (e as Error).message);
    }
    return null;
  }

  /** The newest unmatched payments, at most 50. */
  async function listUnmatched(): Promise<UnmatchedPayment[]> {
    const { rows } = await deps.pool.query<{ provider: string; payment_id: string; amount_cents: number | null; currency: string | null; paid_at: Date }>(
      `SELECT * FROM (
         SELECT sp.provider, sp.payment_id, sp.amount_cents, sp.currency, sp.paid_at
           FROM site.subscription_payments sp JOIN site.subscription_records r ON r.id = sp.record_id
          WHERE r.matrix_id IS NULL
         UNION ALL
         SELECT pe.provider, pe.session_id, pe.amount_cents, pe.currency, pe.occurred_at
           FROM site.payment_events pe
          WHERE pe.outcome = 'unmatched' AND pe.session_id IS NOT NULL
       ) u ORDER BY paid_at DESC LIMIT ${LIMIT}`);
    return Promise.all(rows.map(async (r) => ({
      provider: r.provider, paymentId: r.payment_id, amountCents: r.amount_cents, currency: r.currency,
      paidAt: new Date(r.paid_at).toISOString(), email: await emailOf(r.provider, r.payment_id),
    })));
  }

  return { listUnmatched };
}

const bound = createUnmatchedPayments({ pool, stripe: () => (stripeConfigured() ? getStripe() : null) });
export const listUnmatchedPayments = bound.listUnmatched;
