// Slice 3 against a real Postgres (the v184 tables, the real driver), the push service on this
// machine that DECRYPTS each browser message (fixtures/fakePushService.ts), and an ntfy server on
// this machine that records exactly what it received (fixtures/fakeNtfy.ts), reached through the
// REAL ntfy transport whose name is judged by the address rule for real (only the connection is the
// test's):
//   • quiet hours: a go-live during them is dropped; DMs, mentions and reports are HELD, and arrive
//     as exactly ONE summary per person when the window ends — on every device and address of theirs;
//     a RESTART in the middle and TWO web processes at once still make one;
//   • an own address: the test carries a code, it is used only once the code is typed back (a wrong
//     code, an old code, too many tries refused), at most two per account, tests rate-capped; then a
//     go-live, a DM (through the gateway) and a report reach it in ntfy's own JSON; refusals stop it
//     after three with a fixed sentence; the owner's switch off stops everything for addresses.
// Run against a database built by the chain (never prod):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/push/pushSlice3.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { Client } from "pg";
import { createPushSender, SETTLE_MS, SKIPPED, type PushSettings, type Query } from "./pushSender.ts";
import { createPushDevices } from "./pushDevices.ts";
import { createPushAddresses, MAX_ADDRESSES, TEST_GAP_MS, TESTS_PER_DAY, CODE_TRIES } from "./pushAddresses.ts";
import { createMatrixGateway } from "./matrixGateway.ts";
import { createNtfyTransport } from "./ntfyTarget.ts";
import { pushkeyHash } from "./matrixPusher.ts";
import { vapidKeysFrom } from "./webPush.ts";
import { startFakePushService } from "../fixtures/fakePushService.ts";
import { startFakeNtfy, type NtfyScript, type NtfyReceived } from "../fixtures/fakeNtfy.ts";
import { holdPushTables } from "../fixtures/pushTablesLock.ts";
/** A token in ntfy's tk_ form (29 characters after the prefix); deliberately plain, not a real one. */
const TOKEN = `tk_${"abcd".repeat(7)}e`;

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const quiet = { log() {}, warn() {} };
const FACTS = { streamer: "Casey", title: "News night", platforms: [], link: "https://site.test", site: "Casey's place" };
const PUBLIC = async (h: string) => (h === "ntfy.example.test" ? ["142.250.1.95"] : h === "inside.example.test" ? ["10.0.0.4"] : []);
// 2026-06-02 02:00 in New York (UTC−4) — inside a 22:00–07:00 window that ends at 11:00 UTC.
const NIGHT = Date.parse("2026-06-02T06:00:00Z");
const MORNING = Date.parse("2026-06-02T11:00:00Z");

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

async function world(t: { after: (fn: () => Promise<void>) => void }, o: { committed?: boolean; start?: number; ntfy?: (r: NtfyReceived) => NtfyScript } = {}) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await holdPushTables(db, !!o.committed);
  if (!o.committed) await db.query("BEGIN");
  let clock = o.start ?? Date.now();
  const push = await startFakePushService({ now: () => clock });
  const ntfy = await startFakeNtfy(o.ntfy);
  const made: string[] = [];
  t.after(async () => {
    if (o.committed) {
      // Every event it made (the Matrix ones and the summary): a committed row dated 2001 left behind
      // sits inside every other suite's prune window.
      await db.query(`DELETE FROM site.push_events WHERE (source_key LIKE 'quiet:%' OR source_key LIKE 'mx%') AND created_at < '2002-01-01'`);
      await db.query(`DELETE FROM site.push_events WHERE stream_id = ANY($1::text[])`, [made]);
      await db.query(`DELETE FROM site.users WHERE matrix_id LIKE '@s3-%'`);
    } else await db.query("ROLLBACK");
    await db.end(); await push.close(); await ntfy.close();
  });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]);
  const e = createECDH("prime256v1");
  e.generateKeys();
  const keys = vapidKeysFrom(e.getPrivateKey().toString("base64url"));
  const settings: PushSettings = { on: true, keys, subject: "https://site.test", site: "Casey's place", icon: "/brand/icon-192.png", ownAddress: true };
  const transport = createNtfyTransport({ lookup: PUBLIC, testServer: ntfy.testServer });
  const devices = createPushDevices(query, () => ["push.example.test"]);
  const seal = (s: string) => `sealed:${Buffer.from(s).toString("base64url")}`;
  const open = (s: string | null) => (s?.startsWith("sealed:") ? Buffer.from(s.slice(7), "base64url").toString() : null);
  const sender = (q: Query = query) => createPushSender({
    query: q, settings: () => settings, facts: async () => FACTS, streamLive: async () => true, now: () => clock, log: quiet,
    transport: push.transport, addressTransport: transport, openToken: open,
  });
  let s = sender();
  const addresses = createPushAddresses({
    query, transport, seal, open, now: () => clock, log: quiet,
    settings: () => ({ on: settings.on && !!settings.ownAddress, site: settings.site, icon: settings.icon, origin: settings.subject }),
  });
  const gateway = createMatrixGateway({
    query, sender: { takeMatrix: (m) => s.takeMatrix(m), kick: () => {} },
    settings: () => ({ on: true, ready: true, site: settings.site, icon: settings.icon }), isAnnouncement: () => false, now: () => clock, log: quiet,
  });
  let streams = 0;
  const w = {
    db, push, ntfy, settings, devices, addresses, gateway, query,
    /** The codes the tests carried, as the person reads them in the ntfy app. */
    get codes(): string[] { return ntfy.received.map((r) => /Your code: (\d{6})/.exec(String(r.json?.message ?? ""))?.[1]).filter((c): c is string => !!c); },
    now: () => clock,
    set: (ms: number) => { clock = ms; },
    pass: (ms: number) => { clock += ms; },
    sender: () => s,
    restart: () => { s = sender(); return s; },
    another: () => sender(),
    async person(id: string, role: { mod?: boolean } = {}) {
      await db.query(`INSERT INTO site.users (matrix_id, is_mod) VALUES ($1, $2) ON CONFLICT (matrix_id) DO UPDATE SET is_mod = $2`, [id, !!role.mod]);
      const sess = await db.query(`INSERT INTO site.user_sessions (matrix_id, mx_device_id) VALUES ($1, 'D-web') RETURNING session_id`, [id]);
      return { matrixId: id, sessionId: String(sess.rows[0].session_id) };
    },
    async quietHours(id: string, zone: string, start: number, end: number) {
      await db.query(`INSERT INTO site.push_person (matrix_id, quiet_zone, quiet_start, quiet_end) VALUES ($1, $2, $3, $4)
        ON CONFLICT (matrix_id) DO UPDATE SET quiet_zone = $2, quiet_start = $3, quiet_end = $4`, [id, zone, start, end]);
    },
    async device(person: string, browser: string, kinds: string[], pushkey?: string) {
      const sess = await db.query(`INSERT INTO site.user_sessions (matrix_id, mx_device_id) VALUES ($1, $2) RETURNING session_id`, [person, `D-${browser}`]);
      const b = push.browser(browser);
      const r = await devices.subscribe({ matrixId: person, sessionId: String(sess.rows[0].session_id) },
        { subscription: { endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.auth } }, serverKey: keys.publicKey }, keys.publicKey, "Chrome/130 Android");
      assert.ok(r.ok, JSON.stringify(r));
      const id = r.ok ? r.device.id : "";
      const set = await devices.setKinds(person, id, kinds, pushkey ? { pushkey: `enc:${pushkey}`, hash: pushkeyHash(pushkey), device: `D-${browser}` } : undefined);
      assert.ok(set.ok, JSON.stringify(set));
      return { id, path: `/push/${browser}` };
    },
    /** An own address added, its test's code typed back, its kinds set. */
    async address(who: { matrixId: string; sessionId: string }, topic: string, kinds: string[], o: { token?: string; pushkey?: string } = {}) {
      const a = await addresses.add(who, { url: `https://ntfy.example.test/${topic}`, token: o.token });
      assert.ok(a.ok, JSON.stringify(a));
      const id = a.ok ? a.address.id : "";
      const c = await addresses.confirm(who, id, w.codes.at(-1));
      assert.ok(c.ok, JSON.stringify(c));
      const k = await addresses.setKinds(who.matrixId, id, kinds, o.pushkey ? { pushkey: `enc:${o.pushkey}`, hash: pushkeyHash(o.pushkey), device: "D-web", session: who.sessionId } : undefined);
      assert.ok(k.ok, JSON.stringify(k));
      return id;
    },
    async goLive() {
      const id = `s3-${process.pid}-${++streams}-${clock}`;
      made.push(id);
      await db.query("INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)", [id, new Date(clock)]);
      await db.query("INSERT INTO stream.go_live_events (stream_id, at) VALUES ($1, $2)", [id, new Date(clock)]);
      return id;
    },
    dm: (pushkey: string, event: string, room = "!dm:site.test") => gateway.handle(JSON.stringify({ notification: {
      event_id: event, room_id: room, type: "m.room.message", sender: "@bo:site.test", sender_display_name: "Bo", counts: { unread: 1 },
      devices: [{ app_id: "app.blackbranch.webpush", pushkey, pushkey_ts: 1, data: {}, tweaks: { sound: "default" } }],
    } })),
    toNtfy: () => ntfy.received.filter((r) => r.json?.topic !== undefined && !String(r.json?.message ?? "").startsWith("Your code")),
    held: async () => Number((await db.query(`SELECT (SELECT count(*) FROM site.push_deliveries WHERE status = 'held') + (SELECT count(*) FROM site.push_address_deliveries WHERE status = 'held') AS n`)).rows[0].n),
  };
  return w;
}

test("quiet hours: a go-live is dropped, DMs are held, and the end brings ONE summary to every device and address of that person", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t, { start: NIGHT });
  const ana = await w.person("@s3-ana:site.test");
  await w.quietHours(ana.matrixId, "America/New_York", 22 * 60, 7 * 60);
  const phone = await w.device(ana.matrixId, "s3-phone", ["golive", "dm"], "pk-phone");
  const laptop = await w.device(ana.matrixId, "s3-laptop", ["golive", "dm"], "pk-laptop");
  await w.address(ana, "ana-topic-1", ["golive", "dm"], { pushkey: "pk-addr" });
  // Someone without quiet hours gets everything at once.
  const bo = await w.person("@s3-bo:site.test");
  await w.device(bo.matrixId, "s3-bo", ["golive"]);
  await w.goLive();
  w.pass(SETTLE_MS);
  for (const [k, e] of [["pk-phone", "$a"], ["pk-laptop", "$a"], ["pk-addr", "$a"], ["pk-phone", "$b"], ["pk-laptop", "$b"], ["pk-addr", "$b"], ["pk-phone", "$c"]] as const) {
    assert.equal((await w.dm(k, `${e}:site.test`)).status, 200, "the homeserver is answered normally during quiet hours");
  }
  await w.sender().tick();
  await w.sender().tick();
  assert.deepEqual(w.push.received.map((r) => r.path), ["/push/s3-bo"], "only the person without quiet hours");
  assert.equal(w.toNtfy().length, 0);
  assert.equal(await w.held(), 7, "the DMs wait");
  const dropped = await w.db.query(`SELECT d.last_error FROM site.push_deliveries d JOIN site.push_events e ON e.id = d.event_id WHERE e.kind = 'golive' AND d.subscription_id = ANY($1::bigint[])`, [[phone.id, laptop.id]]);
  assert.deepEqual(dropped.rows.map((r) => r.last_error), [SKIPPED[2], SKIPPED[2]]);
  // One minute before the end: still nothing.
  w.set(MORNING - 60_000);
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
  w.set(MORNING);
  await w.sender().tick();
  await w.sender().tick();
  await w.sender().tick();
  const summaries = w.push.received.filter((r) => r.message.tag === "quiet-summary");
  assert.deepEqual(summaries.map((r) => r.path).sort(), ["/push/s3-laptop", "/push/s3-phone"], "one each, never a burst");
  for (const r of summaries) assert.equal(r.message.body, "3 new messages while you were away", "three messages, counted once across devices");
  assert.equal(w.push.received.length, 3, "nothing but the summary after the window");
  const toAddr = w.toNtfy();
  assert.equal(toAddr.length, 1);
  assert.equal(toAddr[0]!.json?.message, "3 new messages while you were away");
  assert.equal(await w.held(), 0);
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.push_events WHERE kind = 'summary'`)).rows[0].n, 1);
  // Later DMs arrive as usual.
  await w.dm("pk-phone", "$d:site.test");
  await w.sender().tick();
  assert.equal(w.push.received.at(-1)!.message.body, "New message from Bo");
});

test("RESTART in the middle of quiet hours: a new process sends the one summary, once", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t, { start: NIGHT });
  const ana = await w.person("@s3-ana:site.test");
  await w.quietHours(ana.matrixId, "America/New_York", 22 * 60, 7 * 60);
  await w.device(ana.matrixId, "s3-phone", ["dm"], "pk-r");
  await w.dm("pk-r", "$r1:site.test");
  await w.sender().tick();
  assert.equal(await w.held(), 1);
  w.restart();
  await w.dm("pk-r", "$r2:site.test");
  await w.sender().tick();
  w.set(MORNING + 5 * 60_000);
  w.restart();
  await w.sender().tick();
  w.restart();
  await w.sender().tick();
  assert.deepEqual(w.push.received.map((r) => r.message.body), ["2 new messages while you were away"]);
});

test("quiet hours turned off during them: what was held arrives as the summary at once", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t, { start: NIGHT });
  const ana = await w.person("@s3-ana:site.test");
  await w.quietHours(ana.matrixId, "America/New_York", 22 * 60, 7 * 60);
  await w.device(ana.matrixId, "s3-phone", ["dm"], "pk-off");
  await w.dm("pk-off", "$o1:site.test");
  await w.sender().tick();
  assert.equal(await w.held(), 1);
  const { setQuiet } = await import("./pushAddresses.ts");
  await setQuiet(w.query, ana.matrixId, null, w.now());
  await w.sender().tick();
  assert.deepEqual(w.push.received.map((r) => r.message.body), ["1 new message while you were away"]);
});

test("TWO web processes at the end of quiet hours make one summary per device", async (t) => {
  if (skipNoDb(t)) return;
  // Committed rows (two connections); dated 2001 so no other suite's window reaches them.
  const night = Date.parse("2001-06-02T06:00:00Z");
  const w = await world(t, { committed: true, start: night });
  const db2 = new Client({ connectionString: DB_URL });
  await db2.connect();
  t.after(async () => { await db2.end(); });
  const ana = await w.person(`@s3-two-${process.pid}:site.test`);
  await w.quietHours(ana.matrixId, "America/New_York", 22 * 60, 7 * 60);
  await w.device(ana.matrixId, `s3-two-a-${process.pid}`, ["dm"], `pk-two-a-${process.pid}`);
  await w.device(ana.matrixId, `s3-two-b-${process.pid}`, ["dm"], `pk-two-b-${process.pid}`);
  await w.dm(`pk-two-a-${process.pid}`, "$t1:site.test");
  await w.dm(`pk-two-b-${process.pid}`, "$t1:site.test");
  await w.sender().tick();
  assert.equal(await w.held(), 2);
  w.set(Date.parse("2001-06-02T11:00:00Z"));
  const other = createPushSender({
    query: (sql, p) => db2.query(sql, p as unknown[]), settings: () => w.settings, facts: async () => FACTS, streamLive: async () => true,
    now: w.now, log: quiet, transport: w.push.transport,
  });
  await Promise.all([w.sender().tick(), other.tick(), w.another().tick(), other.tick()]);
  await Promise.all([w.sender().tick(), other.tick()]);
  const mine = w.push.received.filter((r) => r.message.tag === "quiet-summary");
  assert.equal(mine.length, 2, "one per device");
  assert.equal(new Set(mine.map((r) => r.path)).size, 2);
  const ev = await w.db.query(`SELECT count(*)::int AS n FROM site.push_events e WHERE e.kind = 'summary' AND e.created_at < '2002-01-01'
    AND EXISTS (SELECT 1 FROM site.push_deliveries d JOIN site.push_subscriptions s ON s.id = d.subscription_id WHERE d.event_id = e.id AND s.matrix_id = $1)`, [ana.matrixId]);
  assert.equal(ev.rows[0].n, 1);
});

test("an own address is used only after the code from its test is typed back; wrong, old and too many codes are refused", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.person("@s3-ana:site.test");
  const a = await w.addresses.add(ana, { url: "ntfy.example.test/ana-topic", token: TOKEN });
  assert.ok(a.ok && a.sent, JSON.stringify(a));
  const id = a.ok ? a.address.id : "";
  // The test reached the topic with the code, the token as a bearer.
  assert.equal(w.ntfy.received.length, 1);
  const r = w.ntfy.received[0]!;
  assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(r.json?.topic, "ana-topic");
  assert.match(String(r.json?.message), /^Your code: \d{6}\./);
  assert.ok(String(r.json?.message).includes(w.codes[0]!));
  // The view never carries the token or the code.
  const listed = JSON.stringify(await w.addresses.list(ana.matrixId));
  assert.ok(!listed.includes(TOKEN) && !listed.includes(w.codes[0]!) && listed.includes("ntfy (your address)"), listed);
  const stored = (await w.db.query(`SELECT * FROM site.push_addresses WHERE id = $1`, [id])).rows[0];
  assert.ok(!JSON.stringify(stored).includes(w.codes[0]!), "the code itself is never stored");
  assert.equal(stored.state, "unconfirmed");
  // Unconfirmed: a go-live does not reach it.
  await w.goLive();
  w.pass(SETTLE_MS);
  await w.sender().tick();
  assert.equal(w.toNtfy().length, 0);
  // Wrong codes, up to the limit; then even the right one is refused until a new test.
  const wrong = w.codes[0] === "000000" ? "111111" : "000000";
  for (let i = 0; i < CODE_TRIES; i++) assert.equal((await w.addresses.confirm(ana, id, wrong)).ok, false);
  const late = await w.addresses.confirm(ana, id, w.codes[0]);
  assert.ok(!late.ok && /too many/.test(late.error), JSON.stringify(late));
  w.pass(TEST_GAP_MS);
  assert.ok((await w.addresses.test(ana, id)).ok);
  // An old code no longer counts once a new one was sent; and a code expires.
  assert.equal((await w.addresses.confirm(ana, id, w.codes[0])).ok, w.codes[0] === w.codes[1]);
  w.pass(16 * 60_000);
  const expired = await w.addresses.confirm(ana, id, w.codes[1]);
  assert.ok(!expired.ok && /expired/.test(expired.error));
  w.pass(TEST_GAP_MS);
  await w.addresses.test(ana, id);
  // Another account cannot confirm it, even with the right code.
  const bo = await w.person("@s3-bo:site.test");
  assert.equal((await w.addresses.confirm(bo, id, w.codes.at(-1))).ok, false);
  const ok = await w.addresses.confirm(ana, id, ` ${w.codes.at(-1)!.slice(0, 3)} ${w.codes.at(-1)!.slice(3)} `);
  assert.ok(ok.ok && ok.address.state === "on", JSON.stringify(ok));
  assert.deepEqual(ok.ok && ok.address.kinds, ["golive", "announcement"], "the kinds that need nothing more");
});

test("at most two addresses per account; a test at most every 30 s per address and a few a day per person", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.person("@s3-ana:site.test");
  const ids: string[] = [];
  for (let i = 0; i < MAX_ADDRESSES; i++) {
    const a = await w.addresses.add(ana, { url: `https://ntfy.example.test/topic-${i}` });
    assert.ok(a.ok);
    ids.push(a.ok ? a.address.id : "");
  }
  const third = await w.addresses.add(ana, { url: "https://ntfy.example.test/topic-x" });
  assert.ok(!third.ok && third.status === 409, JSON.stringify(third));
  const soon = await w.addresses.test(ana, ids[0]);
  assert.ok(!soon.ok && soon.status === 429);
  let sent = MAX_ADDRESSES;
  for (let i = 0; i < 20 && sent < TESTS_PER_DAY; i++) { w.pass(TEST_GAP_MS); if ((await w.addresses.test(ana, ids[i % 2])).ok) sent++; }
  w.pass(TEST_GAP_MS);
  const over = await w.addresses.test(ana, ids[0]);
  assert.ok(!over.ok && over.status === 429 && /today/.test(over.error), JSON.stringify(over));
  // Removing and adding again does not reset the person's day.
  await w.addresses.stop(ana.matrixId, ids[0]);
  const again = await w.addresses.add(ana, { url: "https://ntfy.example.test/topic-0" });
  assert.ok(again.ok && !again.sent, "added, but no test today");
  assert.equal(w.ntfy.received.length, TESTS_PER_DAY);
});

test("refused addresses: a private host is refused before saving; a test to an unreachable or private name says one fixed sentence", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const ana = await w.person("@s3-ana:site.test");
  for (const url of ["http://ntfy.example.test/x", "https://localhost/x", "https://10.0.0.4/x", "https://ntfy.example.test/a/b"]) {
    const r = await w.addresses.add(ana, { url });
    assert.ok(!r.ok && r.status === 400, url);
  }
  // A name that resolves inside the network and a name that does not resolve read the same: no
  // DNS oracle for whoever types a name.
  const inside = await w.addresses.add(ana, { url: "https://inside.example.test/x" });
  assert.ok(inside.ok && !inside.sent);
  const nowhere = await w.addresses.add(ana, { url: "https://nowhere.example.test/x" });
  assert.ok(nowhere.ok && !nowhere.sent);
  assert.equal(inside.ok && inside.error, "the address could not be reached");
  assert.equal(nowhere.ok && nowhere.error, "the address could not be reached");
  const stored = (await w.db.query(`SELECT DISTINCT last_error FROM site.push_addresses WHERE matrix_id = $1`, [ana.matrixId])).rows;
  assert.deepEqual(stored.map((r) => r.last_error), ["the address could not be reached"]);
  assert.equal(w.ntfy.received.length, 0);
});

test("a confirmed address gets the go-live, a DM (through the gateway) and — for a moderator — a report, in ntfy's JSON with tap-to-open", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const mo = await w.person("@s3-mo:site.test", { mod: true });
  await w.address(mo, "mo-topic", ["golive", "dm", "report"], { pushkey: "pk-mo" });
  const bo = await w.person("@s3-bo:site.test");
  await w.address(bo, "bo-topic", ["golive", "report"]);
  // A moderator who filed the report, and a moderator it is about: neither hears of it.
  const rep = await w.person("@s3-rep:site.test", { mod: true });
  await w.address(rep, "rep-topic", ["report"]);
  const about = await w.person("@s3-about:site.test", { mod: true });
  await w.address(about, "about-topic", ["report"]);
  await w.goLive();
  w.pass(SETTLE_MS);
  assert.equal((await w.dm("pk-mo", "$m1:site.test", "!room:site.test")).status, 200);
  await w.db.query(`INSERT INTO site.reports (reporter_id, reported_id, reason, status, created_at) VALUES ($1, $3, 'x', 'pending', $2)`, [rep.matrixId, new Date(w.now()), about.matrixId]);
  await w.sender().tick();
  await w.sender().tick();
  const got = w.toNtfy().map((r) => [r.json?.topic, r.json?.message, r.json?.click]).sort();
  assert.deepEqual(got, [
    ["bo-topic", "Casey is live: News night", "https://site.test/"],
    ["mo-topic", "A new report", "https://site.test/mod?place=reports"],
    ["mo-topic", "Casey is live: News night", "https://site.test/"],
    ["mo-topic", "New message from Bo", "https://site.test/community?room=!room%3Asite.test"],
  ], "the reporter, the moderator it is about and a non-moderator get no report");
  for (const r of w.toNtfy()) assert.equal(r.json?.icon, "https://site.test/brand/icon-192.png");
  // The homeserver's retry of the same call makes nothing more.
  await w.dm("pk-mo", "$m1:site.test", "!room:site.test");
  await w.sender().tick();
  assert.equal(w.toNtfy().length, 4);
  // A room on screen in one of the person's browsers: their address is not pinged for it.
  await w.db.query(`UPDATE site.push_person SET viewing_rooms = '{!room:site.test}', viewing_until = $2 WHERE matrix_id = $1`, [mo.matrixId, new Date(w.now() + 60_000)]);
  await w.dm("pk-mo", "$m2:site.test", "!room:site.test");
  await w.sender().tick();
  assert.equal(w.toNtfy().length, 4);
});

test("refusals: 401 three times in a row stops the address with a fixed sentence; 429 is tried again; the owner's switch off stops all of it", async (t) => {
  if (skipNoDb(t)) return;
  let mode: "ok" | "401" | "429" = "ok";
  const w = await world(t, { ntfy: (r) => (String(r.json?.message ?? "").startsWith("Your code") || mode === "ok" ? { status: 200 } : mode === "401" ? { status: 401 } : { status: 429, headers: { "Retry-After": "20" } }) });
  const ana = await w.person("@s3-ana:site.test");
  const id = await w.address(ana, "ana-topic", ["golive"]);
  mode = "401";
  for (let i = 0; i < 3; i++) { await w.goLive(); w.pass(SETTLE_MS); await w.sender().tick(); }
  const row = (await w.db.query(`SELECT state, fails, last_error FROM site.push_addresses WHERE id = $1`, [id])).rows[0];
  assert.deepEqual([row.state, row.fails], ["stopped", 3]);
  assert.equal(row.last_error, "the address refused it (status 401)");
  await w.goLive(); w.pass(SETTLE_MS); await w.sender().tick();
  assert.equal(w.ntfy.received.filter((r) => r.json?.message === "Casey is live: News night").length, 3, "a stopped address gets nothing more");
  const view = (await w.addresses.list(ana.matrixId))[0]!;
  assert.equal(view.state, "stopped");
  // Sending a new test and typing its code starts it again.
  w.pass(TEST_GAP_MS);
  mode = "ok";
  assert.ok((await w.addresses.test(ana, id)).ok);
  assert.ok((await w.addresses.confirm(ana, id, w.codes.at(-1))).ok);
  mode = "429";
  await w.goLive(); w.pass(SETTLE_MS); await w.sender().tick();
  const pending = (await w.db.query(`SELECT status, last_error FROM site.push_address_deliveries WHERE address_id = $1 ORDER BY event_id DESC LIMIT 1`, [id])).rows[0];
  assert.deepEqual([pending.status, pending.last_error], ["pending", "the address was busy (status 429)"]);
  mode = "ok";
  w.pass(20_000);
  await w.sender().tick();
  assert.equal((await w.db.query(`SELECT status FROM site.push_address_deliveries WHERE address_id = $1 ORDER BY event_id DESC LIMIT 1`, [id])).rows[0].status, "sent");
  // A delivery waiting for its retry is not sent once the address must be confirmed again.
  mode = "429";
  await w.goLive(); w.pass(SETTLE_MS); await w.sender().tick();
  w.pass(TEST_GAP_MS);
  mode = "ok";
  await w.addresses.add(ana, { url: "https://ntfy.example.test/ana-topic" });
  w.pass(20_000);
  const sentBefore = w.toNtfy().length;
  await w.sender().tick();
  assert.equal(w.toNtfy().length, sentBefore, "an unconfirmed address gets nothing, even what was queued for it");
  assert.ok((await w.addresses.confirm(ana, id, w.codes.at(-1))).ok);
  // The owner switches own addresses off: nothing is queued for them, a test is refused.
  w.settings.ownAddress = false;
  const before = w.ntfy.received.length;
  await w.goLive(); w.pass(SETTLE_MS); await w.sender().tick();
  w.pass(TEST_GAP_MS);
  const t2 = await w.addresses.test(ana, id);
  assert.ok(!t2.ok && t2.status === 409);
  assert.equal(w.ntfy.received.length, before);
});
