// The Twitch, Kick and YouTube moderation modules RUN against a stand-in HTTP server on localhost
// (task 111): every request a module makes to a platform is answered by the stand-in, which records
// what was sent; no real platform is ever called (a request to any other host throws). The rows go
// to a real throwaway Postgres (site.platform_mod_actions), and each answer is read back the way the
// moderator's status line reads it (modPropagation.ts outcomesOf).
//   • Twitch "already banned" is a success ("already banned there"), never a failure with a Retry;
//   • Twitch and Kick, like YouTube, retry as the broadcaster when the moderator's own link is
//     refused (403), so a site moderator who is not a moderator there still bans there;
//   • a YouTube ban while the stream is off is kept as WAITING, sent when a live chat exists (in the
//     same batch, recorded like any other), cancelled by an unban before then; "YouTube could not be
//     asked" is told apart from "not live";
//   • a platform failure leaves one server log line.
// Run (never the prod DATABASE_URL):
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…@127.0.0.1:<port>/scratch \
//     systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/lib/platformMod/platformMod.db.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Pool } from "pg";
// First: hooks registered later run first, so the stubs below win over its "@/" resolver.
import "../testTsx.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const unsafe = !DB_URL || DB_URL === process.env.DATABASE_URL || !/@(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(DB_URL);
if (unsafe && process.env.CI) throw new Error("SQL_PARSE_DATABASE_URL must be set in CI — this test must not skip itself there");
const skip = unsafe ? "SQL_PARSE_DATABASE_URL unset or unsafe" : false;

const RUN = `p111${process.pid}x${Date.now().toString(36)}`;
const STREAMER = `@${RUN}streamer:site.test`, MOD = `@${RUN}mod:site.test`, MOD2 = `@${RUN}modtwo:site.test`;
const CHANNEL = { twitch: "9001", kick: "9002", youtube: "UC-standin-channel" };
const MODS_OWN = { twitch: "7001", kick: "7002", youtube: "UC-standin-mod" };
process.env.STREAMER_MATRIX_ID = STREAMER;
process.env.TWITCH_BROADCASTER_ID = CHANNEL.twitch;
process.env.TWITCH_OAUTH_CLIENT_ID = "standin-client";
process.env.KICK_USER_ID = CHANNEL.kick;
process.env.YOUTUBE_CHANNEL_ID = CHANNEL.youtube;

type Sent = { method: string; path: string; auth: string; body: unknown };
type Answer = { status: number; body?: unknown };
type State = {
  pool: Pool | null;
  live: "live" | "not_live" | "unavailable";
  answer: (s: Sent) => Answer | Promise<Answer>;
  /** Runs after each statement the modules send (a change that lands between two of their steps). */
  onQuery: ((sql: string) => Promise<void>) | null;
  /** Every token read fails (a refused refresh): the moderator's and the broadcaster's (task 113a). */
  noToken?: boolean;
};
const S: State = { pool: null, live: "live", answer: () => ({ status: 204 }), onQuery: null };
(globalThis as unknown as { __p111: State }).__p111 = S;
const G = "globalThis.__p111";

const SCOPES = { twitch: "moderator:manage:banned_users moderator:manage:chat_messages", kick: "moderation:ban moderation:chat_message:manage", youtube: "https://www.googleapis.com/auth/youtube" };
const STUBS: Record<string, string> = {
  db: `export default {
    query: async (sql, p) => { const s = ${G}; const r = await s.pool.query(sql, p); if (s.onQuery) { const h = s.onQuery; await h(sql); } return r; },
    connect: () => ${G}.pool.connect(),
  };`,
  tokens: `
    const OWN = ${JSON.stringify(MODS_OWN)}, CH = ${JSON.stringify(CHANNEL)}, SC = ${JSON.stringify(SCOPES)};
    export async function linkedAccounts(mx, platform) {
      const id = mx === ${JSON.stringify(MOD)} ? OWN[platform] : mx === ${JSON.stringify(STREAMER)} ? CH[platform] : null;
      return id ? [{ accountId: id, scope: SC[platform], refreshFailed: false, linkedAt: 1 }] : [];
    }
    export async function getAccessToken(mx, platform, accountId) { return ${G}.noToken ? null : "tok-" + accountId; }`,
  chat: `export async function ytLiveChatState() {
      const s = ${G}.live;
      return s === "live" ? { liveChatId: "standin-live-chat" } : s === "not_live" ? { notLive: true } : { unavailable: true };
    }
    export async function getYtLiveChatId() { return ${G}.live === "live" ? "standin-live-chat" : null; }`,
};
const STUB_OF: [RegExp, string][] = [
  [/(^@\/lib\/db$)|(\/lib\/db(\.ts)?$)/, "db"],
  [/platformTokens(\.ts)?$/, "tokens"],
  [/platformChat(\.ts)?$/, "chat"],
];
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    const hit = STUB_OF.find(([re]) => re.test(specifier));
    return hit ? { url: `stub:${hit[1]}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

// ── the stand-in ────────────────────────────────────────────────────────────
const sent: Sent[] = [];
const server = createServer((req: IncomingMessage, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", async () => {
    const s: Sent = { method: req.method ?? "", path: req.url ?? "", auth: String(req.headers.authorization ?? ""), body: raw ? JSON.parse(raw) : null };
    sent.push(s);
    const a = await S.answer(s);
    res.writeHead(a.status, { "Content-Type": "application/json" });
    res.end(a.body === undefined ? "" : JSON.stringify(a.body));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const PORT = (server.address() as AddressInfo).port;
const HOSTS: [string, string][] = [["https://api.twitch.tv", "/twitch"], ["https://api.kick.com", "/kick"], ["https://www.googleapis.com", "/google"]];
const realFetch = globalThis.fetch;
// Closed in a hook that always runs: a test skipped without a database never reaches its own end, and a
// server left listening kept the file from ever ending (task 113).
after(() => { server.close(); globalThis.fetch = realFetch; });
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const hit = HOSTS.find(([h]) => url.startsWith(h));
  if (!hit) throw new Error(`a real platform was about to be called: ${url}`);
  return realFetch(`http://127.0.0.1:${PORT}${hit[1]}${url.slice(hit[0].length)}`, init);
}) as typeof fetch;

const { banOnTwitch, unbanOnTwitch } = await import("./twitch.ts");
const { banOnKick } = await import("./kick.ts");
const { banOnYouTube, unbanOnYouTube } = await import("./youtube.ts");
const { sendWaitingYouTubeBans } = await import("./youtubeWaiting.ts");
const purgeWork = (await import("./purgeWork.ts").catch(() => ({}))) as Partial<typeof import("./purgeWork.ts")>;
const { purgeOnYouTube } = await import("./youtube.ts");
const { purgeOnKick } = await import("./kick.ts");
const { outcomesOf, propagationLine, removalLine, YOUTUBE_MAX_LIFTS } = await import("../modPropagation.ts");
const PW = (await import("./purgeWork.ts")) as unknown as { PER_PRESS: Record<"kick" | "youtube", number>; PACE_MS: Record<"kick" | "youtube", number>; PLATFORM_CALL_TIMEOUT_MS: number; STALE_SENDING_MS: number };
const restOf = ((await import("../modPropagation.ts")) as unknown as { restOf?: (rows: unknown[]) => string[] }).restOf;

async function logged<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const keep = { warn: console.warn, error: console.error, log: console.log };
  const grab = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  console.warn = grab; console.error = grab; console.log = grab;
  try { return { value: await fn(), lines }; } finally { Object.assign(console, keep); }
}

test("each platform: what is sent, what each answer becomes — stand-in server, real Postgres", { skip }, async (t) => {
  const pool = new Pool({ connectionString: DB_URL, max: 3 });
  S.pool = pool;
  const TARGET = `@${RUN}target:site.test`;
  const canon = (Date.now().toString(16) + process.pid.toString(16)).slice(-12).padStart(12, "0");
  const clean = async () => {
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE performed_by = ANY($1)`, [[MOD, STREAMER, MOD2]]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = ANY($1)`, [[TARGET, canon]]);
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = $1`, [canon]);
    await pool.query(`DELETE FROM site.platform_links WHERE matrix_id = $1`, [TARGET]);
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [TARGET]);
    await pool.query(`DELETE FROM stream.users WHERE id = $1`, [canon]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id = ANY($1)`, [[TARGET, MOD, STREAMER, MOD2]]);
    await pool.query(`DELETE FROM stream.sessions WHERE stream_id = $1`, [RUN]);
  };
  await clean();
  t.after(async () => { await clean(); await pool.end(); });
  await pool.query(`INSERT INTO stream.users (id, name) VALUES ($1, 'target')`, [canon]);
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_mod, is_admin) VALUES ($1, 'Target', false, false), ($2, 'Mod', true, false), ($3, 'Streamer', false, true)`, [TARGET, MOD, STREAMER]);
  await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES
    ($1, 'twitch', 'tw-target', $2), ($1, 'kick', '555', $2), ($1, 'youtube', 'UC-target', $2)`, [TARGET, canon]);

  const rows = async (batch: string) => (await pool.query(
    `SELECT id, platform, action, ok, status, detail, acted_via FROM site.platform_mod_actions WHERE batch_id = $1 ORDER BY id`, [batch])).rows
    .map((r) => ({ id: Number(r.id), platform: String(r.platform), action: String(r.action), ok: !!r.ok, status: r.status == null ? null : Number(r.status), detail: r.detail as string | null, actedVia: r.acted_via as string | null }));
  const batch = () => crypto.randomUUID();

  await t.test("Twitch ban as the moderator's own account: the request, and done", async () => {
    sent.length = 0;
    S.answer = () => ({ status: 200, body: { data: [{}] } });
    const b = batch();
    await banOnTwitch(MOD, TARGET, null, "a made-up reason", b);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.method, "POST");
    assert.equal(sent[0]!.path, `/twitch/helix/moderation/bans?broadcaster_id=${CHANNEL.twitch}&moderator_id=${MODS_OWN.twitch}`);
    assert.equal(sent[0]!.auth, `Bearer tok-${MODS_OWN.twitch}`);
    assert.deepEqual(sent[0]!.body, { data: { user_id: "tw-target", reason: "a made-up reason" } });
    const o = outcomesOf(await rows(b));
    assert.deepEqual(o.map((x) => [x.platform, x.state]), [["twitch", "ok"]]);
  });

  await t.test("Twitch \"already banned\" is a success with no Retry", async () => {
    sent.length = 0;
    S.answer = () => ({ status: 400, body: { error: "Bad Request", status: 400, message: "The user specified in the user_id field is already banned." } });
    const b = batch();
    await banOnTwitch(MOD, TARGET, 600, null, b);
    const o = outcomesOf(await rows(b));
    assert.equal(o[0]!.state, "already");
    assert.equal(o[0]!.retryable, false);
  });

  await t.test("Twitch 403 for the moderator's own account: retried once as the broadcaster", async () => {
    sent.length = 0;
    S.answer = (s) => s.auth === `Bearer tok-${MODS_OWN.twitch}` ? { status: 403, body: { message: "The user in moderator_id is not one of the broadcaster's moderators" } } : { status: 200, body: { data: [{}] } };
    const b = batch();
    await banOnTwitch(MOD, TARGET, null, null, b);
    assert.equal(sent.length, 2);
    assert.match(sent[1]!.path, new RegExp(`moderator_id=${CHANNEL.twitch}$`));
    assert.equal(sent[1]!.auth, `Bearer tok-${CHANNEL.twitch}`);
    const r = await rows(b);
    assert.equal(r.length, 1, "one row per attempt");
    assert.equal(r[0]!.ok, true);
    assert.equal(r[0]!.actedVia, "broadcaster");
    // And the unban.
    sent.length = 0;
    const u = batch();
    await unbanOnTwitch(MOD, TARGET, u);
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.method, "DELETE");
    assert.equal((await rows(u))[0]!.ok, true);
  });

  await t.test("a ban the platform reported is never taken as still standing: the site's ban always goes out (task 112)", async () => {
    // Twitch reported banning them; then the ban was lifted ON Twitch, which Twitch's chat never
    // reports (no unban over IRC). The site must still send its ban and let Twitch's answer decide.
    const m = await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by) VALUES ('platform_ban', $1, 'platform:twitch') RETURNING id`, [canon]);
    await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, mod_log_id) VALUES ('twitch', 'ban', 'tw-target', $1, $2)`, [canon, m.rows[0].id]);
    await pool.query(`INSERT INTO site.platform_mod_events (platform, kind, platform_user_id, canonical_id, mod_log_id) VALUES ('kick', 'ban', '555', $1, $2)`, [canon, m.rows[0].id]);
    sent.length = 0;
    S.answer = () => ({ status: 200, body: { data: [{}] } });
    const b = batch();
    await banOnTwitch(MOD, TARGET, null, null, b);
    await banOnKick(MOD, TARGET, null, null, b);
    assert.equal(sent.length, 2, "a platform that had lifted the ban behind the site's back was never asked");
    assert.deepEqual(outcomesOf(await rows(b)).map((x) => [x.platform, x.state]), [["twitch", "ok"], ["kick", "ok"]],
      "done because the platform said so, never 'already banned there' from the site's memory");
    // Still banned there: the platform's own answer is what reads "already banned there".
    sent.length = 0;
    S.answer = () => ({ status: 400, body: { message: "The user specified in the user_id field is already banned." } });
    const b2 = batch();
    await banOnTwitch(MOD, TARGET, null, null, b2);
    assert.equal(sent.length, 1);
    assert.deepEqual(outcomesOf(await rows(b2)).map((x) => [x.platform, x.state]), [["twitch", "already"]]);
    await pool.query(`DELETE FROM site.platform_mod_events WHERE canonical_id = $1`, [canon]);
  });

  await t.test("a purge says how far it got, and Remove the rest carries on, never twice, within the day's share (task 112)", async () => {
    assert.ok(purgeWork.continuePurge, "purgeWork.ts continuePurge is missing");
    const { continuePurge, YOUTUBE_PURGE_DAILY_DELETES } = purgeWork as typeof import("./purgeWork.ts");
    await pool.query(`DELETE FROM site.platform_purge_items WHERE target_id = $1`, [TARGET]);
    await pool.query(`DELETE FROM site.platform_purge_calls WHERE message_id LIKE 'LCC.standin%' OR message_id LIKE '0f6c1a2e-%'`);
    S.live = "live";
    S.answer = () => ({ status: 204 });
    const ytIds = Array.from({ length: 61 }, (_, i) => `LCC.standin${String(i).padStart(3, "0")}`);
    const deletes = () => sent.filter((x) => x.method === "DELETE" && x.path.startsWith("/google/youtube/v3/liveChat/messages")).map((x) => decodeURIComponent(x.path.split("id=")[1] ?? ""));
    const b = batch();
    sent.length = 0;
    await purgeOnYouTube(MOD, TARGET, [...ytIds, "ChwKGkNQdm0-innertube"], b);
    const first = deletes();
    assert.equal(first.length, 25, "one press removes at most 25 on YouTube");
    let r = await rows(b);
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 25 of 61 removed");
    assert.deepEqual(restOf!(r), ["youtube"], "more remain: Remove the rest is offered");
    assert.deepEqual(outcomesOf(r).map((o) => [o.platform, propagationLine([o])]), [["youtube", "YouTube: 25 of 61 removed"]]);
    // Remove the rest: the next 25, none sent twice; then the last 11; then nothing.
    sent.length = 0;
    await continuePurge(MOD, b, "youtube");
    const second = deletes();
    assert.equal(second.length, 25);
    assert.equal(second.filter((id) => first.includes(id)).length, 0, "a delete that succeeded was sent again");
    sent.length = 0;
    await continuePurge(MOD, b, "youtube");
    assert.equal(deletes().length, 11);
    r = await rows(b);
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 61 removed");
    assert.deepEqual(restOf!(r), []);
    sent.length = 0;
    await continuePurge(MOD, b, "youtube");
    assert.equal(deletes().length, 0, "nothing left: nothing sent");

    // The day's share for removals: 61 attempts today already; a new purge of 61 gets only what is left.
    assert.equal(YOUTUBE_PURGE_DAILY_DELETES, 100);
    const b2 = batch();
    sent.length = 0;
    await purgeOnYouTube(MOD, TARGET, ytIds.map((id) => `${id}-b`), b2);
    assert.equal(deletes().length, 25);
    sent.length = 0;
    await continuePurge(MOD, b2, "youtube");
    assert.equal(deletes().length, 14, "the day's share (100 removals) stops the press part-way");
    r = await rows(b2);
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 39 of 61 removed (today's YouTube allowance for removals is used up)");
    assert.deepEqual(restOf!(r), [], "with the share spent, Remove the rest is not offered");
    sent.length = 0;
    await continuePurge(MOD, b2, "youtube");
    assert.equal(deletes().length, 0, "the spent share sends nothing");

    // A message YouTube no longer has (404) counts as gone and is never asked again; a failure is
    // asked again by the next press.
    await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
    const b3 = batch();
    S.answer = (x) => x.path.includes("standin000-c") ? { status: 404 } : x.path.includes("standin001-c") ? { status: 500 } : { status: 204 };
    sent.length = 0;
    await purgeOnYouTube(MOD, TARGET, ytIds.slice(0, 3).map((id) => `${id}-c`), b3);
    r = await rows(b3);
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 2 of 3 removed");
    assert.deepEqual(restOf!(r), ["youtube"]);
    S.answer = () => ({ status: 204 });
    sent.length = 0;
    await continuePurge(MOD, b3, "youtube");
    assert.deepEqual(deletes(), ["LCC.standin001-c"], "only the failed one is asked again");

    // Two presses at once (two moderators, a double press): each id is claimed by ONE of them, and
    // together they never spend more than the day's share.
    await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
    const b4 = batch();
    await purgeOnYouTube(MOD, TARGET, [], b4); // nothing: one row, no list
    S.live = "live";
    sent.length = 0;
    await purgeOnYouTube(MOD, TARGET, ytIds.map((id) => `${id}-d`), b4);
    sent.length = 0;
    await Promise.all([continuePurge(MOD, b4, "youtube"), continuePurge(MOD2, b4, "youtube")]);
    const both = deletes();
    assert.equal(new Set(both).size, both.length, "one message was sent for deletion twice by two presses at once");
    assert.equal(both.length, 36, "two presses together removed the rest exactly once (25 + 11)");
    // The share, under two presses at once: 85 calls spent today, 15 left; both press together.
    await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
    const b5 = batch();
    await pool.query(`INSERT INTO site.platform_purge_calls (platform, batch_id, message_id) SELECT 'youtube', $1::uuid, 'LCC.standin-spent-' || g FROM generate_series(1, 85) g`, [b5]);
    const b6 = batch();
    await purgeWork.queueItems!(b6, "youtube", TARGET, ytIds.map((id) => `${id}-e`)); // a list waiting, nothing sent yet
    S.live = "live";
    sent.length = 0;
    await Promise.all([continuePurge(MOD, b6, "youtube"), continuePurge(MOD2, b6, "youtube")]);
    assert.equal(deletes().length, 15, "two presses at once spent more than the day's share");
    assert.equal(new Set(deletes()).size, 15);

    // The call that costs is counted: a 403 for the moderator's own link, then the broadcaster's — two calls.
    await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
    const b7 = batch();
    S.answer = (x) => x.auth === `Bearer tok-${MODS_OWN.youtube}` ? { status: 403 } : { status: 204 };
    sent.length = 0;
    await purgeOnYouTube(MOD, TARGET, ["LCC.standin-fallback"], b7);
    assert.equal(deletes().length, 2, "the 403 and the broadcaster's retry");
    const calls = await pool.query(`SELECT count(*)::int AS n FROM site.platform_purge_calls WHERE batch_id = $1::uuid`, [b7]);
    assert.equal(calls.rows[0].n, 2, "both calls count against the share, the fallback included");

    // A message YouTube never deletes ends: three tries, then it is final, said in words, no more Remove the rest.
    const b8 = batch();
    S.answer = (x) => x.path.includes("standin-never") ? { status: 500 } : { status: 204 };
    await purgeOnYouTube(MOD, TARGET, ["LCC.standin-never", "LCC.standin-fine"], b8);
    assert.deepEqual(restOf!(await rows(b8)), ["youtube"]);
    await continuePurge(MOD, b8, "youtube");
    assert.deepEqual(restOf!(await rows(b8)), ["youtube"]);
    await continuePurge(MOD, b8, "youtube");
    r = await rows(b8);
    assert.deepEqual(restOf!(r), [], "a message YouTube will never delete kept Remove the rest offered forever");
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 1 of 2 removed (1 could not be removed)");
    sent.length = 0;
    await continuePurge(MOD, b8, "youtube");
    assert.equal(deletes().length, 0, "a final failure is never sent again");
    S.answer = () => ({ status: 204 });

    // Remove the rest while another press still holds the ids (or one a restart cut off): nothing is
    // sent twice and the line says so; Remove the rest stays on it, and once the hold lapses (the
    // stale time, derived from the longest press) the same button removes them.
    const b9 = batch();
    await purgeOnYouTube(MOD, TARGET, ["LCC.standin-held1", "LCC.standin-held2"], b9);
    await pool.query(`UPDATE site.platform_purge_items SET state = 'sending', attempted_at = now() WHERE batch_id = $1::uuid`, [b9]);
    sent.length = 0;
    await continuePurge(MOD, b9, "youtube");
    assert.equal(deletes().length, 0, "an id another press holds was sent again");
    r = await rows(b9);
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 0 of 2 removed (2 still with an earlier press)",
      "the result reads as if nothing were happening");
    assert.deepEqual(restOf!(r), ["youtube"], "the held ids were stranded: Remove the rest left the line");
    // A press while still held: the same true line again, nothing sent.
    await continuePurge(MOD, b9, "youtube");
    assert.equal(deletes().length, 0);
    assert.equal(removalLine(await rows(b9), 0), "Messages: none to remove here · YouTube 0 of 2 removed (2 still with an earlier press)");
    // Just inside the hold: still held. Just past it: the press removes them.
    await pool.query(`UPDATE site.platform_purge_items SET attempted_at = now() - make_interval(secs => $2::double precision) WHERE batch_id = $1::uuid`, [b9, PW.STALE_SENDING_MS / 1000 - 5]);
    await continuePurge(MOD, b9, "youtube");
    assert.equal(deletes().length, 0, "a claim younger than the stale time was taken from its press");
    await pool.query(`UPDATE site.platform_purge_items SET attempted_at = now() - make_interval(secs => $2::double precision) WHERE batch_id = $1::uuid`, [b9, PW.STALE_SENDING_MS / 1000 + 5]);
    await continuePurge(MOD, b9, "youtube");
    assert.deepEqual(deletes().sort(), ["LCC.standin-held1", "LCC.standin-held2"], "past the hold the rest was not removed");
    r = await rows(b9);
    assert.equal(removalLine(r, 0), "Messages: none to remove here · YouTube 2 removed");
    assert.deepEqual(restOf!(r), []);
    // The hold outlasts the longest press (every call of a full press timing out).
    const longest = Math.max(...(["kick", "youtube"] as const).map((p) => PW.PER_PRESS[p] * (PW.PLATFORM_CALL_TIMEOUT_MS + PW.PACE_MS[p]) + (p === "youtube" ? PW.PLATFORM_CALL_TIMEOUT_MS : 0)));
    assert.ok(PW.STALE_SENDING_MS > longest, `a claim goes stale (${PW.STALE_SENDING_MS} ms) before the longest press can end (${longest} ms)`);
    // And a held message is offered again within MOST_HOLD_MINUTES whatever the tuning (a moderator
    // waits no longer than this to finish a purge a restart cut off).
    const MOST_HOLD_MINUTES = 10;
    assert.ok(PW.STALE_SENDING_MS <= MOST_HOLD_MINUTES * 60_000, `a held message waits ${PW.STALE_SENDING_MS / 60_000} minutes, past ${MOST_HOLD_MINUTES}`);

    // Kick: 50 a press, the same truth.
    const k = batch();
    const kickIds = Array.from({ length: 120 }, (_, i) => `0f6c1a2e-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const kdeletes = () => sent.filter((x) => x.method === "DELETE" && x.path.startsWith("/kick/public/v1/chat/")).length;
    sent.length = 0;
    await purgeOnKick(MOD, TARGET, kickIds, k);
    assert.equal(kdeletes(), 50);
    assert.equal(removalLine(await rows(k), 0), "Messages: none to remove here · Kick 50 of 120 removed");
    sent.length = 0;
    await continuePurge(MOD, k, "kick");
    await continuePurge(MOD, k, "kick");
    assert.equal(kdeletes(), 70);
    assert.equal(removalLine(await rows(k), 0), "Messages: none to remove here · Kick 120 removed");
    await pool.query(`DELETE FROM site.platform_purge_items WHERE target_id = $1`, [TARGET]);
    await pool.query(`DELETE FROM site.platform_purge_calls WHERE message_id LIKE 'LCC.standin%' OR message_id LIKE '0f6c1a2e-%'`);
  });

  // Task 113a round 3 (the re-review's low F): Kick follows the same rule as YouTube — a first press
  // refused for the moderator's permission keeps no list and offers nothing; a later refused press
  // keeps the list and its Remove the rest.
  await t.test("task 113a round 3: Kick: a refused first press keeps no list; a refused later press keeps its Remove the rest", async () => {
    const listed = async (b: string) => (await pool.query(`SELECT count(*)::int AS n FROM site.platform_purge_items WHERE batch_id = $1::uuid`, [b])).rows[0].n;
    const kdeletes = () => sent.filter((x) => x.method === "DELETE" && x.path.startsWith("/kick/public/v1/chat/")).length;
    const ids = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `0f6c1a2e-0000-4${tag}-8000-${String(i).padStart(12, "0")}`);
    S.answer = () => ({ status: 204 });
    try {
      const b1 = batch();
      S.noToken = true;
      sent.length = 0;
      await purgeOnKick(MOD, TARGET, ids("001", 3), b1);
      assert.equal(kdeletes(), 0);
      assert.equal(await listed(b1), 0, "a list was kept that nothing offers");
      let r = await rows(b1);
      assert.deepEqual(restOf!(r), []);
      assert.match(propagationLine(outcomesOf(r)), /^Kick: could not \(/);
      S.noToken = false;
      const b2 = batch();
      sent.length = 0;
      await purgeOnKick(MOD, TARGET, ids("002", 60), b2);
      assert.equal(kdeletes(), 50, "vacuity: 50 removed");
      S.noToken = true;
      await purgeWork.continuePurge!(MOD, b2, "kick");
      r = await rows(b2);
      assert.match(propagationLine(outcomesOf(r)), /^Kick: could not \(/, "vacuity: the press was refused");
      assert.deepEqual(restOf!(r), ["kick"], "the kept list lost its button");
      S.noToken = false;
      await purgeWork.continuePurge!(MOD, b2, "kick");
      assert.equal(kdeletes(), 60);
      assert.deepEqual(restOf!(await rows(b2)), []);
    } finally {
      S.noToken = false;
      await pool.query(`DELETE FROM site.platform_purge_items WHERE target_id = $1`, [TARGET]);
      await pool.query(`DELETE FROM site.platform_purge_calls WHERE message_id LIKE '0f6c1a2e-%'`);
    }
  });

  await t.test("Kick 403 for the moderator's own account: retried as the broadcaster", async () => {
    sent.length = 0;
    S.answer = (s) => s.auth === `Bearer tok-${MODS_OWN.kick}` ? { status: 403, body: { message: "Forbidden" } } : { status: 200, body: { data: {} } };
    const b = batch();
    await banOnKick(MOD, TARGET, 600, null, b);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.path, "/kick/public/v1/moderation/bans");
    assert.deepEqual(sent[1]!.body, { broadcaster_user_id: Number(CHANNEL.kick), user_id: 555, duration: 10 });
    assert.equal(sent[1]!.auth, `Bearer tok-${CHANNEL.kick}`);
    const r = await rows(b);
    assert.equal(r[0]!.ok, true);
    assert.equal(r[0]!.actedVia, "broadcaster");
  });

  await t.test("a platform failure leaves one server log line", async () => {
    sent.length = 0;
    S.answer = () => ({ status: 500, body: { message: "stand-in outage" } });
    const b = batch();
    const { lines } = await logged(() => banOnKick(STREAMER, TARGET, null, null, b));
    const line = lines.filter((l) => l.startsWith("[mod-platform]"));
    assert.equal(line.length, 1, lines.join("\n"));
    assert.match(line[0]!, new RegExp(`action=ban platform=kick by=${STREAMER.replace(/[.]/g, "\\.")} target=${TARGET.replace(/[.]/g, "\\.")} status=500`));
    assert.equal(line[0]!.includes("stand-in outage"), false, "the platform's own words went into the log");
    assert.match(line[0]!, / code=platform_answer( |$)/);
    // A refusal of ours (no call made) logs our own short code.
    S.live = "unavailable";
    try {
      const own = await logged(() => banOnYouTube(MOD, TARGET, null, batch()));
      assert.match(own.lines.find((l) => l.startsWith("[mod-platform]")) ?? "", / status=- .*code=youtube_unreachable$/);
    } finally { S.live = "live"; }
    assert.equal(outcomesOf(await rows(b))[0]!.state, "failed");
  });

  await t.test("YouTube while off: waiting, then sent at the next stream in the same batch", async () => {
    sent.length = 0;
    S.answer = (s) => s.path.startsWith("/google/youtube/v3/liveChat/bans") ? { status: 200, body: { id: "standin-ban-ref" } } : { status: 404 };
    const b = batch();
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id) VALUES ('ban', $1, $2, $3)`, [TARGET, MOD, b]);
    await pool.query(`INSERT INTO site.bans (matrix_id, banned_by) VALUES ($1, $2)`, [TARGET, MOD]);
    S.live = "not_live";
    await banOnYouTube(MOD, TARGET, null, b);
    assert.equal(sent.length, 0, "nothing is asked of YouTube's moderation while off");
    let o = outcomesOf(await rows(b));
    assert.equal(o[0]!.state, "waiting");
    assert.equal(o[0]!.retryable, false);
    // Still off: the sweep sends nothing.
    await sendWaitingYouTubeBans();
    assert.equal(sent.length, 0);
    // YouTube live but no stream running here: still nothing is asked (the sweep's cost guard).
    S.live = "live";
    await sendWaitingYouTubeBans();
    assert.equal(sent.length, 0);
    // A stream runs: sent once, recorded in the batch, and the next sweep has nothing left.
    await pool.query(`INSERT INTO stream.sessions (stream_id) VALUES ($1)`, [RUN]);
    await sendWaitingYouTubeBans();
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.path, "/google/youtube/v3/liveChat/bans?part=snippet");
    assert.deepEqual(sent[0]!.body, { snippet: { liveChatId: "standin-live-chat", type: "permanent", bannedUserDetails: { channelId: "UC-target" } } });
    o = outcomesOf(await rows(b));
    assert.equal(o[0]!.state, "ok");
    await sendWaitingYouTubeBans();
    assert.equal(sent.length, 1, "a sent ban is not sent again");
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [TARGET]);
  });

  await t.test("YouTube: an unban before the next stream cancels the waiting ban", async () => {
    sent.length = 0;
    // No earlier ban of theirs stands on YouTube (no ban to lift there by its reference).
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE target_id = $1`, [TARGET]);
    const b = batch(), u = batch();
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id, created_at) VALUES ('ban', $1, $2, $3, now() - interval '1 minute')`, [TARGET, MOD, b]);
    S.live = "not_live";
    await banOnYouTube(MOD, TARGET, null, b);
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id) VALUES ('unban', $1, $2, $3)`, [TARGET, MOD, u]);
    await unbanOnYouTube(MOD, TARGET, u);
    assert.equal(outcomesOf(await rows(u))[0]!.state, "ok", "the unban is done: there was nothing to lift there");
    S.live = "live";
    await sendWaitingYouTubeBans();
    assert.equal(sent.filter((s) => s.method === "POST").length, 0, "a cancelled ban is never sent");
    assert.notEqual(outcomesOf(await rows(b))[0]!.state, "waiting");
  });

  // A waiting ban is sent hours later: by then the site's ban, the moderator and the target may all
  // have changed. It goes out only as the site's ban stands NOW, never weaker than a live ban.
  const waitingBan = async (opts: { minutes?: number } = {}) => {
    const b = batch();
    // Each case starts with no YouTube ban of the target's on record (an unban lifts every one).
    await pool.query(`DELETE FROM site.platform_mod_actions WHERE target_id = $1 AND platform = 'youtube'`, [TARGET]);
    await pool.query(`DELETE FROM site.mod_log WHERE target_id = $1`, [TARGET]);
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id, expires_at, duration_minutes, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, now() - interval '1 minute')`,
      [opts.minutes ? "timeout" : "ban", TARGET, MOD, b, opts.minutes ? new Date(Date.now() + opts.minutes * 60_000) : null, opts.minutes ?? null]);
    if (!opts.minutes) await pool.query(`INSERT INTO site.bans (matrix_id, banned_by) VALUES ($1, $2) ON CONFLICT (matrix_id) DO UPDATE SET expires_at = NULL`, [TARGET, MOD]);
    S.live = "not_live";
    await banOnYouTube(MOD, TARGET, opts.minutes ? opts.minutes * 60 : null, b);
    S.live = "live";
    return b;
  };
  const clearBans = () => pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [TARGET]);

  await t.test("a waiting ban replaced since (a shorter timeout) is closed, and says so", async () => {
    sent.length = 0;
    const b = await waitingBan();
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id, expires_at, duration_minutes) VALUES ('timeout', $1, $2, $3, now() + interval '5 minutes', 5)`, [TARGET, MOD, batch()]);
    await sendWaitingYouTubeBans();
    assert.equal(sent.filter((x) => x.method === "POST").length, 0);
    const o = outcomesOf(await rows(b));
    assert.equal(o[0]!.state, "skipped");
    assert.equal(o[0]!.reason, "replaced by a later timeout");
    await clearBans();
  });

  await t.test("a waiting ban whose site ban is gone (no unban row: an account deletion ends it) is closed, not sent", async () => {
    sent.length = 0;
    const b = await waitingBan();
    await clearBans();
    await sendWaitingYouTubeBans();
    assert.equal(sent.filter((x) => x.method === "POST").length, 0, "a ban the site no longer holds went out");
    assert.equal(outcomesOf(await rows(b))[0]!.reason, "lifted before the next stream");
  });

  await t.test("a waiting ban whose moderator is no longer one goes out with the broadcaster's permission, and the row says so", async () => {
    sent.length = 0;
    S.answer = (x) => x.path.startsWith("/google/youtube/v3/liveChat/bans") ? { status: 200, body: { id: "standin-ban-ref-2" } } : { status: 404 };
    const b = await waitingBan();
    await pool.query(`UPDATE site.users SET is_mod = false WHERE matrix_id = $1`, [MOD]);
    try {
      await sendWaitingYouTubeBans();
      assert.equal(sent.length, 1);
      assert.equal(sent[0]!.auth, `Bearer tok-${CHANNEL.youtube}`, "the former moderator's own YouTube account was used");
      const r = await rows(b);
      assert.equal(r.at(-1)!.ok, true);
      assert.equal(r.at(-1)!.actedVia, "broadcaster");
    } finally {
      await pool.query(`UPDATE site.users SET is_mod = true WHERE matrix_id = $1`, [MOD]);
      await clearBans();
    }
  });

  await t.test("a waiting ban on a target who has become a moderator is not sent (the live ceiling)", async () => {
    sent.length = 0;
    const b = await waitingBan();
    await pool.query(`UPDATE site.users SET is_mod = true WHERE matrix_id = $1`, [TARGET]);
    try {
      await sendWaitingYouTubeBans();
      assert.equal(sent.filter((x) => x.method === "POST").length, 0, "a moderator was banned on YouTube by a deferred ban");
      const o = outcomesOf(await rows(b));
      assert.equal(o[0]!.state, "skipped");
      assert.equal(o[0]!.reason, "not allowed now");
    } finally {
      await pool.query(`UPDATE site.users SET is_mod = false WHERE matrix_id = $1`, [TARGET]);
      await clearBans();
    }
  });

  // ── one sweep at a time; a row marked as being sent before the call; the standing read again ──
  const banRef = (ref: string) => (x: Sent): Answer => x.method === "POST" && x.path.startsWith("/google/youtube/v3/liveChat/bans") ? { status: 200, body: { id: ref } } : { status: 204 };
  const posted = () => sent.filter((x) => x.method === "POST").length;

  await t.test("two sweeps at once send a waiting ban once", async () => {
    sent.length = 0;
    S.answer = banRef("standin-ref-twice");
    const b = await waitingBan();
    try {
      await Promise.all([sendWaitingYouTubeBans(), sendWaitingYouTubeBans()]);
      assert.equal(posted(), 1, "the same waiting ban went out twice");
      assert.equal(outcomesOf(await rows(b))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("a sweep in another process (the lock is held) sends nothing", async () => {
    sent.length = 0;
    S.answer = banRef("standin-ref-lock");
    const b = await waitingBan();
    const other = await pool.connect();
    try {
      await other.query(`SELECT pg_advisory_lock(hashtext('bb.youtube_waiting_sweep'))`);
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 0, "two processes swept at once");
      assert.equal(outcomesOf(await rows(b))[0]!.state, "waiting");
    } finally {
      await other.query(`SELECT pg_advisory_unlock_all()`);
      other.release();
      await sendWaitingYouTubeBans();
      await clearBans();
    }
  });

  await t.test("a ban marked as being sent is never sent again (a restart between the send and its answer)", async () => {
    sent.length = 0;
    S.answer = banRef("standin-ref-restart");
    const b = await waitingBan();
    // What a crash mid-send leaves: the mark, and no answer after it.
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3)`, [MOD, TARGET, b]);
    try {
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 0, "a ban already marked as being sent went out again");
      assert.equal(outcomesOf(await rows(b))[0]!.state, "waiting", "seconds after the mark: still being sent");
      // Long after, with no answer: said as interrupted, with a Retry — still never sent by itself.
      await pool.query(`UPDATE site.platform_mod_actions SET created_at = now() - interval '30 minutes' WHERE batch_id = $1 AND detail = 'waiting_sending'`, [b]);
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 0);
      const o = outcomesOf(await rows(b))[0]!;
      assert.equal(o.state, "failed");
      assert.equal(o.retryable, true);
      assert.match(o.reason ?? "", /interrupted/);
    } finally { await clearBans(); }
  });

  await t.test("the standing is read again immediately before the send: an unban that lands after the checks stops it", async () => {
    sent.length = 0;
    S.answer = banRef("standin-ref-late");
    const b = await waitingBan();
    // The unban lands the moment the sweep marks the row (after every earlier check).
    S.onQuery = async (sql) => {
      if (!/INSERT INTO site\.platform_mod_actions/.test(sql) || !S.onQuery) return;
      S.onQuery = null;
      await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [TARGET]);
      await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id) VALUES ('unban', $1, $2, $3)`, [TARGET, MOD, batch()]);
    };
    try {
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 0, "a ban the site had just lifted went out");
      assert.equal(outcomesOf(await rows(b))[0]!.reason, "lifted before the next stream");
    } finally { S.onQuery = null; await clearBans(); }
  });

  // The unban comes from ANOTHER moderator than the one who pressed the ban.
  await pool.query(`INSERT INTO site.users (matrix_id, display_name, is_mod) VALUES ($1, $2, true) ON CONFLICT (matrix_id) DO NOTHING`, [MOD2, `${RUN} second mod`]);
  const unbanRows = async (u: string) => (await pool.query(`SELECT performed_by, acted_via, ok, detail FROM site.platform_mod_actions WHERE batch_id = $1 ORDER BY id`, [u])).rows;
  /** The site unban by `by` (MOD2 unless named) and its YouTube fan-out, as the route runs them. */
  const siteUnban = async (u: string, by = MOD2) => {
    await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [TARGET]);
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id) VALUES ('unban', $1, $2, $3)`, [TARGET, by, u]);
    await unbanOnYouTube(by, TARGET, u);
  };

  await t.test("the follow-up lift goes out with the broadcaster's permission even when the unbanner has a YouTube link of their own", async () => {
    sent.length = 0;
    const u = batch();
    await waitingBan();
    S.answer = async (x) => {
      if (x.method === "POST") { await siteUnban(u, MOD); return { status: 200, body: { id: "standin-ref-own" } }; }
      return { status: 204 };
    };
    try {
      await sendWaitingYouTubeBans();
      const lifted = sent.filter((x) => x.method === "DELETE");
      assert.equal(lifted.length, 1);
      assert.equal(lifted[0]!.auth, `Bearer tok-${CHANNEL.youtube}`, "an automatic follow-up used a moderator's own YouTube account");
      const last = (await unbanRows(u)).at(-1)!;
      assert.equal(last.performed_by, MOD);
      assert.equal(last.acted_via, "broadcaster");
    } finally { await clearBans(); }
  });

  await t.test("an unban that arrives while the send is out is reconciled: lifted on YouTube, and the unban reads done", async () => {
    sent.length = 0;
    const u = batch();
    const b = await waitingBan();
    let markedFirst = false, unbanWaiting = false;
    S.answer = async (x) => {
      if (x.method === "POST") {
        // While YouTube is answering the ban: the site unban and its fan-out.
        markedFirst = (await rows(b)).at(-1)?.detail === "waiting_sending";
        await siteUnban(u);
        unbanWaiting = outcomesOf(await rows(u))[0]?.state === "waiting";
        return { status: 200, body: { id: "standin-ref-crossed" } };
      }
      return { status: 204 };
    };
    try {
      await sendWaitingYouTubeBans();
      assert.equal(markedFirst, true, "the ban was not marked as being sent before the call");
      assert.equal(unbanWaiting, true, "while the ban is out, the unban reads waiting");
      const lifted = sent.filter((x) => x.method === "DELETE");
      assert.equal(lifted.length, 1, "the person stayed banned on YouTube");
      assert.equal(lifted[0]!.path, "/google/youtube/v3/liveChat/bans?id=standin-ref-crossed");
      // Never one person's platform account for another person's decision: the broadcaster's permission,
      // in the name of the moderator who pressed Unban.
      assert.equal(lifted[0]!.auth, `Bearer tok-${CHANNEL.youtube}`, "the ban presser's own YouTube account lifted another moderator's unban");
      const last = (await unbanRows(u)).at(-1)!;
      assert.equal(last.performed_by, MOD2);
      assert.equal(last.acted_via, "broadcaster");
      const o = outcomesOf(await rows(u));
      assert.equal(o[0]!.state, "ok", "the unban's own answer");
      assert.equal(outcomesOf(await rows(b))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("an unban mid-send whose ban YouTube refused: nothing to lift, and the unban is done", async () => {
    sent.length = 0;
    const u = batch();
    await waitingBan();
    S.answer = async (x) => {
      if (x.method === "POST") { await siteUnban(u); return { status: 500, body: { message: "stand-in outage" } }; }
      return { status: 204 };
    };
    try {
      await sendWaitingYouTubeBans();
      assert.equal(sent.filter((x) => x.method === "DELETE").length, 0, "an older ban's reference was lifted");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  // A send cut off by a restart may or may not have landed, and YouTube lifts a ban only by the id its
  // answer carried (liveChatBans has insert and delete only; delete takes that id; nothing lists or
  // finds a ban). Fix round 2: an unban lifts EVERY id the site was ever given for that person, by
  // any path; when a send's answer was lost and no id is known, it never calls YouTube to find out —
  // it ends once as "not certain" (check Hidden users in YouTube Studio), with no Retry.
  const BROADCASTER_AUTH = `Bearer tok-${CHANNEL.youtube}`;
  const markAt = (b: string, ago = "0 minutes") => pool.query(
    `INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id, created_at) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3, now() - $4::interval)`, [MOD, TARGET, b, ago]);
  const since = async (b: string, id: number) => (await pool.query(
    `SELECT performed_by, acted_via, ok, detail FROM site.platform_mod_actions WHERE batch_id = $1 AND id > $2 ORDER BY id`, [b, id])).rows;
  const lastId = async () => Number((await pool.query(`SELECT coalesce(max(id), 0) AS n FROM site.platform_mod_actions`)).rows[0].n);
  /** No YouTube ban of the target's is left from earlier cases (each case starts from its own). */
  const freshTarget = () => pool.query(`DELETE FROM site.platform_mod_actions WHERE target_id = $1 AND platform = 'youtube'`, [TARGET]);

  await t.test("fix 2: an unban mid-send, then a restart before the send's answer: once, \"not certain\" — nothing is sent to find out, no Retry", async () => {
    await freshTarget();
    sent.length = 0;
    S.answer = banRef("standin-ref-never");
    const u = batch();
    const b = await waitingBan();
    // The sweep marked the ban and the process died during the call; then the unban came.
    await markAt(b);
    const before = await lastId();
    await siteUnban(u);
    try {
      assert.equal(outcomesOf(await rows(u))[0]!.state, "waiting", "while the send may still answer, the unban waits");
      await sendWaitingYouTubeBans();
      assert.equal(outcomesOf(await rows(u))[0]!.state, "waiting", "minutes after: the send may still answer");
      assert.equal((await rows(u)).length, 1, "a sweep wrote another row for an unban still waiting on its send");
      await pool.query(`UPDATE site.platform_mod_actions SET created_at = now() - interval '30 minutes' WHERE batch_id = $1 AND detail = 'waiting_sending'`, [b]);
      await sendWaitingYouTubeBans();
      assert.equal(sent.length, 0, `YouTube was called to find out: ${sent.map((x) => `${x.method} ${x.path}`).join(", ")}`);
      const o = outcomesOf(await rows(u))[0]!;
      assert.equal(o.state, "uncertain", JSON.stringify(o));
      assert.equal(o.retryable, false, "a Retry that can spend the allowance or ban anyone");
      const mine = (await since(u, before)).filter((r) => r.detail !== "waiting_send_out");
      assert.deepEqual(mine.map((r) => [r.performed_by, r.ok, r.detail]), [[MOD2, true, "waiting_unban_uncertain"]], "recorded once, under the unbanning moderator");
      // Final: later sweeps add nothing and send nothing.
      await sendWaitingYouTubeBans();
      await sendWaitingYouTubeBans();
      assert.equal(sent.length, 0);
      assert.equal((await since(u, before)).filter((r) => r.detail === "waiting_unban_uncertain").length, 1);
    } finally { await clearBans(); }
  });

  await t.test("fix 2: an unban after a send was said interrupted: \"not certain\" at once, nothing sent", async () => {
    await freshTarget();
    sent.length = 0;
    S.answer = banRef("standin-ref-after");
    const u = batch();
    const b = await waitingBan();
    await markAt(b, "30 minutes");
    try {
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 0, "an interrupted ban with no unban waiting is never sent by itself");
      assert.match(outcomesOf(await rows(b))[0]!.reason ?? "", /interrupted/);
      await siteUnban(u);
      assert.equal(outcomesOf(await rows(u))[0]!.state, "uncertain");
      await sendWaitingYouTubeBans();
      assert.equal(sent.length, 0);
    } finally { await clearBans(); }
  });

  await t.test("an interrupted timeout that has run out by itself: the unban is done, nothing is sent", async () => {
    await freshTarget();
    sent.length = 0;
    S.answer = banRef("standin-ref-ranout");
    const u = batch();
    const b = await waitingBan({ minutes: 1 });
    await markAt(b, "30 minutes");
    try {
      await siteUnban(u);
      await sendWaitingYouTubeBans();
      assert.equal(sent.length, 0, "a timeout that has ended was sent again");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("fix 2, the reviewer's first sequence: a Retry that landed after a cut-off send is lifted by the unban; no new ban is sent", async () => {
    await freshTarget();
    sent.length = 0;
    const u = batch();
    const b = await waitingBan();
    await markAt(b, "30 minutes");
    try {
      await sendWaitingYouTubeBans(); // said interrupted, with a Retry
      // The moderator presses Retry: the ban goes out by hand (no mark) and lands with its id.
      S.answer = banRef("standin-ref-retry");
      await banOnYouTube(MOD, TARGET, null, b);
      assert.equal(posted(), 1);
      S.answer = () => ({ status: 204 });
      await siteUnban(u);
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 1, "the unban sent a NEW ban");
      const lifts = sent.filter((x) => x.method === "DELETE");
      assert.deepEqual(lifts.map((x) => x.path), ["/google/youtube/v3/liveChat/bans?id=standin-ref-retry"], "the Retry's ban was never lifted");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("fix 2, the reviewer's second sequence: nothing an unban does can send a ban, however YouTube answers", async () => {
    await freshTarget();
    sent.length = 0;
    // YouTube refuses every ban insert: under the old design each Retry sent one more (about 200 units).
    S.answer = (x) => x.method === "POST" ? { status: 500, body: { message: "stand-in outage" } } : { status: 204 };
    const u = batch();
    const b = await waitingBan();
    await markAt(b, "30 minutes");
    try {
      await siteUnban(u);
      for (let i = 0; i < 3; i++) { await sendWaitingYouTubeBans(); await unbanOnYouTube(MOD2, TARGET, u); }
      assert.equal(posted(), 0, "an unban sent a ban");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "uncertain");
    } finally { await clearBans(); }
  });

  await t.test("fix 2: an unban lifts EVERY id the site was given for that person (a live ban, the sweep, a Retry), once each", async () => {
    await freshTarget();
    sent.length = 0;
    const live = batch(), swept = batch(), lifted = batch(), ended = batch(), u = batch();
    const row = (b: string, ref: string, extra = "") => pool.query(
      `INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id${extra ? ", duration_seconds, created_at" : ""})
       VALUES ('${extra ? "timeout" : "ban"}', 'youtube', $1, $2, true, 200, $3, $4${extra})`, [MOD, TARGET, ref, b]);
    await row(live, "standin-ref-a");
    await row(swept, "standin-ref-b");
    // One lifted already by an earlier unban, and a timeout that has run out by itself: neither is asked.
    await row(lifted, "standin-ref-c");
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('unban', 'youtube', $1, $2, true, 204, 'standin-ref-c', $3)`, [MOD, TARGET, lifted]);
    await row(ended, "standin-ref-d", ", 60, now() - interval '2 hours'");
    // YouTube no longer has one of them: "not found" is done, not a failure.
    S.answer = (x) => x.path.endsWith("standin-ref-a") ? { status: 404, body: { error: { errors: [{ reason: "liveChatBanNotFound" }] } } } : { status: 204 };
    try {
      await pool.query(`INSERT INTO site.bans (matrix_id, banned_by) VALUES ($1, $2) ON CONFLICT (matrix_id) DO NOTHING`, [TARGET, MOD]);
      await siteUnban(u);
      assert.deepEqual(sent.map((x) => `${x.method} ${x.path}`).sort(), [
        "DELETE /google/youtube/v3/liveChat/bans?id=standin-ref-a", "DELETE /google/youtube/v3/liveChat/bans?id=standin-ref-b"]);
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
      sent.length = 0;
      await unbanOnYouTube(MOD2, TARGET, batch());
      assert.equal(sent.length, 0, "a lifted id was lifted again");
    } finally { await clearBans(); }
  });

  await t.test("fix 2: a failed lift is the unban's answer, with a Retry that lifts only what is left", async () => {
    await freshTarget();
    sent.length = 0;
    const u = batch();
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('ban', 'youtube', $1, $2, true, 200, 'standin-ref-x', $3), ('ban', 'youtube', $1, $2, true, 200, 'standin-ref-y', $3)`, [MOD, TARGET, batch()]);
    S.answer = (x) => x.path.endsWith("standin-ref-x") ? { status: 500 } : { status: 204 };
    try {
      await siteUnban(u);
      const o = outcomesOf(await rows(u))[0]!;
      assert.equal(o.state, "failed");
      assert.equal(o.retryable, true);
      sent.length = 0;
      S.answer = () => ({ status: 204 });
      await unbanOnYouTube(MOD2, TARGET, u);
      assert.deepEqual(sent.map((x) => x.path), ["/google/youtube/v3/liveChat/bans?id=standin-ref-x"]);
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("fix 3 / task 113: 25 un-lifted ids: the newest first, at most YOUTUBE_MAX_LIFTS (5, 1,000 units) a press, the limit said truthfully, each next press lifts the next ones, and a 'gone' id is never asked again", async () => {
    await freshTarget();
    sent.length = 0;
    const u = batch();
    // 25 ids on record, the newest written last; YouTube no longer has the newest-but-one.
    for (let i = 1; i <= 25; i++) {
      await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('ban', 'youtube', $1, $2, true, 200, $3, $4)`,
        [MOD, TARGET, `standin-ref-n${String(i).padStart(2, "0")}`, batch()]);
    }
    S.answer = (x) => x.path.endsWith("standin-ref-n24") ? { status: 404, body: { error: { errors: [{ reason: "liveChatBanNotFound" }] } } } : { status: 204 };
    const ids = () => sent.filter((x) => x.method === "DELETE").map((x) => x.path.split("id=")[1]!);
    const ref = (n: number) => `standin-ref-n${String(n).padStart(2, "0")}`;
    try {
      assert.equal(YOUTUBE_MAX_LIFTS, 5, "a press lifts at most 5 ids: 1,000 of the day's 10,000 units at 200 each");
      await siteUnban(u);
      const first = ids();
      assert.deepEqual(first, [25, 24, 23, 22, 21].map(ref), "the newest five, the standing ban first");
      assert.equal(sent.length, first.length, "nothing but the lifts was sent");
      // Not done: the answer says more are left, with a Retry that continues.
      const o = outcomesOf(await rows(u))[0]!;
      assert.notEqual(o.state, "ok", `the unban claimed done with 20 ids left: ${JSON.stringify(o)}`);
      assert.equal(o.retryable, true, JSON.stringify(o));
      assert.match(propagationLine([o]), /^YouTube: 5 lifted, more left$/, propagationLine([o]));
      // Each next press: at most five calls, the next five ids, until none is left.
      const all = [...first];
      for (let press = 2; press <= 5; press++) {
        sent.length = 0;
        await unbanOnYouTube(MOD2, TARGET, u);
        assert.ok(sent.length <= YOUTUBE_MAX_LIFTS, `press ${press} sent ${sent.length} calls`);
        assert.deepEqual(ids(), [0, 1, 2, 3, 4].map((k) => ref(25 - 5 * (press - 1) - k)), `press ${press} did not continue with the next five`);
        all.push(...ids());
      }
      assert.equal(new Set(all).size, 25, "every id lifted once");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
      sent.length = 0;
      await unbanOnYouTube(MOD2, TARGET, batch());
      assert.equal(sent.length, 0, `an id was asked again: ${ids().join(",")}`);
    } finally { await clearBans(); }
  });

  await t.test("fix 3: a send marked and then cancelled by the re-check does not count against the day's share", async () => {
    await freshTarget();
    sent.length = 0;
    S.answer = banRef("standin-ref-share2");
    const { YOUTUBE_WAITING_DAILY_SENDS: cap } = await import("./youtubeWaiting.ts") as { YOUTUBE_WAITING_DAILY_SENDS: number };
    await pool.query(`UPDATE site.platform_mod_actions SET created_at = now() - interval '2 days' WHERE performed_by = ANY($1) AND detail = 'waiting_sending'`, [[MOD, MOD2, STREAMER]]);
    // The day's share is spent but for one cancelled send: a mark, then the re-check's close.
    const spent = Array.from({ length: cap }, () => batch());
    for (const x of spent) await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id, created_at) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3, now() - interval '2 hours')`, [STREAMER, `@${RUN}other:site.test`, x]);
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id, created_at) VALUES ('ban', 'youtube', $1, $2, true, 'waiting_cancelled:unban', $3, now() - interval '2 hours')`, [STREAMER, `@${RUN}other:site.test`, spent[0]]);
    const b = await waitingBan();
    try {
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 1, "a send that never went out was counted against the share");
      void b;
    } finally {
      await pool.query(`DELETE FROM site.platform_mod_actions WHERE batch_id = ANY($1)`, [spent]);
      await clearBans();
    }
  });

  await t.test("fix 3: in one sweep, a send the re-check cancels leaves its share to the next waiting ban", async () => {
    await freshTarget();
    sent.length = 0;
    S.answer = banRef("standin-ref-share3");
    const { YOUTUBE_WAITING_DAILY_SENDS: cap } = await import("./youtubeWaiting.ts") as { YOUTUBE_WAITING_DAILY_SENDS: number };
    await pool.query(`UPDATE site.platform_mod_actions SET created_at = now() - interval '2 days' WHERE performed_by = ANY($1) AND detail = 'waiting_sending'`, [[MOD, MOD2, STREAMER]]);
    // One send left today.
    const spent = Array.from({ length: cap - 1 }, () => batch());
    for (const x of spent) await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id, created_at) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3, now() - interval '2 hours')`, [STREAMER, `@${RUN}other:site.test`, x]);
    // A second person with a waiting ban, written after the first.
    const OTHER = `@${RUN}targettwo:site.test`;
    await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Target Two') ON CONFLICT DO NOTHING`, [OTHER]);
    await pool.query(`INSERT INTO site.platform_links (matrix_id, platform, platform_id, canonical_id) VALUES ($1, 'youtube', 'UC-target-two', $2) ON CONFLICT DO NOTHING`, [OTHER, canon]);
    const first = await waitingBan();
    const second = batch();
    await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id, created_at) VALUES ('ban', $1, $2, $3, now() - interval '1 minute')`, [OTHER, MOD, second]);
    await pool.query(`INSERT INTO site.bans (matrix_id, banned_by) VALUES ($1, $2) ON CONFLICT (matrix_id) DO NOTHING`, [OTHER, MOD]);
    S.live = "not_live";
    await banOnYouTube(MOD, OTHER, null, second);
    S.live = "live";
    // The first is unbanned on the site between its mark and its send: the re-check closes it.
    S.onQuery = async (sql) => {
      if (!/INSERT INTO site\.platform_mod_actions \(action, platform, performed_by, target_id, duration_seconds, ok, detail, batch_id\)/.test(sql) || !S.onQuery) return;
      S.onQuery = null;
      await pool.query(`DELETE FROM site.bans WHERE matrix_id = $1`, [TARGET]);
    };
    try {
      await sendWaitingYouTubeBans();
      assert.notEqual(outcomesOf(await rows(first))[0]!.state, "ok", "the first went out after its unban");
      assert.equal(posted(), 1, "the cancelled send's share was not left to the next waiting ban");
      assert.equal(outcomesOf(await rows(second))[0]!.state, "ok");
    } finally {
      S.onQuery = null;
      await pool.query(`DELETE FROM site.platform_mod_actions WHERE batch_id = ANY($1) OR target_id = $2`, [spent, OTHER]);
      await pool.query(`DELETE FROM site.mod_log WHERE target_id = $1`, [OTHER]);
      await pool.query(`DELETE FROM site.users WHERE matrix_id = $1`, [OTHER]);
      await clearBans();
    }
  });

  await t.test("fix 2: nothing an unban needs waits on the day's share of new waiting bans", async () => {
    await freshTarget();
    sent.length = 0;
    const { YOUTUBE_WAITING_DAILY_SENDS: cap } = await import("./youtubeWaiting.ts") as { YOUTUBE_WAITING_DAILY_SENDS: number };
    const spent = Array.from({ length: cap }, () => batch());
    for (const x of spent) await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id, created_at) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3, now() - interval '2 hours')`, [STREAMER, `@${RUN}other:site.test`, x]);
    const u = batch(), b = await waitingBan();
    // The ban landed after the unban came in mid-send; the day's share is spent since.
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3)`, [MOD, TARGET, b]);
    await siteUnban(u);
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('ban', 'youtube', $1, $2, true, 200, 'standin-ref-share', $3)`, [MOD, TARGET, b]);
    S.answer = () => ({ status: 204 });
    try {
      await sendWaitingYouTubeBans();
      assert.deepEqual(sent.map((x) => x.path), ["/google/youtube/v3/liveChat/bans?id=standin-ref-share"], "the unban waited on the share");
      assert.equal(sent[0]!.auth, BROADCASTER_AUTH);
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally {
      await pool.query(`DELETE FROM site.platform_mod_actions WHERE batch_id = ANY($1)`, [spent]);
      await clearBans();
    }
  });

  await t.test("a ban that landed later settles a cut-off send: the unban lifts it at once", async () => {
    sent.length = 0;
    S.answer = () => ({ status: 204 });
    const u = batch(), later = batch();
    const b = await waitingBan();
    await markAt(b, "30 minutes");
    try {
      await sendWaitingYouTubeBans();
      // A live ban afterwards, answered with its id.
      await pool.query(`INSERT INTO site.mod_log (action, target_id, performed_by, batch_id) VALUES ('ban', $1, $2, $3)`, [TARGET, MOD, later]);
      await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('ban', 'youtube', $1, $2, true, 200, 'standin-ref-later', $3)`, [MOD, TARGET, later]);
      await siteUnban(u);
      const lifts = sent.filter((x) => x.method === "DELETE");
      assert.equal(lifts.length, 1, "the unban waited on a send the later ban had settled");
      assert.equal(lifts[0]!.path, "/google/youtube/v3/liveChat/bans?id=standin-ref-later");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("the \"being sent\" mark is written, or nothing is sent", async () => {
    sent.length = 0;
    S.answer = banRef("standin-ref-unmarked");
    const b = await waitingBan();
    // The mark's write fails (the database answered an error): the send must not go out unmarked.
    S.onQuery = async (sql) => {
      if (!/INSERT INTO site\.platform_mod_actions/.test(sql) || !S.onQuery) return;
      S.onQuery = null;
      throw new Error("stand-in write failure");
    };
    try {
      await logged(() => sendWaitingYouTubeBans());
      assert.equal(posted(), 0, "a ban went out with no mark: a restart would send it twice");
      void b;
    } finally { S.onQuery = null; await clearBans(); }
  });

  await t.test("a restart after the ban's answer but before the unban was finished: the next sweep lifts it", async () => {
    sent.length = 0;
    const u = batch();
    const b = await waitingBan();
    // What the sweep left: its mark, the unban waiting on it, then the ban's answer, then nothing.
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3)`, [MOD, TARGET, b]);
    await siteUnban(u);
    await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('ban', 'youtube', $1, $2, true, 200, 'standin-ref-orphan', $3)`, [MOD, TARGET, b]);
    S.answer = () => ({ status: 204 });
    try {
      await sendWaitingYouTubeBans();
      const lifted = sent.filter((x) => x.method === "DELETE");
      assert.equal(lifted.length, 1, "the person stayed banned on YouTube");
      assert.equal(lifted[0]!.path, "/google/youtube/v3/liveChat/bans?id=standin-ref-orphan");
      assert.equal(outcomesOf(await rows(u))[0]!.state, "ok");
    } finally { await clearBans(); }
  });

  await t.test("the sweep spends at most its daily share of the YouTube allowance; the rest keep waiting", async () => {
    sent.length = 0;
    S.answer = banRef("standin-ref-cap");
    const { YOUTUBE_WAITING_DAILY_SENDS: cap } = await import("./youtubeWaiting.ts") as { YOUTUBE_WAITING_DAILY_SENDS?: number };
    assert.ok(typeof cap === "number" && cap > 0 && cap * 200 <= 5000, "a cap that keeps the sweep under half the 10,000-unit day");
    await pool.query(`UPDATE site.platform_mod_actions SET created_at = now() - interval '2 days' WHERE performed_by = ANY($1) AND detail = 'waiting_sending'`, [[MOD, MOD2, STREAMER]]);
    const spent = Array.from({ length: cap! }, () => batch());
    for (const x of spent) await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, detail, batch_id, created_at) VALUES ('ban', 'youtube', $1, $2, false, 'waiting_sending', $3, now() - interval '2 hours')`, [STREAMER, `@${RUN}other:site.test`, x]);
    const b = await waitingBan();
    try {
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 0, "the sweep spent past its daily share");
      assert.equal(outcomesOf(await rows(b))[0]!.state, "waiting", "kept, and shown as waiting");
      // A day later the share is free again.
      await pool.query(`UPDATE site.platform_mod_actions SET created_at = now() - interval '25 hours' WHERE batch_id = ANY($1)`, [spent]);
      await sendWaitingYouTubeBans();
      assert.equal(posted(), 1);
    } finally {
      await pool.query(`DELETE FROM site.platform_mod_actions WHERE batch_id = ANY($1)`, [spent]);
      await clearBans();
    }
  });

  await t.test("task 113: a purge while YouTube is not live keeps no list: it says not live, offers no Remove the rest, and nothing is sent later", async () => {
    await freshTarget();
    const b = batch();
    S.live = "not_live";
    S.answer = () => ({ status: 204 });
    sent.length = 0;
    try {
      await purgeOnYouTube(MOD, TARGET, ["LCC.standin-offline-1", "LCC.standin-offline-2"], b);
      const deletes = () => sent.filter((x) => x.method === "DELETE");
      assert.equal(deletes().length, 0, "nothing can be sent while the chat is not live");
      const items = await pool.query(`SELECT count(*)::int AS n FROM site.platform_purge_items WHERE batch_id = $1::uuid`, [b]);
      assert.equal(items.rows[0].n, 0, "a list was kept that nothing will ever offer");
      const r = await rows(b);
      assert.equal(propagationLine(outcomesOf(r)), "YouTube: could not (not live)");
      assert.deepEqual(restOf!(r), [], "no Remove the rest");
      // The chat live again: nothing of that purge goes out by itself or by a later press.
      S.live = "live";
      await purgeWork.continuePurge!(MOD, b, "youtube");
      assert.equal(deletes().length, 0, "a later press sent the old list");
    } finally { S.live = "live"; }
  });

  // Task 113a (the review of task 113, should-fix 3): "not live" only when YouTube said the chat is not
  // live. When YouTube could not be asked (the quota spent, a 5xx, a timeout, no key: platformChat.ts
  // ytLiveChatState's "unavailable"), the purge says so in the ban's words, keeps the list, and offers
  // Remove the rest, which removes them once YouTube answers again.
  await t.test("task 113a: a purge when YouTube could not be asked keeps the list, says so, and Remove the rest removes them later — on the first press and on a later one", async () => {
    await freshTarget();
    const deletes = () => sent.filter((x) => x.method === "DELETE").map((x) => decodeURIComponent(x.path.split("id=")[1] ?? ""));
    const listed = async (b: string) => (await pool.query(`SELECT state, count(*)::int AS n FROM site.platform_purge_items WHERE batch_id = $1::uuid GROUP BY state ORDER BY state`, [b])).rows.map((r) => [r.state, r.n]);
    S.answer = () => ({ status: 204 });
    await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
    try {
      // The first press.
      const b = batch();
      S.live = "unavailable";
      sent.length = 0;
      await purgeOnYouTube(MOD, TARGET, ["LCC.standin-unasked-1", "LCC.standin-unasked-2"], b);
      assert.deepEqual(deletes(), [], "nothing is sent when YouTube cannot be asked");
      assert.deepEqual(await listed(b), [["pending", 2]], "the list is kept");
      let r = await rows(b);
      assert.equal(propagationLine(outcomesOf(r)), "YouTube: could not (YouTube could not be asked)");
      assert.deepEqual(restOf!(r), ["youtube"], "Remove the rest is offered");
      S.live = "live";
      await purgeWork.continuePurge!(MOD, b, "youtube");
      assert.deepEqual(deletes().sort(), ["LCC.standin-unasked-1", "LCC.standin-unasked-2"], "removed once YouTube answers");
      r = await rows(b);
      assert.equal(propagationLine(outcomesOf(r)), "YouTube: 2 removed");
      assert.deepEqual(restOf!(r), []);
      // A later press: 30 listed, 25 removed, then YouTube cannot be asked.
      const ids = Array.from({ length: 30 }, (_, i) => `LCC.standin-unasked-later-${String(i).padStart(2, "0")}`);
      const b2 = batch();
      await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
      sent.length = 0;
      await purgeOnYouTube(MOD, TARGET, ids, b2);
      assert.equal(deletes().length, 25, "vacuity: the first press removed its 25");
      S.live = "unavailable";
      sent.length = 0;
      await purgeWork.continuePurge!(MOD, b2, "youtube");
      assert.deepEqual(deletes(), []);
      assert.deepEqual(await listed(b2), [["deleted", 25], ["pending", 5]], "the rest stay listed");
      r = await rows(b2);
      assert.equal(propagationLine(outcomesOf(r)), "YouTube: could not (YouTube could not be asked)");
      assert.deepEqual(restOf!(r), ["youtube"]);
      S.live = "live";
      await purgeWork.continuePurge!(MOD, b2, "youtube");
      assert.equal(deletes().length, 5, "the last five removed");
      assert.equal(propagationLine(outcomesOf(await rows(b2))), "YouTube: 30 removed");
    } finally {
      S.live = "live";
      await pool.query(`DELETE FROM site.platform_purge_calls WHERE message_id LIKE 'LCC.standin-unasked%'`);
    }
  });

  // Task 113a (the review's answer 7): the chat ends in the middle of a purge. The next press finds it
  // not live: what is still listed is closed as final, the line says "not live", and nothing is left
  // waiting with no button to reach it.
  await t.test("task 113a: a chat that ends in the middle of a purge leaves nothing waiting: the rest are closed, the line says not live, and nothing goes out later", async () => {
    await freshTarget();
    const deletes = () => sent.filter((x) => x.method === "DELETE");
    const listed = async (b: string) => (await pool.query(`SELECT state, count(*)::int AS n FROM site.platform_purge_items WHERE batch_id = $1::uuid GROUP BY state ORDER BY state`, [b])).rows.map((r) => [r.state, r.n]);
    S.answer = (x) => x.path.includes("ended-24") ? { status: 500 } : { status: 204 };
    S.live = "live";
    try {
      await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
      const ids = Array.from({ length: 30 }, (_, i) => `LCC.standin-ended-${String(i).padStart(2, "0")}`);
      const b = batch();
      sent.length = 0;
      await purgeOnYouTube(MOD, TARGET, ids, b);
      assert.equal(deletes().length, 25, "vacuity: the first press removed its 25");
      assert.deepEqual(restOf!(await rows(b)), ["youtube"], "vacuity: Remove the rest was offered");
      S.live = "not_live";
      sent.length = 0;
      await purgeWork.continuePurge!(MOD, b, "youtube");
      assert.equal(deletes().length, 0);
      assert.deepEqual(await listed(b), [["deleted", 24], ["stuck", 6]], "the rest (one failed, five never tried) are closed as final, none left waiting");
      const r = await rows(b);
      assert.equal(propagationLine(outcomesOf(r)), "YouTube: could not (not live)");
      assert.deepEqual(restOf!(r), [], "no Remove the rest");
      S.live = "live";
      await purgeWork.continuePurge!(MOD, b, "youtube");
      assert.equal(deletes().length, 0, "a closed list was sent later");
    } finally {
      S.live = "live";
      S.answer = () => ({ status: 204 });
      await pool.query(`DELETE FROM site.platform_purge_calls WHERE message_id LIKE 'LCC.standin-ended%'`);
    }
  });

  // Task 113a (the review's low on item 8): when the first lift answers 403 for the moderator's own
  // link, it is repeated once with the broadcaster's permission, so one press makes at most
  // YOUTUBE_MAX_LIFTS + 1 calls (6: 1,200 units) and still lifts five: "5 lifted, more left" stays true.
  await t.test("task 113a: an unban press whose first lift is refused 403 repeats it once as the broadcaster: six calls at most, five lifted, the line true", async () => {
    await freshTarget();
    sent.length = 0;
    const u = batch();
    for (let i = 1; i <= 8; i++) {
      await pool.query(`INSERT INTO site.platform_mod_actions (action, platform, performed_by, target_id, ok, status, platform_ref, batch_id) VALUES ('ban', 'youtube', $1, $2, true, 200, $3, $4)`,
        [MOD, TARGET, `standin-ref-f${i}`, batch()]);
    }
    S.answer = (x) => x.auth === `Bearer tok-${MODS_OWN.youtube}` ? { status: 403 } : { status: 204 };
    try {
      await unbanOnYouTube(MOD, TARGET, u);
      const lifts = sent.filter((x) => x.method === "DELETE");
      assert.equal(lifts.length, YOUTUBE_MAX_LIFTS + 1, `a press made ${lifts.length} calls`);
      assert.equal(lifts.filter((x) => x.auth === `Bearer tok-${MODS_OWN.youtube}`).length, 1, "the moderator's own link is tried once");
      assert.equal(new Set(lifts.filter((x) => x.auth === `Bearer tok-${CHANNEL.youtube}`).map((x) => x.path)).size, YOUTUBE_MAX_LIFTS, "five ids lifted as the broadcaster");
      assert.equal(propagationLine(outcomesOf(await rows(u))), "YouTube: 5 lifted, more left");
    } finally { S.answer = () => ({ status: 204 }); await clearBans(); }
  });

  // Task 113a round 2 (the re-review's low): Remove the rest is offered exactly while the list can still
  // remove something — never after the list is gone (the 7-day prune), and not lost when a press is
  // refused after the list was made; a refused FIRST press keeps no list and offers nothing.
  await t.test("task 113a round 2: Remove the rest follows the list: gone after its 7 days, kept through a refused press, never made by a refused first press", async () => {
    await freshTarget();
    const deletes = () => sent.filter((x) => x.method === "DELETE");
    const listed = async (b: string) => (await pool.query(`SELECT count(*)::int AS n FROM site.platform_purge_items WHERE batch_id = $1::uuid`, [b])).rows[0].n;
    await pool.query(`UPDATE site.platform_purge_calls SET at = now() - interval '2 days' WHERE message_id LIKE 'LCC.standin%'`);
    S.answer = () => ({ status: 204 });
    try {
      // (a) Could not be asked, then the list passes its 7 days and the next purge's queueing prunes it.
      const b = batch();
      S.live = "unavailable";
      await purgeOnYouTube(MOD, TARGET, ["LCC.standin-old-1", "LCC.standin-old-2"], b);
      assert.deepEqual(restOf!(await rows(b)), ["youtube"], "vacuity: offered");
      await pool.query(`UPDATE site.platform_purge_items SET created_at = now() - interval '8 days' WHERE batch_id = $1::uuid`, [b]);
      S.live = "live";
      await purgeOnYouTube(MOD, TARGET, ["LCC.standin-new-1"], batch());
      assert.equal(await listed(b), 0, "vacuity: the old list was pruned");
      let r = await rows(b);
      assert.deepEqual(restOf!(r), [], "Remove the rest offered for a list that no longer exists");
      assert.equal(propagationLine(outcomesOf(r)), "YouTube: could not (older than 7 days)");
      // Task 113a round 3 (the re-review's low G): the closing line is the system's, never a
      // moderator's who did nothing then (their history holds only what they pressed).
      assert.deepEqual((await pool.query(`SELECT performed_by FROM site.platform_mod_actions WHERE batch_id = $1::uuid AND detail = 'list_expired'`, [b])).rows, [{ performed_by: "system" }]);
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.platform_mod_actions WHERE batch_id = $1::uuid AND performed_by = $2`, [b, MOD])).rows[0].n, 1, "only the press the moderator made");
      // (b) A first press whose permission is refused: no list is kept, nothing is offered.
      const b3 = batch();
      S.noToken = true;
      sent.length = 0;
      await purgeOnYouTube(MOD, TARGET, ["LCC.standin-refused-1", "LCC.standin-refused-2"], b3);
      assert.equal(deletes().length, 0);
      assert.equal(await listed(b3), 0, "a list was kept that nothing offers");
      r = await rows(b3);
      assert.deepEqual(restOf!(r), []);
      assert.match(propagationLine(outcomesOf(r)), /^YouTube: could not \(/);
      // (c) A later press refused: the list stays, and so does Remove the rest; once a press can
      //     act, it removes the rest.
      S.noToken = false;
      const ids = Array.from({ length: 30 }, (_, i) => `LCC.standin-later-refused-${String(i).padStart(2, "0")}`);
      const b4 = batch();
      sent.length = 0;
      await purgeOnYouTube(MOD, TARGET, ids, b4);
      assert.equal(deletes().length, 25, "vacuity: 25 removed");
      S.noToken = true;
      await purgeWork.continuePurge!(MOD, b4, "youtube");
      r = await rows(b4);
      assert.match(propagationLine(outcomesOf(r)), /^YouTube: could not \(/, "vacuity: the press was refused");
      assert.deepEqual(restOf!(r), ["youtube"], "the kept list lost its button");
      S.noToken = false;
      sent.length = 0;
      await purgeWork.continuePurge!(MOD, b4, "youtube");
      assert.equal(deletes().length, 5);
      assert.deepEqual(restOf!(await rows(b4)), []);
    } finally {
      S.live = "live"; S.noToken = false;
      await pool.query(`DELETE FROM site.platform_purge_items WHERE target_id = $1`, [TARGET]);
      await pool.query(`DELETE FROM site.platform_purge_calls WHERE message_id LIKE 'LCC.standin%'`);
    }
  });

  await t.test("YouTube could not be asked: told apart from not live", async () => {
    sent.length = 0;
    S.live = "unavailable";
    const b = batch();
    await banOnYouTube(MOD, TARGET, null, b);
    const o = outcomesOf(await rows(b));
    assert.equal(o[0]!.state, "failed");
    assert.match(o[0]!.reason ?? "", /YouTube could not be asked/);
    assert.equal(o[0]!.retryable, true);
    S.live = "live";
  });
});
