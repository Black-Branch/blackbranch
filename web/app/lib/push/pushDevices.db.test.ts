// A person's notification devices against a real Postgres (v182): turn on, the kinds, stop — each
// only on the person's own devices; the device is bound to its sign-in (signing out ends it; signing
// in again on that device keeps it); a browser's renewed subscription replaces the old one but never
// revives a stopped device; refusals for anything a browser would not send. One rolled-back
// transaction per case. Run: env -u DATABASE_URL SQL_PARSE_DATABASE_URL=… node --test app/lib/push/pushDevices.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { createPushDevices, deviceLabel, endpointKey, MAX_DEVICES } from "./pushDevices.ts";
import type { Query } from "./pushSender.ts";
import { makeBrowserKeys } from "../fixtures/fakePushService.ts";
import { holdPushTables } from "../fixtures/pushTablesLock.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const KEY = "B" + "x".repeat(86);
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await holdPushTables(db, false);
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]);
  const d = createPushDevices(query, () => ["push.example.test"]);
  const signIn = async (who: string, device = "D1") => {
    await db.query(`INSERT INTO site.users (matrix_id) VALUES ($1) ON CONFLICT DO NOTHING`, [who]);
    const r = await db.query(`INSERT INTO site.user_sessions (matrix_id, mx_device_id) VALUES ($1, $2) RETURNING session_id`, [who, device]);
    return { matrixId: who, sessionId: String(r.rows[0].session_id) };
  };
  const sub = (name: string) => { const b = makeBrowserKeys(); return { endpoint: `https://push.example.test/send/${name}`, keys: { p256dh: b.p256dh, auth: b.authB64 } }; };
  const count = async (who?: string) => Number((await db.query(`SELECT count(*)::int AS n FROM site.push_subscriptions ${who ? "WHERE matrix_id = $1" : ""}`, who ? [who] : [])).rows[0].n);
  return { db, d, signIn, sub, count };
}

test("labels a person can recognise, from the user agent only", () => {
  assert.equal(deviceLabel(UA), "Safari on iPhone");
  assert.equal(deviceLabel("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36"), "Chrome on Android");
  assert.equal(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"), "Edge on Windows");
  assert.equal(deviceLabel("Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0"), "Firefox on Linux");
  assert.equal(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"), "Safari on Mac");
  assert.equal(deviceLabel(null), "A browser");
});

test("turn on: the device is stored with both kinds, bound to the sign-in; the card's handle is a hash, not the endpoint", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const me = await w.signIn("@ana:site.test");
  const s = w.sub("ana");
  const r = await w.d.subscribe(me, { subscription: s, serverKey: KEY }, KEY, UA);
  assert.ok(r.ok);
  assert.deepEqual(r.ok && [r.device.label, r.device.kinds, r.device.key], ["Safari on iPhone", ["golive", "announcement"], endpointKey(s.endpoint)]);
  assert.ok(r.ok && !JSON.stringify(r.device).includes(s.endpoint), "the endpoint never goes back out");
  const row = (await w.db.query(`SELECT session_id, server_key FROM site.push_subscriptions`)).rows[0];
  assert.deepEqual([row.session_id, row.server_key], [me.sessionId, KEY]);
  // The same browser again (a second press) is the same device.
  await w.d.subscribe(me, { subscription: s, serverKey: KEY, kinds: ["golive"] }, KEY, UA);
  assert.equal(await w.count(), 1);
  assert.deepEqual((await w.d.list(me.matrixId))[0]!.kinds, ["golive"]);
});

test("refused: a key the site no longer has, a non-https or private-looking endpoint, bad browser keys, unknown kinds", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const me = await w.signIn("@ana:site.test");
  const s = w.sub("ana");
  const go = (body: Record<string, unknown>) => w.d.subscribe(me, body, KEY, UA);
  assert.deepEqual(await go({ subscription: s, serverKey: "B" + "y".repeat(86) }).then((r) => !r.ok && r.status), 409);
  assert.equal((await go({ subscription: { ...s, endpoint: "http://push.example.test/send/a" }, serverKey: KEY })).ok, false);
  assert.equal((await go({ subscription: { ...s, endpoint: "https://push.example.test:8080/send/a" }, serverKey: KEY })).ok, false);
  assert.equal((await go({ subscription: { ...s, keys: { p256dh: "short", auth: s.keys.auth } }, serverKey: KEY })).ok, false);
  assert.equal((await go({ subscription: { ...s, keys: { p256dh: s.keys.p256dh, auth: "AAAA" } }, serverKey: KEY })).ok, false);
  assert.equal(await w.count(), 0);
  // A DM, a mention and a report are switched on afterwards, each on its own (they need a pusher or
  // the mod gate): turning on takes none of them, even when asked.
  const r = await go({ subscription: s, serverKey: KEY, kinds: ["dm", "mention", "report", "golive"] });
  assert.deepEqual(r.ok && r.device.kinds, ["golive"]);
  const plain = await go({ subscription: w.sub("ana2"), serverKey: KEY });
  assert.deepEqual(plain.ok && plain.device.kinds, ["golive", "announcement"], "no kinds asked: the two that need nothing more");
});

test("a browser whose push service is not on the list is refused in plain words, look-alikes too", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const me = await w.signIn("@ana:site.test");
  for (const endpoint of ["https://fcm.googleapis.com.evil.example/fcm/send/a1", "https://evilfcm.googleapis.com/fcm/send/a1", "https://relay.example.org/anything"]) {
    const r = await w.d.subscribe(me, { subscription: { ...w.sub("a"), endpoint }, serverKey: KEY }, KEY, UA);
    assert.match(!r.ok ? r.error : "", /is not one this site sends to/, endpoint);
  }
  assert.equal(await w.count(), 0);
  const ok = await w.d.subscribe(me, { subscription: { ...w.sub("b"), endpoint: "https://fcm.googleapis.com/fcm/send/b1" }, serverKey: KEY }, KEY, UA);
  assert.equal(ok.ok, true, "a real browser's service is taken");
});

test("kinds and stop touch only the person's OWN devices", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.signIn("@ana:site.test");
  const bo = await w.signIn("@bo:site.test");
  const r = await w.d.subscribe(ana, { subscription: w.sub("ana"), serverKey: KEY }, KEY, UA);
  const id = r.ok ? r.device.id : "";
  assert.equal((await w.d.setKinds(bo.matrixId, id, ["golive"])).ok, false, "someone else cannot change it");
  await w.d.stop(bo.matrixId, id);
  assert.equal(await w.count(ana.matrixId), 1, "someone else cannot stop it");
  assert.deepEqual(await w.d.setKinds(ana.matrixId, id, ["announcement"]).then((x) => x.ok && x.device.kinds), ["announcement"]);
  assert.deepEqual(await w.d.setKinds(ana.matrixId, id, []).then((x) => x.ok && x.device.kinds), [], "both off is a choice, kept");
  assert.equal((await w.d.stop(ana.matrixId, id)).ok, true);
  assert.equal(await w.count(), 0);
  assert.equal((await w.d.stop(ana.matrixId, id)).ok, true, "stopping a device already gone is not an error");
});

test("sign-out ends the device; signing in again on it (a new session id) keeps it", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const me = await w.signIn("@ana:site.test");
  await w.d.subscribe(me, { subscription: w.sub("ana"), serverKey: KEY }, KEY, UA);
  // Signing in again on the same device: the callbacks move the session id (mas-callback/matrix-callback).
  await w.db.query(`UPDATE site.user_sessions SET session_id = gen_random_uuid() WHERE session_id = $1`, [me.sessionId]);
  assert.equal(await w.count(), 1, "the device follows the new session id");
  // Signing out (destroyMatrixSession deletes the row), a revoked session, or the account's deletion.
  await w.db.query(`DELETE FROM site.user_sessions WHERE matrix_id = $1`, [me.matrixId]);
  assert.equal(await w.count(), 0);
});

test("another account turning on in the same browser takes the device over (the browser is theirs now)", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.signIn("@ana:site.test");
  const bo = await w.signIn("@bo:site.test", "D2");
  const s = w.sub("shared");
  await w.d.subscribe(ana, { subscription: s, serverKey: KEY }, KEY, UA);
  // The same browser hands the same subscription (endpoint AND keys) to whoever is signed in.
  assert.equal((await w.d.subscribe(bo, { subscription: s, serverKey: KEY }, KEY, UA)).ok, true);
  assert.deepEqual([await w.count(ana.matrixId), await w.count(bo.matrixId)], [0, 1]);
});

test("knowing someone's endpoint is not enough: other keys cannot rebind or overwrite their device", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.signIn("@ana:site.test");
  const mallory = await w.signIn("@mallory:site.test", "D9");
  const s = w.sub("ana-phone");
  await w.d.subscribe(ana, { subscription: s, serverKey: KEY }, KEY, UA);
  const before = (await w.db.query(`SELECT matrix_id, p256dh, auth, session_id FROM site.push_subscriptions`)).rows[0];
  const forged = { endpoint: s.endpoint, keys: w.sub("x").keys };
  const r = await w.d.subscribe(mallory, { subscription: forged, serverKey: KEY }, KEY, UA);
  assert.deepEqual(!r.ok && r.status, 409);
  const sameAuthOnly = { endpoint: s.endpoint, keys: { p256dh: w.sub("y").keys.p256dh, auth: s.keys.auth } };
  assert.equal((await w.d.subscribe(mallory, { subscription: sameAuthOnly, serverKey: KEY }, KEY, UA)).ok, false, "both keys must match");
  const after = (await w.db.query(`SELECT matrix_id, p256dh, auth, session_id FROM site.push_subscriptions`)).rows[0];
  assert.deepEqual(after, before, "the row is untouched");
  // Her own browser handing its new keys for the same endpoint is still hers to update.
  const fresh = { endpoint: s.endpoint, keys: w.sub("z").keys };
  assert.equal((await w.d.subscribe(ana, { subscription: fresh, serverKey: KEY }, KEY, UA)).ok, true);
  assert.equal((await w.db.query(`SELECT p256dh FROM site.push_subscriptions`)).rows[0].p256dh, fresh.keys.p256dh);
});

test(`at most ${MAX_DEVICES} devices: one more ends the one longest without a notification`, async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const me = await w.signIn("@ana:site.test");
  for (let i = 0; i < MAX_DEVICES + 1; i++) {
    await w.d.subscribe(me, { subscription: w.sub(`d${i}`), serverKey: KEY }, KEY, UA);
    await w.db.query(`UPDATE site.push_subscriptions SET created_at = now() - ($1 || ' minutes')::interval WHERE endpoint LIKE $2`, [String(100 - i), `%/d${i}`]);
  }
  assert.equal(await w.count(), MAX_DEVICES);
  const has = async (n: string) => (await w.db.query(`SELECT 1 FROM site.push_subscriptions WHERE endpoint LIKE $1`, [`%/${n}`])).rows.length === 1;
  assert.equal(await has("d0"), false, "the oldest went");
  assert.equal(await has("d1"), true);
  assert.equal(await has(`d${MAX_DEVICES}`), true, "the one just turned on stays");
});

test("renew: the browser's new subscription replaces the old one; a stopped device is not revived", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const me = await w.signIn("@ana:site.test");
  const old = w.sub("old");
  await w.d.subscribe(me, { subscription: old, serverKey: KEY }, KEY, UA);
  const next = w.sub("new");
  assert.deepEqual(await w.d.renew(me, { oldEndpoint: old.endpoint, subscription: next }, KEY), { ok: true, renewed: true });
  assert.equal((await w.db.query(`SELECT endpoint FROM site.push_subscriptions`)).rows[0].endpoint, next.endpoint);
  await w.db.query(`DELETE FROM site.push_subscriptions`);
  assert.deepEqual(await w.d.renew(me, { oldEndpoint: next.endpoint, subscription: w.sub("newer") }, KEY), { ok: true, renewed: false });
  assert.equal(await w.count(), 0);
});
