// Task 89 item 1: one viewer started five PayPal tips in a night, none was captured, and the site
// had not one line about it. Both routes now write one `[paypal]` line (lib/paypalTrace.ts) for
// every refusal they answer: which check, our row's id, PayPal's order id, status and issue code.
// Never an amount, a name, a payer field, an account id or a token. The capture route also tells
// the button whether money can have moved (`charged`), from paypalRefusalOf. Logging only: what
// each route refuses, and the order of its checks, is pinned by captureRoute.test.ts and
// orderRules.test.ts and does not change; the webhook and every ledger write are untouched.
// Source scans (the routes import @/ aliases node --test cannot resolve), anchored at the END.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../../../lib/testSource.ts";

const read = (rel: string) => { const raw = readFileSync(new URL(rel, import.meta.url), "utf8"); return { raw, src: stripComments(raw) }; };
const capture = read("./capture/route.ts");
const order = read("./order/route.ts");

/** Every `return new Response(…, { status: 4xx|5xx })` / `Response.json(…, { status })` that is not a 503 gate. */
function refusals(src: string): { at: number; status: number; before: string }[] {
  const out: { at: number; status: number; before: string }[] = [];
  for (const m of src.matchAll(/return (?:new Response|Response\.json)\([\s\S]*?status: (\d{3})/g)) {
    const status = Number(m[1]);
    if (status === 503) continue;
    const at = m.index!;
    // The statement before the return, back to the previous `;` `{` or `}` boundary before that one.
    out.push({ at, status, before: src.slice(Math.max(0, at - 400), at) });
  }
  return out;
}

for (const [name, f] of [["capture", capture], ["order", order]] as const) {
  test(`${name}: every refusal it answers writes one [paypal] line first`, () => {
    const r = refusals(f.src);
    assert.ok(r.length >= (name === "capture" ? 3 : 8), `${name}: found only ${r.length} refusals — the scan is vacuous`);
    for (const x of r) {
      const lastStmt = x.before.slice(x.before.lastIndexOf("\n", x.before.lastIndexOf("logPaypalRefusal(") ) );
      assert.match(x.before.slice(-260), new RegExp(`logPaypalRefusal\\("${name}", "[a-z_]+"`), `${name}: the ${x.status} at ${x.at} answers without a line: …${lastStmt.slice(-160)}`);
    }
  });

  test(`${name}: a line never carries an amount, a name, an account id, a message or the raw body`, () => {
    assert.ok((f.src.match(/logPaypalRefusal\("[a-z]+", "[a-z_]+", \{/g) ?? []).length >= 3, "no lines found — the scan is vacuous");
    for (const m of f.src.matchAll(/logPaypalRefusal\("[a-z]+", "[a-z_]+", (\{[^}]*\})\);/g)) {
      assert.doesNotMatch(m[1]!, /cents|amount|dollars|displayName|rawName|rawMsg|message|matrixId|buyer|body\b|session/, `a line names something it must not: ${m[1]}`);
    }
  });
}

test("capture: a malformed order id is refused without echoing it (it is the caller's junk, not our id)", () => {
  const at = capture.src.indexOf('"bad_order_id"');
  assert.ok(at > 0, "no bad_order_id line");
  assert.doesNotMatch(capture.src.slice(at, capture.src.indexOf(")", at)), /orderId/);
});

test("capture: a PayPal refusal logs PayPal's status, issue and debug id, and answers whether money can have moved", () => {
  const callAt = capture.src.indexOf("capturePaypalOrder(");
  const catchAt = capture.src.indexOf("catch", callAt);
  const block = capture.src.slice(catchAt, capture.src.indexOf("return Response.json({ ok: true })"));
  assert.match(block, /const r = paypalRefusalOf\(e\);/);
  assert.match(block, /logPaypalRefusal\("capture", "paypal_refused", \{ order: orderId, call: r\.call, paypal_status: r\.status, issue: r\.issue, debug_id: r\.debugId, charged: r\.charged \}\)/);
  assert.match(block, /Response\.json\(\{ error: "capture_failed", charged: r\.charged \}, \{ status: 502 \}\)/);
});

test("order: PayPal refusing the order is caught, logged with our row's id, and answered 502 — not an unhandled 500", () => {
  assert.match(order.src, /logPaypalRefusal\("order", "paypal_refused", \{ row: externalId, call: r\.call, paypal_status: r\.status, issue: r\.issue, debug_id: r\.debugId \}\)/);
  assert.match(order.src, /logPaypalRefusal\("order", "paypal_refused", \{ purpose: "points", call: r\.call, paypal_status: r\.status, issue: r\.issue, debug_id: r\.debugId \}\)/);
});

test("order: an opened order names our row and PayPal's order id — the handle a later capture line is matched by", () => {
  assert.match(order.src, /console\.info\("\[paypal\] order opened: row %s order %s via %s", externalId, orderId, fundingSource\)/);
});

test("both routes are whole — vacuity anchor", () => {
  for (const f of [capture, order]) {
    assert.ok(f.raw.trimEnd().endsWith("}"), "a route file is truncated");
    // The capture route also imports logPaypalCapture (task 124: a 2xx capture's own line).
    assert.match(f.src, /import \{ logPaypalRefusal(, logPaypalCapture)? \} from "@\/app\/lib\/paypalTrace";/);
  }
});
