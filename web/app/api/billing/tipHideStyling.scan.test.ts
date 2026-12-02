// "Hide my username styling" (ADR 0150) on the two tip routes. The routes import the `@/lib/db`
// and `@/auth` aliases, which `node --test` cannot resolve, so — like orderRules.test.ts — this is a
// SOURCE SCAN of the routes plus a real unit test of the one rule they call.
//
// What it pins: both routes read the checkbox through hideStylingRequested (signed-in, not
// anonymous, a literal true); the Stripe route stamps it on the session's metadata, the PayPal
// route on the pending row; the money fields those routes write are the same as before, the
// payer's matrix_id included; and the moderators' payment history does not read the flag at all
// (it is styling, not anonymity — mods still see who tipped).
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/api/billing/tipHideStyling.scan.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../../lib/testSource.ts";
import { hideStylingRequested } from "../../lib/tipCardIdentity.ts";

const read = (rel: string) => {
  const raw = readFileSync(new URL(rel, import.meta.url), "utf8");
  return { raw, src: stripComments(raw) };
};
const donate = read("./donate/route.ts");
const order = read("./paypal/order/route.ts");
const modPayments = read("../mod/payments/route.ts");

test("hideStylingRequested: only a literal true from a signed-in, non-anonymous tipper", () => {
  const me = "@casey:site.test";
  assert.equal(hideStylingRequested(true, { matrixId: me, anonymous: false }), true);
  assert.equal(hideStylingRequested(true, { matrixId: null, anonymous: false }), false, "a guest's card is plain already");
  assert.equal(hideStylingRequested(true, { matrixId: me, anonymous: true }), false, "anonymous shows no name at all");
  for (const raw of [false, "true", 1, "1", null, undefined, {}]) {
    assert.equal(hideStylingRequested(raw, { matrixId: me, anonymous: false }), false, `raw=${JSON.stringify(raw)}`);
  }
});

test("both tip routes read the checkbox through the one rule", () => {
  for (const [name, f] of [["donate", donate], ["paypal order", order]] as const) {
    assert.match(f.src, /import \{[^}]*\bhideStylingRequested\b[^}]*\} from "@\/app\/lib\/tipCardIdentity"/, `${name} does not import the rule`);
    assert.match(f.src, /hideStylingRequested\(body\?\.hideStyling, \{ matrixId, anonymous \}\)/, `${name} does not read body.hideStyling through the rule`);
  }
});

test("Stripe: the choice rides the Checkout Session's metadata — beside, not instead of, every field it had", () => {
  const meta = donate.src.match(/metadata: \{\s*kind: "donation",[\s\S]*?\n {4}\},/)?.[0] ?? "";
  assert.ok(meta.length > 0, "vacuity: the session metadata block was not found");
  assert.match(meta, /hide_styling: hideStyling \? "1" : "0"/);
  for (const field of ["matrix_id: matrixId", "display_name: displayName", "message: rawMsg", "anonymous: anonymous", "amount_cents: String\\(cents\\)"]) {
    assert.match(meta, new RegExp(field), `the metadata lost ${field}`);
  }
  // The amount line items are untouched by the choice.
  assert.doesNotMatch(donate.src.slice(donate.src.indexOf("line_items")), /unit_amount:[^\n]*hideStyling/);
});

test("PayPal: the pending row stores the choice and still stores the payer, the amount and the anonymity", () => {
  const ins = order.src.match(/INSERT INTO site\.donations[\s\S]*?\]\s*\)/)?.[0] ?? "";
  assert.ok(ins.length > 0, "vacuity: the pending-row INSERT was not found");
  assert.match(ins, /\(provider, external_id, status, matrix_id, display_name, message, amount_cents, currency, anonymous, hide_styling\)/);
  assert.match(ins, /\[externalId, matrixId, displayName, rawMsg, cents, anonymous, SITE_CURRENCY, hideStyling\]/);
});

test("the moderators' payment history is unchanged: it never reads the styling flag", () => {
  assert.match(modPayments.src, /export async function GET\(/, "vacuity: the mod payments route was not found");
  assert.doesNotMatch(modPayments.src, /hide_styling|hideStyling|tipIdentity/);
});

test("vacuity anchor: every scanned route was read to its end", () => {
  for (const [name, f] of [["donate", donate], ["paypal order", order], ["mod payments", modPayments]] as const) {
    const last = f.raw.trimEnd().split("\n").slice(-1)[0]!.trim();
    assert.ok(last.length > 0 && f.src.trimEnd().endsWith(last), `${name}: the scan lost the end of the file`);
  }
});
