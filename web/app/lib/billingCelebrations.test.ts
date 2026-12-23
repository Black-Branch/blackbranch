// Every NATIVE money celebration must carry a spendId and ride the retrying
// delivery — through the owed-credit ledger (ledgerCredits.ts, task 96), which
// sends with broadcastChatEvent.
//
// Why this is a source scan and not a behavioral test: the webhook route and
// giftServer import the pg pool and Stripe at module load, so they cannot be
// required under `node --test` without a database. The scan pins the two facts
// a refactor could silently drop:
//   • each celebration carries a stable, Stripe-derived spendId — the outcome
//     store on stream-api dedups on it, making the retry legal;
//   • the import comes from chatEventDelivery (the retrying, loud-on-loss
//     broadcastChatEvent), not a bare fetch helper.
//
// Vacuity anchors: every scanned file is also
// checked for a marker near its END, so a truncated read cannot pass the
// negative-shaped assertions by scanning nothing.
//
// Run: node --test app/lib/billingCelebrations.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

const WEBHOOK = "app/lib/stripeWebhookApply.ts"; // the Stripe webhook route's post-verification path (task 79)
const GIFTS = "app/lib/giftServer.ts";
const DONATIONS = "app/lib/donationRecorder.ts"; // the webhook's donation recorder (task 96)
const PAYPAL = "app/lib/paypalWebhookHandlers.ts";
const LEDGER = "app/lib/ledgerCredits.ts";
const PAID_INVOICE = "app/lib/paidInvoiceCredit.ts"; // the paid month's card (task 96)
const SYNC = "app/lib/subscriptionSync.ts";

test("the donation celebration carries a session-derived spendId", () => {
  const src = read(DONATIONS);
  assert.match(src, /const spendId = `donation:\$\{cs\.id\}`;/,
    "the donation broadcast has no spendId — a retry (or a redelivered loss) cannot be deduped");
  assert.match(src, /payload: \{\s*kind: "donation",[\s\S]{0,300}?\bspendId,/, "the card itself carries it");
  assert.match(src, /export const recordDonation = recorder\.recordDonation;\s*$/, "vacuity anchor: the recorder's tail");
});

test("the sub celebration carries a subscription-derived spendId", () => {
  const sync = read(SYNC);
  assert.match(sync, /if \(paid\.kind === "first"\) return \{ \.\.\.base, spendId: `sub:\$\{sub\.id\}`, months: 1 \};/,
    "month one's card has no subscription-derived spendId — one lost during a restart leaves the bar short on real money");
  assert.match(sync.slice(-300), /export const syncSubscriptionState = bound\.syncSubscription;\s*$/, "vacuity anchor: subscriptionSync's tail");
});

// A1-01: the "X subscribed" card is sent from ONE place, invoice.paid. While it hung off
// customer.subscription.created's state write, a .created that lost the delivery race to
// checkout.session.completed was dropped by the recency gate, and month one with it.
test("the route sends a sub card from exactly one place, and never from a state event", () => {
  const src = read(WEBHOOK);
  const paid = read(PAID_INVOICE);
  assert.equal((paid.match(/payload: \{\s*kind: "sub",/g) ?? []).length, 1, "a second sub card would double-announce or hang off a droppable event");
  assert.equal((src.match(/\bkind: "sub"/g) ?? []).length, 0, "the Stripe apply step builds no sub card of its own");
  assert.equal((src.match(/creditPaidInvoice\(/g) ?? []).length, 1, "one owed card in the whole Stripe apply step");
  const sync = src.match(/async function syncSubscription\([\s\S]*?\n\}\n?/)?.[0] ?? "";
  assert.match(sync, /invalidateTier\(matrixId\);/, "vacuity anchor: syncSubscription's body was not captured");
  assert.doesNotMatch(sync, /broadcastChatEvent\(|oweAndDeliver\(/, "a state event must not announce — invoice.paid owns the card");
  assert.match(src, /case "customer\.subscription\.created":\s*case "customer\.subscription\.updated":\s*case "customer\.subscription\.deleted":\s*await syncSubscription\(event\.data\.object as Stripe\.Subscription, event\.created\);/);
});

test("the gift celebration keeps its session-derived spendId", () => {
  const src = read(GIFTS);
  assert.match(src, /const spendId = `gift:\$\{sessionId\}`;[\s\S]{0,200}?await deps\.ledger\.oweAndDeliver\(\{ spendId, kind: "gift",[\s\S]{0,200}?kind: "gift",[\s\S]{0,300}?\bspendId,/,
    "announceGift lost its spendId — the round-2 dedup contract for gifts is broken");
  assert.match(src, /export function startGiftExpirySweep/,
    "vacuity anchor: giftServer's exports are gone — scan is reading the wrong file");
});

test("every money celebration caller goes through the owed-credit ledger, and it through the retrying delivery", () => {
  for (const f of [PAID_INVOICE, GIFTS, DONATIONS, PAYPAL]) {
    const src = read(f);
    assert.match(src, /import\s*\{[^}]*\b(ledgerCredits|createLedgerCredits)\b[^}]*\}\s*from\s*["'][^"']*ledgerCredits(?:\.ts)?["']/,
      `${f} does not credit through ledgerCredits — a credit kept only in memory is lost to a restart`);
    assert.doesNotMatch(src, /broadcastChatEvent\(/, `${f} sends a money card around the ledger`);
  }
  assert.doesNotMatch(read(WEBHOOK), /broadcastChatEvent\(/, "the Stripe apply step sends a money card around the ledger");
  const ledger = read(LEDGER);
  assert.match(ledger, /import\s*\{[^}]*broadcastChatEvent[^}]*\}\s*from\s*["']\.\/chatEventDelivery\.ts["']/,
    "the ledger must send with the retrying, loud-on-loss broadcastChatEvent — a single-shot streamApiPost swallows a failed delivery");
  assert.match(ledger, /export function startLedgerCreditSweep\(\): void \{/, "vacuity anchor: the ledger's sweep");
});

// ── Renewals ─────────────────────────────────────────────────────────────────
//
// Without invoice.paid a renewal reaches the webhook only as
// subscription.updated with announce off — no card, no bar credit, no
// stream.support_events row. invoice.paid is the event that says money moved
// for a cycle; its guards run in subRenewal.test.ts, this pins the wiring.

const MONEY_JS = "../stream-api/money.js";
const EVENT_BODY = "app/components/chatEventBody.tsx";

test("invoice.paid is handled, through the guarded paid-invoice helper, with an invoice-derived spendId", () => {
  const src = read(WEBHOOK);
  assert.match(src.slice(-300), /void notifyBadgesChanged\(\);\s*\}\s*$/, "vacuity anchor: the route's tail (syncSubscription) changed — re-check the read");
  assert.match(src, /case "invoice\.paid":\s*[\s\S]{0,600}?await recordPaidInvoice\(event\.data\.object as Stripe\.Invoice, event\.created\);/,
    "invoice.paid is not routed to recordPaidInvoice — month one and renewals fund nothing again");
  assert.match(src, /const card = await paidSubscriptionCard\(inv, eventAt\);\s*if \(!card\) return;/,
    "the billing_reason guard must run FIRST");
  assert.match(read(PAID_INVOICE), /kind: "sub",\s*spendId: card\.spendId,/);
  const sync = read(SYNC);
  assert.match(sync, /const paid = paidSubscriptionInvoice\(inv\);\s*if \(!paid\) return null;/);
  assert.match(sync, /spendId: `renewal:\$\{paid\.invoiceId\}`/,
    "the renewal card needs an invoice-derived spendId distinct from the first month's sub:<id>");
  const fn = src.match(/async function recordPaidInvoice\([\s\S]*?\n\}\n/)?.[0] ?? "";
  assert.ok(fn.includes("await creditPaidInvoice(card, "), "vacuity anchor: recordPaidInvoice's body was not captured");
  assert.doesNotMatch(fn, /INSERT INTO|UPDATE |pool\.query/,
    "recordPaidInvoice must not write site.subscriptions — syncSubscription stays the only writer of tier/status");
  const card = sync.match(/async function paidInvoiceCard\([\s\S]*?\n {2}\}\n/)?.[0] ?? "";
  assert.ok(card.includes("tenureMonths("), "vacuity anchor: paidInvoiceCard's body was not captured");
  assert.doesNotMatch(card, /INSERT INTO|UPDATE |writeTransition|writeState/,
    "paidInvoiceCard must not write subscription state");
});

test("a renewal reads as 'resubscribed · N months' on the card and the alert", () => {
  const body = read(EVENT_BODY);
  assert.match(body.slice(-200), /\}\s*$/, "vacuity anchor");
  assert.match(body, /\{months > 1 \? "resubscribed" : "subscribed"\}/, "the chat card's sub copy no longer distinguishes a renewal");
  assert.match(body, /months > 1 \? ` · \$\{months\} months` : ""/);
  const money = read(MONEY_JS);
  assert.match(money.slice(-300), /module\.exports = \{[\s\S]*\};\s*$/, "vacuity anchor: money.js tail");
  assert.match(money, /label: msg\.months > 1 \? 'resubscribed' : 'subscribed', tier: msg\.tier, months: msg\.months,/,
    "stream-api's alert label must follow the tenure too, or OBS says 'subscribed' on a 7th month");
});
