// The PayPal webhook door, RUN (security read S9b): anyone could POST the five transmission headers
// with a paypal.com certificate URL, and every such POST cost the site a PayPal token fetch and a
// verify call — enough of them and PayPal throttles the site, delaying real deliveries. Now each
// address gets 30 verify attempts a minute; past that it is answered 429 (PayPal retries any
// non-2xx delivery, 25 times over three days) and PayPal is never asked. A real install sees a
// handful of PayPal deliveries an hour, from PayPal's own addresses.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/billing/paypal/webhook/limit.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../../lib/testStubs.ts";
import { PEER_HEADER } from "../../../../lib/rateLimit.ts";

const S = { verifies: 0, handled: 0, valid: false };
(globalThis as unknown as { __ppLimit: typeof S }).__ppLimit = S;
const G = "globalThis.__ppLimit";

stubModules({
  "@/app/lib/paypalClient": `export const paypalModuleOn = () => true;
    export const paypalWebhookConfigured = () => true;
    export async function verifyPaypalWebhook() { ${G}.verifies++; return ${G}.valid; }`,
  "@/app/lib/paypalWebhookHandlers": `export async function onCaptureCompleted() { ${G}.handled++; }
    export async function onCaptureRefunded() {} export async function onDisputeResolved() {} export async function onCaptureReversed() {}`,
  "@/app/lib/paymentReversalsLedger": `export async function reversePaypalSupport() {}`,
  "@/app/lib/subscriptions/paypal": `export async function onPaypalSubscriptionEvent() {} export async function onPaypalSaleCompleted() {}
    export async function onPaypalSaleRefunded() {} export async function onPaypalSaleReversed() {} export async function onPaypalSaleDisputeResolved() {}`,
});

const route = await import("./route.ts");
const fresh = async (tag: string) => (await import(`./route.ts?${tag}`)) as typeof route;

const DELIVERY_HEADERS = {
  "paypal-transmission-id": "t-1", "paypal-transmission-time": "2026-11-11T00:00:00Z",
  "paypal-transmission-sig": "sig", "paypal-auth-algo": "SHA256withRSA",
  "paypal-cert-url": "https://api.paypal.com/v1/notifications/certs/CERT-1",
};
const BODY = JSON.stringify({ id: "WH-1", event_type: "PAYMENT.CAPTURE.COMPLETED", create_time: "2026-11-11T00:00:00Z", resource: {} });

function post(peer: string, POST = route.POST, headers: Record<string, string> = DELIVERY_HEADERS) {
  return POST(new Request("https://site.test/api/billing/paypal/webhook", {
    method: "POST", body: BODY, headers: { ...headers, [PEER_HEADER]: peer },
  }) as never);
}

const realNow = Date.now;
test.afterEach(() => { Date.now = realNow; S.verifies = 0; S.handled = 0; S.valid = false; });

test("forged deliveries from one address: 30 a minute reach PayPal, the rest are refused 429 before PayPal is asked", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 40; i++) statuses.push((await post("198.51.100.9")).status);
  assert.equal(S.verifies, 30, "a forger reached PayPal's verify call without bound");
  assert.deepEqual(statuses.slice(0, 30), Array(30).fill(400));
  assert.deepEqual(statuses.slice(30), Array(10).fill(429));
  const limited = await post("198.51.100.9");
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(S.verifies, 30);
});

test("a flood from one address never limits PayPal's own deliveries from another", async () => {
  for (let i = 0; i < 40; i++) await post("198.51.100.10");
  S.valid = true;
  const real = await post("173.0.80.1");
  assert.equal(real.status, 200);
  assert.equal(S.handled, 1, "the real delivery was not handled");
});

test("junk without PayPal's headers is refused free: it never counts toward an address's limit", async () => {
  for (let i = 0; i < 100; i++) assert.equal((await post("198.51.100.11", route.POST, {})).status, 400);
  assert.equal(S.verifies, 0);
  S.valid = true;
  assert.equal((await post("198.51.100.11")).status, 200, "junk used up the address's real budget");
});

test("retry: a limited delivery that PayPal sends again after the window is verified and handled", async () => {
  let now = realNow();
  Date.now = () => now;
  S.valid = true;
  for (let i = 0; i < 30; i++) await post("198.51.100.12");
  const limited = await post("198.51.100.12");
  assert.equal(limited.status, 429);
  const before = S.handled;
  now += 61_000; // PayPal's first retry comes minutes later
  const retry = await post("198.51.100.12");
  assert.equal(retry.status, 200);
  assert.equal(S.handled, before + 1, "the retried delivery was not handled");
});

test("restart: a fresh server process starts with an empty window and still enforces it", async () => {
  for (let i = 0; i < 30; i++) await post("198.51.100.13");
  assert.equal((await post("198.51.100.13")).status, 429);
  const { POST } = await fresh("restart");
  S.verifies = 0;
  for (let i = 0; i < 30; i++) assert.equal((await post("198.51.100.13", POST)).status, 400);
  assert.equal((await post("198.51.100.13", POST)).status, 429);
  assert.equal(S.verifies, 30);
});
