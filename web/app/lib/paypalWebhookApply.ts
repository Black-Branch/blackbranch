// The PayPal webhook's work AFTER its signature check (app/api/billing/paypal/webhook/route.ts verifies
// with PayPal, then calls applyPaypalEvent). Its own module so the money hold's replay (moneyHold.ts,
// task 79) applies an event the route kept while an update had the front door closed through exactly
// this path — never a second one. Its importers are pinned (subscriptions/wiring.test.ts): the route,
// after verifyPaypalWebhook, and the replay, which applies only lines the route kept after it.
import { onCaptureCompleted, onCaptureRefunded, onDisputeResolved, onCaptureReversed } from "@/app/lib/paypalWebhookHandlers";
import { reversePaypalSupport } from "@/app/lib/paymentReversalsLedger";
import {
  onPaypalSubscriptionEvent, onPaypalSaleCompleted, onPaypalSaleRefunded, onPaypalSaleReversed, onPaypalSaleDisputeResolved,
} from "@/app/lib/subscriptions/paypal";

export type PaypalEvent = { id: string; event_type: string; create_time: string; resource: unknown };

/** Apply one verified PayPal event. Throws on a failure the route answers 500 (PayPal retries). */
export async function applyPaypalEvent(event: PaypalEvent): Promise<void> {
  switch (event.event_type) {
    case "PAYMENT.CAPTURE.COMPLETED":
      await onCaptureCompleted(event);
      break;
    // Each reversal then reaches the support ledger too (stream-api /support/reverse): a
    // refunded tip is netted out of the ledger and stops counting toward sponsor weighting.
    case "PAYMENT.CAPTURE.REFUNDED":
      await onCaptureRefunded(event);
      await reversePaypalSupport(event);
      break;
    case "CUSTOMER.DISPUTE.RESOLVED":
      await onDisputeResolved(event);
      await reversePaypalSupport(event);
      // A dispute of a subscription SALE (not a tip capture): its reversal or restore.
      await onPaypalSaleDisputeResolved(event);
      break;
    case "PAYMENT.CAPTURE.REVERSED":
      await onCaptureReversed(event);
      await reversePaypalSupport(event);
      break;
    // Subscriptions (spec §5.2): the event names a subscription; its state is read from PayPal.
    case "BILLING.SUBSCRIPTION.CREATED":
    case "BILLING.SUBSCRIPTION.ACTIVATED":
    case "BILLING.SUBSCRIPTION.UPDATED":
    case "BILLING.SUBSCRIPTION.EXPIRED":
    case "BILLING.SUBSCRIPTION.CANCELLED":
    case "BILLING.SUBSCRIPTION.SUSPENDED":
    case "BILLING.SUBSCRIPTION.PAYMENT.FAILED":
      await onPaypalSubscriptionEvent(event);
      break;
    // A subscription payment: its row, its access, its card (§8.2).
    case "PAYMENT.SALE.COMPLETED":
      await onPaypalSaleCompleted(event);
      break;
    // A sale's refund or chargeback → the stream ledger, under the sale's stored spendId (§8.4).
    case "PAYMENT.SALE.REFUNDED":
      await onPaypalSaleRefunded(event);
      break;
    case "PAYMENT.SALE.REVERSED":
      await onPaypalSaleReversed(event);
      break;
    default:
      break; // subscribed-but-unhandled is not an error
  }
}
