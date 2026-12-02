// The notifications sender against a real Postgres (the v182 tables, the real driver) and a push
// service on this machine that DECRYPTS each message with the browser's key and VERIFIES the VAPID
// token (fixtures/fakePushService.ts): one go-live event → exactly one notification per device
// that asked for it, across a retry, a restart, the event seen twice and two web processes at once;
// 404/410 removes the device; a deadline, a stream that ended and a changed key stop a send.
//
// Most cases are one rolled-back transaction. The two-processes case needs two connections and
// committed rows: its event is dated 2001 (no other suite's window reaches it) and it deletes what
// it made. Run locally against a throwaway database built by the chain (never the prod DATABASE_URL):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/push/pushSender.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { Client } from "pg";
import { createPushSender, SETTLE_MS, LEASE_MS, ADOPT_WINDOW_MS, GOLIVE_TTL_S, RETRY_MS, type PushSettings, type Query } from "./pushSender.ts";
import { createPushDevices } from "./pushDevices.ts";
import { createHttpsTransport, type Transport } from "./pushTarget.ts";
import { vapidKeysFrom } from "./webPush.ts";
import { startFakePushService } from "../fixtures/fakePushService.ts";
import { holdPushTables } from "../fixtures/pushTablesLock.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const FACTS = { streamer: "Casey", title: "News night", platforms: ["Twitch"], link: "https://site.test", site: "Casey's place" };
const quiet = { log() {}, warn() {} };

function newKeys() {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return vapidKeysFrom(e.getPrivateKey().toString("base64url"));
}

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

/** A world: a connection (in one transaction unless `committed`), a clock, a push service. */
async function world(t: { after: (fn: () => Promise<void>) => void }, o: { committed?: boolean; start?: number; cleanup?: (db: Client) => Promise<void> } = {}) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await holdPushTables(db, !!o.committed);
  if (!o.committed) await db.query("BEGIN");
  const push = await startFakePushService({ now: () => clock });
  t.after(async () => {
    if (o.cleanup) await o.cleanup(db);
    if (!o.committed) await db.query("ROLLBACK");
    await db.end();
    await push.close();
  });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]);
  let clock = o.start ?? Date.now();
  const keys = newKeys();
  const w = {
    db, query, push, keys,
    settings: { on: true, keys, subject: "https://site.test", site: "Casey's place", icon: "/brand/icon-192.png" } as PushSettings,
    live: true as boolean | null,
    now: () => clock,
    pass: (ms: number) => { clock += ms; },
    sender: (q: Query = query, o: { transport?: typeof push.transport; attemptMs?: number } = {}) => createPushSender({
      query: q, settings: () => w.settings, facts: async () => FACTS, streamLive: async () => w.live, now: () => clock, log: quiet,
      transport: o.transport ?? push.transport, attemptMs: o.attemptMs,
    }),
    /** A signed-in person turning notifications on in one browser. */
    async device(person: string, browser: string, kinds?: string[]) {
      await db.query(`INSERT INTO site.users (matrix_id) VALUES ($1) ON CONFLICT DO NOTHING`, [person]);
      const s = await db.query(`INSERT INTO site.user_sessions (matrix_id, mx_device_id) VALUES ($1, $2) RETURNING session_id`, [person, `D-${browser}`]);
      const b = push.browser(browser);
      const r = await createPushDevices(query, () => ["push.example.test"]).subscribe({ matrixId: person, sessionId: s.rows[0].session_id },
        { subscription: { endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.auth } }, serverKey: keys.publicKey, kinds }, keys.publicKey, "Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36");
      assert.ok(r.ok, JSON.stringify(r));
      return { ...b, id: r.ok ? r.device.id : "", sessionId: String(s.rows[0].session_id) };
    },
    async goLive(id: string) {
      await db.query("INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)", [id, new Date(clock)]);
      await db.query("INSERT INTO stream.go_live_events (stream_id, at) VALUES ($1, $2)", [id, new Date(clock)]);
    },
    deliveries: async () => (await db.query(`SELECT d.status, d.tries, d.last_error, s.endpoint FROM site.push_deliveries d JOIN site.push_subscriptions s ON s.id = d.subscription_id ORDER BY s.id`)).rows,
  };
  return w;
}

test("go-live: after the platforms settle, ONE notification per device, decrypted and signed; its words are public facts only", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = await w.device("@ana:site.test", "ana-phone");
  const b = await w.device("@bo:site.test", "bo-laptop");
  await w.device("@cy:site.test", "cy-phone", ["announcement"]);
  await w.goLive("push45-a");
  const s = w.sender();
  await s.tick();
  assert.equal(w.push.calls(), 0, "not before the platforms have had a moment to report the title");
  w.pass(SETTLE_MS);
  await s.tick();
  await s.tick();
  assert.deepEqual(w.push.received.map((r) => r.path).sort(), ["/push/ana-phone", "/push/bo-laptop"], "the device that only takes announcements gets none");
  for (const r of w.push.received) {
    assert.deepEqual(r.message, { title: "Casey's place", body: "Casey is live: News night", url: "/", tag: "golive-push45-a", icon: "/brand/icon-192.png" });
    assert.equal(r.headers.urgency, "high");
    assert.match(String(r.headers.topic), /^[A-Za-z0-9_-]{32}$/);
    assert.ok(Number(r.headers.ttl) > 0 && Number(r.headers.ttl) <= GOLIVE_TTL_S);
  }
  assert.equal(w.push.refused.length, 0);
  assert.deepEqual((await w.deliveries()).map((d) => d.status), ["sent", "sent"]);
  const seen = await w.db.query(`SELECT last_success_at FROM site.push_subscriptions WHERE id = ANY($1::bigint[])`, [[a.id, b.id]]);
  assert.ok(seen.rows.every((r) => r.last_success_at));
});

test("the event seen twice and a RESTART: the second process sends nothing more", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.goLive("push45-b");
  w.pass(SETTLE_MS);
  await w.sender().tick();
  // A web restart: a brand-new sender reads the same event again.
  await w.sender().tick();
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.push_events WHERE stream_id = 'push45-b'`)).rows[0].n, 1);
});

test("RESTART mid-send: a delivery claimed by a process that died goes after the lease, once", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.goLive("push45-c");
  w.pass(SETTLE_MS);
  // The first process takes the event and claims the delivery, then dies before sending.
  let died = false;
  const dying: Query = async (sql, params) => {
    const r = await w.query(sql, params);
    if (/UPDATE site\.push_deliveries d SET next_at/.test(sql) && r.rows.length) { died = true; throw new Error("killed"); }
    return r;
  };
  await w.sender(dying).tick().catch(() => {});
  assert.ok(died, "the claim happened");
  await w.sender().tick();
  assert.equal(w.push.received.length, 0, "inside the lease nobody else sends it");
  w.pass(LEASE_MS);
  await w.sender().tick();
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
});

test("RETRY: 503 and 429 are tried again on the schedule (Retry-After honoured); the person gets one", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.goLive("push45-d");
  w.pass(SETTLE_MS);
  w.push.answer((_p, n) => (n === 1 ? { status: 503 } : n === 2 ? { status: 429, headers: { "retry-after": "90" } } : { status: 201 }));
  const s = w.sender();
  await s.tick();
  assert.equal(w.push.calls(), 1);
  assert.equal((await w.deliveries())[0]!.status, "pending");
  w.pass(RETRY_MS[0]!);
  await s.tick();
  assert.equal(w.push.calls(), 2);
  w.pass(RETRY_MS[1]!);
  await s.tick();
  assert.equal(w.push.calls(), 2, "Retry-After 90 s is longer than the schedule's minute");
  w.pass(30_000);
  await s.tick();
  assert.equal(w.push.calls(), 3);
  assert.equal(w.push.received.length, 1);
  const [d] = await w.deliveries();
  assert.equal(d!.status, "sent");
  assert.equal(d!.tries, 3);
});

test("one push service that never answers cannot hold up the round: the others are sent, it is tried again later", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "stuck");
  await w.device("@bo:site.test", "fine");
  await w.device("@cy:site.test", "fine-too");
  await w.goLive("push45-stall");
  w.pass(SETTLE_MS);
  const hanging: typeof w.push.transport = (r) => (r.endpoint.endsWith("/stuck") ? new Promise(() => {}) : w.push.transport(r));
  const t0 = Date.now();
  await w.sender(w.query, { transport: hanging, attemptMs: 300 }).tick();
  assert.ok(Date.now() - t0 < 5000, "the tick ended");
  assert.deepEqual(w.push.received.map((r) => r.path).sort(), ["/push/fine", "/push/fine-too"]);
  const stuck = (await w.deliveries()).find((d) => String(d.endpoint).endsWith("/stuck"))!;
  assert.deepEqual([stuck.status, stuck.last_error], ["pending", "the push service did not answer in time"]);
});

test("no DNS oracle: a push host that resolves privately, or not at all, leaves only a fixed reason in the rows and the device list", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "inside");
  await w.device("@bo:site.test", "nowhere");
  await w.goLive("push45-oracle");
  w.pass(SETTLE_MS);
  const logged: string[] = [];
  // The REAL transport, with the test's push host allowed and its name answering as each case needs.
  const real = (answers: string[]) => createHttpsTransport({ extraHosts: () => ["push.example.test"], lookup: async () => answers });
  const transport: Transport = (r) => real(r.endpoint.endsWith("/inside") ? ["10.0.0.4"] : [])(r);
  await createPushSender({ query: w.query, settings: () => w.settings, facts: async () => FACTS, streamLive: async () => true, now: w.now,
    log: { log() {}, warn: (m: string) => { logged.push(m); } }, transport }).tick();
  const rows = (await w.db.query(`SELECT d.last_error AS d, s.last_error AS s, s.endpoint FROM site.push_deliveries d JOIN site.push_subscriptions s ON s.id = d.subscription_id ORDER BY s.id`)).rows;
  assert.deepEqual(rows.map((r) => [new URL(r.endpoint).pathname, r.d, r.s]), [
    ["/push/inside", "the push address is not allowed", "the push address is not allowed"],
    ["/push/nowhere", "the push service could not be reached", "the push service could not be reached"],
  ]);
  const listed = JSON.stringify([...await createPushDevices(w.query).list("@ana:site.test"), ...await createPushDevices(w.query).list("@bo:site.test")]);
  assert.match(listed, /not allowed/, "vacuity: the list carries the reasons");
  assert.ok(!/10\.0\.0\.4|resolve/.test(listed + JSON.stringify(rows)), `no address or resolver words: ${listed}`);
  assert.ok(logged.some((m) => m.includes("10.0.0.4")), "the detail goes to the server log");
});

test("the deadline: a go-live notification is never sent late, nor after the stream ended", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.device("@bo:site.test", "bo-phone");
  await w.goLive("push45-e");
  w.pass(SETTLE_MS);
  w.push.answer(() => ({ status: 503 }));
  const s = w.sender();
  for (let i = 0; i < 40; i++) { await s.tick(); w.pass(60_000); }
  const ds = await w.deliveries();
  assert.ok(ds.every((d) => d.status === "failed" || d.status === "expired"), JSON.stringify(ds));
  assert.ok(w.push.calls() <= 2 * (RETRY_MS.length + 1), `bounded: ${w.push.calls()} calls`);
});

// Its own test (its own transaction): a second open transaction in one test can wait on the first
// one's prune forever, while another suite's committed old rows are in the prune window.
test("the deadline: a stream that ends before its notification could go sends nothing", async (t) => {
  if (skipNoDb(t)) return;
  const w2 = await world(t);
  await w2.device("@dee:site.test", "dee-phone");
  await w2.goLive("push45-e2");
  w2.pass(SETTLE_MS);
  w2.live = false;
  await w2.sender().tick();
  assert.equal(w2.push.calls(), 0);
  assert.equal((await w2.deliveries())[0]!.status, "expired");
});

test("410 and 404 remove the device; 401/403 are a final failure, never retried", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "gone-410");
  await w.device("@bo:site.test", "gone-404");
  await w.device("@cy:site.test", "refuses");
  await w.goLive("push45-f");
  w.pass(SETTLE_MS);
  w.push.answer((p) => (p.endsWith("410") ? { status: 410 } : p.endsWith("404") ? { status: 404 } : { status: 403 }));
  const s = w.sender();
  await s.tick();
  w.pass(10 * 60_000);
  await s.tick();
  const subs = (await w.db.query(`SELECT endpoint, last_error FROM site.push_subscriptions ORDER BY id`)).rows;
  assert.deepEqual(subs.map((r) => new URL(r.endpoint).pathname), ["/push/refuses"]);
  assert.match(String(subs[0]!.last_error), /403/);
  assert.equal(w.push.calls(), 3, "one call each: nothing retried");
  assert.deepEqual((await w.deliveries()).map((d) => d.status), ["failed"]);
});

test("a changed site key: devices made under the old one get nothing and are removed; a stored old event is not sent", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.goLive("push45-g");
  w.settings = { ...w.settings, keys: newKeys() };
  w.pass(SETTLE_MS);
  await w.sender().tick();
  assert.equal(w.push.calls(), 0);
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.push_subscriptions WHERE matrix_id = $1`, ["@ana:site.test"])).rows[0].n, 0);
});

test("switched off, or no key yet: nothing is taken; switched on within the window, the event still goes", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.goLive("push45-h");
  w.pass(SETTLE_MS);
  w.settings = { ...w.settings, on: false };
  await w.sender().tick();
  const keys = w.settings.keys;
  w.settings = { ...w.settings, on: true, keys: null };
  await w.sender().tick();
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.push_events`)).rows[0].n, 0);
  w.settings = { ...w.settings, keys };
  w.pass(60_000);
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
  // Past the window, an event is never taken.
  await w.goLive("push45-h2");
  w.pass(ADOPT_WINDOW_MS + 1);
  await w.sender().tick();
  assert.equal(w.push.received.length, 1);
});

test("an announcement notifies once it is POSTED; a test, a failed one and one still pending do not", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.device("@ana:site.test", "ana-phone");
  await w.device("@bo:site.test", "bo-phone", ["golive"]);
  const ins = (kind: string, status: string, body: string, key: string | null) => w.db.query(
    `INSERT INTO site.announcements (kind, request_key, body, status, created_at, done_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [kind, key, body, status, new Date(w.now()), status === "pending" ? null : new Date(w.now())]);
  const sent = await ins("manual", "sent", "@room Merch drop at 8!\nCome by.", "key-sent-0001");
  await ins("manual", "failed", "never posted", "key-fail-0001");
  const pending = await ins("manual", "pending", "posting now", "key-pend-0001");
  await ins("test", "sent", "a test line", null);
  const s = w.sender();
  await s.tick();
  assert.deepEqual(w.push.received.map((r) => r.message), [{ title: "Casey's place", body: "Merch drop at 8! Come by.", url: "/", tag: `announcement-${sent.rows[0].id}`, icon: "/brand/icon-192.png" }]);
  assert.equal(w.push.received[0]!.path, "/push/ana-phone", "the device that only takes go-live gets none");
  assert.equal(w.push.received[0]!.headers.urgency, "normal");
  // The pending one posts a moment later, and notifies then — once.
  await w.db.query(`UPDATE site.announcements SET status = 'sent', done_at = $2 WHERE id = $1`, [pending.rows[0].id, new Date(w.now())]);
  await s.tick();
  await s.tick();
  assert.equal(w.push.received.length, 2);
});

test("two web processes at once (two connections, committed rows): each device gets exactly one", async (t) => {
  if (skipNoDb(t)) return;
  const start = Date.UTC(2001, 0, 1);
  const sid = "push45-two-procs";
  const other = new Client({ connectionString: DB_URL });
  await other.connect();
  const w = await world(t, {
    committed: true, start,
    cleanup: async (db) => {
      await db.query(`DELETE FROM stream.sessions WHERE stream_id = $1`, [sid]);
      await db.query(`DELETE FROM site.users WHERE matrix_id LIKE '@p45two-%'`);
      await other.end();
    },
  });
  for (let i = 0; i < 12; i++) await w.device(`@p45two-${i}:site.test`, `two-${i}`);
  await w.goLive(sid);
  w.pass(SETTLE_MS);
  const q2: Query = (sql, params) => other.query(sql, params as unknown[]);
  const [a, b] = [w.sender(), w.sender(q2)];
  await Promise.all([a.tick(), b.tick(), a.tick(), b.tick()]);
  const got = w.push.received.map((r) => r.path).sort();
  assert.equal(got.length, 12, `exactly one each: ${got.length}`);
  assert.equal(new Set(got).size, 12);
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.push_events WHERE stream_id = $1`, [sid])).rows[0].n, 1);
});
