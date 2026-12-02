// The announcer against a real Postgres (the v181 tables, the real driver): one post per go-live
// event whatever restarts, retries or a second process do; the switches; the Test line; an admin's
// announcement. The homeserver is a recording stub here — announce.hs.test.ts posts for real.
//
// The database is SHARED with the other suites: each case is one transaction, rolled back.
// Run locally against a throwaway database built by the chain (never the prod DATABASE_URL):
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/announce/announcer.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { createAnnouncer, SETTLE_MS, RETRY_MS, LEASE_MS, ADOPT_WINDOW_MS, type AnnounceSettings, type SendResult, type Query } from "./announcer.ts";
import { renderTemplate, type AnnouncementContent, type GoLiveFacts } from "./announceText.ts";
import type { PostRow } from "./announceMe.ts";
import { authorize, makeSnapshot, type SnapshotView } from "./announceAuth.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const ROOM = "!alerts:example.test";
const FACTS = { streamer: "Casey", title: "News night", platforms: ["Twitch", "Kick"], link: "https://site.test", site: "Casey's place" };
/** The same, with the platform each title is on (the go-live facts as the server reads them). */
const TFACTS: GoLiveFacts = { ...FACTS, titles: [{ platform: "twitch", title: FACTS.title }] };
const SETTINGS: AnnounceSettings = { on: true, roomId: ROOM, template: null, onGoLive: true, ping: true };
const quiet = { log() {}, warn() {} };

type Sent = { roomId: string; txnId: string; content: AnnouncementContent; token: string };

/** A world: one rolled-back transaction, a clock, a recording homeserver. */
async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]);
  let clock = Date.now();
  const sent: Sent[] = [];
  let answer: (s: Sent) => SendResult = (s) => ({ ok: true, eventId: `$ev-${s.txnId}` });
  const w = {
    db, query, sent,
    settings: { ...SETTINGS },
    token: "tok" as string | null,
    live: true as boolean | null,
    now: () => clock,
    pass: (ms: number) => { clock += ms; },
    answer: (fn: (s: Sent) => SendResult) => { answer = fn; },
    announcer: () => createAnnouncer({
      query, settings: () => w.settings,
      // A separate account, as the server composes it: the words from the settings and the facts.
      credential: async (_row, compose) => (w.token ? { ok: true as const, token: w.token, ...(compose ? { text: renderTemplate(w.settings.template, FACTS) } : {}) } : { ok: false as const, error: "no token is set for the announcements account" }),
      streamLive: async () => w.live, now: () => clock, log: quiet,
      send: async (roomId, txnId, content, token) => { const s = { roomId, txnId, content, token }; sent.push(s); return answer(s); },
    }),
    /** A stream going live now, as stream-api records it. */
    goLive: async (id: string) => {
      await db.query("INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)", [id, new Date(clock)]);
      await db.query("INSERT INTO stream.go_live_events (stream_id, at) VALUES ($1, $2)", [id, new Date(clock)]);
    },
    rows: async () => (await db.query("SELECT kind, status, tries, ping, body, last_error, stream_id FROM site.announcements ORDER BY id")).rows,
  };
  return w;
}

/** The world's announcer with its own credential (a refusal the world's token cannot express). */
function createAnnouncerFor(w: Awaited<ReturnType<typeof world>>, credential: (row: PostRow, compose: boolean) => Promise<{ ok: true; token: string; text?: string } | { ok: false; error: string; final?: boolean }>) {
  return createAnnouncer({
    query: w.query, settings: () => w.settings, credential, streamLive: async () => w.live, now: w.now, log: quiet,
    send: async (roomId, txnId, content, token) => { const s = { roomId, txnId, content, token }; w.sent.push(s); return { ok: true, eventId: `$ev-${txnId}` }; },
  });
}

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

test("go-live: ONE post, after the platforms settle, with the ping; its words are kept on the row", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  await w.goLive("ann43-a");
  await a.tick();
  assert.equal(w.sent.length, 0, "not before the platforms have had a moment to report");
  w.pass(SETTLE_MS);
  await a.tick();
  await a.tick();
  assert.equal(w.sent.length, 1);
  const [s] = w.sent;
  assert.equal(s!.roomId, ROOM);
  assert.match(s!.txnId, /^bb-announce-\d+$/);
  assert.deepEqual(s!.content, { msgtype: "m.text", body: "@room Casey is live: News night\nOn Twitch and Kick\nhttps://site.test", "m.mentions": { room: true } });
  const [row] = await w.rows();
  assert.equal(row!.status, "sent");
  assert.equal(row!.body, "Casey is live: News night\nOn Twitch and Kick\nhttps://site.test");
});

test("RESTART: a fresh announcer (a website restart) never posts a stream twice", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.goLive("ann43-r");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  await w.announcer().tick();
  w.pass(5 * 60_000);
  await w.announcer().tick();
  assert.equal(w.sent.length, 1);
  assert.equal((await w.rows()).length, 1);
});

test("RESTART mid-send: a row a crashed process had claimed is sent after its lease, under the SAME transaction id", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.goLive("ann43-crash");
  w.pass(SETTLE_MS);
  // The first process posts but dies before it can record the answer.
  w.answer(() => { throw new Error("process killed"); });
  await w.announcer().tick();
  await w.db.query("UPDATE site.announcements SET status = 'pending', next_at = $1", [new Date(w.now() + LEASE_MS)]); // as the claim left it
  w.answer((s) => ({ ok: true, eventId: `$ev-${s.txnId}` }));
  const fresh = w.announcer();
  await fresh.tick();
  assert.equal(w.sent.length, 1, "inside the lease nobody sends it again");
  w.pass(LEASE_MS);
  await fresh.tick();
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[0]!.txnId, w.sent[1]!.txnId, "the homeserver sees one transaction: one event");
  assert.equal(w.sent[0]!.content.body, w.sent[1]!.content.body);
});

test("RETRY: a failed post waits, is tried again once the room is reachable, and is never doubled", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  await w.goLive("ann43-retry");
  w.pass(SETTLE_MS);
  w.answer(() => ({ ok: false, error: "the homeserver did not answer" }));
  await a.tick();
  let [row] = await w.rows();
  assert.equal(row!.status, "pending");
  assert.equal(row!.last_error, "the homeserver did not answer");
  w.answer((s) => ({ ok: true, eventId: `$ev-${s.txnId}` }));
  w.pass(RETRY_MS[0]! - 1000);
  await a.tick();
  assert.equal(w.sent.length, 1, "not before the retry is due");
  w.pass(1000);
  await a.tick();
  await a.tick();
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[0]!.txnId, w.sent[1]!.txnId);
  [row] = await w.rows();
  assert.equal(row!.status, "sent");
  assert.equal(row!.tries, 2);
});

test("two processes ticking at once send one post", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.goLive("ann43-two");
  w.pass(SETTLE_MS);
  await Promise.all([w.announcer().tick(), w.announcer().tick()]);
  assert.equal(w.sent.length, 1);
});

test("a stream that ended before the retry drops the post; a stream still live keeps it", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  await w.goLive("ann43-end");
  w.pass(SETTLE_MS);
  w.answer(() => ({ ok: false, error: "forbidden" }));
  await a.tick();
  w.live = null; // could not tell: still tries
  w.pass(RETRY_MS[0]!);
  await a.tick();
  assert.equal(w.sent.length, 2);
  w.live = false;
  w.pass(RETRY_MS[1]!);
  await a.tick();
  assert.equal(w.sent.length, 2);
  assert.equal((await w.rows())[0]!.status, "dropped");
});

test("switches: the go-live switch off or no room = a skipped row and no post; ping off = no @room; module off = nothing at all", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  w.settings.onGoLive = false;
  await w.goLive("ann43-s1");
  await a.tick();
  w.settings = { ...SETTINGS, roomId: null };
  w.pass(2 * 60 * 60_000);
  await w.goLive("ann43-s2");
  await a.tick();
  w.settings = { ...SETTINGS, ping: false };
  w.pass(2 * 60 * 60_000);
  await w.goLive("ann43-s3");
  w.pass(SETTLE_MS);
  await a.tick();
  w.settings = { ...SETTINGS, on: false };
  w.pass(2 * 60 * 60_000);
  await w.goLive("ann43-s4");
  w.pass(SETTLE_MS);
  await a.tick();
  const rows = await w.rows();
  assert.deepEqual(rows.map((r) => [r.stream_id, r.status, r.last_error]), [
    ["ann43-s1", "skipped", "the go-live post is switched off"],
    ["ann43-s2", "skipped", "no room is chosen"],
    ["ann43-s3", "sent", null],
  ]);
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0]!.content["m.mentions"], {});
  assert.doesNotMatch(w.sent[0]!.content.body, /@room/);
});

test("an event older than the adoption window is never posted (switching the module on hours later posts nothing)", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.goLive("ann43-old");
  w.pass(ADOPT_WINDOW_MS + 1000);
  await w.announcer().tick();
  assert.equal((await w.rows()).length, 0);
  assert.equal(w.sent.length, 0);
});

test("the Test button: marked as a test, never pings (even with the ping switched on), one try", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  const ok = await a.test({ site: "Casey's place", by: "@admin:example.test" });
  assert.ok(ok.ok && ok.post.status === "sent");
  assert.match(w.sent[0]!.content.body, /^Test: /);
  assert.deepEqual(w.sent[0]!.content["m.mentions"], {});
  w.answer(() => ({ ok: false, error: "not in the room" }));
  const bad = await a.test({ site: "Casey's place", by: "@admin:example.test" });
  assert.ok(bad.ok && bad.post.status === "failed" && bad.post.error === "not in the room");
  w.pass(60 * 60_000);
  await a.tick();
  assert.equal(w.sent.length, 2, "a failed test is not tried again");
});

test("an admin's announcement: one post per press (the same key twice is one post), the ping as ticked, refusals in words", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  const by = "@admin:example.test";
  const one = await a.announce({ text: "Stream at 8 tonight", ping: true, key: "press-0001", by });
  const again = await a.announce({ text: "Stream at 8 tonight", ping: true, key: "press-0001", by });
  assert.ok(one.ok && again.ok && one.post.id === again.post.id && again.post.status === "sent");
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0]!.content.body, "@room Stream at 8 tonight");
  await a.announce({ text: "No ping this time", ping: false, key: "press-0002", by });
  assert.deepEqual(w.sent[1]!.content, { msgtype: "m.text", body: "No ping this time", "m.mentions": {} });
  assert.deepEqual(await a.announce({ text: "  ", ping: false, key: "press-0003", by }), { ok: false, status: 400, error: "write the announcement first" });
  assert.deepEqual(await a.announce({ text: "x", ping: false, key: "short", by }), { ok: false, status: 400, error: "the request has no key" });
  w.settings = { ...SETTINGS, on: false };
  assert.deepEqual(await a.announce({ text: "x", ping: false, key: "press-0004", by }), { ok: false, status: 409, error: "the Go-live announcements module is off" });
  w.settings = { ...SETTINGS, roomId: null };
  assert.deepEqual(await a.announce({ text: "x", ping: false, key: "press-0005", by }), { ok: false, status: 409, error: "choose the room first" });
});

test("posting as the owner with a message someone else set: a FINAL refusal — nothing sent, the go-live post failed with the words, never retried", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const words = "the go-live message was last set by someone other than Ana, so the site does not post it as them: Ana saves it again, or choose A separate account";
  const a = createAnnouncerFor(w, async () => ({ ok: false, error: words, final: true }));
  await w.goLive("ann48-foreign");
  w.pass(SETTLE_MS);
  await a.tick();
  const row = (await w.rows())[0]!;
  assert.deepEqual([row.status, row.last_error], ["failed", words]);
  w.pass(RETRY_MS[0]!);
  await a.tick();
  assert.equal(w.sent.length, 0, "never posted, never retried");
});

test("no token: the post waits with the reason, and goes once a token is set", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  w.token = null;
  await w.goLive("ann43-tok");
  w.pass(SETTLE_MS);
  await a.tick();
  assert.equal((await w.rows())[0]!.last_error, "no token is set for the announcements account");
  w.token = "tok";
  w.pass(RETRY_MS[0]!);
  await a.tick();
  assert.equal(w.sent.length, 1);
  assert.equal((await w.rows())[0]!.status, "sent");
});

test("RESTART + RETRY posting as the owner: the credential is asked at every try — a new process posts with the kept one, a refusal (an admin no more) waits with its words, a new enrolment's token is the one the retry uses", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  w.token = "mpt_owner";
  await w.goLive("ann48-me");
  w.pass(SETTLE_MS);
  // The website restarted after the event: a NEW announcer, the same kept session.
  w.answer(() => ({ ok: false, error: "the homeserver did not answer" }));
  await w.announcer().tick();
  assert.equal(w.sent.at(-1)!.token, "mpt_owner");
  // Between the tries the owner stopped being an admin: no post, the reason stored.
  w.token = null;
  const refusal = "@casey:site.test is no longer an admin here, so the site does not post as them";
  const second = createAnnouncerFor(w, async () => ({ ok: false, error: refusal }));
  w.pass(RETRY_MS[0]!);
  await second.tick();
  assert.equal(w.sent.length, 1, "nothing sent without a credential — no fallback");
  assert.equal((await w.rows())[0]!.last_error, refusal);
  // Enrolled again (a new token): the retry goes with it, under the same transaction id.
  w.answer((s) => ({ ok: true, eventId: `$ev-${s.txnId}` }));
  w.token = "mpt_owner_2";
  w.pass(RETRY_MS[1]!);
  await w.announcer().tick();
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1]!.token, "mpt_owner_2");
  assert.equal(w.sent[1]!.txnId, w.sent[0]!.txnId, "the same event to the homeserver");
  assert.equal((await w.rows())[0]!.status, "sent");
});

// ── Posting as the owner: what is QUEUED, not only what is set (real Postgres) ──────────────────
const ANA = "@ana:site.test", BO = "@bo:site.test";
/** Ana's snapshot as the server reads it (announceSnapshot.ts), the settings hers. */
const anaView = (w: Awaited<ReturnType<typeof world>>, since: string, over: Partial<SnapshotView> = {}): SnapshotView => ({
  mode: "me", me: { userId: ANA, sessionId: "01S1", deviceId: "BBANNOUNCEAAAAAAAAAA", since }, meName: "Ana", meAdmin: true,
  accountId: null, accountTokenSet: false, roomSetting: w.settings.roomId, pingSetting: w.settings.ping,
  authors: { "announce.template": ANA, "announce.ping": ANA, "announce.roomId": ANA }, envKeys: [],
  template: w.settings.template, streamer: { value: FACTS.streamer, by: ANA, env: false }, titleSets: [{ platform: "twitch", title: FACTS.title, by: ANA }], ...over,
});
/** The announcer as announceServer.ts wires it: every try asks authorize on the row, with a
 *  snapshot; a go-live post's first try asks for its words too (`facts`: what the platforms show). */
const through = (w: Awaited<ReturnType<typeof world>>, snap: () => ReturnType<typeof makeSnapshot> | Promise<ReturnType<typeof makeSnapshot>>, facts: () => GoLiveFacts = () => TFACTS) => createAnnouncerFor(w, async (row, compose) => {
  const f = compose && row.kind === "golive" ? facts() : undefined;
  const r = authorize(await snap(), { kind: row.kind, row, compose: f });
  return r.ok ? { ok: true, token: r.token, text: r.text } : { ok: false, error: r.error, final: r.final };
});
const asAna = (w: Awaited<ReturnType<typeof world>>, since: () => string) => through(w, () => makeSnapshot(anaView(w, since()), { me: "mpt_ana", account: null }));

test("QUEUE AS B, THEN A ENROLS: entering Me drops every waiting post (with its reason) — nothing of B's ever goes out as A", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  // Bo, in separate-account mode, posts by hand; the homeserver is down, so it waits.
  w.answer(() => ({ ok: false, error: "the homeserver did not answer" }));
  const before = w.announcer();
  await before.announce({ text: "Bo's words", ping: true, key: "press-bo-0001", by: BO });
  await w.goLive("ann48-queued");
  w.pass(SETTLE_MS);
  await before.tick();
  assert.deepEqual((await w.rows()).map((r) => r.status), ["pending", "pending"]);
  // Ana presses Use my account: the server drops what waits.
  const dropped = await before.dropPending("dropped: the account the posts go out as changed before it was sent");
  assert.equal(dropped, 2);
  assert.deepEqual((await w.rows()).map((r) => [r.status, r.last_error]), [["dropped", "dropped: the account the posts go out as changed before it was sent"], ["dropped", "dropped: the account the posts go out as changed before it was sent"]]);
  w.answer((s) => ({ ok: true, eventId: `$ev-${s.txnId}` }));
  const sentBefore = w.sent.length;
  w.pass(RETRY_MS[5]!);
  await asAna(w, () => new Date(w.now()).toISOString()).tick();
  assert.equal(w.sent.length, sentBefore, "nothing more sent");
});

test("the ROW is checked at send time as Me: Bo's post by hand, a go-live queued before Ana's session, a row for another room — each a FINAL refusal; Ana's own goes", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  w.answer(() => ({ ok: false, error: "the homeserver did not answer" }));
  // Queued while Bo ran things (no drop happened: say another process, or a path without one).
  await w.announcer().announce({ text: "Bo's words", ping: false, key: "press-bo-0002", by: BO });
  await w.goLive("ann48-early");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  w.pass(1000);
  const since = new Date(w.now()).toISOString();
  w.answer((s) => ({ ok: true, eventId: `$ev-${s.txnId}` }));
  const sent0 = w.sent.length;
  w.pass(RETRY_MS[5]!);
  const a = asAna(w, () => since);
  await a.tick();
  assert.equal(w.sent.length, sent0, "neither Bo's words nor the early go-live post went out as Ana");
  const rows = await w.rows();
  assert.deepEqual(rows.map((r) => r.status), ["failed", "failed"]);
  assert.match(String(rows[0]!.last_error), /made by someone other than Ana/);
  assert.match(String(rows[1]!.last_error), /queued before Ana's account was in use/);
  // A row whose room is not the room Ana set: refused.
  await a.announce({ text: "Ana's words", ping: false, key: "press-ana-0001", by: ANA });
  w.settings = { ...SETTINGS, roomId: "!other:example.test" };
  await w.db.query(`UPDATE site.announcements SET status = 'pending', next_at = $1 WHERE request_key = 'press-ana-0001' AND status <> 'sent'`, [new Date(w.now())]);
  // Ana's own words, in her room: sent.
  w.settings = { ...SETTINGS };
  await a.announce({ text: "Ana's words again", ping: false, key: "press-ana-0002", by: ANA });
  assert.ok(w.sent.some((s) => s.content.body === "Ana's words again"), "Ana's own post goes");
  const room = await through(w, () => makeSnapshot(anaView(w, since, { roomSetting: "!other:example.test" }), { me: "mpt_ana", account: null }))
    .announce({ text: "x", ping: false, key: "press-ana-0003", by: ANA });
  assert.ok(room.ok && room.post.status === "failed" && /room is not the room Ana chose/.test(String(room.post.error)), JSON.stringify(room));
});

// ── The table, against real rows: kind × maker × the settings' state → sent with the snapshot's token, or a final refusal ──
test("the table, against real rows: every queued kind × who made it × clean / template foreign / room foreign / session replaced", async (t) => {
  if (skipNoDb(t)) return;
  const STATES = ["clean", "template foreign", "room foreign", "replaced"] as const;
  let cases = 0;
  for (const state of STATES) for (const kind of ["golive", "manual", "test"] as const) for (const maker of kind === "golive" ? [null] : [ANA, BO]) {
    const w = await world(t);
    const since = new Date(w.now() - 60_000).toISOString();
    const over: Partial<SnapshotView> = state === "template foreign" ? { authors: { "announce.template": BO, "announce.ping": ANA, "announce.roomId": ANA } }
      : state === "room foreign" ? { authors: { "announce.template": ANA, "announce.ping": ANA, "announce.roomId": BO } } : {};
    const snap = makeSnapshot(anaView(w, since, over), { me: "mpt_session1", account: null });
    // Replaced after the snapshot was read: a newer one exists; the send uses the one checked.
    if (state === "replaced") makeSnapshot(anaView(w, new Date(w.now()).toISOString()), { me: "mpt_session2", account: null });
    const a = through(w, () => snap);
    const id = `${state}-${kind}-${maker ?? "site"}`.replace(/[^a-z0-9-]/gi, "").slice(0, 60);
    if (kind === "manual") await a.announce({ text: "words", ping: false, key: `k-${id}`.padEnd(8, "x"), by: maker! });
    else if (kind === "test") await a.test({ site: "Casey's place", by: maker! });
    else { await w.goLive(`t48-${id}`); w.pass(SETTLE_MS); await a.tick(); }
    const row = (await w.rows())[0]!;
    const label = `${kind} · ${maker ?? "the site"} · ${state}`;
    const refusedFor = maker === BO ? /made by someone other than Ana/
      : state === "room foreign" ? /the room was last set by someone other than Ana/
        : state === "template foreign" && kind === "golive" ? /the go-live message was last set by someone other than Ana/ : null;
    if (refusedFor) {
      assert.equal(row.status, "failed", label);
      assert.match(String(row.last_error), refusedFor, label);
      assert.equal(w.sent.length, 0, `${label}: nothing sent`);
    } else {
      assert.equal(row.status, "sent", label);
      assert.deepEqual(w.sent.map((x) => x.token), ["mpt_session1"], `${label}: the checked snapshot's token`);
    }
    cases++;
  }
  assert.equal(cases, 4 * 5, "vacuity: the whole table ran");
});

test("the push gateway's 'is this our post?': THE post — while its send is in flight, and its returned event id — never 'a post is waiting to be retried'", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  const a = w.announcer();
  const seen: boolean[] = [];
  // In flight: the owner's room counts (the homeserver may call before the answer comes back).
  w.answer((s) => { seen.push(a.ownPost(s.roomId, "$anything")); return { ok: false, error: "the homeserver did not answer" }; });
  await a.announce({ text: "x", ping: false, key: "press-own-0001", by: "@ana:site.test" });
  assert.deepEqual(seen, [true], "during the send");
  // Waiting for its retry (pending, next_at in the future): the owner's other messages are theirs.
  assert.equal((await w.rows())[0]!.status, "pending");
  assert.equal(a.ownPost(ROOM, "$owners-own-message"), false, "a waiting retry claims nothing");
  // Sent: its own event id is ours; any other event in that room is not.
  w.answer((s) => ({ ok: true, eventId: `$ev-${s.txnId}` }));
  w.pass(RETRY_MS[0]!);
  await a.tick();
  const sent = w.sent.at(-1)!;
  assert.equal(a.ownPost(ROOM, `$ev-${sent.txnId}`), true);
  assert.equal(a.ownPost(ROOM, "$owners-own-message"), false);
  assert.equal(a.ownPost("!another:example.test", "$x"), false);
  // Kept a while, not forever.
  w.pass(11 * 60_000);
  assert.equal(a.ownPost(ROOM, `$ev-${sent.txnId}`), false);
});
