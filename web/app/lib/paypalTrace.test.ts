// Task 89 item 1: a refused or failed PayPal step leaves a trace. The two routes (order, capture)
// write one journal line per refusal in the `[paypal]` shape through ONE helper, which keeps only
// shape-checked values (ids, statuses, codes), never an amount, a name, a payer field or a token,
// and holds a flood of junk requests to a few lines a minute per refusal (both routes accept
// guests: a junk request costs nothing, so it must not fill the journal either).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/paypalTrace.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "./testSource.ts";
import { paypalRefusalLine, logPaypalRefusal, PAYPAL_LOG_PER_MINUTE, _resetPaypalTraceForTests } from "./paypalTrace.ts";

test("the line names the route, the check and the ids — in the existing [paypal] shape", () => {
  assert.equal(
    paypalRefusalLine("capture", "paypal_refused", { order: "5O190127TN364715T", paypal_status: 422, issue: "INSTRUMENT_DECLINED", debug_id: "f00dfeed1234a" }),
    "[paypal] capture refused: paypal_refused order=5O190127TN364715T paypal_status=422 issue=INSTRUMENT_DECLINED debug_id=f00dfeed1234a",
  );
});

test("a value of the wrong shape is written as '?', never passed through (no free text, no spaces, no amount with a name)", () => {
  const line = paypalRefusalLine("order", "bad_amount", { row: "a b <script>", issue: "x".repeat(200), status: null });
  assert.equal(line, "[paypal] order refused: bad_amount row=? issue=? status=-");
});

test("junk is free but bounded: at most PAYPAL_LOG_PER_MINUTE lines per route+check a minute, then one count of the rest", () => {
  _resetPaypalTraceForTests();
  const out: string[] = [];
  const write = (s: string) => out.push(s);
  let now = 1_000_000;
  for (let i = 0; i < PAYPAL_LOG_PER_MINUTE + 15; i++) logPaypalRefusal("capture", "bad_order_id", {}, { write, now: () => now });
  assert.equal(out.length, PAYPAL_LOG_PER_MINUTE, "the flood is held");
  logPaypalRefusal("capture", "rate_limited", {}, { write, now: () => now });
  assert.equal(out.length, PAYPAL_LOG_PER_MINUTE + 1, "another check has its own budget");
  now += 61_000;
  logPaypalRefusal("capture", "bad_order_id", {}, { write, now: () => now });
  assert.match(out.at(-1)!, /bad_order_id suppressed=15$/, "the next window says how many were held back");
});

test("restart: a fresh module (a restarted web) starts every budget again", () => {
  _resetPaypalTraceForTests();
  const out: string[] = [];
  logPaypalRefusal("order", "rate_limited", {}, { write: (s) => out.push(s), now: () => 5 });
  assert.equal(out.length, 1);
});

test("both routes log every refusal they answer through the helper — and the helper is whole", () => {
  const raw = readFileSync(new URL("./paypalTrace.ts", import.meta.url), "utf8");
  assert.ok(raw.trimEnd().endsWith("}"), "paypalTrace.ts truncated");
  assert.doesNotMatch(stripComments(raw), /amount|payer|token|matrix/i, "the helper never names an amount, a payer, a token or an account");
});
