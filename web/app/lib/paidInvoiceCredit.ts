// The support-ledger credit of a paid Stripe subscription month (the webhook's recordPaidInvoice,
// stripeWebhookApply.ts): the "subscribed / resubscribed" card that makes stream-api credit the bar
// and stream.support_events. Its own module, with relative imports and its identity and ledger as
// dependencies, so ledgerCreditsErase.db.test.ts runs the very code a redelivered invoice runs.
// Writes NOTHING to site.subscriptions — syncSubscription stays the only writer of tier/status.
import { ledgerCredits, type LedgerCredits } from "./ledgerCredits.ts";

/** The month's card as subscriptionSync.ts paidInvoiceCard returns it (its SubscriptionCard). Declared
 *  here, not imported: subscriptionSync.ts holds the subscription writer, whose importers are pinned to
 *  the webhook's apply step alone (subStatusWiring.test.ts). */
type SubscriptionCard = { matrixId: string; spendId: string; months: number; amount: number; currency: string };
type Look = { username: string; usernameColor: string | null; usernameStyle: object | null };

async function realGetChatIdentity(matrixId: string): Promise<Look> {
  const { getChatIdentity } = await import("./chatIdentity.ts");
  return getChatIdentity(matrixId);
}

/** @test-only the production binding below is its caller; exported so ledgerCreditsErase.db.test.ts
 *  drives the real card build and owe against a real database. */
export function createPaidInvoiceCredit(deps: { ledger: LedgerCredits; getChatIdentity: (matrixId: string) => Promise<Look> }) {
  /** Owe and send the month's card. Its spendId (subscriptionSync.ts paidInvoiceCard) is fixed by
   *  the invoice, so every delivery and retry dedups to one credit; a redelivery sends what is STORED
   *  for it (ledgerCredits.ts owe), never this rebuild. */
  return async function creditPaidInvoice(card: SubscriptionCard, tierName: string, paidAt: Date): Promise<void> {
    const identity = await deps.getChatIdentity(card.matrixId);
    await deps.ledger.oweAndDeliver({
      spendId: card.spendId, kind: "sub", amountCents: card.amount, currency: card.currency, paidAt,
      payload: {
        kind: "sub",
        spendId: card.spendId,
        subscriber: identity.username,
        subscriberMatrixId: card.matrixId,
        usernameColor: identity.usernameColor,
        usernameStyle: identity.usernameStyle,
        tier: tierName,
        months: card.months,
        amount: card.amount, // cents
        currency: card.currency,
      },
    });
  };
}

export const creditPaidInvoice = createPaidInvoiceCredit({ ledger: ledgerCredits, getChatIdentity: realGetChatIdentity });
