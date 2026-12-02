// The tip routes' donor name and message (the review of 2d24b910): since the two cleaners return ""
// for text that shows nothing, a name or message made only of such characters is the SAME state as
// a blank box — which was always possible — and touches no money: no amount, no alert skipped, no
// change to how two deliveries of one payment dedupe.
//
// Real execution where the code can run under node --test (the name rule, the cleaners, the PayPal
// capture handler); a source scan where it cannot (the two order routes and the Stripe webhook
// import the `@/lib/db` alias), with the vacuity anchor at the END of the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeLedgerRows } from "./testLedgerRows.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sanitizeChatMessage, sanitizeDisplayName } from "./sanitize.ts";
import { createTipDisplayNameServer } from "./tipDisplayNameServer.ts";
import { createPaypalWebhookHandlers } from "./paypalWebhookHandlers.ts";
import { donationTtsChars } from "./donationTts.ts";
import { stripComments } from "./sourceText.mjs";
process.env.STREAM_API_URL ??= "http://stream-api.test";

const BLANKS = ["\u{3164}", "\u{115F}\u{1160}", "\u{FFA0}", "\u{AD}", "\u{2800}\u{2800}", " \u{3164} "];

const namePool = () => {
  const seen: unknown[] = [];
  return { seen, pool: { query: async (_s: string, p: unknown[] = []) => { seen.push(p); return { rows: [{ display_name: "Rosalind" }], rowCount: 1 }; } } as never };
};

test("donor name: a name that shows nothing resolves exactly as a blank box — guest, signed in (their own name), anonymous", async () => {
  for (const b of BLANKS) {
    const rawName = sanitizeDisplayName(b);
    assert.equal(rawName, "", "the cleaner's result");
    for (const who of [{ matrixId: null, anonymous: false }, { matrixId: "abc123", anonymous: false }, { matrixId: "abc123", anonymous: true }]) {
      const a = namePool(), z = namePool();
      const got = await createTipDisplayNameServer({ pool: a.pool }).resolveTipDisplayName({ ...who, rawName });
      const blankBox = await createTipDisplayNameServer({ pool: z.pool }).resolveTipDisplayName({ ...who, rawName: "" });
      assert.equal(got, blankBox, JSON.stringify(who));
      assert.deepEqual(a.seen, z.seen, "the same lookups as a blank box");
    }
  }
});

test("donor message: a message that shows nothing is no message — never over the cap (no refusal), never cut, at every tier", () => {
  for (const usd of [1, 5, 20, 100, 1000]) {
    const max = donationTtsChars(usd);
    for (const b of BLANKS) {
      const m = sanitizeChatMessage(b, max + 1);
      assert.equal(m, "");
      assert.ok(!(m.length > max), "the route's over-length refusal does not fire");
    }
  }
});

// ── The PayPal capture, run for real: a row the order route stored from blank inputs ─────────────
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", "paypal", "payment.capture.completed.json"), "utf8"));
const CENTS = Math.round(Number(fixture.resource.amount.value) * 100);

test("a PayPal tip with a name and message that showed nothing: the full amount, one alert, the same credit key — and a second delivery celebrates nothing", async () => {
  let delivered = 0;
  const credits: unknown[] = [];
  const ledger = fakeLedgerRows();
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      if (/SELECT matrix_id, anonymous FROM site\.donations WHERE external_id = \$1 AND provider = 'paypal'/.test(sql)) return { rows: [{ matrix_id: "@donor:site.test", anonymous: false }], rowCount: 1 };
      if (/UPDATE site\.donations\s*\n?\s*SET status = 'completed'/.test(sql)) {
        delivered++;
        // The first delivery completes the pending row; a redelivery finds it completed (0 rows).
        return delivered === 1
          ? { rows: [{ id: 1, matrix_id: "@donor:site.test", display_name: sanitizeDisplayName("\u{3164}"), message: sanitizeChatMessage("\u{2800}"), anonymous: false, hide_styling: false, ordered_cents: CENTS }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      return ledger(sql, params) ?? { rows: [], rowCount: 0 }; // the owed credit's row (task 108 fix round)
    },
    connect: async () => ({ query: (sql: string, params?: unknown[]) => pool.query(sql, params), release: () => {} }), // the UPDATE's transaction (task 96)
  };
  const sent: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const { onCaptureCompleted } = createPaypalWebhookHandlers({
    pool: pool as never,
    getChatIdentity: async () => ({ username: "Rosalind", usernameColor: null, usernameStyle: null }),
    credits: { recordTipCredit: async (a: unknown) => { credits.push(a); }, recordPurchaseCredit: async () => {}, clawbackForPayment: async () => {}, restoreClawback: async () => {} } as never,
  });
  await onCaptureCompleted(fixture);
  await onCaptureCompleted(fixture);
  assert.equal(sent.length, 1, "one alert, not zero (a blank message skips nothing) and not two (the redelivery dedupes)");
  const card = sent[0]!;
  assert.equal(card.kind, "donation");
  assert.equal(card.amount, CENTS, "the full captured amount");
  assert.equal(card.spendId, `donation:paypal:${fixture.resource.id}`, "the capture-derived key the stream ledger dedupes on");
  assert.equal(card.message, "");
  assert.equal(card.anonymous, false);
  // The credit is keyed on the capture id both times (idempotent on its own ref), never on the words.
  assert.equal(credits.length, 2);
  assert.deepEqual(credits[0], credits[1]);
  assert.equal((credits[0] as { ref: string }).ref, `paypal:${fixture.resource.id}`);
  assert.equal((credits[0] as { cents: number }).cents, CENTS);
});

// ── Source scans: the code that cannot run here ─────────────────────────────────────────────────
const web = process.cwd();
const src = (f: string) => stripComments(readFileSync(join(web, f), "utf8"));

test("the two order routes: the amount comes from the request's amount only, never from the name or the message", () => {
  for (const f of ["app/api/billing/donate/route.ts", "app/api/billing/paypal/order/route.ts"]) {
    const s = src(f);
    const centsLine = s.split("\n").find((l) => /\bconst cents\b/.test(l));
    assert.ok(centsLine, `${f}: cents is computed in the route`);
    assert.doesNotMatch(centsLine!, /rawName|rawMsg|displayName|message/, f);
    // What reaches the provider / the row as money is `cents`.
    assert.match(s, /unit_amount: cents|amount_cents: String\(cents\)|\[externalId, matrixId, displayName, rawMsg, cents,/, f);
  }
  assert.match(src("app/api/billing/donate/route.ts"), /amount_cents: String\(cents\)/);
});

test("the Stripe webhook: the amount is Stripe's own, the row dedupes on the session, the alert on a session key — none built from the name or the message", () => {
  // The webhook's donation recorder (donationRecorder.ts, task 96); its redelivery behavior runs for
  // real in ledgerCredits.db.test.ts.
  const s = src("app/lib/donationRecorder.ts");
  const fn = s.slice(s.indexOf("async function recordDonation"), s.indexOf("return { recordDonation };"));
  assert.ok(fn.length > 0, "vacuity: recordDonation's body was captured");
  assert.match(fn, /const amount = cs\.amount_total \?\? 0;/);
  assert.match(fn, /const message = cs\.metadata\?\.message \|\| null;/, "an empty message is no message");
  assert.match(fn, /ON CONFLICT \(stripe_session_id\) DO NOTHING/);
  assert.match(fn, /if \(\(ins\.rowCount \?\? 0\) === 0\) return null;[\s\S]{0,200}?return deps\.ledger\.owe\(db, creditFor\(gone\)\);/, "the row and its owed credit commit together");
  assert.match(fn, /if \(fresh\) \{ if \(fresh\.owed\) await deps\.ledger\.deliver\(fresh\); \}\s*else await deps\.ledger\.settle\(spendId\);/,
    "a redelivery sends only a credit still owed — never a delivered one again — and what is sent is what is stored");
  assert.match(fn, /const spendId = `donation:\$\{cs\.id\}`;/);
  assert.doesNotMatch(fn, /if \(!message\)|if \(!displayName\)/, "nothing returns early on an empty name or message");
});

// Vacuity anchor (END of the file): the scanned files are the real ones.
test("vacuity: the scanned routes are whole", () => {
  for (const f of ["app/api/billing/donate/route.ts", "app/api/billing/paypal/order/route.ts", "app/lib/stripeWebhookApply.ts"]) {
    assert.ok(src(f).length > 2000, f);
  }
  assert.ok(src("app/lib/stripeWebhookApply.ts").includes("async function recordPaidInvoice"));
});
