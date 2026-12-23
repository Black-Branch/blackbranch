// matrixSyncCrypto.ts: a refused one-time-key batch, the idle-sync door and the device-list refresh — behaviour, then
// the SDK and engine facts they rest on, pinned against node_modules — an upgrade that changes any
// of them fails here before it ships.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/matrixSyncCrypto.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";
import * as Engine from "@matrix-org/matrix-sdk-crypto-wasm";
import {
  holdIdleSyncs, markTrackedDevicesStale, refusedKeyUploadFetch, ENGINE_KEEPS_OTKS, IDLE_PASS_MS, type SyncChanges,
} from "./matrixSyncCrypto.ts";

// ── A sync that carries nothing for the engine (holdIdleSyncs) ─────────────────────────────

/** A crypto backend whose processSyncChanges counts its calls, behind the door, on a clock of our own. */
function backend(answer: unknown[] = ["from the engine"]) {
  const clock = { t: 1_000_000 };
  const seen: SyncChanges[] = [];
  const b = { processSyncChanges: async (c: SyncChanges) => { seen.push(c); return answer; } };
  assert.equal(holdIdleSyncs(b, () => clock.t), true);
  return { b, seen, clock };
}
const idle = (n = 50, extra: Partial<SyncChanges> = {}): SyncChanges =>
  ({ toDeviceEvents: [], deviceLists: { changed: [], left: [] }, oneTimeKeysCounts: { signed_curve25519: n }, unusedFallbackKeys: ["signed_curve25519"], ...extra });

test("an idle sync reaches the engine once; the next idle ones are answered 'nothing received' without it", async () => {
  const { b, seen } = backend();
  assert.deepEqual(await b.processSyncChanges(idle()), ["from the engine"], "the first call of the client's life passes, its answer handed back");
  for (let i = 0; i < 20; i++) assert.deepEqual(await b.processSyncChanges(idle()), []);
  assert.equal(seen.length, 1);
});

test("a sync with something for the engine always passes: to-device, device lists, a new or low or missing key count, fallback keys", async () => {
  const cases: Array<[string, SyncChanges]> = [
    ["a to-device message", idle(50, { toDeviceEvents: [{ type: "m.room_key_request" }] })],
    ["a person's devices changed", idle(50, { deviceLists: { changed: ["@casey:site.test"] } })],
    ["a person left", idle(50, { deviceLists: { left: ["@casey:site.test"] } })],
    ["keys claimed", idle(49)],
    ["more keys than before", idle(60)],
    ["no count (sync v2: none on the server)", idle(50, { oneTimeKeysCounts: {} })],
    ["the fallback key used", idle(50, { unusedFallbackKeys: [] })],
    ["no fallback key types", idle(50, { unusedFallbackKeys: undefined })],
  ];
  for (const [what, changes] of cases) {
    const { b, seen } = backend();
    await b.processSyncChanges(idle());
    await b.processSyncChanges(changes);
    assert.equal(seen.length, 2, what);
    assert.ok(seen[1] === changes, `${what}: handed over as it came`);
  }
});

test("a count below what the engine keeps passes every time, even unchanged: its top-up may have been claimed again", async () => {
  const { b, seen } = backend();
  for (let i = 0; i < 3; i++) await b.processSyncChanges(idle(ENGINE_KEEPS_OTKS - 10));
  await b.processSyncChanges(idle(0));
  await b.processSyncChanges(idle(0));
  assert.equal(seen.length, 5);
});

test("an idle client hands the engine a sync once the interval has passed, and a refused call is not counted as taken", async () => {
  const { b, seen, clock } = backend();
  await b.processSyncChanges(idle());
  clock.t += IDLE_PASS_MS - 1;
  await b.processSyncChanges(idle());
  assert.equal(seen.length, 1);
  clock.t += 1;
  await b.processSyncChanges(idle());
  assert.equal(seen.length, 2, "the engine's clock work (fallback rotation, verification expiry) runs");
  await b.processSyncChanges(idle());
  assert.equal(seen.length, 2, "the interval starts again at the passed call");

  let fail = true;
  const seen2: SyncChanges[] = [];
  const t = { processSyncChanges: async (c: SyncChanges) => { seen2.push(c); if (fail) throw new Error("store busy"); return []; } };
  holdIdleSyncs(t);
  await assert.rejects(t.processSyncChanges(idle()));
  fail = false;
  await t.processSyncChanges(idle());
  assert.equal(seen2.length, 2, "after a throw the same sync goes to the engine again");
  assert.equal(holdIdleSyncs({}), false);
  assert.equal(holdIdleSyncs(null), false);
});

test("engine: it keeps ENGINE_KEEPS_OTKS keys on the server, makes more below that and none at it", async () => {
  await Engine.initAsync();
  const m = await Engine.OlmMachine.initialize(new Engine.UserId("@casey:site.test"), new Engine.DeviceId("DOORTEST"));
  const otkUploads = async () => (await m.outgoingRequests())
    .filter((r): r is Engine.KeysUploadRequest => r instanceof Engine.KeysUploadRequest)
    .map((r) => Object.keys((JSON.parse(r.body) as { one_time_keys?: object }).one_time_keys ?? {}).length)
    .filter((n) => n > 0);
  const sync = (n: number) => m.receiveSyncChanges("[]", new Engine.DeviceLists(), new Map([["signed_curve25519", n]]), new Set(["signed_curve25519"]));
  try {
    const first = (await m.outgoingRequests()).find((r) => r instanceof Engine.KeysUploadRequest)!;
    assert.equal(Object.keys((JSON.parse(first.body) as { one_time_keys: object }).one_time_keys).length, ENGINE_KEEPS_OTKS, "a new device's first batch");
    await m.markRequestAsSent(first.id, first.type, JSON.stringify({ one_time_key_counts: { signed_curve25519: ENGINE_KEEPS_OTKS } }));
    await sync(ENGINE_KEEPS_OTKS);
    assert.deepEqual(await otkUploads(), [], "at the count it keeps, the engine makes nothing");
    await sync(ENGINE_KEEPS_OTKS - 1);
    assert.deepEqual(await otkUploads(), [1], "one claimed, one made");
  } finally {
    m.close();
  }
});

// ── A one-time-key batch the server refuses (refusedKeyUploadFetch) ─────────────────────────

const UPLOAD = new URL("https://hs.site.test/_matrix/client/v3/keys/upload");
const TOO_LARGE = { errcode: "M_TOO_LARGE", error: "Uploading 50 more signed_curve25519 one-time keys would leave the device holding 550, over the limit of 500" };
// The engine's real body: an EMPTY fallback_keys beside the batch (as seen on the wire).
const otkBody = JSON.stringify({ fallback_keys: {}, one_time_keys: { "signed_curve25519:AAAA": { key: "k" } } });

function server(first: { status: number; json: unknown }, counts: { status: number; json: unknown } = { status: 200, json: { one_time_key_counts: { signed_curve25519: 500 } } }) {
  const calls: Array<{ url: string; body: unknown; auth: unknown }> = [];
  const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    const r = calls.length === 1 ? first : counts;
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, fetch: refusedKeyUploadFetch(base) };
}
const post = (body: string) => ({ method: "POST", body, headers: { Authorization: "Bearer t" } });

test("a refused one-time-key-only batch is answered with the server's own counts, so the engine stops re-sending it", async () => {
  const s = server({ status: 400, json: TOO_LARGE });
  const res = await s.fetch(UPLOAD, post(otkBody));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { one_time_key_counts: { signed_curve25519: 500 } });
  assert.equal(s.calls.length, 2);
  assert.deepEqual(JSON.parse(String(s.calls[1]!.body)), { fallback_keys: {} }, "the counts come from the body without its one-time keys — nothing is stored");
  assert.equal(s.calls[1]!.auth, "Bearer t", "same request, same token");
});

test("a forked store's batch refused with 'already exists' (400, not M_TOO_LARGE) is answered with the counts too", async () => {
  const s = server({ status: 400, json: { errcode: "M_UNKNOWN", error: "One time key signed_curve25519:AAAA already exists. Old key: {} new key: {}" } });
  const res = await s.fetch(UPLOAD, post(otkBody));
  assert.equal(res.status, 200, "the engine re-sends this identical batch after every sync until it is marked done");
  assert.deepEqual(await res.json(), { one_time_key_counts: { signed_curve25519: 500 } });
  assert.deepEqual(JSON.parse(String(s.calls[1]!.body)), { fallback_keys: {} });
});

test("a refused batch's fallback key and device keys are sent again without the one-time keys, and that answer is the engine's", async () => {
  const fallback = { "signed_curve25519:BBBB": { key: "f", fallback: true } };
  const device = { user_id: "@casey:site.test", device_id: "D" };
  for (const extra of [{ fallback_keys: fallback }, { device_keys: device, fallback_keys: fallback }]) {
    const s = server({ status: 400, json: { errcode: "M_UNKNOWN", error: "One time key signed_curve25519:AAAA already exists." } });
    const res = await s.fetch(UPLOAD, post(JSON.stringify({ ...JSON.parse(otkBody), ...extra })));
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(String(s.calls[1]!.body)), extra, "the same keys, without the refused one-time keys");
  }
  const again = server({ status: 400, json: TOO_LARGE }, { status: 400, json: { errcode: "M_BAD_JSON" } });
  assert.equal((await again.fetch(UPLOAD, post(JSON.stringify({ ...JSON.parse(otkBody), device_keys: device })))).status, 400, "refused again: the original refusal stands");
});

test("anything else passes through untouched: no one-time keys, another status, another route, a success", async () => {
  const none = server({ status: 400, json: { errcode: "M_BAD_JSON" } });
  assert.equal((await none.fetch(UPLOAD, post(JSON.stringify({ device_keys: { user_id: "@casey:site.test" }, fallback_keys: {} })))).status, 400);
  assert.equal(none.calls.length, 1);
  const other = server({ status: 429, json: { errcode: "M_LIMIT_EXCEEDED" } });
  assert.equal((await other.fetch(UPLOAD, post(otkBody))).status, 429);
  const route = server({ status: 400, json: TOO_LARGE });
  assert.equal((await route.fetch("https://hs.site.test/_matrix/client/v3/keys/claim", post(otkBody))).status, 400);
  const ok = server({ status: 200, json: { one_time_key_counts: { signed_curve25519: 100 } } });
  assert.equal((await ok.fetch(UPLOAD, post(otkBody))).status, 200);
  for (const s of [other, route, ok]) assert.equal(s.calls.length, 1);
});

test("if the counts cannot be read, the original refusal stands", async () => {
  const s = server({ status: 400, json: TOO_LARGE }, { status: 500, json: {} });
  assert.equal((await s.fetch(UPLOAD, post(otkBody))).status, 400);
});

// ── The SDK and engine facts these rest on (node_modules) ───────────────────────────────────

const sdk = (file: string) => stripComments(readFileSync(join(process.cwd(), "node_modules/matrix-js-sdk/lib", file), "utf8"));
const method = (src: string, head: string) => {
  const start = src.indexOf(head);
  assert.ok(start > 0, `${head} not found in the SDK`);
  return src.slice(start, src.indexOf("\n  }\n", start));
};

test("SDK: the engine's key upload is a POST to /v3/keys/upload whose raw response goes to markRequestAsSent", () => {
  const proc = sdk("rust-crypto/OutgoingRequestProcessor.js");
  assert.match(proc, /msg instanceof KeysUploadRequest\) \{\s*resp = await this\.requestWithRetry\(Method\.Post, "\/_matrix\/client\/v3\/keys\/upload", \{\}, msg\.body\)/);
  assert.match(method(proc, "async makeOutgoingRequest("), /this\.olmMachine\.markRequestAsSent\(msg\.id, msg\.type, resp\)/);
  assert.match(method(sdk("http-api/fetch.js"), "fetch(resource, options) {"), /if \(this\.opts\.fetchFn\) \{\s*return this\.opts\.fetchFn\(resource, options\);/);
});

test("SDK: the sync loop hands each sync to the backend instance's processSyncChanges, whose answer is the to-device list", () => {
  const rc = method(sdk("rust-crypto/rust-crypto.js"), "async processSyncChanges({");
  assert.match(rc, /^async processSyncChanges\(\{\s*toDeviceEvents,\s*deviceLists,\s*oneTimeKeysCounts,\s*unusedFallbackKeys,\s*useMsc4186 = false\s*\}\)/);
  assert.match(rc, /await this\.olmMachine\.receiveSyncChanges\(events, devices, counts, fallbackKeys\)/);
  assert.match(rc, /return received;\s*$/);
  const sync = sdk("sync.js");
  assert.match(sync, /oneTimeKeysCounts: data\.device_one_time_keys_count \?\? \{\}/);
  const fn = sync.slice(sync.indexOf("export async function processSyncCryptoChanges("));
  assert.match(fn.slice(0, fn.indexOf("\n}\n")), /receivedToDeviceMessages = await cryptoCallbacks\.processSyncChanges\([\s\S]*processToDeviceMessages\(receivedToDeviceMessages, client\);$/);
  const client = sdk("client.js");
  assert.match(client, /cryptoCallbacks: this\.cryptoBackend,/, "the sync loop calls the very object getCrypto() returns");
  assert.match(method(client, "getCrypto() {"), /return this\.cryptoBackend;/);
});

// ── The device-list door (markTrackedDevicesStale, audit finding C) ─────────────────────────

test("the device-list door calls the engine's markAllTrackedUsersAsDirty once, and reports a backend without it", async () => {
  let calls = 0;
  assert.equal(await markTrackedDevicesStale({ markAllTrackedUsersAsDirty: async () => { calls++; } }), true);
  assert.equal(calls, 1);
  assert.equal(await markTrackedDevicesStale({}), false);
  assert.equal(await markTrackedDevicesStale(null), false);
});

test("SDK: RustCrypto still has markAllTrackedUsersAsDirty() and it reaches the engine's", () => {
  const rc = sdk("rust-crypto/rust-crypto.js");
  assert.match(method(rc, "async markAllTrackedUsersAsDirty("), /await this\.olmMachine\.markAllTrackedUsersAsDirty\(\)/);
  const engine = readFileSync(join(process.cwd(), "node_modules/@matrix-org/matrix-sdk-crypto-wasm/pkg/matrix_sdk_crypto_wasm.d.ts"), "utf8");
  assert.match(engine, /markAllTrackedUsersAsDirty\(\): Promise<void>;/);
  // Not on the public CryptoApi: the door is the one way the site reaches it.
  assert.doesNotMatch(readFileSync(join(process.cwd(), "node_modules/matrix-js-sdk/lib/crypto-api/index.d.ts"), "utf8"), /markAllTrackedUsersAsDirty/);
});

test("wiring: markAllTrackedUsersAsDirty is called once, after the first PREPARED", () => {
  const ctx = stripComments(readFileSync(join(process.cwd(), "app/lib/MatrixClientContext.tsx"), "utf8"));
  const calls = [...ctx.matchAll(/markTrackedDevicesStale\(mxClient\.getCrypto\(\)\)/g)];
  assert.equal(calls.length, 1, "one call site");
  const latch = ctx.indexOf("if (!prepared) {");
  const flip = ctx.indexOf("prepared = true;", latch);
  const close = ctx.indexOf("matrixReadiness.advance(\"sync\", \"done\")", latch);
  assert.ok(latch > ctx.indexOf("ClientEvent.Sync") && flip > latch && close > flip, "vacuity: the first-PREPARED latch is where it was");
  const at = calls[0]!.index!;
  assert.ok(at > flip && at < close, "inside the once-per-start latch, after it flips");
  // End anchor (the count above needs the whole file read).
  assert.match(ctx.slice(-400), /<\/Ctx\.Provider>\s*\);\s*\}\s*$/);
});
