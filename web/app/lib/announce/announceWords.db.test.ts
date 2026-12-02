// A go-live post under an admin's own account carries only words that admin set — against a real
// Postgres: the settings and their authors read in one row (announceHeld.ts readHeld, the real
// SQL), the titles the Stream info card records before it sends (streamTitleSets.ts recordTitles,
// the real SQL, v185), the snapshot and `authorize` composing the words, the real announcer and its
// queue. The homeserver and the platforms are stubs: what the platforms show is a variable here.
//
// Each case is one transaction, rolled back. Locally:
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/announce/announceWords.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { createAnnouncer, SETTLE_MS, RETRY_MS, type AnnounceSettings, type Query } from "./announcer.ts";
import { authorize, makeSnapshot } from "./announceAuth.ts";
import { readHeld } from "./announceHeld.ts";
import { recordTitles } from "../streamTitleSets.ts";
import type { GoLiveFacts } from "./announceText.ts";
import { holdPushTables } from "../fixtures/pushTablesLock.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const ROOM = "!alerts:example.test";
const ANA = "@ana:site.test", BO = "@bo:site.test";
const SETTINGS: AnnounceSettings = { on: true, roomId: ROOM, template: null, onGoLive: true, ping: true };
const quiet = { log() {}, warn() {} };

const skipNoDb = (t: { skip: (m: string) => void }) => {
  if (DB_URL) return false;
  assert.ok(!process.env.CI, "SQL_PARSE_DATABASE_URL must be set in CI");
  t.skip("SQL_PARSE_DATABASE_URL not set");
  return true;
};

/** A world where Ana posts as herself: her settings saved by her, a stub homeserver and platforms. */
async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  // The push suites' committed worlds write go-live events; this announcer would adopt them.
  await holdPushTables(db, false);
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]);
  for (const id of [ANA, BO]) await db.query(`INSERT INTO site.users (matrix_id, display_name, is_admin) VALUES ($1, $2, true) ON CONFLICT (matrix_id) DO NOTHING`, [id, id === ANA ? "Ana" : "Bo"]);
  // This database's own rows for these keys (another suite's, or a seed) give way to the world's.
  await db.query(`DELETE FROM site.instance_config WHERE key = ANY($1::text[])`, [["announce.template", "announce.ping", "announce.roomId", "streamer.displayName"]]);
  await db.query(`DELETE FROM site.stream_title_sets`);
  const save = (key: string, value: unknown, by: string) => db.query(
    `INSERT INTO site.instance_config (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [key, JSON.stringify(value), by]);
  await save("announce.ping", true, ANA);
  await save("announce.roomId", ROOM, ANA);
  await save("streamer.displayName", "Casey", ANA);
  let clock = Date.now();
  const since = new Date(clock - 60_000).toISOString();
  const sent: string[] = [];
  let homeserverUp = true;
  const w = {
    db, save,
    /** What Twitch shows as the title right now. */
    twitch: "News night" as string | null,
    now: () => clock,
    pass: (ms: number) => { clock += ms; },
    sent,
    down: () => { homeserverUp = false; },
    up: () => { homeserverUp = true; },
    /** A Stream info send: recorded (the real writer) before the platform takes it. */
    sendTitle: async (title: string, by: string) => { await recordTitles((sql, params) => db.query(sql, params), by, [{ platform: "twitch", title }]); w.twitch = title; },
    facts: (): GoLiveFacts => ({ streamer: "unused", title: w.twitch, titles: w.twitch ? [{ platform: "twitch", title: w.twitch }] : [], platforms: ["Twitch"], link: "https://site.test", site: "Casey's place" }),
    /** The server's credential: the platforms read first, then ONE snapshot, then authorize. */
    announcer: () => createAnnouncer({
      query, settings: () => SETTINGS, now: () => clock, log: quiet, streamLive: async () => true,
      credential: async (row, compose) => {
        const facts = compose && row.kind === "golive" ? w.facts() : undefined;
        const held = await readHeld((sql, params) => db.query(sql, params), {}, { titles: true });
        const snap = makeSnapshot({
          mode: "me", me: { userId: ANA, sessionId: "01S1", deviceId: "BBANNOUNCEAAAAAAAAAA", since }, meName: "Ana", meAdmin: true,
          accountId: null, accountTokenSet: false, ...held,
        }, { me: "mpt_ana", account: null });
        const r = authorize(snap, { kind: row.kind, row, compose: facts });
        return r.ok ? { ok: true, token: r.token, text: r.text } : { ok: false, error: r.error, final: r.final };
      },
      send: async (_room, txnId, content) => {
        if (!homeserverUp) return { ok: false, error: "the homeserver did not answer" };
        sent.push(content.body);
        return { ok: true, eventId: `$ev-${txnId}` };
      },
    }),
    goLive: async (id: string) => {
      await db.query("INSERT INTO stream.sessions (stream_id, started_at) VALUES ($1, $2)", [id, new Date(clock)]);
      await db.query("INSERT INTO stream.go_live_events (stream_id, at) VALUES ($1, $2)", [id, new Date(clock)]);
    },
    row: async () => (await db.query("SELECT status, body FROM site.announcements ORDER BY id DESC LIMIT 1")).rows[0] as { status: string; body: string | null },
  };
  return w;
}

test("ANA SETS THE TITLE (Stream info) → it is in her post", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.sendTitle("News night", ANA);
  const a = w.announcer();
  await w.goLive("t51-ana");
  w.pass(SETTLE_MS);
  await a.tick();
  assert.deepEqual(w.sent, ["@room Casey is live: News night\nOn Twitch\nhttps://site.test"]);
});

test("ANOTHER ADMIN SETS THE TITLE after Ana enrolled → not in her post; the post still goes", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.sendTitle("News night", ANA);
  await w.sendTitle("Bo's words", BO);
  const a = w.announcer();
  await w.goLive("t51-bo");
  w.pass(SETTLE_MS);
  await a.tick();
  assert.deepEqual(w.sent, ["@room Casey is live\nOn Twitch\nhttps://site.test"]);
  assert.equal((await w.row()).status, "sent");
});

test("A TITLE SET ON THE PLATFORM ITSELF (no record) → left out; the same words sent later by Ana → in", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  w.twitch = "Typed on Twitch";
  await w.goLive("t51-own");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  assert.deepEqual(w.sent, ["@room Casey is live\nOn Twitch\nhttps://site.test"]);
  await w.sendTitle("Typed on Twitch", ANA);
  w.pass(60 * 60_000 * 2);
  await w.goLive("t51-own-2");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  assert.equal(w.sent.at(-1), "@room Casey is live: Typed on Twitch\nOn Twitch\nhttps://site.test");
});

test("CHANGE BETWEEN QUEUE AND SEND: Bo's title after the post was queued → nothing, never Bo's words", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.sendTitle("News night", ANA);
  const a = w.announcer();
  await w.goLive("t51-queue");
  await a.tick(); // adopted: queued, not yet tried
  assert.equal((await w.row()).status, "pending");
  await w.sendTitle("Bo's words", BO);
  w.pass(SETTLE_MS);
  await a.tick();
  assert.deepEqual(w.sent, ["@room Casey is live\nOn Twitch\nhttps://site.test"]);
});

test("RESTART + RETRY: the words checked at the first try are the words of every retry — Bo's title after it, and a new process, change nothing", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.sendTitle("News night", ANA);
  w.down();
  await w.goLive("t51-retry");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  const first = await w.row();
  assert.deepEqual([first.status, first.body], ["pending", "Casey is live: News night\nOn Twitch\nhttps://site.test"], "composed and kept at the first try");
  // Between the tries Bo sends his title and the website restarts.
  await w.sendTitle("Bo's words", BO);
  w.up();
  w.pass(RETRY_MS[0]!);
  await w.announcer().tick();
  assert.deepEqual(w.sent, ["@room Casey is live: News night\nOn Twitch\nhttps://site.test"], "the checked value, never the new one");
  assert.equal((await w.row()).status, "sent");
});

test("{streamer}: saved by Bo → the site's name in Ana's post; saved by the server itself (a seed) → the name", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  await w.sendTitle("News night", ANA);
  await w.save("streamer.displayName", "Bo's words", BO);
  await w.goLive("t51-streamer");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  assert.deepEqual(w.sent, ["@room Casey's place is live: News night\nOn Twitch\nhttps://site.test"]);
  await w.save("streamer.displayName", "Casey", "seed:black-branch-step1");
  w.pass(60 * 60_000 * 2);
  await w.goLive("t51-streamer-2");
  w.pass(SETTLE_MS);
  await w.announcer().tick();
  assert.equal(w.sent.at(-1), "@room Casey is live: News night\nOn Twitch\nhttps://site.test");
});

test("the writer keeps the newest 50 titles per platform, and a deleted account's titles go with it", async (t) => {
  if (skipNoDb(t)) return;
  const w = await world(t);
  for (let i = 0; i < 53; i++) await w.sendTitle(`title ${i}`, ANA);
  const n = await w.db.query(`SELECT count(*)::int AS n, min(title) FILTER (WHERE title = 'title 2') AS old FROM site.stream_title_sets WHERE platform = 'twitch'`);
  assert.deepEqual(n.rows[0], { n: 50, old: null });
  await w.sendTitle("Bo's words", BO);
  await w.db.query(`DELETE FROM site.stream_title_sets WHERE matrix_id = $1`, [BO]); // accountDeletion's step
  const held = await readHeld((sql, params) => w.db.query(sql, params), {}, { titles: true });
  assert.ok(held.titleSets && held.titleSets.length === 49 && held.titleSets[0]!.title === "title 52" && held.titleSets.every((s) => s.by === ANA), "newest first (Bo's send pruned the oldest), Bo's gone");
});
