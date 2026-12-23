// POST /api/billing/paypal/capture, RUN (task 124): the real route and the real PayPal client, with
// sign-in stubbed and PayPal answered by a stubbed fetch — nothing here talks to PayPal.
// 2026-12-04: PayPal accepted a tip's capture but held the money (capture PENDING, reason ECHECK);
// the route answered `{ ok: true }` on any 2xx, the button said it worked, and the payer paid again.
// Now: PENDING answers `{ ok: true, held: "echeck" | "review" }`, a DECLINED or FAILED capture inside
// a 2xx is a refusal (`capture_failed`, charged "no"), and every capture leaves ONE `[paypal]`
// journal line: the order id, the capture status and the reason — never a payer field.
// Run: env -u DATABASE_URL -u DB_PASSWORD systemd-run --user --scope -p MemoryMax=8G node --test app/api/billing/paypal/capture/held.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../../lib/testStubs.ts";
import { PEER_HEADER } from "../../../../lib/rateLimit.ts";

stubModules({ "@/auth": `export async function auth() { return null; }` });

const ENV: Record<string, string> = { PAYPAL_CLIENT_ID: "test-client-id", PAYPAL_CLIENT_SECRET: "test-client-secret", PAYPAL_ENV: "sandbox" };
const savedEnv = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
Object.assign(process.env, ENV);

const route = await import("./route.ts");
const { _resetPaypalTraceForTests } = await import("../../../../lib/paypalTrace.ts");

const ORDER = "5O190127TN364715T";
let captureText = "";
const realFetch = globalThis.fetch;
const realInfo = console.info;
const realWarn = console.warn;
let lines: string[] = [];
let peer = 0;

test.beforeEach(() => {
  _resetPaypalTraceForTests();
  lines = [];
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    if (u.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "tok-test", expires_in: 3600 });
    if (u.endsWith(`/v2/checkout/orders/${ORDER}/capture`)) return new Response(captureText, { status: 201, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const keep = (s: unknown) => { if (typeof s === "string" && s.startsWith("[paypal]")) lines.push(s); };
  console.info = keep as typeof console.info;
  console.warn = keep as typeof console.warn;
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
  console.info = realInfo;
  console.warn = realWarn;
});
test.after(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

/** PayPal's 2xx capture answer, with the payer fields the real one carries. */
function answer(status: string, reason?: string): string {
  return JSON.stringify({
    id: ORDER, status: "COMPLETED",
    payer: { name: { given_name: "Robin", surname: "Example" }, email_address: "robin.payer@example.test" },
    purchase_units: [{ payments: { captures: [{ id: "3C679366HH908993F", status, ...(reason ? { status_details: { reason } } : {}) }] } }],
  });
}

async function capture(text: string) {
  captureText = text;
  peer += 1;
  const res = await route.POST(new Request("https://site.test/api/billing/paypal/capture", {
    method: "POST", body: JSON.stringify({ orderId: ORDER }), headers: { [PEER_HEADER]: `198.51.100.${peer}` },
  }) as never);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

test("a capture PayPal holds for a bank payment (PENDING, ECHECK) answers held: echeck — not a plain success", async () => {
  const r = await capture(answer("PENDING", "ECHECK"));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, held: "echeck" });
});

test("a capture PayPal holds for any other reason answers held: review", async () => {
  const r = await capture(answer("PENDING", "PENDING_REVIEW"));
  assert.deepEqual([r.status, r.json], [200, { ok: true, held: "review" }]);
  const none = await capture(answer("PENDING"));
  assert.deepEqual([none.status, none.json], [200, { ok: true, held: "review" }]);
});

test("a COMPLETED capture, or one whose status cannot be read, answers as before", async () => {
  assert.deepEqual(await capture(answer("COMPLETED")), { status: 200, json: { ok: true } });
  assert.deepEqual(await capture("not json"), { status: 200, json: { ok: true } });
});

test("a DECLINED or FAILED capture inside a 2xx is a refusal: capture_failed, not charged", async () => {
  for (const s of ["DECLINED", "FAILED"]) {
    const r = await capture(answer(s));
    assert.deepEqual([r.status, r.json], [502, { error: "capture_failed", charged: "no" }], s);
  }
});

test("every capture leaves exactly one [paypal] line: order id, capture status and reason", async () => {
  await capture(answer("PENDING", "ECHECK"));
  assert.equal(lines.length, 1, `expected one line, got ${JSON.stringify(lines)}`);
  assert.match(lines[0]!, new RegExp(`order=${ORDER}`));
  assert.match(lines[0]!, /capture_status=PENDING/);
  assert.match(lines[0]!, /reason=ECHECK/);
  lines = [];
  await capture(answer("COMPLETED"));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /capture_status=COMPLETED/);
  lines = [];
  await capture(answer("DECLINED"));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /capture_status=DECLINED/);
});

test("neither the answer nor the line carries the payer's name or email", async () => {
  const r = await capture(answer("PENDING", "ECHECK"));
  const seen = JSON.stringify(r.json) + lines.join("\n");
  assert.ok(lines.length === 1, "vacuity anchor: the line was written");
  assert.doesNotMatch(seen, /Robin|Example|example\.test|3C679366HH908993F/);
});
