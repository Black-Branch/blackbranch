// POST /api/billing/checkout, RUN: a subscription is sold only at a tier of the list that is not
// hidden and has a usable Stripe price of its own; anything else is refused before Stripe is asked.
// The route is the real one; sign-in, Stripe, the price read and the checkout opener are stubs.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/billing/checkout/tierGate.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../lib/testStubs.ts";

const S = { prices: {} as Record<string, { id: string } | null>, opened: [] as string[] };
(globalThis as unknown as { __checkoutGate: typeof S }).__checkoutGate = S;
const G = "globalThis.__checkoutGate";

stubModules({
  "@/lib/db": `export default { query: async () => ({ rows: [{ gift_expires: null }] }) };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "@checkout-fan:site.test"; }`,
  "@/app/lib/stripe": `export const stripeConfigured = () => true; export const publicOrigin = (o) => o;
    export const getStripe = () => ({ checkout: { sessions: { create: async (a) => { ${G}.opened.push(a.line_items[0].price); return { client_secret: "cs_secret_made_up" }; } } } });`,
  "@/app/lib/billingServer": `export const supportBranding = () => ({}); export const SAVED_PM_OPTIONS = {}; export const CUSTOMER_UPDATE = {};`,
  "@/app/lib/stripeCustomer": `export async function ensureStripeCustomerOrBusy() { return "cus_made_up"; }`,
  "@/app/lib/subscriptionCheckout": `export async function openSubscriptionCheckout(_m, _c, open) { return { kind: "opened", session: await open() }; }`,
  "@/app/lib/supporterPrice": `export async function tierPrice(id) { return ${G}.prices[id] ?? null; }`,
  "@/app/lib/subscriptions/entitlement": `export async function subscribedElsewhere() { return null; } export const subscriptionSources = () => ["stripe"];`,
});

const { createInstanceReader } = await import("../../../lib/instanceConfigServer.ts");
const R = globalThis as typeof globalThis & { __instanceReader?: ReturnType<typeof createInstanceReader> };
const tiers = [
  { id: "supporter", name: "Supporter", priceId: null, badgeId: null, perks: ["badge"], hidden: false },
  { id: "t_gold", name: "Gold", priceId: "price_GoldMadeUp", badgeId: null, perks: ["badge"], hidden: false },
  { id: "t_old", name: "Old", priceId: "price_OldMadeUp", badgeId: null, perks: ["badge"], hidden: true },
];
const reader = createInstanceReader({
  env: () => ({}), queryPlain: async () => [{ key: "billing.tiers", value: JSON.stringify(tiers) }], fetchSecrets: async () => ({ values: {} }),
  queryChainBuilt: async () => false, now: () => Date.now(), log: { warn() {}, error() {}, log() {} },
});
assert.equal(await reader.load(), true);
R.__instanceReader = reader;

const { POST } = await import("./route.ts");
const post = async (body: unknown) => {
  const url = "https://site.test/api/billing/checkout";
  const req = Object.assign(new Request(url, { method: "POST", body: JSON.stringify(body) }), { nextUrl: new URL(url) });
  const res = await POST(req as never);
  return res.status;
};
test.beforeEach(() => { S.opened = []; S.prices = { supporter: { id: "price_SupporterMadeUp" }, t_gold: { id: "price_GoldMadeUp" }, t_old: { id: "price_OldMadeUp" } }; });

test("each tier on sale opens a checkout at its own price", async () => {
  assert.equal(await post({ tier: "t_gold" }), 200);
  assert.equal(await post({ tier: "supporter" }), 200);
  assert.deepEqual(S.opened, ["price_GoldMadeUp", "price_SupporterMadeUp"]);
});

test("a hidden tier, a tier not in the list or an inherited name is refused before Stripe", async () => {
  for (const tier of ["t_old", "t_gone", "toString", "__proto__", 5, null]) assert.equal(await post({ tier }), 400, String(tier));
  assert.deepEqual(S.opened, []);
});

test("a tier without a usable price is not offered: 404, never a checkout", async () => {
  S.prices.t_gold = null;
  assert.equal(await post({ tier: "t_gold" }), 404);
  assert.deepEqual(S.opened, []);
});
