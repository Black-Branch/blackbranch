// Slice 2 against a real Postgres (the v183 columns, the real driver) and a push service on this
// machine that DECRYPTS every message and VERIFIES its VAPID token (fixtures/fakePushService.ts):
//   • the gateway → the queue → the sender: one DM is one notification, its words decrypted on the
//     far side, no message text; the homeserver's RETRY of the same call makes nothing more; a
//     RESTART (a new sender process) sends the waiting one once;
//   • a room on that device's screen sends nothing; once it is not, the next one goes;
//   • a report: the devices of people who pass the mod gate, never the reporter, never a moderator
//     it is about (an admin it is about still hears); a moderator demoted between taking and sending
//     gets nothing; no name, no reason;
//   • turning on again on a browser forgets its pusher; old Matrix rows go after 25 h.
// Each case is one rolled-back transaction. Run against a database built by the chain (never prod):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/push/matrixPush.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { Client } from "pg";
import { createPushSender, LEASE_MS, SKIPPED, type PushSettings, type Query } from "./pushSender.ts";
import { createPushDevices } from "./pushDevices.ts";
import { createMatrixGateway } from "./matrixGateway.ts";
import { pushkeyHash } from "./matrixPusher.ts";
import { vapidKeysFrom } from "./webPush.ts";
import { startFakePushService } from "../fixtures/fakePushService.ts";
import { holdPushTables } from "../fixtures/pushTablesLock.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const quiet = { log() {}, warn() {} };
const SECRET = "nobody-may-read-this";
const FACTS = { streamer: "Casey", title: "t", platforms: [], link: "https://site.test", site: "Casey's place" };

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
  let clock = Date.now();
  const push = await startFakePushService({ now: () => clock });
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); await push.close(); });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]);
  const e = createECDH("prime256v1");
  e.generateKeys();
  const keys = vapidKeysFrom(e.getPrivateKey().toString("base64url"));
  const settings: PushSettings = { on: true, keys, subject: "https://site.test", site: "Casey's place", icon: "/brand/icon-192.png" };
  const devices = createPushDevices(query, () => ["push.example.test"]);
  const sender = (q: Query = query) => createPushSender({
    query: q, settings: () => settings, facts: async () => FACTS, streamLive: async () => true, now: () => clock, log: quiet,
    transport: push.transport, linked: async (c) => (c === "c0ffee000001" ? ["@mo2:site.test"] : []),
  });
  let s = sender();
  const gateway = createMatrixGateway({
    query, sender: { takeMatrix: (m) => s.takeMatrix(m), kick: () => {} },
    settings: () => ({ on: true, ready: true, site: settings.site, icon: settings.icon }), isAnnouncement: () => false, now: () => clock, log: quiet,
  });
  const w = {
    db, push, devices, gateway, now: () => clock,
    pass: (ms: number) => { clock += ms; },
    sender: () => s,
    restart: () => { s = sender(); return s; },
    dyingSender: () => sender(async (sql, params) => {
      const r = await query(sql, params);
      if (/UPDATE site\.push_deliveries d SET next_at/.test(sql) && r.rows.length) throw new Error("killed");
      return r;
    }),
    async person(id: string, role: { mod?: boolean; admin?: boolean } = {}) {
      await db.query(`INSERT INTO site.users (matrix_id, is_mod, is_admin) VALUES ($1, $2, $3) ON CONFLICT (matrix_id) DO UPDATE SET is_mod = $2, is_admin = $3`,
        [id, !!role.mod, !!role.admin]);
    },
    /** A person's browser turned on, then the kinds set (as pushServer does once the pusher is set). */
    async device(person: string, browser: string, kinds: string[], pushkey?: string) {
      await w.person(person);
      const sess = await db.query(`INSERT INTO site.user_sessions (matrix_id, mx_device_id) VALUES ($1, $2) RETURNING session_id`, [person, `D-${browser}`]);
      const who = { matrixId: person, sessionId: String(sess.rows[0].session_id) };
      const b = push.browser(browser);
      const r = await devices.subscribe(who, { subscription: { endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.auth } }, serverKey: keys.publicKey }, keys.publicKey, "Mozilla/5.0 (Linux; Android 14) Chrome/130.0");
      assert.ok(r.ok, JSON.stringify(r));
      const id = r.ok ? r.device.id : "";
      const set = await devices.setKinds(person, id, kinds, pushkey ? { pushkey: `enc:${pushkey}`, hash: pushkeyHash(pushkey), device: `D-${browser}` } : undefined);
      assert.ok(set.ok, JSON.stringify(set));
      return { id, who, path: `/push/${browser}` };
    },
    call: (pushkey: string, over: Record<string, unknown> = {}, tweaks: Record<string, unknown> = { sound: "default" }) => gateway.handle(JSON.stringify({
      notification: {
        event_id: "$ev1:site.test", room_id: "!dm:site.test", type: "m.room.message", sender: "@bo:site.test", sender_display_name: "Bo",
        content: { msgtype: "m.text", body: SECRET }, counts: { unread: 1 }, ...over,
        devices: [{ app_id: "app.blackbranch.webpush", pushkey, pushkey_ts: 1, data: {}, tweaks }],
      },
    })),
    deliveries: async () => (await db.query(`SELECT d.status, d.last_error, e.kind FROM site.push_deliveries d JOIN site.push_events e ON e.id = d.event_id ORDER BY d.subscription_id`)).rows,
  };
  return w;
}

test("a DM through the gateway: ONE notification, decrypted on the far side, no message text; the homeserver's RETRY makes nothing more", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.device("@ana:site.test", "ana-phone", ["golive", "dm", "mention"], "ana-key-0000000000000000000000000000000000");
  assert.deepEqual(await w.call("ana-key-0000000000000000000000000000000000"), { status: 200, body: { rejected: [] } });
  // Synapse did not hear our answer and calls again with the same event.
  assert.deepEqual(await w.call("ana-key-0000000000000000000000000000000000"), { status: 200, body: { rejected: [] } });
  await w.sender().tick();
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
  const r = w.push.received[0]!;
  assert.equal(r.path, ana.path);
  assert.deepEqual(r.message, { title: "Casey's place", body: "New message from Bo", url: "/community?room=!dm%3Asite.test", tag: r.message.tag, icon: "/brand/icon-192.png", room: "!dm:site.test" });
  assert.ok(!JSON.stringify(r.message).includes(SECRET), "the plaintext the browser reads holds no message text");
  assert.ok(!JSON.stringify(r.message).includes("@bo:"), "nor the sender's Matrix id");
  assert.match(String(r.headers.topic), /^[A-Za-z0-9_-]{32}$/, "a Topic per room: the push service keeps only the newest");
  const stored = await w.db.query(`SELECT payload::text AS p FROM site.push_events WHERE kind = 'dm'`);
  assert.equal(stored.rows.length, 1);
  assert.ok(!String(stored.rows[0].p).includes(SECRET), "nor does the database");
  assert.deepEqual((await w.deliveries()).map((d) => [d.kind, d.status]), [["dm", "sent"]]);
});

test("RESTART: the gateway took it, the process died before sending — the next process sends it once", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone", ["mention"], "ana-key-1111111111111111111111111111111111");
  await w.call("ana-key-1111111111111111111111111111111111", { room_id: "!general:site.test", room_name: "General" }, { highlight: true, sound: "default" });
  await w.dyingSender().tick().catch(() => {});
  w.restart();
  await w.sender().tick();
  assert.equal(w.push.received.length, 0, "inside the lease nobody sends it");
  w.pass(LEASE_MS);
  await w.sender().tick();
  w.restart();
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
  assert.equal(w.push.received[0]!.message.body, "Bo mentioned you in General");
});

test("a room on this device's screen sends nothing; once it is not, the next message goes", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.device("@ana:site.test", "ana-phone", ["dm"], "ana-key-2222222222222222222222222222222222");
  await w.devices.setViewing(ana.who, ["!dm:site.test", "!other:site.test"], new Date(w.now() + 90_000));
  await w.call("ana-key-2222222222222222222222222222222222");
  await w.sender().tick();
  assert.equal(w.push.received.length, 0);
  assert.deepEqual((await w.deliveries()).map((d) => [d.status, d.last_error]), [["expired", SKIPPED[0]]]);
  w.pass(91_000);
  await w.call("ana-key-2222222222222222222222222222222222", { event_id: "$ev2:site.test" });
  await w.sender().tick();
  assert.equal(w.push.received.length, 1, "the page stopped saying so: it is no longer on screen");
  assert.equal((await w.devices.setViewing(ana.who, ["not-a-room"], new Date())).ok, false);
  assert.equal((await w.devices.setViewing(ana.who, Array.from({ length: 9 }, (_, i) => `!r${i}:s`), new Date())).ok, false);
});

test("a report: mods and admins who take reports; never the reporter; never a mod it is about; no name, no reason", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const mo = await w.device("@mo:site.test", "mo-phone", ["report"]);
  const ad = await w.device("@ad:site.test", "ad-phone", ["report"]);
  await w.device("@mo2:site.test", "mo2-phone", ["report"]);
  await w.device("@rep:site.test", "rep-phone", ["report"]);
  await w.device("@plain:site.test", "plain-phone", ["report"]);
  await w.device("@banned:site.test", "banned-phone", ["report"]);
  await w.person("@mo:site.test", { mod: true });
  await w.person("@ad:site.test", { admin: true });
  await w.person("@mo2:site.test", { mod: true });
  await w.person("@rep:site.test", { mod: true });
  await w.person("@banned:site.test", { mod: true });
  await w.db.query(`INSERT INTO site.bans (matrix_id, reason, banned_by) VALUES ('@banned:site.test', 'x', '@ad:site.test')`);
  // About a platform identity linked to @mo2, by @rep (a mod too).
  await w.db.query(`INSERT INTO site.reports (reported_canonical_id, reporter_id, reason) VALUES ('c0ffee000001', '@rep:site.test', $1)`, [SECRET]);
  await w.sender().tick();
  assert.deepEqual(w.push.received.map((r) => r.path).sort(), [ad.path, mo.path].sort());
  for (const r of w.push.received) {
    assert.deepEqual(r.message, { title: "Casey's place", body: "A new report", url: "/mod?place=reports", tag: "report", icon: "/brand/icon-192.png" });
  }
  // An admin it is about still hears of it (admins see every report).
  await w.db.query(`INSERT INTO site.reports (reported_id, reporter_id, reason) VALUES ('@ad:site.test', '@plain:site.test', 'r')`);
  await w.sender().tick();
  assert.equal(w.push.received.filter((r) => r.path === ad.path).length, 2);
});

test("a moderator demoted between the report being taken and sent gets nothing (the gate again at send time)", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const mo = await w.device("@mo:site.test", "mo-phone", ["report"]);
  const ad = await w.device("@ad:site.test", "ad-phone", ["report"]);
  await w.person("@mo:site.test", { mod: true });
  await w.person("@ad:site.test", { admin: true });
  await w.person("@x:site.test");
  await w.db.query(`INSERT INTO site.reports (reported_id, reporter_id, reason) VALUES ('@ad:site.test', '@x:site.test', 'r')`);
  await w.dyingSender().tick().catch(() => {});
  await w.person("@mo:site.test", { mod: false });
  w.pass(LEASE_MS);
  await w.restart().tick();
  assert.deepEqual(w.push.received.map((r) => r.path), [ad.path]);
  const rows = await w.db.query(`SELECT d.status, d.last_error FROM site.push_deliveries d WHERE d.subscription_id = $1`, [mo.id]);
  assert.deepEqual(rows.rows, [{ status: "expired", last_error: SKIPPED[1] }]);
});

test("turning on again on a browser forgets its pusher (the gateway then refuses the old pushkey); Matrix rows go after 25 h", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.device("@ana:site.test", "ana-phone", ["dm"], "ana-key-3333333333333333333333333333333333");
  await w.call("ana-key-3333333333333333333333333333333333");
  await w.sender().tick();
  const again = await w.db.query(`SELECT endpoint, p256dh, auth, server_key FROM site.push_subscriptions WHERE id = $1`, [ana.id]);
  const row = again.rows[0];
  await w.devices.subscribe(ana.who, { subscription: { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, serverKey: row.server_key }, row.server_key, null);
  const after = await w.db.query(`SELECT kinds, matrix_pushkey, matrix_pushkey_hash, pusher_device FROM site.push_subscriptions WHERE id = $1`, [ana.id]);
  assert.deepEqual(after.rows[0], { kinds: ["golive", "announcement"], matrix_pushkey: null, matrix_pushkey_hash: null, pusher_device: null });
  assert.deepEqual((await w.call("ana-key-3333333333333333333333333333333333", { event_id: "$ev9:site.test" })).body, { rejected: ["ana-key-3333333333333333333333333333333333"] });
  w.pass(26 * 3600_000);
  await w.restart().tick();
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.push_events WHERE source_key IS NOT NULL`)).rows[0].n, 0, "who wrote to whom is not kept");
});
