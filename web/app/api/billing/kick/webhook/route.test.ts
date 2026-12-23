// Kick's webhook door, RUN with a made-up key pair standing in for Kick's: only what Kick signed, for
// this site's own channel, reaches the subscription writer; everything else is refused or harmless.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/billing/kick/webhook/route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { stubModules } from "../../../../lib/testStubs.ts";
import { createKickVerifier } from "../../../../lib/subscriptions/kickSubs.ts";

const S = { counts: true, loaded: true, applied: [] as { userIds: string[] }[], fail: false };
(globalThis as unknown as { __kick: typeof S }).__kick = S;
stubModules({
  "@/app/lib/instanceConfigServer": `export const instanceString = (k) => k === "platform.kick.userId" ? "900" : null; export const instanceState = () => ({ loaded: globalThis.__kick.loaded });`,
  "@/app/lib/subscriptions/platformSettings": `export const platformCountsNow = () => globalThis.__kick.counts;`,
  "@/app/lib/subscriptions/platformSubs": `export async function onKickSubscription(e) { if (globalThis.__kick.fail) throw new Error("db"); globalThis.__kick.applied.push(e); }`,
});

const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const kick = pair(), stranger = pair();
const pem = (k: ReturnType<typeof pair>) => k.publicKey.export({ type: "spki", format: "pem" }).toString();
let served: string | null = null;
let keyReads = 0;
const keyFetch = (async (u: string) => {
  assert.equal(String(u), "https://api.kick.com/public/v1/public-key", "nothing but Kick's key is ever fetched");
  keyReads++;
  return served ? Response.json({ data: { public_key: served } }) : new Response("", { status: 502 });
}) as typeof fetch;
globalThis.fetch = keyFetch;
const { POST } = await import("./route.ts");

const event = (over: object = {}) => JSON.stringify({ broadcaster: { user_id: 900 }, subscriber: { user_id: 5 }, duration: 1, created_at: "2026-12-01T00:00:00Z", expires_at: "2027-01-01T00:00:00Z", ...over });
function call(body: string, o: { key?: ReturnType<typeof pair>; type?: string; headers?: Record<string, string>; sent?: string } = {}) {
  const id = "01MSG", at = "2026-12-01T00:00:01Z";
  const signature = createSign("RSA-SHA256").update(`${id}.${at}.${body}`).sign((o.key ?? kick).privateKey, "base64");
  return new Request("https://site.test/api/billing/kick/webhook", { method: "POST", body: o.sent ?? body, headers: {
    "Kick-Event-Message-Id": id, "Kick-Event-Message-Timestamp": at, "Kick-Event-Signature": signature, "Kick-Event-Type": o.type ?? "channel.subscription.new", ...o.headers } });
}
const post = async (r: Request) => (await POST(r)).status;
test.beforeEach(() => { S.applied = []; S.fail = false; S.counts = true; S.loaded = true; });

test("Kick's key cannot be read: asked to send it again, nothing believed", async () => {
  assert.equal(await post(call(event())), 503);
  assert.deepEqual(S.applied, []);
});

test("a genuine event is applied; a forged, altered or bare call is refused; a flood asks Kick for its key once", async (t) => {
  served = pem(kick);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 120_000 });
  assert.equal(await post(call(event())), 200);
  assert.deepEqual(S.applied.map((e) => e.userIds), [["5"]]);
  S.applied = [];
  const reads = keyReads;
  for (let i = 0; i < 20; i++) assert.equal(await post(call(event(), { key: stranger })), 400);
  assert.equal(await post(call(event(), { sent: event({ subscriber: { user_id: 6 } }) })), 400, "the body was changed after signing");
  assert.equal(await post(call(event(), { headers: { "Kick-Event-Message-Timestamp": "2026-12-09T00:00:00Z" } })), 400);
  assert.equal(await post(call(event(), { headers: { "Kick-Event-Signature": "" } })), 400);
  assert.equal(await post(new Request("https://site.test/", { method: "POST", body: event() })), 400);
  assert.deepEqual(S.applied, []);
  assert.ok(keyReads - reads <= 1, `${keyReads - reads} key reads for a flood of forged calls`);
});

test("another channel's event, another kind of event and one that says nothing are thanked and do nothing", async () => {
  assert.equal(await post(call(event({ broadcaster: { user_id: 901 } }))), 200);
  assert.equal(await post(call(event(), { type: "chat.message.sent" })), 200);
  assert.equal(await post(call(event({ subscriber: null }))), 200);
  assert.deepEqual(S.applied, []);
  assert.equal(await post(call("{")), 400);
  assert.equal(await post(call(event({ pad: "x".repeat(300_000) }))), 400, "an oversized body");
});

test("a write that fails asks Kick for the event again; Kick counting for Nothing is a closed door", async () => {
  S.fail = true;
  assert.equal(await post(call(event())), 500);
  S.fail = false; S.counts = false;
  assert.equal(await post(call(event())), 404);
  assert.deepEqual(S.applied, []);
});

test("the settings are not read yet: the event is asked for again, not refused as unwanted", async () => {
  S.loaded = false; S.counts = false;
  assert.equal(await post(call(event())), 503);
  assert.deepEqual(S.applied, []);
});

test("Kick changes its key: read once more on a mismatch, at most once a minute", async () => {
  let now = 0, key = pem(kick), reads = 0;
  const check = createKickVerifier({ now: () => now, fetchImpl: (async () => { reads++; return Response.json({ data: { public_key: key } }); }) as typeof fetch });
  const ask = async (k: ReturnType<typeof pair>) => { const r = call(event(), { key: k }); return check(r.headers, new Uint8Array(await r.arrayBuffer())); };
  assert.equal(await ask(kick), "genuine");
  key = pem(stranger);
  assert.equal(await ask(stranger), "forged", "within the minute the old key stands");
  now = 61_000;
  assert.equal(await ask(stranger), "genuine");
  assert.equal(await ask(kick), "forged");
  assert.equal(reads, 2);
});
