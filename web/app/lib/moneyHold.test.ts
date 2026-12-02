// The site's money hold (moneyHold.ts, task 79): the Stripe and PayPal webhooks keep a verified event
// on disk while an update has the front door closed, and the replay applies it through the route's
// own post-verification path once the door opens. The hold itself (the journal, the replay rules) is
// the shared config/money-journal.mjs, run for real in stream-api's money-hold tests; here: the
// site's copy reads its environment, is OFF where there is no door, and each route keeps only
// after its signature check and before anything is written.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripComments } from "./testSource.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bb-web-hold-"));
const doorDir = path.join(root, "door");
const dir = path.join(root, "money-journal", "web");
fs.mkdirSync(doorDir, { recursive: true });
fs.mkdirSync(dir, { recursive: true });
const keyFile = path.join(root, "money-key");
fs.writeFileSync(keyFile, "ab".repeat(32), { mode: 0o400 });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("the site Black Branch was cut from (no door folder, no journal folder): nothing is ever held", async () => {
  delete process.env.BB_DOOR_DIR;
  delete process.env.BB_MONEY_JOURNAL_DIR;
  delete (globalThis as { __bbMoneyHold?: unknown }).__bbMoneyHold;
  const { keepMoneyEvent } = await import("./moneyHold.ts");
  fs.writeFileSync(path.join(doorDir, "closed"), "since=x\n");
  fs.writeFileSync(path.join(doorDir, "journal"), "reads=1\n");
  // The hold off: the line's builder is never called, so a throwing one cannot turn into a 503.
  let built = 0;
  assert.equal(keepMoneyEvent("stripe", "stripe:evt_1", () => { built++; throw new Error("the strip failed"); }), null);
  assert.equal(built, 0);
  assert.equal(fs.existsSync(path.join(dir, "journal.jsonl")), false);
});

test("a bundle: kept while the door is closed by an updater that replays; not kept once it is open", async () => {
  process.env.BB_DOOR_DIR = doorDir;
  process.env.BB_MONEY_JOURNAL_DIR = dir;
  process.env.BB_MONEY_KEY_FILE = keyFile;
  delete (globalThis as { __bbMoneyHold?: unknown }).__bbMoneyHold;
  const { keepMoneyEvent } = await import("./moneyHold.ts");
  const raw = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
  const saved = console.log;
  console.log = () => {};
  try {
    const line = keepMoneyEvent("stripe", "stripe:evt_1", () => ({ raw }));
    assert.ok(line && line.id);
    const text = fs.readFileSync(path.join(dir, "journal.jsonl"), "utf8");
    const kept = JSON.parse(text.trim());
    assert.match(kept.mac, /^[0-9a-f]{64}$/, "sealed with the site's own key");
    assert.deepEqual([kept.ingress, kept.key, kept.fields.raw], ["stripe", "stripe:evt_1", raw], "the verified bytes, as they came");
    fs.rmSync(path.join(doorDir, "closed"));
    let built = 0;
    assert.equal(keepMoneyEvent("paypal", "paypal:WH-1", () => { built++; throw new Error("x"); }), null, "the door open: applied as always");
    assert.equal(built, 0, "the door open: the line is never built");
  } finally { console.log = saved; }
});

// Each route: verified → kept (and answered ok) or applied; a line that cannot be written answers
// 503 + Retry-After — never ok.
for (const [name, file, verify, apply] of [
  ["Stripe", "../api/billing/webhook/route.ts", "stripe.webhooks.constructEvent(raw, sig, secret)", "await applyStripeEvent(event)"],
  ["PayPal", "../api/billing/paypal/webhook/route.ts", "if (!verified)", "await applyPaypalEvent(event)"],
] as const) {
  test(`${name}: the event is kept only after its signature check, before anything is applied, and a write that fails answers 503`, () => {
    const raw = fs.readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(raw.trimEnd().endsWith("}"), `${file} read whole`);
    const s = stripComments(raw);
    const v = s.indexOf(verify);
    const k = s.indexOf("keepMoneyEvent(");
    const a = s.indexOf(apply);
    assert.ok(v > 0 && k > v && a > k, `${name}: verify, then keep, then apply`);
    const keepBlock = s.slice(k, a);
    assert.match(keepBlock, /catch \(e\) \{[\s\S]*status: 503, headers: \{ "Retry-After": "120" \}/, "a line that cannot be written answers 503");
    assert.match(keepBlock, /if \(kept\) return /, "kept: answered ok without applying");
    assert.equal([...s.matchAll(/keepMoneyEvent\(/g)].length, 1);
    // The strip runs only inside the builder the hold calls when it really keeps (review point 3).
    assert.match(s, /keepMoneyEvent\("(stripe|paypal)", `(stripe|paypal):\$\{event\.id\}`, \(\) => \(\{ raw: keptProviderEvent\(raw\) \}\)\)/);
    assert.equal([...s.matchAll(/keptProviderEvent\(/g)].length, 1, "the strip is called nowhere else");
  });
}

// A kept event holds only what a money path reads (task 79): the personal blocks providers send are
// removed before it is written, and no module either switch reaches reads any of them.
test("the personal fields are removed before an event is kept, at any depth; what the paths read stays", async () => {
  const { keptProviderEvent } = await import("./moneyHold.ts");
  const stripe = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", created: 1, data: { object: {
    id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 500, currency: "usd", payment_intent: "pi_1",
    metadata: { kind: "donation", display_name: "casey", message: "hi" },
    customer_details: { email: "payer@site.test", name: "Casey Example", address: { line1: "1 Road" }, phone: "+1" },
    customer_email: "payer@site.test", shipping_details: { name: "Casey Example" } } } });
  const kept = JSON.parse(keptProviderEvent(stripe));
  assert.deepEqual(kept.data.object, { id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 500, currency: "usd", payment_intent: "pi_1",
    metadata: { kind: "donation", display_name: "casey", message: "hi" } });
  const paypal = JSON.stringify({ id: "WH-1", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: "CAP-1", amount: { value: "5.00", currency_code: "USD" }, custom_id: "x",
    payer: { email_address: "p@site.test", name: { given_name: "Casey", surname: "Example" } },
    subscriber: { payer_id: "P1", email_address: "p@site.test", name: { given_name: "Casey", surname: "Example" }, shipping_address: { address: { line1: "1" } } } } });
  const kp = JSON.parse(keptProviderEvent(paypal));
  assert.deepEqual(kp.resource, { id: "CAP-1", amount: { value: "5.00", currency_code: "USD" }, custom_id: "x", subscriber: { payer_id: "P1" } });
});

test("no module the Stripe or PayPal switch reaches reads a field the journal does not keep", async () => {
  const { PROVIDER_PERSONAL_FIELDS } = await import("./moneyHold.ts");
  const files = ["stripeWebhookApply.ts", "paypalWebhookApply.ts", "paymentEventHandlers.ts", "paymentReversalsLedger.ts", "giftServer.ts", "coinsServer.ts",
    "tipCredit.ts", "subscriptionSync.ts", "subscriptions/stripeRecords.ts", "subscriptions/paypal.ts", "subscriptions/paypalRecords.ts", "paypalWebhookHandlers.ts",
    "paypalSubscriptions.ts", "tipCardIdentity.ts", "chatEventDelivery.ts", "stripeWebhookEvents.ts"];
  let read = 0;
  for (const f of files) {
    const s = stripComments(fs.readFileSync(new URL(`./${f}`, import.meta.url), "utf8"));
    read += s.length;
    for (const k of PROVIDER_PERSONAL_FIELDS) {
      assert.doesNotMatch(s, new RegExp(`\\.${k}\\b|\\["${k}"\\]`), `${f} reads ${k}: a kept event would replay without it — remove it from PROVIDER_PERSONAL_FIELDS`);
    }
  }
  assert.ok(read > 100_000, `vacuity: ${read} characters of the money modules read`);
});
