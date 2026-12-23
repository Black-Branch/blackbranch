// The website's five switches (config/modules.mjs: stripe, paypal, push, announce, youtube), RUN:
// each module's own part, with its switch off and then on, through the real routes and server
// functions and the same settings reader the site uses (createInstanceReader, every key present,
// made-up values). Off: what the manifest's "Off:" sentence says is gone is gone; on: the same call
// gets past the switch; and a neighbouring part still answers while one is off.
//
// This is the proof a manifest names with `doneTest: ['web:moduleOff']` (the field's header in
// config/modules.mjs); the last test holds the two together.
//
// Stubbed at their module seams: the database (a recorder, never a connection), the sign-in (a
// made-up admin), and the network (any fetch fails the test).
//
// Run: systemd-run --user --scope -p MemoryMax=3G --quiet node --test app/lib/moduleOff.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import "./testInstallValues.ts";
import "./testTsx.ts";
import { createInstanceReader } from "./instanceConfigServer.ts";
import { INSTANCE_KEYS, MODULES } from "./instanceSchema.generated.mjs";

type Q = { sql: string; params: unknown[] };
type State = { queries: Q[]; signedIn: boolean };
const S: State = { queries: [], signedIn: true };
(globalThis as unknown as { __moduleOff: State }).__moduleOff = S;
const G = "globalThis.__moduleOff";
const ADMIN = "@casey:example.tv";

const STUBS: Record<string, string> = {
  "@/lib/db": `
    const query = async (sql, params) => {
      ${G}.queries.push({ sql: String(sql), params: params ?? [] });
      if (/SELECT is_admin FROM site\\.users/.test(sql)) return { rows: [{ is_admin: true }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    };
    export default { query, connect: async () => ({ query, release() {} }) };`,
  "@/auth": `
    export async function auth() { return ${G}.signedIn ? { user: { id: "${ADMIN}" }, sessionId: "session-casey" } : null; }
    export const handlers = {}; export async function signIn() {} export async function signOut() {}`,
};
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    return specifier in STUBS ? { url: `stub:${specifier}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

globalThis.fetch = (async (u: unknown) => {
  throw new Error(`no network in this test: ${String(u)}`);
}) as typeof fetch;

// Every key the five modules read, present; made-up values. A push key is any 32-octet scalar.
const KEYS: Record<string, unknown> = {
  "stripe.secretKey": "sk_test_made_up_key", "stripe.publishableKey": "pk_test_made_up_key", "stripe.webhookSecret": "whsec_madeupmadeupmadeup",
  "paypal.env": "sandbox", "paypal.clientId": "madeup-client-id", "paypal.clientSecret": "madeup-client-secret", "paypal.webhookId": "WH-MADEUP0000000",
  "push.vapidKey": Buffer.alloc(32, 7).toString("base64url"),
  "announce.roomId": "!announce:example.tv", "announce.as": "account", "announce.accountId": "@herald:example.tv", "announce.matrixToken": "madeup-matrix-token",
  "announce.onGoLive": true,
  "platform.youtube.channelId": "UCmadeupchannel0000000", "youtube.apiKey": "madeup-youtube-key",
  "streamer.matrixId": ADMIN,
};
const SWITCHES = ["stripe", "paypal", "push", "announce", "youtube"] as const;
type Id = (typeof SWITCHES)[number];
const SECRET = new Set(INSTANCE_KEYS.filter((e) => e.secret).map((e) => e.key));
const quiet = { warn() {}, error() {}, log() {} };
const R = globalThis as typeof globalThis & { __instanceReader?: ReturnType<typeof createInstanceReader> };

/** The site's settings reader with every key present and only `off` switched off. */
async function switches(off: Id[]) {
  const all: Record<string, unknown> = { ...KEYS, ...Object.fromEntries(SWITCHES.map((id) => [`modules.${id}`, !off.includes(id)])) };
  const plain = Object.entries(all).filter(([k]) => !SECRET.has(k)).map(([key, value]) => ({ key, value }));
  const secrets = Object.fromEntries(Object.entries(all).filter(([k]) => SECRET.has(k)).map(([k, v]) => [k, String(v)]));
  const r = createInstanceReader({
    env: () => ({}), queryPlain: async () => plain, fetchSecrets: async () => ({ values: secrets }),
    queryChainBuilt: async () => false, now: () => Date.now(), log: quiet,
  });
  assert.equal(await r.load(), true);
  R.__instanceReader = r;
  S.queries = [];
}

type Handler = (req: Request) => Promise<Response>;
const route = async (path: string) => (await import(`@/app/api/${path}/route.ts`)) as { POST: Handler };
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://example.tv/api", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers } });

const { subscriptionSources } = await import("./subscriptions/entitlement.ts");

test.beforeEach(() => { S.signedIn = true; S.queries = []; });

test("stripe off: card checkout refuses, Stripe's webhook answers 404, card subscriptions stop counting; PayPal still answers", async () => {
  const checkout = await route("billing/checkout");
  const webhook = await route("billing/webhook");
  const paypalWebhook = await route("billing/paypal/webhook");

  await switches(["stripe"]);
  assert.equal((await checkout.POST(post({ tier: "supporter" }))).status, 503, "no card checkout");
  assert.equal((await webhook.POST(post({}, { "stripe-signature": "t=1,v1=madeup" }))).status, 404, "Stripe's webhook: not found");
  assert.deepEqual(subscriptionSources().includes("stripe"), false, "card subscribers lose their perks");
  assert.equal(subscriptionSources().includes("paypal"), true);
  assert.equal((await paypalWebhook.POST(post({}))).status, 400, "PayPal's webhook still answers (it reaches its own checks)");
  assert.equal(S.queries.length, 0, "nothing is read for a refused call");

  await switches([]);
  S.signedIn = false;
  assert.equal((await checkout.POST(post({ tier: "supporter" }))).status, 401, "on: checkout gets past the switch to the sign-in");
  assert.equal((await webhook.POST(post({}))).status, 400, "on: the webhook gets past the switch to the signature check");
  assert.equal(subscriptionSources().includes("stripe"), true);
});

test("paypal off: its order route refuses, its webhook answers 404, its subscriptions stop counting; Stripe still answers", async () => {
  const order = await route("billing/paypal/order");
  const webhook = await route("billing/paypal/webhook");
  const stripeWebhook = await route("billing/webhook");

  await switches(["paypal"]);
  assert.equal((await order.POST(post({ amount: 5 }))).status, 503, "no PayPal order");
  assert.equal((await webhook.POST(post({}))).status, 404, "PayPal's webhook: not found");
  assert.equal(subscriptionSources().includes("paypal"), false);
  assert.equal(subscriptionSources().includes("stripe"), true);
  assert.equal((await stripeWebhook.POST(post({}))).status, 400, "Stripe's webhook still answers (it reaches its signature check)");

  await switches([]);
  assert.equal((await order.POST(post({ amount: "not a number" }))).status, 400, "on: the order route gets past the switch to the amount");
  assert.equal((await webhook.POST(post({}))).status, 400, "on: the webhook gets past the switch to its delivery check");
  assert.equal(subscriptionSources().includes("paypal"), true);
});

test("push off: subscribing refuses and the sender sends nothing; announcements still answer", async () => {
  const push = await route("push");
  const { startPush } = await import("./push/pushServer.ts");
  const { announcer } = await import("./announce/announceServer.ts");
  startPush();
  const sender = (globalThis as unknown as Record<symbol, { tick(): Promise<void>; stop(): void }>)[Symbol.for("blackbranch.pushSender")]!;
  sender.stop();
  await sender.tick(); // the start's own first tick finishes first (one chain)
  const subscribe = { action: "subscribe", subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/madeup", keys: { p256dh: "x", auth: "y" } } };

  await switches(["push"]);
  const off = await push.POST(post(subscribe));
  assert.equal(off.status, 409);
  assert.deepEqual(await off.json(), { error: "notifications are switched off on this site" });
  await sender.tick();
  assert.equal(S.queries.length, 0, "the sender reads nothing and sends nothing while off");
  await announcer().tick();
  assert.ok(S.queries.length > 0, "announcements (on) still look for a go-live");

  await switches([]);
  const on = await push.POST(post(subscribe));
  assert.notEqual(on.status, 409, "on: subscribing gets past the switch");
  S.queries = [];
  await sender.tick();
  assert.ok(S.queries.some((q) => /push_/.test(q.sql)), "on: the sender looks for what to send");
});

test("announce off: the go-live post does nothing and the admin's post refuses; push still answers", async () => {
  const admin = await route("admin/announce");
  const push = await route("push");
  const { announcer } = await import("./announce/announceServer.ts");

  await switches(["announce"]);
  await announcer().tick();
  assert.equal(S.queries.length, 0, "no go-live event is even read while off");
  const off = await admin.POST(post({ action: "announce", text: "We are live", key: "key-madeup-0001" }));
  assert.equal(off.status, 409);
  assert.deepEqual(await off.json(), { error: "the Go-live announcements module is off" });
  assert.ok(!S.queries.some((q) => /INSERT INTO site\.announcements/.test(q.sql)), "nothing is queued");
  const p = await push.POST(post({ action: "subscribe" }));
  assert.notEqual(p.status, 409, "push (on) still takes a subscription");

  await switches([]);
  await announcer().tick();
  assert.ok(S.queries.some((q) => /go_live_events/.test(q.sql)), "on: the poll looks for a go-live");
  const on = await admin.POST(post({ action: "announce", text: "", key: "key-madeup-0002" }));
  assert.equal(on.status, 400, "on: the admin's post gets past the switch to its own checks");
});

// The other half of YouTube's "Off:", nothing is read from YouTube, is stream-ingest's reader:
// stream-ingest/lib/platformReconcile.test.js "YouTube follows its module switch live".
test("youtube off: the setup pages have no YouTube page; the other modules' pages stay", async () => {
  const { setupView } = await import("./setup/setupServer.ts");
  process.env.SETUP_TOKEN_HASH = "a".repeat(64); // an install still being set up
  const order = async () => {
    const v = await setupView(ADMIN, null);
    assert.equal(v.phase, "wizard");
    return v.phase === "wizard" ? v.order : [];
  };

  await switches(["youtube"]);
  const off = await order();
  assert.equal(off.includes("module:youtube"), false, "no YouTube setup page");
  assert.equal(off.includes("module:stripe"), true, "Stripe's setup page stays");

  await switches([]);
  assert.equal((await order()).includes("module:youtube"), true);
});

test("each manifest that names this file as its proof has a test here, and every web-only module names a proof", () => {
  const named = (MODULES as { id: string; packages: string[]; kind: string; doneTest: string[] }[]).filter((m) => m.doneTest.includes("web:moduleOff")).map((m) => m.id);
  assert.deepEqual([...named].sort(), [...SWITCHES].sort());
  for (const m of MODULES as { id: string; packages: string[]; kind: string; doneTest: string[] }[]) {
    if (m.kind === "module") assert.ok(m.doneTest.length > 0, `${m.id} names no proof that its switch works`);
  }
});
