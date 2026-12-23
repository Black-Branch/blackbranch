// The Stripe webhook's work AFTER its signature check (app/api/billing/webhook/route.ts verifies, then
// calls applyStripeEvent). Its own module so the money hold's replay (moneyHold.ts, task 79) applies an
// event the route kept while an update had the front door closed through exactly this path — never a
// second one. Every import of this file is pinned (subStatusWiring.test.ts): the route, after
// constructEvent, and the replay, which applies only lines the route kept after constructEvent.
// Relative imports, so stripeWebhookApply.db.test.ts runs this very path under plain node --test.
import { tierByPriceId, isActiveStatus, tierHasPerk } from "./tiers.ts";
import { invalidateTier } from "./entitlements.ts";
import { syncSubscriberBadge } from "./billingServer.ts";
import { paidSubscriptionCard, syncSubscriptionState } from "./subscriptionSync.ts";
import { recordGift } from "./giftServer.ts";
import { recordCoinPurchase } from "./coinsServer.ts";
import { notifyBadgesChanged } from "./streamApi.ts";
import { handlePaymentFailed, handleRefund, handleDispute, handleInvoicePaymentFailed, recordUnmatchedSession, unmatchedSession } from "./paymentEventHandlers.ts";
import { reverseStripeSupport } from "./paymentReversalsLedger.ts";
// A card payment's support-ledger credit is OWED until stream-api takes it (task 96): written
// before Stripe is answered, re-sent by a redelivery or the sweep with the same Stripe-derived
// spendId, which stream-api's ledger dedups on for ever.
import { creditPaidInvoice } from "./paidInvoiceCredit.ts";
import { recordDonation } from "./donationRecorder.ts";
import { getStripe } from "./stripe.ts";
import { freshStripeEvent } from "./stripeFreshEvent.ts";
import type Stripe from "stripe";


/** Apply one verified Stripe event. Throws on a failure the route answers 500 (Stripe retries).
 *  The event is a trigger: its object is read from Stripe first (stripeFreshEvent.ts), and every
 *  case below decides on what Stripe holds now, never on the event's copy. */
export async function applyStripeEvent(received: Stripe.Event): Promise<void> {
  const event = await freshStripeEvent(getStripe, received);
  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      await syncSubscription(event.data.object as Stripe.Subscription, event.created);
      break;
    case "invoice.paid":
      // The ONE source of every "subscribed" / "resubscribed" card: month one
      // (subscription_create) and each renewal (subscription_cycle). The state
      // events above are delivered in any order and a stale one is dropped, so
      // a card hung off them could be lost; a paid invoice is paid once.
      await recordPaidInvoice(event.data.object as Stripe.Invoice, event.created);
      break;
    case "checkout.session.completed": {
      const cs = event.data.object as Stripe.Checkout.Session;
      if (cs.mode === "subscription" && cs.subscription) {
        // Never announced here: invoice.paid owns the card.
        const id = typeof cs.subscription === "string" ? cs.subscription : cs.subscription.id;
        await syncSubscription({ id }, event.created);
      } else if (cs.mode === "payment") {
        await recordPaymentSession(cs, event.created);
      }
      break;
    }
    case "checkout.session.async_payment_succeeded": {
      // Redirect-based methods (Cash App, Amazon Pay, bank debits) settle AFTER
      // checkout.session.completed fires with payment_status='unpaid' — the paid
      // guard skipped them there, so credit on this event instead.
      // Idempotency (session-id refs + ON CONFLICT) makes any overlap harmless.
      //
      // This MUST mirror the .completed dispatch exactly. It previously handled
      // ONLY coin_purchase, so a gift or donation paid by a delayed method
      // charged the customer and granted nothing — no error, no alert, no
      // reconciliation path. Both events now route through one helper so the
      // two paths cannot drift apart again.
      const cs = event.data.object as Stripe.Checkout.Session;
      if (cs.mode === "payment") await recordPaymentSession(cs, event.created);
      break;
    }
    case "checkout.session.async_payment_failed": {
      // Nothing to unwind — every recorder credits only on payment_status
      // 'paid', so a failed delayed settlement never granted anything. Logged
      // so it is visible rather than silent.
      const cs = event.data.object as Stripe.Checkout.Session;
      console.error(
        "[billing] async payment FAILED — session=%s kind=%s matrix_id=%s",
        cs.id,
        cs.metadata?.kind ?? "donation",
        cs.metadata?.matrix_id ?? "(none)"
      );
      break;
    }
    case "payment_intent.payment_failed":
      await handlePaymentFailed(event);
      break;
    case "refund.created":
    case "refund.updated":
      await handleRefund(event);
      // Then the support ledger: a refunded donation/gift/sub is netted out of it and stops
      // counting toward sponsor weighting (stream-api /support/reverse). A throw → 500 → retry.
      await reverseStripeSupport(event);
      break;
    case "charge.dispute.created":
    case "charge.dispute.closed":
      await handleDispute(event);
      await reverseStripeSupport(event);
      break;
    case "invoice.payment_failed": {
      await handleInvoicePaymentFailed(event);
      // Stripe's last retry leaves no next attempt: re-read the subscription so the transition
      // function ends it then (stripeRecords.ts settleFinalRetry), whatever the Dashboard's
      // last-retry action does to Stripe's own status (A1-08).
      const failed = event.data.object as Stripe.Invoice;
      const subRef = failed.parent?.subscription_details?.subscription;
      const subId = typeof subRef === "string" ? subRef : subRef?.id;
      if (subId) await syncSubscription({ id: subId }, event.created);
      break;
    }
  }
}

// Dispatch a payment-mode Checkout session to the recorder its `kind` names.
//
// Shared deliberately by BOTH checkout.session.completed and
// checkout.session.async_payment_succeeded: a delayed-settlement method must
// grant exactly what an instant one grants. Every recorder below guards on
// payment_status === 'paid' and is idempotent on the session id, so calling
// this twice for the same session is harmless. `eventAt`: the Stripe Event's
// `created` (unix seconds) — when it was paid, for a late credit's quiet.
async function recordPaymentSession(cs: Stripe.Checkout.Session, eventAt: number) {
  const paidAt = new Date(eventAt * 1000);
  // Paid, but for nobody the site can name (a points purchase with no account, a direct gift with no
  // recipient): kept as one durable row the owner sees in Admin Panel › Payments, and nothing granted.
  if (unmatchedSession(cs)) await recordUnmatchedSession(cs, paidAt);
  else if (cs.metadata?.kind === "gift") await recordGift(cs, paidAt);
  else if (cs.metadata?.kind === "coin_purchase") await recordCoinPurchase(cs);
  // A one-time donation (donationRecorder.ts): the site currency for the tip first, then the
  // donations row and the credit it owes in one transaction, then the credit's delivery.
  else await recordDonation(cs, paidAt);
}

// Celebrate + credit a paid subscription month (the first or a renewal). Writes
// NOTHING to site.subscriptions — syncSubscription stays the only writer of
// tier/status. This path only sends the card that makes stream-api credit the
// bar + support_events; its spendId (subscriptionSync.ts paidInvoiceCard) is
// fixed by the invoice, so every delivery and retry dedups to one credit. The
// credit is owed (ledgerCredits.ts) before Stripe is answered: a stream-api that
// cannot take it now is sent it again by the sweep.
async function recordPaidInvoice(inv: Stripe.Invoice, eventAt: number) {
  // No card for a month that matches no account: paidInvoiceCard keeps it unclaimed instead.
  const card = await paidSubscriptionCard(inv, eventAt);
  if (!card) return;
  const tier = tierByPriceId(card.priceId);
  const paidSec = inv.status_transitions?.paid_at ?? eventAt;
  // The card's build and its owed credit (paidInvoiceCredit.ts): one owe per paid month.
  await creditPaidInvoice(card, tier?.name ?? "Supporter", new Date(paidSec * 1000));
}

// Mirror a subscription into site.subscriptions (subscriptionSync.ts holds the
// upsert, called from nowhere else), then everything that follows a written
// state change. Only the subscription's id is read from the event: the state
// written is Stripe's current one (see subscriptionSync.ts). `eventAt` is the
// Stripe Event's `created` (unix seconds). Announces nothing — invoice.paid does.
async function syncSubscription(ref: Pick<Stripe.Subscription, "id">, eventAt: number) {
  const wrote = await syncSubscriptionState(ref, eventAt);
  // Nothing written (no viewer for it, or a stale event): do NOT touch the
  // badge or cache, or we would undo newer state.
  if (!wrote) return;
  const { matrixId, effectiveTier } = wrote;
  const state = wrote.sub; // the state that was WRITTEN, which may be newer than the event's

  // Perk: keep the Subscriber badge in lockstep with entitlement. Active +
  // tier grants badge → ensure assignment; otherwise revoke it. A trial is not
  // a payment and earns no badge (subscriptions/entitlement.ts).
  const entitled = state.status !== "trialing" && isActiveStatus(state.status) && tierHasPerk(effectiveTier, "badge");
  // Drop the cached tier first: chat perks reflect the change without TTL lag, and the badge
  // granted is the one of the tier the person holds now (billingServer.ts).
  invalidateTier(matrixId);
  await syncSubscriberBadge(matrixId, entitled);
  void notifyBadgesChanged();
}
