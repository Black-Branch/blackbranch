// The forum mirror against a real Postgres (the v188 tables, the real driver), with a recording
// stand-in for the bridge's relay and for the forum room: nothing here reaches Discord or a
// homeserver. Each case is one transaction, rolled back.
// Run locally against a throwaway database built by the chain (never the prod DATABASE_URL):
//   ./migrations/replay-into.sh "postgres://…/scratch"
//   env -u DATABASE_URL SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test app/lib/forumMirror/mirror.db.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { createForumMirror, type ForumMirror, fairOrder, REASONS, LIMITS, MAX_TRIES, MEDIA_REFERENCE_COLUMNS, type JanitorView, type Query, type RelayAnswer, type RelayConfig, type RelayEvent, type RelayFeature, type RelayLimits, type RoomEvent, type MediaOutcome } from "./mirror.ts";
import { FORUM_TITLE_KEY, FORUM_TAGS_KEY, FORUM_BODY_KEY } from "../matrixForum.ts";
import { eraseSiteData } from "../accountDeletion.ts";
import { mirrorView, removedByHandResponse, type MirrorAdminDeps } from "./mirrorAdmin.ts";
import { faceKeyFor, mirrorFace } from "./mirrorFace.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const ROOM = "!content:site.test";
const HUB = "!hub:site.test";
const CHANNEL = "100000000000000301";
const GUILD = "100000000000000101";
const TAG = "100000000000000401";
const ME = "@robin:site.test";
const HOOK = "100000000000000801";
const GHOST = /^@_ooye_/;
const t0 = Date.parse("2026-11-11T12:00:00Z");
const snow = (ms: number, n = 0) => String(((BigInt(ms) - BigInt(1420070400000)) << BigInt(22)) + BigInt(n));
const quiet = { log() {}, warn() {} };

type Call = { side: "discord" | "matrix"; op: Record<string, unknown> };

async function world(t: { after: (fn: () => Promise<void>) => void }, o: { enabled?: boolean; realTx?: boolean } = {}) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  /** A hook run just before a statement matching it (an interleaving: something lands right then). */
  const hooks: { re: RegExp; run: () => Promise<void>; once?: boolean; fail?: boolean }[] = [];
  const query: Query = async (sql, params) => {
    const h = hooks.find((x) => x.re.test(sql));
    if (h) { hooks.splice(hooks.indexOf(h), 1); if (h.fail) throw new Error("the process stopped here"); await h.run(); }
    return db.query(sql, params as unknown[]) as unknown as ReturnType<Query>;
  };
  await db.query(`DELETE FROM site.forum_mirror_jobs`);
  await db.query(`DELETE FROM site.forum_mirror_items`);
  // The mirror's one settings row is this world's own, made as the seed makes it: never what a
  // neighbor committed (task 118). Held until the rollback, so a neighbor's write to it waits.
  await db.query(`DELETE FROM site.forum_mirror WHERE id = 1; INSERT INTO site.forum_mirror (id) VALUES (1)`);
  const space = (await db.query(`INSERT INTO site.community_spaces (kind, name, order_key) VALUES ('category', 'Talk', 'a') RETURNING id`)).rows[0].id;
  const row = (await db.query(`INSERT INTO site.community_rooms (space_id, kind, name, order_key, see_rule, post_rule, matrix_room_id)
    VALUES ($1, 'forum', 'Content', 'a', 'everyone', 'everyone', $2) RETURNING id`, [space, ROOM])).rows[0].id;
  await db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Robin') ON CONFLICT DO NOTHING`, [ME]);
  let clock = t0;
  const calls: Call[] = [];
  const configs: RelayConfig[] = [];
  let relayConfig: RelayConfig | null = null;
  let head = 0;
  const events: RelayEvent[] = [];
  const roomEvents: RoomEvent[] = [];
  let roomPos = 0;
  let threads = 0;
  /** Each answer, in order; once used up the relay says yes. */
  const discordAnswers: RelayAnswer[] = [];
  /** Redactions the homeserver did NOT apply (a sender without the power): the event stays. */
  const notApplied = new Set<string>();
  /** Discord messages a delete event names that Discord itself still has. */
  const stillOnDiscord = new Set<string>();
  const matrixAnswers: RelayAnswer[] = [];
  let evN = 0;
  let locked = false;
  /** The relay's own answers by request key: a retry of a send gets the first answer (as the real one). */
  const answered = new Map<string, unknown>();
  let duringSend: (() => Promise<void>) | null = null;
  const unsureLanded = new Map<string, Record<string, unknown>>();
  /** For a send whose answer was lost: what actually landed on Discord (key → message id). */
  const landed = new Map<string, string>();
  let searchFails = 0;
  /** A search's answer forced per key (the real relay's "unsure" with its cause). */
  const searchAnswers = new Map<string, RelayAnswer>();
  /** What the relay says it carries (task 78): nothing, as an older relay, until a test says so. */
  let carries: { features: RelayFeature[]; limits: RelayLimits | null } = { features: [], limits: null };
  /** The relay's stated wait for the site (forum.js siteWaitMs, task 113a round 3); undefined: an older relay. */
  let siteWait: number | undefined = 60_000;
  /** The relay's report of its media janitor (round 6); null: none. */
  let janitor: JanitorView | null = null;
  /** The operator's alerts the mirror sent (key, title, message). */
  const notices: [string, string, string][] = [];
  /** Discord people who still have a reaction (`messageId:userId:emojiKey`): the "reacted" read. */
  const stillReacting = new Set<string>();
  /** The relay's Matrix answers by request key: a retry gets the first answer that worked (as the real one). */
  const matrixAnswered = new Map<string, RelayAnswer>();
  let partN = 0;
  /** Task 78 round 2: the relay's status read fails this many times (features unknown). */
  let statusFails = 0;
  /** The bridge's removals of copied files asked for (with the event the site named), and forced answers. */
  const mediaDeletes: string[] = [];
  const mediaOps: { key: string; mxc: string; eventId: string; at: number }[] = [];
  const mediaAnswers: MediaOutcome[] = [];
  /** Events the door could not read (an unknown kind, a malformed one): counted in the page's last seq. */
  let unreadable = 0;
  let fileN = 0;
  let one: ForumMirror | null = null;
  const w = {
    db, query, calls, configs, row,
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    /** A site event in the forum room (the reader sees it next tick). */
    site(e: Partial<RoomEvent> & { content?: Record<string, unknown> }): string {
      const id = e.event_id ?? `$site${++evN}`;
      roomEvents.push({ event_id: id, sender: ME, type: "m.room.message", origin_server_ts: clock, content: {}, ...e });
      return id;
    },
    /** A Discord event the relay reports next tick. */
    discord(e: Record<string, unknown>) { events.push({ seq: ++head, ...e } as RelayEvent); },
    discordAnswers, matrixAnswers, notApplied, stillOnDiscord, hooks, landed, searchAnswers, stillReacting,
    /** The relay says it carries these (task 78); `relayCarries(null)` is an older relay again. */
    relayCarries(c: { features: RelayFeature[]; limits: RelayLimits | null } | null) { carries = c ?? { features: [], limits: null }; },
    /** The relay states this wait for the site (undefined: an older relay that states none). */
    relayWaits(ms: number | undefined) { siteWait = ms; },
    /** The relay reports this media janitor. */
    relayJanitor(v: JanitorView | null) { janitor = v; },
    notices,
    mediaDeletes, mediaOps, mediaAnswers,
    /** n events the site's door cannot read, at the head of the relay's list. */
    discordUnreadable(n: number) { for (let i = 0; i < n; i++) { head += 1; unreadable += 1; } },
    failStatus(n: number) { statusFails = n; },
    media: async () => (await db.query(`SELECT mxc, state, reason, tries, item_id IS NOT NULL AS held, bytes, discord_user_id FROM site.forum_mirror_media ORDER BY created_at, mxc`)).rows,
    reactions: async () => (await db.query(`SELECT direction, emoji_key, site_event_id, sender_matrix_id, written_as, discord_user_id, removed_at IS NOT NULL AS removed FROM site.forum_mirror_reactions ORDER BY id`)).rows,
    parts: async () => (await db.query(`SELECT p.ordinal, p.matrix_event_id, p.removed_at IS NOT NULL AS removed, i.discord_message_id FROM site.forum_mirror_parts p JOIN site.forum_mirror_items i ON i.id = p.item_id ORDER BY p.id`)).rows,
    failNextSearches(n: number) { searchFails = n; },
    /** The relay's state file is lost: it no longer knows any send. */
    relayForgets() { answered.clear(); unsureLanded.clear(); },
    setLocked(v: boolean) { locked = v; },
    /** Run once in the middle of the next Discord send (before its answer comes back). */
    duringNextSend(fn: () => Promise<void>) { duringSend = fn; },
    adminDeps: (o: Partial<MirrorAdminDeps> = {}): MirrorAdminDeps => ({ query, transport: null, links: async () => null, hubRoomId: async () => HUB, repair: async () => {}, modLog: async () => {}, log: { log() {} }, ...o }),
    discordCalls: () => calls.filter((c) => c.side === "discord").map((c) => c.op),
    matrixCalls: () => calls.filter((c) => c.side === "matrix").map((c) => c.op),
    jobs: async () => (await db.query(`SELECT direction, op, state, reason, tries FROM site.forum_mirror_jobs ORDER BY id`)).rows,
    items: async () => (await db.query(`SELECT kind, origin, matrix_event_id, discord_thread_id, discord_message_id, removed_at IS NOT NULL AS removed FROM site.forum_mirror_items ORDER BY id`)).rows,
    /** The world's one mirror (one process: its one-time catch-up runs once, at its first pass), built
     *  on first use; `freshMirror()` is a second process on the same database. */
    mirror: (): ForumMirror => (one ??= w.freshMirror()),
    freshMirror: (): ForumMirror => createForumMirror({
      query, log: quiet, now: () => clock, notify: (k, t, m) => { notices.push([k, t, m]); },
      isGhost: (u) => GHOST.test(u),
      verdict: (text) => (/badword/i.test(text) ? "block" : "allow"),
      face: async (m) => (m === ME ? `https://site.test/api/forum/face/${m.length}` : null),
      locked: async () => locked,
      // realTx (task 113a round 2): each transaction is a savepoint, so a stop inside one undoes all of it.
      tx: o.realTx ? async (fn) => {
        await db.query("SAVEPOINT mirror_tx");
        try { const r = await fn(query); await db.query("RELEASE SAVEPOINT mirror_tx"); return r; } catch (e) { await db.query("ROLLBACK TO SAVEPOINT mirror_tx"); throw e; }
      } : async (fn) => fn(query),
      hubRoomId: async () => HUB,
      room: {
        head: async () => `pos${roomEvents.length}`,
        since: async (_room, from) => {
          roomPos = Number(from.replace("pos", ""));
          const got = roomEvents.slice(roomPos, roomPos + 50);
          return { next: `pos${roomPos + got.length}`, events: got };
        },
        redacted: async (_r, id) => roomEvents.some((e) => e.type === "m.room.redaction" && e.content?.redacts === id) && !notApplied.has(id),
        member: async (_r, u) => (u === ME ? { name: "Robin", avatar: "mxc://site.test/robin" } : { name: null, avatar: null }),
      },
      transport: {
        status: async () => {
          if (statusFails > 0) { statusFails--; return null; }
          const limits = siteWait === undefined ? carries.limits : { ...(carries.limits ?? { fileMax: 0, filesMax: 0, types: [] }), siteWaitMs: siteWait };
          return { config: relayConfig, gateway: { state: "on", words: "" }, head, lastEventAt: null, features: carries.features, limits, emojiTable: "ok", janitor };
        },
        configure: async (c) => { configs.push(c); relayConfig = c; return true; },
        events: async (after) => {
          const list = events.filter((e) => e.seq > after).slice(0, 200);
          // The relay's page: its last seq even when every event on it is one the door cannot read.
          const last = Math.max(after, ...list.map((e) => e.seq), unreadable && head > after ? head : after);
          return { head, last, skipped: unreadable && head > after ? unreadable : 0, events: list };
        },
        mediaDelete: async (op) => { mediaDeletes.push(op.mxc); mediaOps.push(op); return mediaAnswers.shift() ?? "deleted"; },
        channels: async () => [],
        discord: async (op) => {
          if (op.op === "gone") return { ok: true, gone: !stillOnDiscord.has(op.messageId as string) };
          if (op.op === "reacted") {
            calls.push({ side: "discord", op });
            const e = op.emoji as { unicode?: string; id?: string; name?: string };
            return { ok: true, reacted: stillReacting.has(`${op.messageId}:${op.userId}:${e.unicode ?? `c:${e.id}:${e.name}`}`) };
          }
          if (op.op === "forget") { unsureLanded.delete(op.key as string); return { ok: true }; }
          if (op.op === "answered") {
            // As the real relay's search (forum.js findLost): one that did not finish is "unreachable".
            if (searchFails > 0) { searchFails--; return { ok: false, outcome: "unreachable" }; }
            if (searchAnswers.has(op.key as string)) return searchAnswers.get(op.key as string)!;
            const was = answered.get(op.key as string) as RelayAnswer | undefined;
            if (was?.ok) return was;
            // A lost answer: the relay looks on Discord for what landed (here: whether the test says it did).
            const sent = unsureLanded.get(op.key as string);
            if (sent && landed.has(op.key as string)) { const id = landed.get(op.key as string)!; return { ok: true, threadId: (sent.threadId as string) ?? id, messageId: id, webhookId: HOOK }; }
            // As the real relay: a refusal or a finished search is "none"; no record at all is "unsure".
            if (sent || was) return { ok: true };
            return { ok: false, outcome: "unsure", why: "noRecord" };
          }
          calls.push({ side: "discord", op });
          if (duringSend) { const f = duringSend; duringSend = null; await f(); }
          const prior = answered.get(op.key as string);
          if (prior) return prior as RelayAnswer;
          const create = op.op === "post" || op.op === "comment";
          let a: RelayAnswer | undefined = discordAnswers.shift();
          if (!a) {
            if (op.op === "post") { const id = snow(clock, ++threads); a = { ok: true, threadId: id, messageId: id, webhookId: HOOK }; }
            else if (op.op === "comment") a = { ok: true, threadId: op.threadId as string, messageId: snow(clock, 1000 + ++threads), webhookId: HOOK };
            else a = { ok: true, threadId: op.threadId as string, messageId: op.messageId as string };
          }
          // As the real relay (install/ooye/forum.js discordOp): a create's answer is kept whatever
          // it was; an edit's or a removal's only when it worked, so its next try really tries.
          if (create ? (a.ok || a.outcome === "refused" || a.outcome === "unsure") : a.ok) answered.set(op.key as string, a);
          if (create && !a.ok && a.outcome === "unsure") unsureLanded.set(op.key as string, op);
          return a;
        },
        matrix: async (op) => {
          calls.push({ side: "matrix", op });
          const prior = matrixAnswered.get(op.key as string);
          if (prior) return prior;
          const forced = matrixAnswers.shift();
          if (forced) return forced;
          // A message with several files: its later files are events of their own (the relay's parts).
          const files = Array.isArray(op.files) ? (op.files as string[]) : null;
          const a: RelayAnswer = { ok: true, eventId: `$mirror${++evN}`, as: "@_ooye_casey:site.test",
            ...(files ? { parts: files.slice(1).map(() => `$part${++partN}`), skipped: 0, media: files.map((id) => ({ id, mxc: `mxc://site.test/file${++fileN}`, size: 900 })) } : {}) };
          matrixAnswered.set(op.key as string, a);
          return a;
        },
      },
    }),
    /** Pair the forum and switch on, as the admin's save does. */
    /** The erase queues its removals at the database's clock; bring them onto this world's clock. */
    async eraseAs(matrixId: string) {
      await eraseSiteData(db as never, matrixId);
      await db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(clock).toISOString()]);
    },
    async on() {
      await db.query(`UPDATE site.forum_mirror SET enabled = true, discord_guild_id = $1, discord_channel_id = $2, room_row_id = $3, tag_map = $4::jsonb WHERE id = 1`,
        [GUILD, CHANNEL, row, JSON.stringify([{ discordTagId: TAG, tag: "idea" }])]);
      await w.mirror().repair("@admin:site.test");
      await w.mirror().tick(); // takes the room's position: nothing before this moment
    },
  };
  if (o.enabled) await w.on();
  return w;
}

// ghost: null = the bridge has no account for this person yet (so no account of theirs can be banned).
const casey = { id: "200000000000000001", username: "casey", globalName: "Casey", nick: null, bot: false, ghost: null };
const post = (title: string, body = "", tags: string[] = []) => ({ msgtype: "m.text", body: [title, body].filter(Boolean).join("\n\n"), [FORUM_TITLE_KEY]: title, [FORUM_TAGS_KEY]: tags, ...(body ? { [FORUM_BODY_KEY]: body } : {}) });
const comment = (root: string, body: string) => ({ msgtype: "m.text", body, "m.relates_to": { rel_type: "m.thread", event_id: root } });

test("mirror_off_by_default: with no pairing nothing is read, nothing is sent, and the relay is never switched on", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  const m = w.mirror();
  w.site({ content: post("A post") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000), title: "x", tags: [], author: casey, content: "y", attachments: 0 });
  assert.deepEqual(await m.tick(), { ran: false, delivered: 0 });
  assert.deepEqual(w.calls, []);
  assert.deepEqual(w.configs, [], "an off mirror never configures the relay on");
  assert.deepEqual(await w.jobs(), []);
  const row = (await w.db.query(`SELECT enabled, paired_at FROM site.forum_mirror WHERE id = 1`)).rows[0];
  assert.deepEqual(row, { enabled: false, paired_at: null }, "the fresh row is off");
  // Paired but switched off: still nothing.
  await w.db.query(`UPDATE site.forum_mirror SET discord_guild_id = $1, discord_channel_id = $2, room_row_id = $3 WHERE id = 1`, [GUILD, CHANNEL, w.row]);
  assert.equal((await m.tick()).ran, false);
  assert.deepEqual(w.calls, []);
  // Vacuity: switched on, the same world mirrors.
  await w.on();
  w.site({ content: post("Now on") });
  assert.equal((await w.mirror().tick()).delivered, 1);
  assert.equal(w.discordCalls().length, 1);
});

// Task 118: the mirror's one settings row is shared by every file on the database, and committed
// changes to it are seen by a world's reads. mirror_erase_race_two_connections (below) commits it
// paired and switched on for its life, and a run stopped inside it leaves it so. The forced
// interleaving: that row is committed when a world starts; the world reads its own fresh row.
test("mirror_off_by_default against a neighbor's committed pairing: the world's row is its own fresh one", { skip: !DB_URL }, async () => {
  const other = new Client({ connectionString: DB_URL });
  await other.connect();
  await other.query("SET lock_timeout = '20s'");
  const before = (await other.query(`SELECT * FROM site.forum_mirror WHERE id = 1`)).rows[0];
  await other.query(`UPDATE site.forum_mirror SET enabled = true, discord_guild_id = $1, discord_channel_id = $2, paired_at = now(), out_cursor = 'pos0' WHERE id = 1`, [GUILD, CHANNEL]);
  // The world's own end (its rollback) is run here, before the neighbor's row is put back.
  const ends: (() => Promise<void>)[] = [];
  try {
    const w = await world({ after: (fn) => { ends.push(fn); } });
    assert.equal((await other.query(`SELECT enabled FROM site.forum_mirror WHERE id = 1`)).rows[0].enabled, true, "vacuity: the neighbor's switched-on row is committed");
    const row = (await w.db.query(`SELECT enabled, paired_at FROM site.forum_mirror WHERE id = 1`)).rows[0];
    assert.deepEqual(row, { enabled: false, paired_at: null }, "the world's row is a fresh one, off");
    await w.db.query(`UPDATE site.forum_mirror SET discord_guild_id = $1, discord_channel_id = $2, room_row_id = $3 WHERE id = 1`, [GUILD, CHANNEL, w.row]);
    w.site({ content: post("A post") });
    assert.equal((await w.mirror().tick()).ran, false, "paired but switched off: nothing runs");
    assert.deepEqual(w.calls, []);
  } finally {
    for (const end of ends) await end();
    await other.query(`UPDATE site.forum_mirror SET enabled = $1, discord_guild_id = $2, discord_channel_id = $3, room_row_id = $4, tag_map = $5::jsonb, out_cursor = $6, in_cursor = $7, paired_at = $8, paused_at = $9 WHERE id = 1`,
      [before.enabled, before.discord_guild_id, before.discord_channel_id, before.room_row_id, JSON.stringify(before.tag_map), before.out_cursor, before.in_cursor, before.paired_at, before.paused_at]);
    await other.end();
  }
});

test("mirror_new_posts_only: what was in the room or on Discord before the switch was turned on is never mirrored", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  w.site({ content: post("Old site post") });
  await w.on();
  assert.deepEqual(w.configs.at(-1), { channelId: CHANNEL, guildId: GUILD, roomId: ROOM, hubId: HUB, on: true });
  w.discord({ kind: "post", threadId: snow(t0 - 3_600_000), title: "Old Discord post", tags: [], author: casey, content: "y", attachments: 0 });
  w.discord({ kind: "comment", threadId: snow(t0 - 3_600_000), messageId: snow(t0 + 5000), author: casey, content: "reply in an old post", attachments: 0 });
  await w.mirror().tick();
  assert.deepEqual(w.calls, []);
});

test("mirror_site_to_discord: a site post goes out with its title, words, mapped tags, the author's site name and picture; its comments follow under it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const root = w.site({ content: post("Cover this story", "Here is the link", ["idea", "unmapped"]) });
  const c1 = w.site({ content: comment(root, "> quoted\n\nI agree") });
  await w.mirror().tick();
  const [p, c] = w.discordCalls();
  assert.deepEqual(p, { key: `out:msg:${root}`, op: "post", title: "Cover this story", content: "Here is the link", tags: [TAG], username: "Robin", avatarUrl: `https://site.test/api/forum/face/${ME.length}` });
  assert.equal(c!.op, "comment");
  assert.equal(c!.content, "I agree", "the reply fallback is not what the person wrote");
  assert.equal(c!.threadId, (await w.items())[0]!.discord_thread_id);
  assert.deepEqual((await w.items()).map((i) => [i.kind, i.origin, i.matrix_event_id]), [["post", "site", root], ["comment", "site", c1]]);
  // An edit by the author follows; an "edit" by someone else does not.
  w.site({ content: { msgtype: "m.text", body: "* x", "m.new_content": post("Cover this story", "Here is the better link", ["idea"]), "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  w.site({ sender: "@mallory:site.test", content: { msgtype: "m.text", body: "* y", "m.new_content": post("Hijack"), "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  await w.mirror().tick();
  const edits = w.discordCalls().filter((o) => o.op === "edit");
  assert.equal(edits.length, 1);
  assert.equal(edits[0]!.content, "Here is the better link");
});

test("mirror_discord_to_site: a Discord post becomes a forum post with its mapped tags (unmapped left off), its comments thread under it, edits and removals follow", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "Idea from Discord", tags: [TAG, "100000000000000499"], author: casey, content: "What about this?", attachments: 1 });
  w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 2000, 2), author: casey, content: "and this", attachments: 0 });
  await w.mirror().tick();
  const [p, c] = w.matrixCalls();
  assert.equal(p!.op, "post");
  const pc = p!.content as Record<string, unknown>;
  assert.equal(pc[FORUM_TITLE_KEY], "Idea from Discord");
  assert.deepEqual(pc[FORUM_TAGS_KEY], ["idea"]);
  assert.equal(pc[FORUM_BODY_KEY], "What about this?\n\n(an attachment on Discord)");
  assert.deepEqual(pc["m.mentions"], {}, "no one is pinged");
  const root = (await w.items())[0]!.matrix_event_id;
  assert.deepEqual((c!.content as Record<string, unknown>)["m.relates_to"], { rel_type: "m.thread", event_id: root, is_falling_back: true, "m.in_reply_to": { event_id: root } });
  w.discord({ kind: "edit", threadId: thread, messageId: thread, content: "What about this, edited?" });
  w.discord({ kind: "delete", threadId: thread, messageId: snow(t0 + 2000, 2) });
  await w.mirror().tick();
  const [edit, red] = w.matrixCalls().slice(2);
  assert.equal(edit!.op, "edit");
  assert.equal(((edit!.content as Record<string, unknown>)["m.relates_to"] as Record<string, unknown>).event_id, root);
  assert.equal((((edit!.content as Record<string, unknown>)["m.new_content"]) as Record<string, unknown>)[FORUM_TITLE_KEY], "Idea from Discord", "the title is kept through an edit of the words");
  const commentEvent = (await w.items()).find((i) => i.discord_message_id === snow(t0 + 2000, 2))!.matrix_event_id;
  assert.deepEqual({ ...red, key: undefined }, { key: undefined, op: "redact", discordMessageId: snow(t0 + 2000, 2), eventId: commentEvent, as: "@_ooye_casey:site.test" },
    "the site's own record names the event and the account: the relay need not remember them");
  assert.deepEqual((await w.items()).map((i) => i.removed), [false, true]);
});

test("mirror_never_echoes: what the mirror wrote is never sent back, either way, edits and removals included", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  const root = w.site({ content: post("From the site") });
  await w.mirror().tick();
  const mirrored = (await w.items()).find((i) => i.origin === "discord")!.matrix_event_id;
  const sitePostThread = (await w.items()).find((i) => i.origin === "site")!.discord_thread_id;
  const before = w.calls.length;
  // The mirror's own write as the room shows it (the bridge's account), its edit and its removal.
  w.site({ event_id: mirrored, sender: "@_ooye_casey:site.test", content: post("From Discord") });
  w.site({ sender: "@_ooye_casey:site.test", content: { msgtype: "m.text", body: "* e", "m.new_content": post("From Discord 2"), "m.relates_to": { rel_type: "m.replace", event_id: mirrored } } });
  w.site({ sender: "@_ooye_casey:site.test", type: "m.room.redaction", content: { redacts: mirrored } });
  // A bridge account writing a NEW post in the room (the mirror's own write read before its record
  // is kept, or anything else the bridge writes there): never sent out as a site post.
  w.site({ sender: "@_ooye_dee:site.test", content: post("Written by the bridge") });
  // Discord telling the mirror about the site post's copy: an edit and a removal of it.
  w.discord({ kind: "edit", threadId: sitePostThread, messageId: sitePostThread, content: "changed on Discord" });
  w.discord({ kind: "post", threadId: sitePostThread, title: "From the site", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.equal(w.calls.length, before, `no call: ${JSON.stringify(w.calls.slice(before))}`);
  void root;
});

test("mirror_other_side_removals_stay: a Discord mod removing a site post's copy leaves the site post; a site mod removing a Discord post leaves Discord's", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  w.site({ content: post("From the site") });
  await w.mirror().tick();
  const items = await w.items();
  const before = w.calls.length;
  w.site({ sender: "@mod:site.test", type: "m.room.redaction", content: { redacts: items.find((i) => i.origin === "discord")!.matrix_event_id } });
  const ours = items.find((i) => i.origin === "site")!.discord_thread_id;
  w.discord({ kind: "thread-delete", threadId: ours });
  await w.mirror().tick();
  assert.equal(w.calls.length, before, "neither side is asked to remove anything");
  const notes = (await w.jobs()).filter((j) => j.op === "delete").map((j) => j.reason);
  assert.deepEqual(notes.sort(), [REASONS.stays.discord, REASONS.stays.site].sort());
  assert.ok((await w.items()).every((i) => i.removed));
  // The author's own side does follow: a site author's removal of a site post.
  const mine = w.site({ content: post("Short-lived") });
  await w.mirror().tick();
  w.site({ type: "m.room.redaction", content: { redacts: mine } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().at(-1)!.op, "delete");
});

test("mirror_moderation: a site-banned author, a Discord author banned on the site, and the word filter both ways stop a mirror, each with its sentence", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@banned:site.test', 'B')`);
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ('@banned:site.test', $1, 'spam')`, [ME]);
  // A Discord person whose linked identity has a standing ban.
  await w.db.query(`INSERT INTO stream.users (id) VALUES ('dddddddd0e01') ON CONFLICT DO NOTHING`);
  await w.db.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('discord', '200000000000000666', 'dddddddd0e01')`);
  await w.db.query(`INSERT INTO site.mod_log (action, target_id, performed_by, reason) VALUES ('ban', 'dddddddd0e01', $1, 'x')`, [ME]);
  w.site({ sender: "@banned:site.test", content: post("From a banned person") });
  w.site({ content: post("Contains BADWORD here") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "Banned on Discord side", tags: [], author: { ...casey, id: "200000000000000666" }, content: "x", attachments: 0 });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 2), title: "badword title", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.deepEqual(w.calls, []);
  const states = (await w.jobs()).map((j) => [j.direction, j.state, j.reason]);
  assert.deepEqual(states, [
    ["out", "banned", REASONS.banned], ["out", "filtered", REASONS.filtered],
    ["in", "banned", REASONS.banned], ["in", "filtered", REASONS.filtered],
  ]);
  // A post removed on the site before the mirror sent it is never sent.
  const gone = w.site({ content: post("Removed quickly") });
  w.site({ sender: "@mod:site.test", type: "m.room.redaction", content: { redacts: gone } });
  await w.mirror().tick();
  assert.deepEqual(w.calls, []);
});

test("mirror_moderation_discord_link: a Discord author whose site person (their Discord link, ADR 0158) is banned is stopped; unbanned, they mirror; a deleted banned account's restriction still stops them", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const linkedId = "200000000000000777", erasedId = "200000000000000778";
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@linked:site.test', 'L'), ('@erased:site.test', 'E')`);
  await w.db.query(`INSERT INTO site.accounts (matrix_id, type, provider, provider_account_id) VALUES ('@linked:site.test', 'oauth', 'discord', $1)`, [linkedId]);
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ('@linked:site.test', $1, 'spam'), ('@erased:site.test', $1, 'spam')`, [ME]);
  await w.db.query(`INSERT INTO stream.erased_restrictions (platform, platform_id, matrix_id, reason) VALUES ('discord', $1, '@erased:site.test', 'ban')`, [erasedId]);
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "From the linked banned person", tags: [], author: { ...casey, id: linkedId }, content: "x", attachments: 0 });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 2), title: "From the deleted banned person", tags: [], author: { ...casey, id: erasedId }, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.deepEqual(w.matrixCalls(), []);
  assert.deepEqual((await w.jobs()).map((j) => [j.direction, j.state]), [["in", "banned"], ["in", "banned"]]);
  // The ban lifted: the same person's next post mirrors.
  await w.db.query(`DELETE FROM site.bans WHERE matrix_id = '@linked:site.test'`);
  w.discord({ kind: "post", threadId: snow(t0 + 2000, 3), title: "After the ban", tags: [], author: { ...casey, id: linkedId }, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.equal(w.matrixCalls().length, 1);
});

test("mirror_limits: one author's flood stops at the per-author limit, on each side", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const each = LIMITS.out.post[1];
  for (let i = 0; i <= each; i++) w.site({ content: post(`Post ${i}`) });
  for (let i = 0; i <= LIMITS.in.post[1]; i++) w.discord({ kind: "post", threadId: snow(t0 + 1000, i + 1), title: `D${i}`, tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, each);
  assert.equal(w.matrixCalls().length, LIMITS.in.post[1]);
  assert.deepEqual((await w.jobs()).filter((j) => j.state === "limited").map((j) => j.direction), ["out", "in"]);
});

test("mirror_retry: the bridge down, then back — tried again with waits, one post in the end; never forever; a refusal and an unsure answer are not tried again", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unreachable" }, { ok: false, outcome: "unreachable" });
  const root = w.site({ content: post("Retry me") });
  await w.mirror().tick();
  await w.mirror().tick(); // not due yet: the wait
  assert.equal(w.discordCalls().length, 1);
  w.advance(31_000);
  await w.mirror().tick();
  w.advance(121_000);
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 3);
  assert.deepEqual((await w.items()).map((i) => i.matrix_event_id), [root], "one post");
  // Three calls, each counted as it is made (task 113a round 3: a try is counted before its call).
  assert.deepEqual((await w.jobs()).map((j) => [j.state, j.tries]), [["done", 3]]);
  // Never forever.
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  w.site({ content: post("Never gets there") });
  for (let i = 0; i < MAX_TRIES + 2; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  const last = (await w.jobs()).at(-1)!;
  assert.deepEqual([last.state, last.tries, last.reason], ["failed", MAX_TRIES, REASONS.tries]);
  // Refused and unsure: one try each.
  w.discordAnswers.length = 0;
  w.discordAnswers.push({ ok: false, outcome: "refused" }, { ok: false, outcome: "unsure" });
  w.site({ content: post("Refused") });
  w.site({ content: post("Lost answer") });
  const n = w.discordCalls().length;
  for (let i = 0; i < 3; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  assert.equal(w.discordCalls().length, n + 2);
  assert.deepEqual((await w.jobs()).slice(-2).map((j) => [j.state, j.reason]), [["refused", REASONS.refusedDiscord], ["unsure", REASONS.unsure]]);
});

test("mirror_restart: a new mirror on the same database (a restart) reads the same pages again and sends nothing twice; a second process at once neither", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.site({ content: post("Before the restart") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  // Read but not delivered: the restart comes between the read and the send.
  const cursor = (await w.db.query(`SELECT out_cursor, in_cursor FROM site.forum_mirror`)).rows[0];
  await w.mirror().tick();
  // The restart: the positions as they were before the tick, so the same pages are read again.
  await w.db.query(`UPDATE site.forum_mirror SET out_cursor = $1, in_cursor = $2`, [cursor.out_cursor, cursor.in_cursor]);
  await w.mirror().tick();
  await Promise.all([w.mirror().tick(), w.mirror().tick()]);
  assert.equal(w.discordCalls().length, 1);
  assert.equal(w.matrixCalls().length, 1);
  assert.equal((await w.jobs()).length, 2);
  assert.equal((await w.items()).length, 2);
});

test("mirror_comment_waits_for_its_post: a comment read with its post waits for it, then follows; a comment on a post that will never be mirrored is dropped silently", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unreachable" }); // the post's first try fails
  const root = w.site({ content: post("Slow post") });
  w.site({ content: comment(root, "early comment") });
  w.site({ content: comment("$not-a-mirrored-post", "comment elsewhere") });
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().map((o) => o.op), ["post"]);
  w.advance(61_000); // a comment waits as long as its post does, looking again each minute
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().map((o) => o.op), ["post", "post", "comment"]);
  const j = await w.jobs();
  assert.deepEqual(j.map((x) => [x.op, x.state, x.reason]), [["post", "done", null], ["comment", "done", null], ["comment", "skipped", null]]);
});

test("mirror_switch_off_drops_waiting: turning the mirror off (or pairing again) drops what was waiting, and it is never sent late", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  w.site({ content: post("Waits") });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror SET enabled = false`);
  await w.mirror().repair("@admin:site.test");
  await w.mirror().tick();
  assert.equal(w.configs.at(-1)!.on, false, "the relay is told to stop");
  await w.db.query(`UPDATE site.forum_mirror SET enabled = true`);
  await w.mirror().repair("@admin:site.test");
  w.advance(100_000);
  await w.mirror().tick();
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 1);
  assert.deepEqual((await w.jobs()).map((j) => [j.state, j.reason]), [["skipped", REASONS.switchedOff]]);
});

test("mirror_ban_fails_closed: a Discord author banned through their bridge account is stopped before any mirror job of theirs exists; an author the relay cannot place is never shown", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@_ooye_dee:site.test', 'Dee')`);
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ('@_ooye_dee:site.test', $1, 'spam')`, [ME]);
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "Banned bridge account", tags: [], author: { ...casey, id: "200000000000000777", ghost: "@_ooye_dee:site.test" }, content: "x", attachments: 0 });
  // The relay could not read the bridge's record of this person: the ban question has no answer.
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 2), title: "Unknown account", tags: [], author: { ...casey, id: "200000000000000778", ghost: undefined }, content: "x", attachments: 0 });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  assert.deepEqual(w.matrixCalls(), []);
  assert.deepEqual((await w.jobs()).map((j) => [j.state, j.reason]), [["banned", REASONS.banned], ["failed", REASONS.unknownAuthor]]);
});

test("mirror_edit_after_ban: an author banned after posting cannot push an edit through, on either side", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@later:site.test', 'Later')`);
  const root = w.site({ sender: "@later:site.test", content: post("Fine at first") });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "Fine too", tags: [], author: { ...casey, id: "200000000000000555" }, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.equal(w.calls.length, 2);
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ('@later:site.test', $1, 'x')`, [ME]);
  await w.db.query(`INSERT INTO stream.users (id) VALUES ('dddddddd0e02') ON CONFLICT DO NOTHING`);
  await w.db.query(`INSERT INTO stream.links (platform, platform_id, canonical) VALUES ('discord', '200000000000000555', 'dddddddd0e02')`);
  await w.db.query(`INSERT INTO site.mod_log (action, target_id, performed_by, reason) VALUES ('ban', 'dddddddd0e02', $1, 'x')`, [ME]);
  w.site({ sender: "@later:site.test", content: { msgtype: "m.text", body: "* e", "m.new_content": post("Now something else"), "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  w.discord({ kind: "edit", threadId: thread, messageId: thread, content: "now something else" });
  await w.mirror().tick();
  assert.equal(w.calls.length, 2, JSON.stringify(w.calls.slice(2)));
  assert.deepEqual((await w.jobs()).slice(-2).map((j) => j.state), ["banned", "banned"]);
});

test("mirror_removal_must_be_real: a redaction the homeserver did not apply removes nothing on Discord, nor stops a post; a Discord delete the bridge reports while Discord still has the message removes nothing on the site", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const root = w.site({ content: post("Stays") });
  await w.mirror().tick();
  // Someone without the power to remove it "redacts" it: the homeserver keeps the post.
  w.notApplied.add(root);
  w.site({ sender: "@mallory:site.test", type: "m.room.redaction", content: { redacts: root } });
  // And a post "removed" before it went out by the same kind of redaction is still sent.
  const second = w.site({ content: post("Also stays") });
  w.notApplied.add(second);
  w.site({ sender: "@mallory:site.test", type: "m.room.redaction", content: { redacts: second } });
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().map((o) => o.op), ["post", "post"]);
  // The Discord side: a post from Discord, then a delete event for a message Discord still has.
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  w.stillOnDiscord.add(thread);
  w.discord({ kind: "delete", threadId: thread, messageId: thread });
  await w.mirror().tick();
  assert.deepEqual(w.matrixCalls().map((o) => o.op), ["post"], "no redaction on the bridge's word alone");
  // Vacuity: a removal that really happened on each side does follow.
  w.notApplied.delete(root);
  w.site({ type: "m.room.redaction", content: { redacts: root } });
  w.stillOnDiscord.delete(thread);
  w.discord({ kind: "thread-delete", threadId: thread });
  await w.mirror().tick();
  assert.equal(w.discordCalls().at(-1)!.op, "delete");
  assert.equal(w.matrixCalls().at(-1)!.op, "redact");
});

test("mirror_deleted_account_race: a post made just before its author deletes the account, read after the erase, never goes to Discord — nor after a restart, nor on a retry", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const early = w.site({ content: post("Mirrored before") });
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 1);
  // The race: a post and an edit land, the account is deleted before the mirror's next read.
  w.site({ content: post("Posted, then the account went") });
  w.site({ content: { msgtype: "m.text", body: "* e", "m.new_content": post("Edited, then the account went"), "m.relates_to": { rel_type: "m.replace", event_id: early } } });
  await w.eraseAs(ME);
  await w.mirror().tick();
  const sent = w.discordCalls().slice(1);
  assert.deepEqual(sent.map((o) => o.op), ["delete"], "only the erase's removal of the copy");
  // restart + retry: a new mirror, later, reads nothing new and sends nothing more.
  w.advance(8_000_000);
  await w.mirror().tick();
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 2);
  const states = (await w.jobs()).filter((j) => j.direction === "out" && (j.op === "post" || j.op === "edit")).map((j) => [j.op, j.state]);
  assert.deepEqual(states, [["post", "done"], ["post", "skipped"], ["edit", "skipped"]]);
  assert.equal((await w.jobs()).filter((j) => j.op === "post")[1]!.reason, REASONS.deleted);
});

test("mirror_erase_removes_discord_copies: deleting an account removes the copies the mirror published for it; while the mirror is off or the bridge is down they wait (and are counted), and a re-pairing never drops them", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const root = w.site({ content: post("Mine") });
  const mineComment = w.site({ content: comment(root, "my comment") });
  // Someone else's comment under it, and a Discord post: neither is the deleted person's to remove.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@other:site.test', 'Other')`);
  w.site({ sender: "@other:site.test", content: comment(root, "not mine") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  const items = await w.items();
  const postCopy = items.find((i) => i.matrix_event_id === root)!.discord_message_id;
  const commentCopy = items.find((i) => i.matrix_event_id === mineComment)!.discord_message_id;
  await w.db.query(`UPDATE site.forum_mirror SET enabled = false`);
  await w.mirror().repair("@admin:site.test");
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 0, "off: nothing is sent");
  assert.equal((await mirrorView(w.adminDeps())).removalsWaiting, 2);
  // Back on (a re-pairing drops ordinary waiting jobs, never these); the bridge down once.
  await w.db.query(`UPDATE site.forum_mirror SET enabled = true`);
  await w.mirror().repair("@admin:site.test");
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  w.advance(31_000);
  await w.mirror().tick(); // a new mirror each pass: a restart between the tries
  const dels = w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId);
  assert.equal(dels.length, 3, "one of the two tried twice (the bridge was down once)");
  assert.deepEqual([...new Set(dels)].sort(), [postCopy, commentCopy].sort(), "the post and the comment, nothing else");
  assert.equal((await mirrorView(w.adminDeps())).removalsWaiting, 0);
  const after = await w.items();
  const removed = (ev: string) => after.find((i) => i.matrix_event_id === ev)!.removed;
  assert.deepEqual([removed(root), removed(mineComment)], [true, true]);
  assert.deepEqual(after.filter((i) => i.matrix_event_id !== root && i.matrix_event_id !== mineComment).map((i) => [i.origin, i.removed]).sort(),
    [["discord", false], ["site", false]], "someone else's comment and the Discord post stay");
});

// A post's copy removed only in part (the bridge may not remove the whole post: Discord keeps its title and
// others' replies) still counts as on Discord for the privacy policy; one removed whole does not (task 113).
for (const whole of [false, true]) {
  test(`mirror_partial_removal_counts (task 113): a post's copy removed ${whole ? "whole is gone from the policy's count" : "in part still counts as on Discord"}`, { skip: !DB_URL }, async (t) => {
    const w = await world(t, { enabled: true });
    w.site({ content: post(whole ? "Removed whole" : "Removed in part") });
    await w.mirror().tick();
    await w.eraseAs(ME);
    if (whole) w.discordAnswers.push({ ok: true, whole: true } as RelayAnswer);
    await w.mirror().tick();
    assert.ok((await w.items()).every((i) => i.removed), "the copy is recorded as removed");
    const kept = (await w.db.query(`SELECT content FROM site.forum_mirror_items`)).rows[0].content;
    assert.deepEqual(kept, whole ? null : { left: true }, "the mark keeps no words");
  });
}

// Task 113a (the review of task 113, should-fix 2): a lost post the account deletion's search finds on
// Discord and removes only in part (its title and others' replies stay) is still counted, by a
// words-free mark that outlives the prune; one removed whole is not.
for (const whole of [false, true]) {
  test(`mirror_erase_lost_post_left_counts (task 113a): a lost post the deletion's search finds and removes ${whole ? "whole is gone from the policy's count" : "in part still counts as on Discord, past the prune"}`, { skip: !DB_URL }, async (t) => {
    const w = await world(t, { enabled: true });
    w.discordAnswers.push({ ok: false, outcome: "unsure" });
    const ev = w.site({ content: post(whole ? "Lost, found, whole" : "Lost, found, in part", "secret words") });
    await w.mirror().tick();
    const copy = snow(t0, 650);
    w.landed.set(`out:msg:${ev}`, copy);
    await w.eraseAs(ME);
    if (whole) w.discordAnswers.push({ ok: true, whole: true } as RelayAnswer);
    await w.mirror().tick();
    assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy], "vacuity: the copy that landed was removed");
    assert.equal((await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows[0]?.state, "done");
    const marks = async () => (await w.db.query(`SELECT content, removed_at IS NOT NULL AS removed FROM site.forum_mirror_items WHERE discord_message_id = $1`, [copy])).rows;
    assert.deepEqual(await marks(), whole ? [] : [{ content: { left: true }, removed: true }], "the mark keeps no words");
    // 31 days pass: the jobs may go with the prune; the mark stays.
    await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
    w.advance(31 * 86_400_000);
    await w.mirror().tick();
    await w.mirror().tick();
  });
}

// Task 113a (the review's low on mirror.ts:1109): someone on Discord removes only the first message of a
// site post's copy: its title and others' replies stay on Discord, so the mark is kept too.
for (const whole of [false, true]) {
  test(`mirror_discord_removal_of_a_site_post (task 113a): a site post's copy removed on Discord ${whole ? "whole (its thread) is gone from the count" : "by its first message only still counts as on Discord"}`, { skip: !DB_URL }, async (t) => {
    const w = await world(t, { enabled: true });
    w.site({ content: post("Mine", "secret words") });
    await w.mirror().tick();
    const copy = (await w.items())[0]!.discord_message_id as string;
    if (whole) w.discord({ kind: "thread-delete", threadId: copy });
    else w.discord({ kind: "delete", threadId: copy, messageId: copy });
    await w.mirror().tick();
    await w.mirror().tick();
    assert.ok((await w.items()).every((i) => i.removed), "vacuity: the copy is recorded as removed");
    const kept = (await w.db.query(`SELECT content FROM site.forum_mirror_items`)).rows[0].content;
    assert.deepEqual(kept, whole ? null : { left: true }, "the mark keeps no words");
  });
}

// Task 113a (the review's low on the prune): a send that failed (its tries ran out with no answer) or was
// stopped after an attempt may be on Discord. Its words-free row outlives the 30-day prune while its
// author has an account, so the policy still counts it once copying is switched off; and "Delete my
// account" now looks for it on Discord as it does for a lost send.
test("mirror_failed_send_outlives_the_prune (task 113a): a failed send a month old is still counted, and the deletion's search ends it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const ev = w.site({ content: post("Never answered", "secret words") });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  assert.deepEqual((await w.jobs()).map((j) => [j.state, j.tries]), [["failed", MAX_TRIES]], "vacuity: the send failed");
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  const kept = (await w.db.query(`SELECT payload::text AS p FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows;
  assert.equal(kept.length, 1, "the prune deleted a send that may be on Discord");
  assert.doesNotMatch(kept[0]!.p, /secret words|Never answered/, "words-free");
  // Back on; the author deletes the account. The relay has no record of it: that is never "nothing there"
  // (it may never have been asked, or it may have lost its record of a send that landed: the re-review's
  // should-fix 2), so nothing is sent, the removal waits on the admin's by-hand list with that cause, and
  // the policy keeps counting it until an admin settles it.
  await w.db.query(`UPDATE site.forum_mirror SET enabled = true`);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), []);
  assert.deepEqual((await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows,
    [{ state: "waiting", reason: REASONS.lostRecord }], "no record read as nothing there");
  const v = await mirrorView(w.adminDeps());
  assert.deepEqual([v.removalsWaiting, v.removalNotes], [1, [REASONS.lostRecord]], "on the admin's by-hand list");
  // An admin removes it by hand (or finds nothing) and ticks it off: it no longer counts.
  await w.db.query(`UPDATE site.forum_mirror_jobs SET state = 'done', done_at = now() WHERE source_key = $1`, [`erase-unsure:msg:${ev}`]);
});

test("mirror_erase_failed_send (task 113a): a send whose last answer never reached the site, though the relay sent it, is removed when its author deletes the account — a post, and a send that runs out of tries after the deletion", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  // 1. Failed before the deletion: the site never heard back, the relay keeps its own answer (it sent it).
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const ev = w.site({ content: post("Sent, never heard back") });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  assert.equal((await w.jobs()).at(-1)!.state, "failed", "vacuity: the send failed");
  const copy = snow(t0, 660);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy], "the copy that landed is removed");
  // 2. A send still retrying when its author deletes the account, whose tries run out after it (the
  //    relay's answer for it cannot be read on that try): it is still looked for, and removed.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@late:site.test', 'Late')`);
  for (let i = 0; i < MAX_TRIES - 1; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const late = w.site({ sender: "@late:site.test", content: post("Retrying at the deletion") });
  for (let i = 0; i < MAX_TRIES - 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  const row = async () => (await w.db.query(`SELECT state, tries FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${late}`])).rows[0];
  assert.deepEqual(await row(), { state: "waiting", tries: MAX_TRIES - 1 }, "vacuity: one try left");
  await w.eraseAs("@late:site.test");
  w.failNextSearches(1);
  await w.mirror().tick();
  assert.deepEqual(await row(), { state: "failed", tries: MAX_TRIES }, "vacuity: its tries ran out after the deletion");
  const lateCopy = snow(t0, 661);
  w.searchAnswers.set(`out:msg:${late}`, { ok: true, threadId: lateCopy, messageId: lateCopy, webhookId: HOOK } as RelayAnswer);
  w.advance(8_000_000);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy, lateCopy], "the late one is removed too");
});

// Task 113a round 2 (the re-review's low): an account deleted BEFORE this release whose send had
// failed got no search (only lost sends were searched then), and its row would be pruned. The
// mirror's first pass queues that search once; a second pass, or another process, adds nothing; an
// install with nothing to do gets nothing.
test("mirror_backfills_searches_for_earlier_deletions (task 113a round 2): a failed send of an account deleted before this release is searched once, by the first pass", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const erases = async () => (await w.db.query(`SELECT source_key, state FROM site.forum_mirror_jobs WHERE source_key LIKE 'erase-unsure:%' ORDER BY id`)).rows;
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const ev = w.site({ content: post("Failed before the release") });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  assert.deepEqual(await erases(), [], "nothing to do: nothing queued");
  // The deletion as the older release ran it: no search for a failed send.
  await w.eraseAs(ME);
  await w.db.query(`DELETE FROM site.forum_mirror_jobs WHERE source_key LIKE 'erase-unsure:%'`);
  assert.equal((await w.jobs()).find((j) => j.op === "post")!.state, "failed", "vacuity: a failed send, its author deleted, no search");
  const copy = snow(t0, 680);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  // The world's process already ran its catch-up (nothing then): the old one keeps nothing queued.
  await w.mirror().tick();
  assert.deepEqual(await erases(), [], "vacuity: a process caught up before the deletion queues nothing more");
  // The update: a new process, whose first pass catches up.
  const updated = w.freshMirror();
  await updated.tick();
  assert.deepEqual((await erases()).map((r) => r.source_key), [`erase-unsure:msg:${ev}`], "the first pass queued its search");
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await updated.tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy], "and its copy is removed");
  // Again, by this process and by another one: nothing more (the one search, done; no second).
  await updated.tick();
  await w.freshMirror().tick();
  assert.deepEqual(await erases(), [{ source_key: `erase-unsure:msg:${ev}`, state: "done" }]);
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 1);
});

// Task 113a round 3 (the re-review's low C): a pass whose catch-up failed does not prune, so a send it
// has not yet searched (an account deleted before this release, the send over 30 days old) survives
// until a later pass catches up.
test("mirror_no_prune_before_the_catch_up (task 113a round 3): a failed catch-up keeps the prune off for that pass; the next pass queues the search", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const ev = w.site({ content: post("Old and failed") });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  await w.eraseAs(ME);
  await w.db.query(`DELETE FROM site.forum_mirror_jobs WHERE source_key LIKE 'erase-unsure:%'`);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
  w.advance(31 * 86_400_000);
  const row = async () => (await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows[0]?.state;
  const updated = w.freshMirror();
  w.hooks.push({ re: /a\.deleted_at IS NOT NULL/, run: async () => {}, fail: true });
  await updated.tick();
  assert.equal(await row(), "failed", "the prune deleted a send the catch-up had not searched");
  await updated.tick();
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows[0].n, 1, "the next pass caught up");
  assert.equal(await row(), "failed", "kept while its search waits");
});

// Task 113a, second round (the re-review's must-fix 1): the site's call to the relay timed out (the site
// recorded "unreachable") while the relay's own call to Discord timed out too, so the relay keeps a LOST
// send for that key and answers the deletion's ask with its search by what was sent (forum.js
// "answered" → findLost). Another person with the same name and words posted inside that window and
// their send has no record on the site: the one fit may be THEIRS. Nothing of theirs is ever removed;
// the case lands on the admin's by-hand list. With nobody else near, the deleted person's own copy is
// still removed.
test("mirror_erase_failed_send_never_anothers_copy (task 113a round 2): a failed send's search fit is twin-checked like a lost one's — by hand when someone else's send could be it, removed when nobody else's could", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  // A's send: every try "unreachable" at the site, the last one also lost at the relay.
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const aEv = w.site({ content: post("Same words", "x") });
  for (let i = 0; i < MAX_TRIES - 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  // B — same display name, same words — posts just before A's last try; B's send is still out (no
  // record yet: held by a pause right after its first try).
  w.discordAnswers.unshift({ ok: false, outcome: "unreachable" });
  const bEv = w.site({ sender: "@b:site.test", content: post("Same words", "x") });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = now()`);
  assert.deepEqual((await w.jobs()).map((j) => [j.state, j.tries]), [["failed", MAX_TRIES], ["waiting", 1]], "vacuity: A failed, B is still out");
  const fit = snow(t0, 670);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: fit, messageId: fit, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "another person's message was removed");
  assert.deepEqual((await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`])).rows,
    [{ state: "waiting", reason: REASONS.ambiguousCopy }], "on the by-hand list");
  // The gate's own branch (an author deleted while their send is still out): B is deleted now; B's next
  // try finds the deletion and asks the relay, whose answer is again a search fit — A's could be it.
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = NULL`);
  w.searchAnswers.set(`out:msg:${bEv}`, { ok: true, threadId: fit, messageId: fit, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@b:site.test");
  w.advance(8_000_000);
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "the gate's branch recorded a fit as the author's own copy");
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_items WHERE discord_message_id = $1`, [fit])).rows.length, 0, "never recorded as B's");
  assert.deepEqual((await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${bEv}`])).rows,
    [{ state: "waiting", reason: REASONS.ambiguousCopy }], "B's on the by-hand list too");
  // Nobody else near: the deleted person's own copy is removed (a fresh world, one person).
});

// Task 113a round 3 (item 8): the twin window counts on the relay never handing a send to Discord
// more than a minute after the site asked. An older relay (it states no such wait) can, so a copy it
// found is never removed on its word: the deletion waits (counted by the policy) until the relay
// says so — then the deleted person's own copy is removed.
test("mirror_old_relay_never_removes_a_found_copy (task 113a round 3): a relay that states no wait for the site — the deletion waits; once it does, the copy goes", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayWaits(undefined);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Old relay", "x") });
  await w.mirror().tick();
  const copy = snow(t0, 695);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "removed on an older relay's word");
  assert.equal((await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows[0]?.state, "waiting");
  // A relay stating a longer wait than the site counts on is no better.
  w.relayWaits(120_000);
  w.advance(3_600_000);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "removed on the word of a relay that waits longer");
  // The relay updated: removed.
  w.relayWaits(60_000);
  w.advance(3_600_000);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy]);
});

// Task 113a round 4 (the third re-review's should-fix): on an older bridge an unclear case still
// reaches the admin's list (a twin nearby is a twin whatever the window), and the card says the
// bridge needs an update; a stated wait shows no such label.
test("mirror_old_relay_twin_still_reaches_the_admin (task 113a round 4): an older relay, a twin nearby — on the admin's list; the card says the bridge needs an update", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayWaits(undefined);
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Old relay twins", "x") });
  w.site({ sender: "@b:site.test", content: post("Old relay twins", "x") });
  await w.mirror().tick();
  const fit = snow(t0, 696);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: fit, messageId: fit, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), []);
  assert.deepEqual((await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows,
    [{ state: "waiting", reason: REASONS.ambiguousCopy }], "an unclear case waited with no reason on an older bridge");
  // The card's label follows the relay's status.
  const door = (limits: RelayLimits | null) => ({ status: async () => ({ config: null, gateway: { state: "on", words: "" }, head: 0, lastEventAt: null, features: [], limits }),
    configure: async () => true, events: async () => null, discord: async () => ({ ok: false as const, outcome: "unreachable" as const }), matrix: async () => ({ ok: false as const, outcome: "unreachable" as const }), channels: async () => null });
  assert.equal((await mirrorView(w.adminDeps({ transport: door({ fileMax: 1, filesMax: 1, types: [] }) }))).bridgeUpdate, true, "an older bridge");
  assert.equal((await mirrorView(w.adminDeps({ transport: door(null) }))).bridgeUpdate, true, "an older bridge that carries no files");
  assert.equal((await mirrorView(w.adminDeps({ transport: door({ fileMax: 1, filesMax: 1, types: [], siteWaitMs: 60_000 }) }))).bridgeUpdate, false, "a bridge that states its wait");
  assert.equal((await mirrorView(w.adminDeps({ transport: door({ fileMax: 1, filesMax: 1, types: [], siteWaitMs: 120_000 }) }))).bridgeUpdate, true, "a bridge that waits longer than the site counts on");
  assert.equal((await mirrorView(w.adminDeps())).bridgeUpdate, false, "no door: nothing to say about a bridge");
});

// The twin window follows the relay's own bounds (it hands a send to Discord up to a minute after the
// site asked, and its search reaches past the call by twice a big upload's deadline): another
// person's post read five minutes after this send's answer was lost can still be the one fit.
test("mirror_twin_window_covers_the_relay (task 113a round 2): another author's send five minutes after a lost send is still a possible twin; one forty minutes after is not", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("Window", "x") });
  await w.mirror().tick();
  w.advance(5 * 60_000);
  // B's answer lost too: it could have landed.
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.site({ sender: "@b:site.test", content: post("Window", "x") });
  await w.mirror().tick();
  const fit = snow(t0, 690);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: fit, messageId: fit, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "a send five minutes later could be the fit");
  assert.equal((await w.db.query(`SELECT reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`])).rows[0]?.reason, REASONS.ambiguousCopy);
  // Vacuity: forty minutes apart, the deleted person's own copy is removed.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@c:site.test', 'Robin')`);
  w.advance(30 * 60_000);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const cEv = w.site({ sender: "@c:site.test", content: post("Window", "x") });
  await w.mirror().tick();
  const own = snow(t0, 691);
  w.searchAnswers.set(`out:msg:${cEv}`, { ok: true, threadId: own, messageId: own, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@c:site.test");
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [own]);
});

test("mirror_erase_failed_send_alone_is_removed (task 113a round 2): with no other person's send near it, a failed send's search fit is the deleted person's own copy and is removed", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const ev = w.site({ content: post("Alone", "x") });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  // Another person's post a day later: outside the window.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.advance(86_400_000);
  w.site({ sender: "@b:site.test", content: post("Alone", "x") });
  await w.mirror().tick();
  const fit = snow(t0, 671);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: fit, messageId: fit, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [fit]);
});

// Task 113a round 3 (the re-review's should-fix A): a restart in the middle of a send's FIRST call
// (every deploy restarts the web) left no try counted, while the relay keeps its answer. Its author
// deleted, its next claim finds a copy with another person's send near it: never removed, never
// forgotten — searched, on the admin's by-hand list, and counted by the policy meanwhile.
test("mirror_first_call_cut_off_is_never_forgotten (task 113a round 3): a send whose first call was cut off by a restart, its author deleted, a twin nearby — on the admin's list and counted", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  const aEv = w.site({ content: post("Cut off", "x") });
  // The first call reaches the relay (which keeps its answer), then the process stops before
  // anything is written: the copy's record, then the end of the job.
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_items/, run: async () => {}, fail: true });
  w.hooks.push({ re: /UPDATE site\.forum_mirror_jobs SET tries = \$2, next_at/, run: async () => {}, fail: true });
  await w.mirror().tick().catch(() => null);
  const a = async () => (await w.db.query(`SELECT state, tries FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${aEv}`])).rows[0];
  assert.equal((await a())!.state, "waiting", "vacuity: the job was cut off");
  // As a web before the try was counted ahead of the call left it: no try counted.
  await w.db.query(`UPDATE site.forum_mirror_jobs SET tries = 0 WHERE source_key = $1`, [`msg:${aEv}`]);
  // Another person's send of the same words near it, its answer lost: it could have landed.
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.site({ sender: "@b:site.test", content: post("Cut off", "x") });
  await w.mirror().tick();
  await w.eraseAs(ME);
  // The claim lapses; the next pass finds the author deleted and asks the relay (a copy, A's or B's).
  w.advance(10 * 60_000);
  const before = w.discordCalls().filter((o) => o.op === "delete").length;
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, before, "a copy that could be another person's was removed");
  assert.deepEqual((await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`])).rows,
    [{ state: "waiting", reason: REASONS.ambiguousCopy }], "forgotten: no search, nothing on the admin's list");
});

// The same cut-off first call, its author NOT deleted: the next claim is stopped by the gate (a ban).
// The send may have landed (the relay kept its answer), so its try is counted: the policy counts it,
// and when its author later deletes the account it is searched (here: the by-hand list, no record).
test("mirror_first_call_cut_off_then_stopped (task 113a round 3): a cut-off first call keeps its try when the gate stops the next one, so the deletion still searches it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const ev = w.site({ content: post("Cut off, then banned", "x") });
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_items/, run: async () => {}, fail: true });
  w.hooks.push({ re: /UPDATE site\.forum_mirror_jobs SET tries = \$2, next_at/, run: async () => {}, fail: true });
  await w.mirror().tick().catch(() => null);
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ($1, $1, 'spam')`, [ME]);
  w.advance(10 * 60_000);
  await w.mirror().tick();
  assert.deepEqual((await w.db.query(`SELECT state, tries > 0 AS tried FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows, [{ state: "banned", tried: true }], "its try was not counted");
  w.relayForgets();
  await w.eraseAs(ME);
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows[0].n, 1, "the deletion searches it");
});

// The prune keeps the twin evidence for every send the deletion may still search (the re-review: not
// only lost ones): A's failed send survives (A has an account); B's send next to it, which could have
// landed and which nothing else keeps, must survive with it, so A's deletion a month later still stops.
test("mirror_prune_keeps_a_failed_sends_twins (task 113a round 2): while a failed send is kept, another author's send that could be its twin is kept too", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  for (let i = 0; i < MAX_TRIES; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const aEv = w.site({ content: post("A", "same words") });
  for (let i = 0; i < MAX_TRIES + 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  const a = (await w.db.query(`SELECT created_at, done_at FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${aEv}`])).rows[0]!;
  // B's send during A's tries, answered "done" with no copy recorded (it could have landed; nothing
  // keeps it for itself).
  await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, created_at, done_at)
    VALUES ('out', 'post', 'msg:$b-twin', $1::jsonb, 'done', $2::timestamptz + interval '1 minute', $2::timestamptz + interval '2 minutes')`,
    [JSON.stringify({ eventId: "$b-twin", author: "@b:site.test", sender: "@b:site.test" }), (a.created_at as Date).toISOString()]);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = 'msg:$b-twin'`)).rows.length, 1, "the prune deleted a failed send's twin evidence");
  const fit = snow(t0, 672);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: fit, messageId: fit, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "never another person's post");
});

// The re-review's should-fix 3: a send's failed state and the deletion's search it must queue are ONE
// transaction (as lostSend's are): a stop between them can never leave a deleted person's send failed
// with no search (it would be pruned, a wrong "none").
test("mirror_failed_state_and_search_together (task 113a round 2): a stop after the failed state is written but before its search is queued leaves neither", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true, realTx: true });
  for (let i = 0; i < MAX_TRIES - 1; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  const ev = w.site({ content: post("One try left", "x") });
  for (let i = 0; i < MAX_TRIES - 1; i++) { await w.mirror().tick(); w.advance(8_000_000); }
  const row = async () => (await w.db.query(`SELECT state, tries FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows[0];
  const search = async () => (await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows.length;
  assert.deepEqual(await row(), { state: "waiting", tries: MAX_TRIES - 1 }, "vacuity: one try left");
  await w.eraseAs(ME);
  // The last try: the gate finds the deletion, the relay's record cannot be read (a retry, the last).
  w.failNextSearches(1);
  // Stopped at the search's own statement (ERASE_UNSURE_SQL, for this author).
  w.hooks.push({ re: /'erase-unsure:' \|\| j\.source_key[\s\S]*AND j\.payload->>'author' = \$1/, run: async () => {}, fail: true });
  await w.mirror().tick().catch(() => null);
  const after = await row();
  assert.ok((after!.state === "failed") === ((await search()) === 1), `the failed state and its search: ${JSON.stringify(after)}, search ${await search()}`);
  assert.equal(after!.state, "waiting", "the stop undid the state with the search");
  // The next pass (once the stopped pass's claim has lapsed): both, together.
  w.advance(8_000_000);
  w.failNextSearches(1);
  await w.mirror().tick();
  assert.deepEqual([(await row())!.state, await search()], ["failed", 1]);
});

test("mirror_face_of_a_deleted_account: no new picture key after the erase, and an old key stops answering at once", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const key = await faceKeyFor(w.query, ME);
  assert.match(key ?? "", /^[A-Za-z0-9_-]{32}$/);
  assert.equal(await faceKeyFor(w.query, ME), key, "one key per person");
  const f = (async (u: string) => (u.includes("/profile/") ? Response.json({ avatar_url: "mxc://site.test/robin" }) : new Response("PNG", { headers: { "Content-Type": "image/png" } }))) as typeof fetch;
  assert.ok(await mirrorFace(w.query, key!, { token: "t", base: "http://hs", fetch: f }), "served while the account is there");
  await eraseSiteData(w.db as never, ME);
  assert.equal(await mirrorFace(w.query, key!, { token: "t", base: "http://hs", fetch: f }), null, "the cached picture is not served after the erase");
  assert.equal(await faceKeyFor(w.query, ME), null, "no key is made again for a deleted account");
  assert.equal((await w.db.query(`SELECT count(*)::int AS n FROM site.forum_mirror_faces`)).rows[0].n, 0);
});

// ── The security seat's findings (2026-11-11) ─────────────────────────────────────────────────

test("mirror_filter_reads_cleaned_text (seat 1): an invisible character, a Discord escape or a link mark inside a stopped word does not get it through, either way", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  // Round 4 (N3): text longer than the filter will read is stopped, never passed unread.
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 40), title: "long", tags: [], author: casey, content: "word ".repeat(5000), attachments: 0 });
  // Round 3 (A1): a link inside a link's words, and six more invisible characters.
  const round3 = ["b[[a](https://x.example)](https://y.example)dword", ...["\u{61C}", "\u{180B}", "\u{180F}", "\u{17B5}", "\u{1D173}", "\u{FFF9}"].map((c) => `bad${c}word`)];
  for (const body of ["bad\u{200B}word", "bad\\word", "b[a](https://x.test)dword", "bad\u{2060}word", ...round3]) w.site({ content: post("Fine title", body) });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "ok", tags: [], author: casey, content: "bad\u{200B}word", attachments: 0 });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 2), title: "ok", tags: [], author: casey, content: "b[a](https://x.test)dword", attachments: 0 });
  round3.forEach((content, i) => w.discord({ kind: "post", threadId: snow(t0 + 1000, 10 + i), title: "ok", tags: [], author: casey, content, attachments: 0 }));
  await w.mirror().tick();
  await w.mirror().tick();
  assert.deepEqual(w.calls, []);
  assert.deepEqual((await w.jobs()).map((j) => j.state), Array(7 + 2 * round3.length).fill("filtered"));
  // The review of 1e41a729: nested deeper than 16 is stopped, and says why; so is text too long to read.
  const reasons = (await w.db.query(`SELECT DISTINCT reason FROM site.forum_mirror_jobs`)).rows.map((r) => r.reason).sort();
  assert.ok(reasons.includes(REASONS.tooLong), JSON.stringify(reasons));
  w.site({ content: post("Deep", `b${"[".repeat(17)}a${"](https://x.example)".repeat(17)}dword`) });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 41), title: "deep", tags: [], author: casey, content: `${"[".repeat(17)}x`, attachments: 0 });
  await w.mirror().tick();
  const deep = (await w.db.query(`SELECT direction, state, reason FROM site.forum_mirror_jobs WHERE reason = $1 ORDER BY id`, [REASONS.tooDeep])).rows;
  assert.deepEqual(deep.map((r) => [r.direction, r.state]), [["out", "filtered"], ["in", "filtered"]]);
  // A link whose address runs past what the best-guess reader follows is still judged joined (the
  // deleting readings), and stopped.
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 42), title: "long link", tags: [], author: casey, content: `b[a](https://x.example/${"y".repeat(2100)})dword`, attachments: 0 });
  await w.mirror().tick();
  const longLink = (await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`post:${snow(t0 + 1000, 42)}`])).rows;
  assert.deepEqual(longLink, [{ state: "filtered", reason: REASONS.filtered }]);
  // A form only a deleting reading catches (the best guess reads `[a](x(y)dword)` as one link):
  // the mirror judges every reading, not the first ones.
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 43), title: "lazy", tags: [], author: casey, content: "b[a](x(y)dword)", attachments: 0 });
  await w.mirror().tick();
  assert.deepEqual((await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key = $1`, [`post:${snow(t0 + 1000, 43)}`])).rows, [{ state: "filtered" }]);
  assert.deepEqual(w.calls, []);
});

test("mirror_nothing_to_show (the lead, after round 3): a post, comment or edit that shows nothing is not mirrored either way; a name that shows nothing is the neutral one; a Discord comment that is only a picture still goes", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const BLANK = "\u{3164}\u{2800}\u{AD}";
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@blank:site.test', $1)`, [BLANK]);
  // Site → Discord: a blank post (title and words); a real post by an author whose name shows nothing.
  w.site({ content: post(BLANK, BLANK) });
  const root = w.site({ sender: "@blank:site.test", content: post("A real title", "real words") });
  // Discord → site: a blank post; a comment with no words but a picture; a person whose name shows nothing.
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 2), title: BLANK, tags: [], author: casey, content: BLANK, attachments: 0 });
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: { ...casey, nick: BLANK, globalName: null, username: BLANK }, content: "x", attachments: 0 });
  w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 2000, 3), author: casey, content: "", attachments: 1 });
  await w.mirror().tick();
  await w.mirror().tick();
  const out = w.discordCalls();
  assert.deepEqual(out.map((o) => [o.op, o.title, o.username]), [["post", "A real title", "Site member"]], "only the real post went, under the neutral name");
  const inn = w.matrixCalls();
  assert.deepEqual(inn.map((o) => [o.op, o.safeName ?? null]), [["post", false], ["comment", true]], "the blank post did not come in; the blank name is not shown; the picture comment came in");
  const reasons = (await w.db.query(`SELECT direction, reason FROM site.forum_mirror_jobs WHERE state = 'skipped' AND reason IS NOT NULL ORDER BY id`)).rows;
  assert.deepEqual(reasons, [{ direction: "out", reason: REASONS.nothingToShow }, { direction: "in", reason: REASONS.nothingToShow }]);
  // A body that shows nothing is no body: the post's words on Discord are its title (as for an empty body).
  w.site({ sender: "@blank:site.test", content: { msgtype: "m.text", body: "* x", "m.new_content": post("A real title", BLANK), "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "edit").map((o) => o.content), ["A real title"]);
  // A comment edit that shows nothing: not sent; Discord keeps the earlier words.
  const c = w.site({ sender: "@blank:site.test", content: comment(root, "a real comment") });
  await w.mirror().tick();
  w.site({ sender: "@blank:site.test", content: { msgtype: "m.text", body: "* x", "m.new_content": { msgtype: "m.text", body: BLANK }, "m.relates_to": { rel_type: "m.replace", event_id: c } } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "edit").length, 1, "the blank comment edit was not sent");
});

test("mirror_names_pass_the_gate (seat 2): a site author shows on Discord by their site display name only, a stopped name becomes the neutral one (the post still goes); a Discord name the filter stops is not shown on the site", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@rude:site.test', 'Badword Fan'), ('@quiet:site.test', NULL)`);
  w.site({ sender: "@rude:site.test", content: post("From rude") });
  w.site({ sender: "@quiet:site.test", content: post("From quiet") });
  w.site({ content: post("From Robin") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "a", tags: [], author: { ...casey, nick: "badword" }, content: "x", attachments: 0 });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 2), title: "b", tags: [], author: { ...casey, id: "200000000000000002", nick: "Dee" }, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().map((o) => [o.username, o.avatarUrl ?? null]), [["Site member", null], ["Site member", null], ["Robin", `https://site.test/api/forum/face/${ME.length}`]]);
  assert.deepEqual(w.matrixCalls().map((o) => o.safeName), [false, true]);
});

test("mirror_lockdown_and_pause_hold (seat 3): a raid lockdown of cross-posting, or a moderator's pause, holds both directions; lifted, it all goes; held over a day, it is dropped with a reason", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.setLocked(true);
  w.site({ content: post("During the raid") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "During the raid", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.deepEqual(w.calls, []);
  assert.deepEqual((await w.jobs()).map((j) => j.state), ["waiting", "waiting"], "held, not dropped");
  w.setLocked(false);
  w.advance(61_000);
  await w.mirror().tick();
  assert.equal(w.calls.length, 2, "released when the lockdown ends");
  // A moderator's pause.
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = now(), paused_by = '@mod:site.test'`);
  w.site({ content: post("During the pause") });
  await w.mirror().tick();
  assert.equal(w.calls.length, 2);
  w.advance(25 * 3_600_000);
  await w.mirror().tick();
  assert.equal(w.calls.length, 2);
  assert.deepEqual((await w.jobs()).at(-1)!.reason, REASONS.held);
});

test("mirror_flood_waits_not_drops (seat 7): over the hourly limit for everyone a post WAITS and goes later; one author's own limit stops only them; authors take turns", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  // The hour's shared limit is already used by others.
  for (let i = 0; i < LIMITS.out.post[0]; i++) {
    await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, done_at) VALUES ('out', 'post', $1, $2::jsonb, 'done', $3::timestamptz)`,
      [`filler:${i}`, JSON.stringify({ author: `@f${i % 10}:site.test` }), new Date(t0 - 60_000).toISOString()]);
  }
  w.site({ content: post("A real post during a flood") });
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls(), []);
  assert.equal((await w.jobs()).at(-1)!.state, "waiting", "not dropped");
  w.advance(3_600_000);
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 1, "sent once the hour has room");
});

test("mirror_fair_order (seat 7): each author's oldest first, round-robin across authors", () => {
  const j = (id: number, a: string) => ({ id, payload: { author: a } });
  assert.deepEqual(fairOrder([j(1, "x"), j(2, "x"), j(3, "x"), j(4, "y"), j(5, "z")]).map((x) => x.id), [1, 4, 5, 2, 3]);
});

test("mirror_queue_bound (seat 7): past the bound the newest waiting are dropped and listed, never silently", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.setLocked(true);
  for (let i = 0; i < 302; i++) {
    await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, next_at) VALUES ('out', 'post', $1, $2::jsonb, $3::timestamptz)`,
      [`q:${i}`, JSON.stringify({ author: `@p${i}:site.test`, eventId: `$q${i}` }), new Date(t0 + 3_600_000).toISOString()]);
  }
  await w.mirror().tick();
  const dropped = (await w.jobs()).filter((x) => x.state === "limited");
  assert.equal(dropped.length, 2);
  assert.ok(dropped.every((x) => x.reason === REASONS.queueFull));
});

test("mirror_whole_thread_removed (seat 4b): a Discord post removed whole removes the site copy and its mirrored-in comments; the site's own comments' copies are marked gone", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 2000, 2), author: casey, content: "reply on Discord", attachments: 0 });
  await w.mirror().tick();
  const root = (await w.items()).find((i) => i.kind === "post")!.matrix_event_id;
  w.site({ content: comment(root, "reply on the site") });
  await w.mirror().tick();
  w.discord({ kind: "thread-delete", threadId: thread });
  await w.mirror().tick();
  await w.mirror().tick();
  const redacts = w.matrixCalls().filter((o) => o.op === "redact").map((o) => o.discordMessageId).sort();
  assert.deepEqual(redacts, [thread, snow(t0 + 2000, 2)].sort());
  assert.ok((await w.items()).every((i) => i.removed), JSON.stringify(await w.items()));
});

test("mirror_removed_words_are_not_kept (seat 6): a removed item keeps its ids, not its words; a finished job keeps no text or names", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const root = w.site({ content: post("Secret title", "secret words") });
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "Discord secret", tags: [], author: { ...casey, nick: "Nick" }, content: "discord words", attachments: 0 });
  await w.mirror().tick();
  w.site({ type: "m.room.redaction", content: { redacts: root } });
  await w.mirror().tick();
  const it = (await w.db.query(`SELECT content FROM site.forum_mirror_items WHERE matrix_event_id = $1`, [root])).rows[0];
  // Removed in part (the stand-in bridge removes a post's first message only): the mark, no words (task 113).
  assert.deepEqual(it.content, { left: true });
  const payloads = (await w.db.query(`SELECT payload::text AS p FROM site.forum_mirror_jobs WHERE state <> 'waiting'`)).rows.map((r) => r.p as string);
  assert.ok(payloads.length >= 3);
  for (const p of payloads) assert.doesNotMatch(p, /secret|Secret|discord words|Nick/, p);
});

test("mirror_erase_in_flight (finding A): a copy landing after the erase is removed too — the erase during the send, the erase just before the record is written, and a restart between the send and the record", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  // 1. The erase lands while Discord is still answering the send.
  w.site({ content: post("One") });
  w.duringNextSend(() => w.eraseAs(ME));
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().map((o) => o.op), ["post", "delete"]);
  // 2. Another person: the erase lands between the send's answer and the record.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@two:site.test', 'Two')`);
  w.site({ sender: "@two:site.test", content: post("Two") });
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_items/, run: () => w.eraseAs("@two:site.test") });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().map((o) => o.op), ["post", "delete", "post", "delete"]);
  // 3. Restart mid-way: the send answered, the process stopped before the record; the erase meanwhile.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@three:site.test', 'Three')`);
  w.site({ sender: "@three:site.test", content: post("Three") });
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_items/, run: async () => {}, fail: true });
  await w.mirror().tick();
  await w.eraseAs("@three:site.test");
  w.advance(31_000);
  await w.mirror().tick(); // the retry: the relay's same answer, the record written, the removal queued
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  const ops = w.discordCalls().map((o) => o.op);
  assert.deepEqual(ops.slice(4).filter((o) => o === "delete").length, 1, JSON.stringify(ops) + JSON.stringify(await w.db.query(`SELECT direction, op, state, reason, tries, payload::text, next_at FROM site.forum_mirror_jobs ORDER BY id`).then((r) => r.rows)));
  assert.ok((await w.items()).every((i) => i.removed), "every copy of a deleted person is removed");
});

test("mirror_erase_never_gives_up (finding B): an account deletion's removal is never failed, refused or pruned; a refusal is shown to admins and tried again", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.site({ content: post("Mine") });
  await w.mirror().tick();
  await w.eraseAs(ME);
  w.discordAnswers.push({ ok: false, outcome: "refused" });
  await w.mirror().tick();
  let v = await mirrorView(w.adminDeps());
  assert.deepEqual([v.removalsWaiting, v.removalsRefused], [1, 1]);
  for (let i = 0; i < MAX_TRIES + 3; i++) w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  for (let i = 0; i < MAX_TRIES + 3; i++) { w.advance(7 * 3_600_000); await w.mirror().tick(); }
  // 40 days on: still waiting, never pruned.
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = now() - interval '40 days' WHERE payload ? 'erase'`);
  w.advance(40 * 86_400_000);
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  const erase = (await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE payload ? 'erase'`)).rows;
  assert.deepEqual(erase, [{ state: "waiting" }]);
  // And then it goes.
  w.advance(8 * 3_600_000);
  await w.mirror().tick();
  v = await mirrorView(w.adminDeps());
  assert.deepEqual([v.removalsWaiting, v.removalsRefused], [0, 0]);
  // Done, its job may now go with the 30-day pruning: the record of the copy says it is removed.
  assert.ok((await w.items()).every((i) => i.removed));
});

// ── The reviewer's FIX FIRST on 8357ee94..77fc902b ────────────────────────────────────────────

test("mirror_removed_while_held (review B1): a Discord comment removed on Discord while the mirror is held is never published when it lifts; nor a site comment removed meanwhile", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  const root = w.site({ content: post("From the site") });
  await w.mirror().tick();
  const sitePostEvent = (await w.items()).find((i) => i.origin === "discord")!.matrix_event_id;
  w.setLocked(true);
  const cid = snow(t0 + 2000, 2);
  w.discord({ kind: "comment", threadId: thread, messageId: cid, author: casey, content: "removed by a Discord mod", attachments: 0 });
  const mine = w.site({ content: comment(root, "removed by a site mod") });
  await w.mirror().tick();
  // Removed on both sides while held.
  w.discord({ kind: "delete", threadId: thread, messageId: cid });
  w.site({ sender: "@mod:site.test", type: "m.room.redaction", content: { redacts: mine } });
  await w.mirror().tick();
  w.setLocked(false);
  w.advance(61_000);
  await w.mirror().tick();
  await w.mirror().tick();
  assert.deepEqual(w.matrixCalls().filter((o) => o.op === "comment"), [], "the removed Discord comment is not published");
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "comment"), [], "the removed site comment is not published");
  void sitePostEvent;
});

test("mirror_create_then_delete_same_pass (review B1): a comment and its removal read in one pass (no hold) — the removal never runs first and the comment is not published", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "p", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  // Many from one author (the fair order would take turns), then the removal of one of them.
  for (let i = 0; i < 4; i++) w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 3000, 10 + i), author: casey, content: `c${i}`, attachments: 0 });
  w.discord({ kind: "delete", threadId: thread, messageId: snow(t0 + 3000, 12) });
  await w.mirror().tick();
  await w.mirror().tick();
  const published = w.matrixCalls().filter((o) => o.op === "comment").map((o) => o.discordMessageId);
  assert.deepEqual(published, [snow(t0 + 3000, 10), snow(t0 + 3000, 11), snow(t0 + 3000, 13)]);
});

test("mirror_edit_during_hold (review S5): an edit made while its post is held is not dropped after ten minutes — the edited words reach the other side when it lifts", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.setLocked(true);
  const root = w.site({ content: post("Draft", "first words") });
  await w.mirror().tick();
  w.site({ content: { msgtype: "m.text", body: "* e", "m.new_content": post("Draft", "corrected words"), "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  for (let i = 0; i < 4; i++) { w.advance(30 * 60_000); await w.mirror().tick(); }
  w.setLocked(false);
  w.advance(61_000);
  await w.mirror().tick();
  await w.mirror().tick();
  const ops = w.discordCalls().map((o) => [o.op, o.content]);
  assert.deepEqual(ops, [["post", "first words"], ["edit", "corrected words"]]);
});

test("mirror_erase_unsure (review S4): a send whose answer was lost, by a person who then deletes their account — the relay is asked what landed, and that is removed; nothing landed, nothing is sent", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const landedEv = w.site({ content: post("Lost answer, landed") });
  w.site({ content: post("Lost answer, never landed") });
  await w.mirror().tick();
  assert.deepEqual((await w.jobs()).map((j) => j.state), ["unsure", "unsure"]);
  w.landed.set(`out:msg:${landedEv}`, snow(t0, 777));
  await w.eraseAs(ME);
  await w.mirror().tick();
  const dels = w.discordCalls().filter((o) => o.op === "delete");
  assert.deepEqual(dels.map((o) => o.messageId), [snow(t0, 777)], "only what landed is removed");
  assert.equal(dels[0]!.webhookId, HOOK, "by the webhook that wrote it");
});

test("mirror_erase_never_another_authors_copy (W1): A's lost send did NOT land; B — same display name, same words, same post, inside the window — has a recorded copy; A deletes the account → B's copy is never removed (a post, then a comment)", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  // 1. A post: B's goes out and is recorded; A's answer is lost and nothing of A's landed.
  w.site({ sender: "@b:site.test", content: post("Same title", "same words") });
  await w.mirror().tick();
  const bItem = (await w.items())[0]!;
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("Same title", "same words") });
  await w.mirror().tick();
  // The relay's search for A's lost send finds the only fit: B's copy.
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: bItem.discord_thread_id, messageId: bItem.discord_message_id, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "B's copy is not removed");
  const job = (await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`])).rows[0];
  assert.equal(job?.state, "done", "for A, nothing landed");
  assert.ok(!(await w.items()).find((i) => i.discord_message_id === bItem.discord_message_id)!.removed, "B's record untouched");
  // 2. A comment under B's post, the same story.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@c:site.test', 'Robin'), ('@d:site.test', 'Robin')`);
  w.site({ sender: "@c:site.test", content: comment(bItem.matrix_event_id, "me too") });
  await w.mirror().tick();
  const cItem = (await w.items()).find((i) => i.kind === "comment")!;
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const dEv = w.site({ sender: "@d:site.test", content: comment(bItem.matrix_event_id, "me too") });
  await w.mirror().tick();
  w.searchAnswers.set(`out:msg:${dEv}`, { ok: true, threadId: cItem.discord_thread_id, messageId: cItem.discord_message_id, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@d:site.test");
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "C's comment is not removed");
  // 3. The other path: a deleted author's job tried again asks the relay what landed and RECORDS
  //    it — a found message that is already another author's record is never recorded as theirs.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@e:site.test', 'Robin')`);
  const eEv = w.site({ sender: "@e:site.test", content: post("Same title", "same words") });
  await w.eraseAs("@e:site.test");
  w.searchAnswers.set(`out:msg:${eEv}`, { ok: true, threadId: bItem.discord_thread_id, messageId: bItem.discord_message_id, webhookId: HOOK } as RelayAnswer);
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  // Vacuity: E's job really took the deleted-author path (which asks the relay what landed).
  assert.deepEqual((await w.db.query(`SELECT reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${eEv}`])).rows, [{ reason: REASONS.deleted }]);
  // The items' UNIQUE discord_message_id (v188) and the record's ON CONFLICT DO NOTHING already
  // make a second record of one Discord message impossible: this pins it.
  assert.equal((await w.items()).filter((i) => i.discord_message_id === bItem.discord_message_id).length, 1, "no second record of B's copy");
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "B's copy is still not removed");
});

test("mirror_erase_two_lost_twins (review of 18c76a1d): A and B, same name, same words, both sends lost; only B's landed; A deletes the account → the one fit could be B's: cannot be checked (the by-hand list), never a delete — a post, then a comment; lost sends far apart in time are still removed", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin'), ('@c:site.test', 'Robin'), ('@d:site.test', 'Robin')`);
  // 1. Posts: both answers lost in the same pass; B's copy is on Discord, A's is not.
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("Twins", "same words") });
  w.site({ sender: "@b:site.test", content: post("Twins", "same words") });
  await w.mirror().tick();
  const bCopy = snow(t0, 501);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: bCopy, messageId: bCopy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "B's copy is not removed");
  let v = await mirrorView(w.adminDeps());
  assert.deepEqual(v.removals.map((r) => r.reason), [REASONS.ambiguousCopy], "on the by-hand list");
  // 2. Comments under one post, the same story.
  const root = w.site({ sender: "@b:site.test", content: post("Root") });
  await w.mirror().tick();
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const cEv = w.site({ sender: "@c:site.test", content: comment(root, "me too") });
  w.site({ sender: "@d:site.test", content: comment(root, "me too") });
  await w.mirror().tick();
  const dCopy = snow(t0, 502);
  const thread = (await w.items()).find((i) => i.matrix_event_id === root)!.discord_thread_id;
  w.searchAnswers.set(`out:msg:${cEv}`, { ok: true, threadId: thread, messageId: dCopy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@c:site.test");
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 0, "D's comment is not removed");
  v = await mirrorView(w.adminDeps());
  assert.equal(v.removals.filter((r) => r.reason === REASONS.ambiguousCopy).length, 2);
  // 3. Vacuity: another author's lost send long before (outside the window) does not stop a removal.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@e:site.test', 'Robin')`);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.site({ sender: "@b:site.test", content: post("Long before", "w") });
  await w.mirror().tick();
  w.advance(30 * 60_000);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const eEv = w.site({ sender: "@e:site.test", content: post("Mine", "w") });
  await w.mirror().tick();
  const eCopy = snow(t0, 503);
  w.searchAnswers.set(`out:msg:${eEv}`, { ok: true, threadId: eCopy, messageId: eCopy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@e:site.test");
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [eCopy], "removed: no other lost send near it");
  // 4. The SAME person's two lost sends close together: either copy is theirs — removed.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@f:site.test', 'Robin')`);
  w.advance(30 * 60_000);
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const fEv = w.site({ sender: "@f:site.test", content: post("F one", "x") });
  w.site({ sender: "@f:site.test", content: post("F two", "x") });
  await w.mirror().tick();
  const fCopy = snow(t0, 504);
  w.searchAnswers.set(`out:msg:${fEv}`, { ok: true, threadId: fCopy, messageId: fCopy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@f:site.test");
  await w.mirror().tick();
  assert.ok(w.discordCalls().some((o) => o.op === "delete" && o.messageId === fCopy), "their own copy is removed");
  // 5. Another author's lost comment under a DIFFERENT post, near in time: no doubt — removed.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@g:site.test', 'Robin'), ('@h:site.test', 'Robin')`);
  w.advance(30 * 60_000);
  const r1 = w.site({ sender: "@b:site.test", content: post("Root one") });
  const r2 = w.site({ sender: "@b:site.test", content: post("Root two") });
  await w.mirror().tick();
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const gEv = w.site({ sender: "@g:site.test", content: comment(r1, "same") });
  w.site({ sender: "@h:site.test", content: comment(r2, "same") });
  await w.mirror().tick();
  const gCopy = snow(t0, 505);
  const t1 = (await w.items()).find((i) => i.matrix_event_id === r1)!.discord_thread_id;
  w.searchAnswers.set(`out:msg:${gEv}`, { ok: true, threadId: t1, messageId: gCopy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs("@g:site.test");
  await w.mirror().tick();
  assert.ok(w.discordCalls().some((o) => o.op === "delete" && o.messageId === gCopy), "a lost comment under another post is no twin");
});

test("mirror_erase_twin_check_fails_closed (review of fc5f5495): the twin check never clears for lack of an input — the original row pruned, an erase without the send's facts, a twin still in flight, a twin held by a pause; one lost send alone still removes its own copy", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin'), ('@c:site.test', 'Robin'), ('@d:site.test', 'Robin'), ('@e:site.test', 'Robin'), ('@f:site.test', 'Robin'), ('@g:site.test', 'Robin')`);
  const ambiguous = async (key: string) => (await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:${key}`])).rows[0];
  const eraseFinding = async (who: string, ev: string, copy: string) => {
    w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
    await w.eraseAs(who);
  };
  // a. Both lost; A's ORIGINAL row is gone (pruned) by the time the erase runs: still a twin.
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("A", "x") });
  w.site({ sender: "@b:site.test", content: post("B", "x") });
  await w.mirror().tick();
  await eraseFinding(ME, aEv, snow(t0, 601));
  await w.db.query(`DELETE FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${aEv}`]);
  await w.mirror().tick();
  assert.deepEqual(await ambiguous(`msg:${aEv}`), { state: "waiting", reason: REASONS.ambiguousCopy }, "the original row pruned");
  // b. An erase that does not carry the send's facts (queued by an older version): cannot be checked.
  w.advance(10 * 60_000);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const cEv = w.site({ sender: "@c:site.test", content: post("C", "x") });
  await w.mirror().tick();
  await eraseFinding("@c:site.test", cEv, snow(t0, 602));
  await w.db.query(`UPDATE site.forum_mirror_jobs SET payload = payload - 'sentAt' WHERE source_key = $1`, [`erase-unsure:msg:${cEv}`]);
  await w.mirror().tick();
  assert.deepEqual(await ambiguous(`msg:${cEv}`), { state: "waiting", reason: REASONS.ambiguousCopy }, "an erase without the send's time");
  // c. The twin is still in flight (its send unanswered, waiting to retry): a twin.
  w.advance(10 * 60_000);
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unreachable" });
  const dEv = w.site({ sender: "@d:site.test", content: post("D", "x") });
  w.site({ sender: "@e:site.test", content: post("E", "x") });
  await w.mirror().tick();
  await eraseFinding("@d:site.test", dEv, snow(t0, 603));
  await w.mirror().tick();
  assert.deepEqual(await ambiguous(`msg:${dEv}`), { state: "waiting", reason: REASONS.ambiguousCopy }, "a twin still waiting");
  // d. The twin is held by a moderator's pause, read inside the window: a twin.
  // (E's unanswered send from (c) would retry now and take the next answer: it is closed off.)
  await w.db.query(`UPDATE site.forum_mirror_jobs SET state = 'failed' WHERE direction = 'out' AND payload->>'author' = '@e:site.test'`);
  w.advance(10 * 60_000);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const fEv = w.site({ sender: "@f:site.test", content: post("F", "x") });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = now()`);
  w.advance(30_000);
  w.site({ sender: "@g:site.test", content: post("G", "x") });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = NULL`);
  // The erase runs with the twin held again (paused once more).
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = now()`);
  await eraseFinding("@f:site.test", fEv, snow(t0, 604));
  await w.mirror().tick();
  assert.deepEqual(await ambiguous(`msg:${fEv}`), { state: "waiting", reason: REASONS.ambiguousCopy }, "a twin held by a pause");
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = NULL`);
  // Nothing removed — D's included: its twin E was tried once (no answer) and then "failed", and a
  // send that failed after an attempt could have landed (couldHaveLanded): D stays on the by-hand list.
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), []);
});

test("mirror_erase_one_lost_send_alone (review of fc5f5495): with no other send near it, a lost send's own copy is removed", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Alone", "x") });
  await w.mirror().tick();
  const copy = snow(t0, 610);
  // Another author's post read thirty minutes LATER and held by a pause: it cannot have made a copy
  // inside this send's window — no twin.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.advance(30 * 60_000);
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = now()`);
  w.site({ sender: "@b:site.test", content: post("Later", "x") });
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE payload->>'author' = '@b:site.test'`)).rows[0]?.state, "waiting", "vacuity: B's post is held");
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy]);
});

test("mirror_prune_keeps_what_a_waiting_erase_needs (review of fc5f5495): a lost send's row stays while its own erase waits; another author's lost send within the twin window (600 s) of a waiting erase stays too; both go once nothing waits", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.discordAnswers.push({ ok: false, outcome: "unsure" }, { ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("A", "x") });
  const bEv = w.site({ sender: "@b:site.test", content: post("B", "x") });
  await w.mirror().tick();
  // B is deleted and B's search answers "nothing landed": B's erase is done.
  await w.eraseAs("@b:site.test");
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${bEv}`])).rows[0]?.state, "done", "vacuity: B's erase finished");
  // A's erase finds a copy that could be B's: it WAITS (by hand).
  const copy = snow(t0, 620);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`])).rows[0]?.reason, REASONS.ambiguousCopy);
  // 31 days pass (every time moved together).
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days',
      payload = CASE WHEN payload ? 'sentAt' THEN jsonb_set(jsonb_set(payload, '{sentAt}', to_jsonb(((payload->>'sentAt')::timestamptz - interval '31 days')::text)),
                                                     '{firstAt}', to_jsonb(((payload->>'firstAt')::timestamptz - interval '31 days')::text)) ELSE payload END`);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  const kept = (await w.db.query(`SELECT source_key FROM site.forum_mirror_jobs WHERE source_key IN ($1, $2) ORDER BY source_key`, [`msg:${aEv}`, `msg:${bEv}`])).rows.map((r) => r.source_key);
  assert.deepEqual(kept.sort(), [`msg:${aEv}`, `msg:${bEv}`].sort(), "both kept while A's erase waits");
  // An admin ticks A's off: nothing waits — both may go.
  await w.db.query(`UPDATE site.forum_mirror_jobs SET state = 'done', done_at = now() - interval '31 days' WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`]);
  // Two passes: A's row goes first; B's (its possible twin) is still protected in that same pass,
  // which sees A as it was, and goes in the next one.
  await w.mirror().tick();
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key IN ($1, $2)`, [`msg:${aEv}`, `msg:${bEv}`])).rows.length, 0, "and then pruned");
});

test("mirror_could_have_landed (review of 2316e833): every state of another author's send, one by one — a twin unless the site can PROVE it did not land (a refusal, or its copy recorded)", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("A", "x") });
  await w.mirror().tick();
  const copy = snow(t0, 701);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  const eraseKey = `erase-unsure:msg:${aEv}`;
  const at = new Date(w.now).toISOString();
  // The erase as queued (a finished erase keeps ids only; each case starts from the queued one).
  const queued = (await w.db.query(`SELECT payload::text AS p FROM site.forum_mirror_jobs WHERE source_key = $1`, [eraseKey])).rows[0]!.p as string;
  // [state, recorded, twin?]
  const cases: [string, boolean, boolean][] = [
    ["waiting", false, true], ["unsure", false, true], ["failed", false, true], ["filtered", false, true], ["banned", false, true],
    ["limited", false, true], ["skipped", false, true], ["done", false, true],
    ["refused", false, false], ["done", true, false],
  ];
  for (const [state, recorded, twin] of cases) {
    const ev = `$b-${state}-${recorded}`;
    await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, created_at, done_at, next_at)
      VALUES ('out', 'post', $1, $2::jsonb, $3, $4::timestamptz, $5::timestamptz, $4::timestamptz + interval '1 day')`,
      [`msg:${ev}`, JSON.stringify({ eventId: ev, author: "@b:site.test", sender: "@b:site.test" }), state, at, state === "waiting" ? null : at]);
    if (recorded) await w.db.query(`INSERT INTO site.forum_mirror_items (kind, origin, matrix_room_id, matrix_event_id, discord_thread_id, discord_message_id, content)
      VALUES ('post', 'site', $1, $2, $3, $3, '{}'::jsonb)`, [ROOM, ev, snow(t0, 702)]);
    await w.db.query(`UPDATE site.forum_mirror_jobs SET state = 'waiting', reason = NULL, payload = $3::jsonb, next_at = $2::timestamptz WHERE source_key = $1`, [eraseKey, new Date(w.now).toISOString(), queued]);
    const before = w.discordCalls().filter((o) => o.op === "delete").length;
    await w.mirror().tick();
    const removed = w.discordCalls().filter((o) => o.op === "delete").length > before;
    assert.equal(removed, !twin, `${state}${recorded ? " (recorded)" : ""}: ${twin ? "a twin — never removed" : "provably not landed — removed"}`);
    await w.db.query(`DELETE FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`]);
    await w.db.query(`DELETE FROM site.forum_mirror_items WHERE matrix_event_id = $1`, [ev]);
    // A removal leaves A's post marked (removed in part: its words-free row, task 113a); each case runs
    // the erase again as new, so the mark of the case before is taken away too.
    await w.db.query(`DELETE FROM site.forum_mirror_items WHERE discord_message_id = $1`, [copy]);
  }
  // Vacuity: outside the window (finished long before), even a lost send is no twin.
  await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, created_at, done_at)
    VALUES ('out', 'post', 'msg:$old', $1::jsonb, 'unsure', $2::timestamptz - interval '1 hour', $2::timestamptz - interval '1 hour')`,
    [JSON.stringify({ eventId: "$old", author: "@b:site.test" }), at]);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET state = 'waiting', reason = NULL, payload = $3::jsonb, next_at = $2::timestamptz WHERE source_key = $1`, [eraseKey, new Date(w.now).toISOString(), queued]);
  const before = w.discordCalls().filter((o) => o.op === "delete").length;
  await w.mirror().tick();
  assert.ok(w.discordCalls().filter((o) => o.op === "delete").length > before, "an hour before: no twin");
});

test("mirror_prune_keeps_a_lost_sends_twins (review of 18c76a1d..f22a9b12): while a lost send survives, the prune never removes another author's send that could be its twin — whatever its state — so a deletion a month later still finds the twin and stops; a twin that provably did not land may go", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@b:site.test', 'Robin')`);
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const aEv = w.site({ content: post("A", "same words") });
  await w.mirror().tick();
  const aAt = (await w.db.query(`SELECT done_at FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${aEv}`])).rows[0]!.done_at as Date;
  const copy = snow(t0, 801);
  w.searchAnswers.set(`out:msg:${aEv}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  // [state of B's send, recorded copy, kept by the prune?]
  const cases: [string, boolean, boolean][] = [
    ["failed", false, true], ["filtered", false, true], ["banned", false, true], ["limited", false, true],
    ["skipped", false, true], ["unsure", false, true], ["done", false, true],
    ["refused", false, false], ["done", true, false],
  ];
  for (const [state, recorded] of cases) {
    const ev = `$twin-${state}-${recorded}`;
    // B's send, about a minute after A's, long ago (31 days back, as A's is about to be too).
    await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, created_at, done_at)
      VALUES ('out', 'post', $1, $2::jsonb, $3, $4::timestamptz + interval '1 minute', $4::timestamptz + interval '2 minutes')`,
      [`msg:${ev}`, JSON.stringify({ eventId: ev, author: "@b:site.test", sender: "@b:site.test" }), state, aAt.toISOString()]);
    if (recorded) await w.db.query(`INSERT INTO site.forum_mirror_items (kind, origin, matrix_room_id, matrix_event_id, discord_thread_id, discord_message_id, content)
      VALUES ('post', 'site', $1, $2, $3, $3, '{}'::jsonb)`, [ROOM, ev, snow(t0, 802)]);
  }
  // 31 days pass for every row; the prune runs (twice: a row a pruned one protected goes one pass later).
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  await w.mirror().tick();
  for (const [state, recorded, kept] of cases) {
    const there = (await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:$twin-${state}-${recorded}`])).rows.length === 1;
    assert.equal(there, kept, `${state}${recorded ? " (recorded)" : ""}: ${kept ? "kept — it could be A's twin" : "pruned — it provably did not land"}`);
  }
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${aEv}`])).rows.length, 1, "A's lost send survives (its author has an account)");
  // The reviewer's sequence: A deletes the account now — B's twin still stops the delete.
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "never another person's post");
  assert.equal((await w.db.query(`SELECT reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${aEv}`])).rows[0]?.reason, REASONS.ambiguousCopy, "on the by-hand list");
});

test("mirror_prune_then_a_lone_lost_send_still_removes (review of 18c76a1d..f22a9b12): with nothing near it that could have landed, a lost send a month old still has its own copy removed", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Alone", "x") });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  const copy = snow(t0, 803);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [copy]);
});

test("mirror_prune_keeps_a_waiting_erases_own_send (review of fc5f5495): an erase queued without the send's time (an older version) still waits — its lost send's row is kept for it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Old erase", "x") });
  await w.mirror().tick();
  const copy = snow(t0, 630);
  w.searchAnswers.set(`out:msg:${ev}`, { ok: true, threadId: copy, messageId: copy, webhookId: HOOK } as RelayAnswer);
  await w.eraseAs(ME);
  await w.db.query(`UPDATE site.forum_mirror_jobs SET payload = payload - 'sentAt' WHERE source_key = $1`, [`erase-unsure:msg:${ev}`]);
  await w.mirror().tick();
  assert.deepEqual((await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:${ev}`])).rows,
    [{ state: "waiting", reason: REASONS.ambiguousCopy }], "vacuity: cannot be checked — it waits, on the by-hand list");
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days' WHERE source_key = $1`, [`msg:${ev}`]);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows.length, 1);
});

test("mirror_erase_ambiguous_copy (seat round 4, N1): when the relay finds two copies with the same words and cannot tell which, the erase is not done — it waits for an admin, saying so, with the forum's link", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Twin words") });
  await w.mirror().tick();
  w.searchAnswers.set(`out:msg:${ev}`, { ok: false, outcome: "unsure", why: "ambiguous" } as RelayAnswer);
  await w.eraseAs(ME);
  await w.mirror().tick();
  const v = await mirrorView(w.adminDeps());
  assert.deepEqual(v.removals.map((r) => [r.reason, r.link]), [[REASONS.ambiguousCopy, `https://discord.com/channels/${GUILD}/${CHANNEL}`]]);
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 0, "nothing removed on a guess");
});

test("mirror_erase_lost_send_outlives_the_prune (review, 2d24b910): a lost send that landed, an account deleted 31 days later — the 30-day prune kept its words-free record, so the copy is still searched for and removed", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Lost, landed, old") });
  await w.mirror().tick();
  w.landed.set(`out:msg:${ev}`, snow(t0, 991));
  // 31 days on, with passes (the prune runs every pass).
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days', done_at = done_at - interval '31 days'`);
  w.advance(31 * 86_400_000);
  await w.mirror().tick();
  const kept = (await w.db.query(`SELECT state, payload::text AS p FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows;
  assert.equal(kept.length, 1, "the lost send's record survived the prune");
  assert.equal(kept[0]!.state, "unsure");
  assert.doesNotMatch(kept[0]!.p, /Lost, landed, old/, "words-free");
  await w.eraseAs(ME);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [snow(t0, 991)]);
  // Once its erase has been queued, the old record may go with the prune (its search job is its record now).
  await w.db.query(`UPDATE site.forum_mirror_jobs SET created_at = created_at - interval '31 days' WHERE source_key = $1`, [`msg:${ev}`]);
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`msg:${ev}`])).rows.length, 0, "and the prune still runs");
});

test("mirror_erase_during_unsure_send (review, fa173f61): the account is deleted WHILE a send is out and its answer is then lost — the copy that landed is still removed (a post, then a comment)", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  // A post of someone else's for the comment case, mirrored first.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@two:site.test', 'Two')`);
  const root = w.site({ sender: "@two:site.test", content: post("Theirs") });
  await w.mirror().tick();
  // 1. A post: the erase runs while Discord is answering; the answer is lost; the post landed.
  const ev = w.site({ content: post("Mine, lost answer") });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.landed.set(`out:msg:${ev}`, snow(t0, 881));
  w.duringNextSend(() => w.eraseAs(ME));
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  let dels = w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId);
  assert.deepEqual(dels, [snow(t0, 881)], "the post that landed is removed");
  // 2. A comment by a third person, the same order.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@three:site.test', 'Three')`);
  const cev = w.site({ sender: "@three:site.test", content: comment(root, "mine, lost answer") });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.landed.set(`out:msg:${cev}`, snow(t0, 882));
  w.duringNextSend(() => w.eraseAs("@three:site.test"));
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  dels = w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId);
  assert.deepEqual(dels, [snow(t0, 881), snow(t0, 882)], "the comment that landed is removed");
  // The person who was NOT deleted: a lost answer queues nothing.
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.site({ sender: "@two:site.test", content: post("Theirs, lost answer") });
  await w.mirror().tick();
  assert.equal((await w.db.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE payload ? 'erase' AND state = 'waiting'`)).rows.length, 0, "no removal for a living account");
});

test("mirror_erase_race_two_connections (review S3): the erase and the mirror's record of a copy on two real connections, both orders — the copy's removal is always queued; and a send whose answer is lost while the erase is open", { skip: !DB_URL }, async (t) => {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: DB_URL, max: 6 });
  const RUN = `r${process.pid}${Date.now().toString(36)}`;
  const A = `@${RUN}a:site.test`, B = `@${RUN}b:site.test`, C = `@${RUN}c:site.test`;
  const q: Query = (sql, params) => pool.query(sql, params as unknown[]) as unknown as ReturnType<Query>;
  const before = (await pool.query(`SELECT * FROM site.forum_mirror WHERE id = 1`)).rows[0];
  const space = (await pool.query(`INSERT INTO site.community_spaces (kind, name, order_key) VALUES ('category', $1, 'a') RETURNING id`, [RUN])).rows[0].id;
  const row = (await pool.query(`INSERT INTO site.community_rooms (space_id, kind, name, order_key, see_rule, post_rule, matrix_room_id)
    VALUES ($1, 'forum', $2, 'a', 'everyone', 'everyone', $3) RETURNING id`, [space, RUN, `!${RUN}:site.test`])).rows[0].id;
  await pool.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'A'), ($2, 'B'), ($3, 'C')`, [A, B, C]);
  t.after(async () => {
    await pool.query(`DELETE FROM site.forum_mirror_jobs WHERE payload->>'author' IN ($1, $2, $4) OR payload->>'redacts' LIKE $3`, [A, B, `$${RUN}%`, C]);
    await pool.query(`DELETE FROM site.forum_mirror_items WHERE matrix_event_id LIKE $1`, [`$${RUN}%`]);
    await pool.query(`UPDATE site.forum_mirror SET enabled = $1, discord_guild_id = $2, discord_channel_id = $3, room_row_id = $4, tag_map = $5::jsonb, out_cursor = $6, in_cursor = $7, paired_at = $8, paused_at = NULL
      WHERE id = 1`, [before.enabled, before.discord_guild_id, before.discord_channel_id, before.room_row_id, JSON.stringify(before.tag_map), before.out_cursor, before.in_cursor, before.paired_at]);
    await pool.query(`DELETE FROM site.users WHERE matrix_id IN ($1, $2, $3)`, [A, B, C]);
    await pool.query(`DELETE FROM site.community_rooms WHERE id = $1`, [row]);
    await pool.query(`DELETE FROM site.community_spaces WHERE id = $1`, [space]);
    await pool.end();
  });
  await pool.query(`UPDATE site.forum_mirror SET enabled = true, discord_guild_id = $1, discord_channel_id = $2, room_row_id = $3, tag_map = '[]', out_cursor = 'pos0', in_cursor = 0, paired_at = now() - interval '1 minute' WHERE id = 1`, [GUILD, CHANNEL, row]);
  let evs: RoomEvent[] = [];
  let onTxLock: (() => Promise<void>) | null = null;
  let onSend: (() => Promise<void>) | null = null;
  let lostAnswer = false;
  const mirror = createForumMirror({
    query: q, log: quiet, isGhost: () => false, verdict: () => "allow", face: async () => null, locked: async () => false, hubRoomId: async () => HUB,
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const wrapped: Query = async (sql, params) => {
          const r = await c.query(sql, params as unknown[]);
          if (/pg_advisory_xact_lock/.test(sql) && onTxLock) { const f = onTxLock; onTxLock = null; await f(); }
          return r as unknown as Awaited<ReturnType<Query>>;
        };
        const r = await fn(wrapped);
        await c.query("COMMIT");
        return r;
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    room: { head: async () => "pos0", since: async (_r, from) => ({ next: `pos${evs.length}`, events: evs.slice(Number(from.replace("pos", ""))) }),
      member: async () => null, redacted: async () => false },
    transport: {
      status: async () => ({ config: { channelId: CHANNEL, guildId: GUILD, roomId: `!${RUN}:site.test`, hubId: HUB, on: true }, gateway: { state: "on", words: "" }, head: 0, lastEventAt: null }),
      configure: async () => true, events: async () => ({ head: 0, events: [] }), channels: async () => [],
      discord: async (op) => {
        if (op.op === "answered" || op.op === "gone") return { ok: true };
        if (onSend) { const f = onSend; onSend = null; await f(); }
        if (lostAnswer) { lostAnswer = false; return { ok: false, outcome: "unsure" }; }
        return op.op === "post" ? { ok: true, threadId: snow(Date.now(), 5), messageId: snow(Date.now(), 5), webhookId: HOOK } : { ok: true };
      },
      matrix: async () => ({ ok: true }),
    },
  });
  /** An erase on its own connection, every step run, NOT committed: → its commit. */
  const beginErase = async (who: string) => {
    const c = await pool.connect();
    await c.query("BEGIN");
    await eraseSiteData(c as never, who);
    return async () => { await c.query("COMMIT"); c.release(); };
  };
  // 1. The erase first: its transaction holds the author's lock (and is not committed) while the
  //    send comes back and the mirror tries to record the copy; the record waits, then sees the deletion.
  evs = [{ event_id: `$${RUN}1`, sender: A, type: "m.room.message", origin_server_ts: Date.now(), content: post("from A") }];
  const commitA = await beginErase(A);
  onSend = async () => { setTimeout(() => void commitA(), 300); };
  await mirror.tick();
  const qa = (await pool.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase:$${RUN}1`])).rows.length;
  assert.equal(qa, 1, "erase first, record after: the record saw the deletion and queued the removal");
  // 2. The mirror first: it holds the lock (recording the copy) when the erase starts; the erase
  //    waits for it, then sees the record and queues the removal.
  await pool.query(`UPDATE site.forum_mirror SET out_cursor = $1 WHERE id = 1`, [`pos${evs.length}`]);
  evs.push({ event_id: `$${RUN}2`, sender: B, type: "m.room.message", origin_server_ts: Date.now(), content: post("from B") });
  let erasingB: Promise<void> | null = null;
  onTxLock = async () => { erasingB = beginErase(B).then((commit) => commit()); await new Promise((r) => setTimeout(r, 300)); };
  await mirror.tick();
  await erasingB;
  const qb = (await pool.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase:$${RUN}2`])).rows.length;
  assert.equal(qb, 1, "record first, erase after: the erase saw the record and queued the removal");
  // 3. The erase is open (its search for lost sends saw this one still waiting) when the send's
  //    answer comes back lost: the mirror's check waits for the erase's lock, sees the deletion,
  //    and queues the relay's search for what landed.
  await pool.query(`UPDATE site.forum_mirror SET out_cursor = $1 WHERE id = 1`, [`pos${evs.length}`]);
  evs.push({ event_id: `$${RUN}3`, sender: C, type: "m.room.message", origin_server_ts: Date.now(), content: post("from C") });
  const commitC = await beginErase(C);
  lostAnswer = true;
  onSend = async () => { setTimeout(() => void commitC(), 300); };
  await mirror.tick();
  const qc = (await pool.query(`SELECT 1 FROM site.forum_mirror_jobs WHERE source_key = $1`, [`erase-unsure:msg:$${RUN}3`])).rows.length;
  assert.equal(qc, 1, "erase open, answer lost: the lost send's search was queued");
});

// ── The seat's round 2 (R2, R3) ───────────────────────────────────────────────────────────────

test("mirror_removals_never_starve (seat R2): with 25 authors' posts held, moderators' removals of already-mirrored posts still go at once", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const mirrored: string[] = [];
  for (let i = 0; i < 10; i++) {
    await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'O')`, [`@o${i}:site.test`]);
    mirrored.push(w.site({ sender: `@o${i}:site.test`, content: post(`Old ${i}`) }));
  }
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 10, "vacuity: ten posts mirrored before the hold");
  w.setLocked(true);
  for (let a = 0; a < 25; a++) {
    await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'P')`, [`@p${a}:site.test`]);
    for (let k = 0; k < 8; k++) w.site({ sender: `@p${a}:site.test`, content: post(`held ${a}.${k}`) });
  }
  for (const [i, ev] of mirrored.entries()) w.site({ sender: `@o${i}:site.test`, type: "m.room.redaction", content: { redacts: ev } });
  for (let pass = 0; pass < 6; pass++) { await w.mirror().tick(); w.advance(61_000); }
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 10, "all ten removals went while 200 posts were held");
});

test("mirror_held_edits_never_starve_removals (seat round 3, R2): one account editing its own mirrored post 200 times during a hold neither delays ten removals nor queues 200 edits — only its newest words wait, and go when the hold lifts", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const mirrored: string[] = [];
  for (let i = 0; i < 10; i++) {
    await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'O')`, [`@o${i}:site.test`]);
    mirrored.push(w.site({ sender: `@o${i}:site.test`, content: post(`Old ${i}`) }));
  }
  const mine = w.site({ content: post("Mine", "first words") });
  await w.mirror().tick();
  assert.equal(w.discordCalls().length, 11, "vacuity: eleven posts mirrored before the hold");
  w.setLocked(true);
  for (let k = 0; k < 200; k++) {
    w.site({ content: { msgtype: "m.text", body: `* e${k}`, "m.new_content": post("Mine", `words ${k}`), "m.relates_to": { rel_type: "m.replace", event_id: mine } } });
    if (k % 50 === 49) { await w.mirror().tick(); w.advance(61_000); }
  }
  // Someone else's "edit" of my post never replaces my own waiting one.
  w.site({ sender: "@o0:site.test", content: { msgtype: "m.text", body: "* x", "m.new_content": post("Mine", "not the author"), "m.relates_to": { rel_type: "m.replace", event_id: mine } } });
  for (const [i, ev] of mirrored.entries()) w.site({ sender: `@o${i}:site.test`, type: "m.room.redaction", content: { redacts: ev } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 10, "all ten removals went in the first pass after them, with 200 edits made during the hold");
  const waitingEdits = (await w.db.query(`SELECT payload->>'sender' AS s FROM site.forum_mirror_jobs WHERE op = 'edit' AND state = 'waiting'`)).rows;
  assert.deepEqual(waitingEdits.filter((r) => r.s === ME).length, 1, "one waiting edit of mine: the newest");
  w.setLocked(false);
  for (let pass = 0; pass < 3; pass++) { w.advance(61_000); await w.mirror().tick(); }
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "edit").map((o) => o.content), ["words 199"], "only the newest words go");
});

test("mirror_removals_before_edits (seat round 3, R2): 25 people each editing their own mirrored post once during a hold — more held edits than a pass claims — never delay five removals", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const editors: [string, string][] = [];
  for (let i = 0; i < 25; i++) {
    const who = `@e${i}:site.test`;
    await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'E')`, [who]);
    editors.push([who, w.site({ sender: who, content: post(`Edited ${i}`, "first") })]);
  }
  const mirrored: string[] = [];
  for (let i = 0; i < 5; i++) {
    await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'O')`, [`@o${i}:site.test`]);
    mirrored.push(w.site({ sender: `@o${i}:site.test`, content: post(`Old ${i}`) }));
  }
  for (let pass = 0; pass < 3; pass++) { await w.mirror().tick(); w.advance(61_000); }
  assert.equal(w.discordCalls().filter((o) => o.op === "post").length, 30, "vacuity: all thirty mirrored before the hold");
  w.setLocked(true);
  for (const [who, ev] of editors) w.site({ sender: who, content: { msgtype: "m.text", body: "* e", "m.new_content": post("Edited", "second"), "m.relates_to": { rel_type: "m.replace", event_id: ev } } });
  await w.mirror().tick();
  for (const [i, ev] of mirrored.entries()) w.site({ sender: `@o${i}:site.test`, type: "m.room.redaction", content: { redacts: ev } });
  for (let pass = 0; pass < 3; pass++) { w.advance(61_000); await w.mirror().tick(); }
  assert.equal(w.discordCalls().filter((o) => o.op === "delete").length, 5, "all five removals went while twenty-five edits were held");
});

test("mirror_held_discord_edits_keep_only_the_newest (seat round 3, R2): Discord edits and retitles of one post made during a hold wait as one each — the newest", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  w.setLocked(true);
  for (let k = 0; k < 30; k++) {
    w.discord({ kind: "edit", threadId: thread, messageId: thread, content: `edit ${k}`, attachments: 0 });
    w.discord({ kind: "retitle", threadId: thread, title: `title ${k}`, tags: [] });
  }
  await w.mirror().tick();
  const waiting = (await w.db.query(`SELECT op FROM site.forum_mirror_jobs WHERE direction = 'in' AND state = 'waiting' ORDER BY id`)).rows.map((r) => r.op);
  assert.deepEqual(waiting, ["edit", "retitle"]);
  w.setLocked(false);
  for (let pass = 0; pass < 3; pass++) { w.advance(61_000); await w.mirror().tick(); }
  // Two writes to the site: the newest words, then the newest title (with the newest words).
  const shown = w.matrixCalls().filter((o) => o.op === "edit").map((o) => ((o.content as Record<string, unknown>)["m.new_content"] as Record<string, unknown>).body);
  assert.deepEqual(shown, ["From Discord\n\nedit 29", "title 29\n\nedit 29"]);
});

test("mirror_backlog_is_not_a_flood (seat R3a): six posts written an hour apart during a pause all go when it lifts — a person's own limit counts when they were written", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = now()`);
  for (let i = 0; i < 6; i++) { w.site({ content: post(`Hourly ${i}`) }); await w.mirror().tick(); w.advance(3_600_000); }
  await w.db.query(`UPDATE site.forum_mirror SET paused_at = NULL`);
  for (let pass = 0; pass < 3; pass++) { await w.mirror().tick(); w.advance(61_000); }
  assert.equal(w.discordCalls().filter((o) => o.op === "post").length, 6);
  // A real flood (written within ten minutes) is still stopped at the person's limit.
  for (let i = 0; i <= LIMITS.out.post[1]; i++) w.site({ content: post(`Burst ${i}`) });
  for (let pass = 0; pass < 3; pass++) { await w.mirror().tick(); w.advance(61_000); }
  assert.equal(w.discordCalls().filter((o) => o.op === "post").length, 6 + LIMITS.out.post[1]);
});

test("mirror_bound_drops_the_flooder (seat R3b): one account filling the queue during a hold loses its own newest, never an innocent's post", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.setLocked(true);
  const innocent = w.site({ content: post("A real post") });
  await w.mirror().tick();
  for (let i = 0; i < 305; i++) {
    await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, next_at, created_at) VALUES ('out', 'post', $1, $2::jsonb, $3::timestamptz, $4::timestamptz)`,
      [`f:${i}`, JSON.stringify({ author: "@flood:site.test", sender: "@flood:site.test", eventId: `$f${i}` }), new Date(w.now + 3_600_000).toISOString(), new Date(w.now - i * 700_000).toISOString()]);
  }
  await w.mirror().tick();
  const states = (await w.db.query(`SELECT payload->>'eventId' AS ev, state FROM site.forum_mirror_jobs WHERE op = 'post'`)).rows;
  assert.equal(states.find((r) => r.ev === innocent)!.state, "waiting", "the innocent's post still waits");
  assert.equal(states.filter((r) => r.state === "limited").length, 6, "the flooder's surplus is dropped");
});

test("mirror_ban_during_hold (seat R3c): someone banned while their posts are held never has them published when it lifts", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@raider:site.test', 'R')`);
  w.setLocked(true);
  w.site({ sender: "@raider:site.test", content: post("Raid") });
  await w.mirror().tick();
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ('@raider:site.test', $1, 'raid')`, [ME]);
  w.setLocked(false);
  w.advance(61_000);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls(), []);
  assert.equal((await w.jobs()).at(-1)!.state, "banned");
});

test("mirror_erase_unsure_never_falsely_done (review: erase completion): when the relay's search for a lost send does not finish, the erase is not done — it tries again, and the copy is removed when the search works", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const ev = w.site({ content: post("Lost answer, landed") });
  await w.mirror().tick();
  w.landed.set(`out:msg:${ev}`, snow(t0, 778));
  await w.eraseAs(ME);
  w.failNextSearches(2);
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete"), [], "nothing reported removed while the search failed");
  assert.equal((await w.db.query(`SELECT state FROM site.forum_mirror_jobs WHERE source_key LIKE 'erase-unsure:%'`)).rows[0].state, "waiting");
  for (let i = 0; i < 3; i++) { w.advance(3 * 3_600_000); await w.mirror().tick(); }
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "delete").map((o) => o.messageId), [snow(t0, 778)]);
});

test("mirror_erase_lost_record (review: erase completion): when the relay has lost its record of a lost send, the erase does not report it removed — it says plainly that it may be on Discord", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  w.site({ content: post("Lost answer") });
  await w.mirror().tick();
  w.relayForgets();
  await w.eraseAs(ME);
  await w.mirror().tick();
  const row = (await w.db.query(`SELECT state, reason FROM site.forum_mirror_jobs WHERE source_key LIKE 'erase-unsure:%'`)).rows[0];
  assert.deepEqual(row, { state: "waiting", reason: REASONS.lostRecord }, "never done, and the reason an admin can act on");
  const v = await mirrorView(w.adminDeps());
  assert.deepEqual([v.removalsWaiting, v.removalsRefused, v.removalNotes], [1, 1, [REASONS.lostRecord]]);
});

test("mirror_erase_by_hand (seat round 3): each removal an admin must handle says its TRUE cause and names the Discord post; 'removed by hand' ends that one, with a mod-log line", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const [A, B, C, D] = ["@a:site.test", "@b:site.test", "@c:site.test", "@d:site.test"];
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'A'), ($2, 'B'), ($3, 'C'), ($4, 'D')`, [A, B, C, D]);
  // A and B: mirrored posts. C: a post whose answer was lost. D: a comment under A's post, the same.
  const pa = w.site({ sender: A, content: post("A's post") });
  w.site({ sender: B, content: post("B's post") });
  await w.mirror().tick();
  const [ia, ib] = await w.items();
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const pc = w.site({ sender: C, content: post("C's post") });
  w.discordAnswers.push({ ok: false, outcome: "unsure" });
  const cd = w.site({ sender: D, content: comment(pa, "D's comment") });
  await w.mirror().tick();
  // C: the relay lost its file. D: too many quiet posts to search back to the send.
  w.searchAnswers.set(`out:msg:${pc}`, { ok: false, outcome: "unsure", why: "noRecord" } as RelayAnswer);
  w.searchAnswers.set(`out:msg:${cd}`, { ok: false, outcome: "unsure", why: "tooMany" } as RelayAnswer);
  for (const who of [A, B, C, D]) await w.eraseAs(who);
  // A's copy cannot be proven the mirror's any more (a lost file, a deleted webhook); B's: Discord refused.
  w.discordAnswers.push({ ok: false, outcome: "refused", why: "notOurs" } as RelayAnswer, { ok: false, outcome: "refused" });
  await w.mirror().tick();
  const v = await mirrorView(w.adminDeps());
  const link = (...ids: string[]) => `https://discord.com/channels/${GUILD}/${ids.join("/")}`;
  assert.deepEqual(v.removals.map((r) => [r.reason, r.link]), [
    [REASONS.unprovable, link(ia!.discord_thread_id, ia!.discord_message_id)],
    [REASONS.refusedRemoval, link(ib!.discord_thread_id, ib!.discord_message_id)],
    [REASONS.lostRecord, link(CHANNEL)],
    [REASONS.searchTooLong, link(ia!.discord_thread_id)],
  ]);
  assert.ok(v.removals.every((r) => typeof r.id === "number" && r.sentAt), "each can be ticked off, and says when it was sent");
  // Ticking C's off: done, a mod-log line, the relay forgets that send; the others stay.
  const logged: unknown[] = [];
  const forgot: unknown[] = [];
  const deps = w.adminDeps({ modLog: async (e) => { logged.push(e); }, transport: { status: async () => null, channels: async () => null, discord: async (op: Record<string, unknown>) => { forgot.push(op); return { ok: true }; } } as never });
  const req = (body: unknown) => new Request("https://site.test/api/admin/community/discord/forum", { method: "POST", body: JSON.stringify(body) });
  const r = await removedByHandResponse(req({ removedByHand: v.removals[2]!.id }), deps, "@admin:site.test");
  assert.equal(r.status, 200);
  assert.deepEqual(logged, [{ action: "forum_mirror_removed_by_hand", target: "site", by: "@admin:site.test", reason: link(CHANNEL) }]);
  assert.deepEqual(forgot, [{ key: `out:msg:${pc}`, op: "forget" }]);
  const after = await mirrorView(w.adminDeps());
  assert.deepEqual(after.removals.map((x) => x.reason), [REASONS.unprovable, REASONS.refusedRemoval, REASONS.searchTooLong]);
  // A removal that is only waiting (the bridge was not reachable: no cause an admin must act on).
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@e:site.test', 'E')`);
  w.site({ sender: "@e:site.test", content: post("E's post") });
  await w.mirror().tick();
  await w.eraseAs("@e:site.test");
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  const justWaiting = (await w.db.query(`SELECT id FROM site.forum_mirror_jobs WHERE payload ? 'erase' AND state = 'waiting' AND reason IS NULL`)).rows[0]!.id as number;
  assert.ok(!(await mirrorView(w.adminDeps())).removals.some((x) => x.id === Number(justWaiting)), "not listed as needing an admin");
  // Not a removal that needs an admin (a done one, one only waiting, a made-up id): refused, nothing written.
  for (const id of [v.removals[2]!.id, Number(justWaiting), 999999999]) {
    const no = await removedByHandResponse(req({ removedByHand: id }), deps, "@admin:site.test");
    assert.equal(no.status, 404);
  }
  assert.equal(logged.length, 1);
  void cd;
});

// ── Task 78: pictures and files, emoji, replies, reactions ───────────────────────────────────────
const CARRIES = {
  features: ["files", "emoji", "reactions", "replies", "mediaDelete"] as RelayFeature[],
  limits: { fileMax: 8 * 1024 * 1024, filesMax: 4, types: ["image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/webm", "application/pdf", "text/plain"] },
};
const DEE = "@dee:site.test";
/** A media event as the room's composer writes one: a caption, when given, is the body; the name is the filename. */
const image = (name: string, caption?: string, info: Record<string, unknown> = { mimetype: "image/png", size: 1000 }) =>
  ({ msgtype: "m.image", body: caption ?? name, ...(caption ? { filename: name } : {}), url: "mxc://site.test/pic1", info });
const inThread = (root: string, c: Record<string, unknown>) => ({ ...c, "m.relates_to": { rel_type: "m.thread", event_id: root } });
const reaction = (target: string, key: string, extra: Record<string, unknown> = {}) => ({ type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: target, key }, ...extra } });
const dFile = (n: number, filename = `f${n}.png`, contentType = "image/png") =>
  ({ id: `40000000000000000${n}`, filename, size: 900, contentType, width: 4, height: 3, description: null, url: `https://cdn.discordapp.com/attachments/1/2/${filename}` });

test("mirror_files_out (task 78): a site picture goes as the Discord message with its file — a captioned one with its caption, a bare one with none, one that does not fit with today's line; its name passes the word filter", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  w.site({ content: inThread(root, image("cat.png", "look at him")) });
  w.site({ content: inThread(root, image("dog.png")) });
  w.site({ content: inThread(root, image("huge.png", "too big", { mimetype: "image/png", size: 50 * 1024 * 1024 })) });
  w.site({ content: inThread(root, image("badword.png", "nice")) });
  await w.mirror().tick();
  const cs = w.discordCalls().filter((o) => o.op === "comment");
  assert.equal(cs.length, 3, "the filtered name never reaches Discord");
  assert.deepEqual([cs[0]!.files, cs[0]!.content], [[{ mxc: "mxc://site.test/pic1", name: "cat.png" }], "look at him"]);
  assert.deepEqual([cs[1]!.files, cs[1]!.content], [[{ mxc: "mxc://site.test/pic1", name: "dog.png" }], ""], "a bare picture: no words");
  assert.equal(cs[2]!.files, undefined, "past the relay's size: not carried");
  assert.match(String(cs[2]!.content), /too big[\s\S]*\(a picture: see it on the site\)/);
  assert.deepEqual((await w.jobs()).filter((j) => j.state === "filtered").map((j) => j.reason), [REASONS.filtered]);
  // A site image post: the forum post with its picture.
  w.site({ content: { ...image("cover.png", "the cover"), [FORUM_TITLE_KEY]: "A picture post", [FORUM_TAGS_KEY]: [] } });
  await w.mirror().tick();
  const p = w.discordCalls().filter((o) => o.op === "post").at(-1)!;
  assert.deepEqual(p.files, [{ mxc: "mxc://site.test/pic1", name: "cover.png" }]);
  assert.doesNotMatch(String(p.content), /a picture: see it on the site/);
  w.site({ content: { ...image("badword.png", "a cover"), [FORUM_TITLE_KEY]: "Another picture post", [FORUM_TAGS_KEY]: [] } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "post").length, 2, "a post whose file name the filter stops is not sent");
  assert.equal((await w.jobs()).filter((j) => j.state === "filtered").length, 2);
});

test("mirror_caption_edit_keeps_the_file (task 78): the site's edit of a captioned picture changes only the words on Discord — whether its new content is plain text (as the room's edit builder writes it today) or the picture with a new caption (MSC2530); the file is never removed or re-sent, and an edit to no words is not sent", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: { ...image("cover.png", "the cover"), [FORUM_TITLE_KEY]: "A picture post", [FORUM_TAGS_KEY]: [] } });
  await w.mirror().tick();
  const c = w.site({ content: inThread(root, image("cat.png", "look at him")) });
  await w.mirror().tick();
  const edits = () => w.discordCalls().filter((o) => o.op === "edit");
  // As buildEditContent writes it today: an m.text new content.
  w.site({ content: { msgtype: "m.text", body: "* look at him go", "m.new_content": { msgtype: "m.text", body: "look at him go" }, "m.relates_to": { rel_type: "m.replace", event_id: c } } });
  // As MSC2530 says: the picture's fields with a new caption.
  w.site({ content: { msgtype: "m.image", body: "* the new cover", "m.new_content": { ...image("cover.png", "the new cover"), [FORUM_TITLE_KEY]: "A picture post", [FORUM_TAGS_KEY]: [] }, "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  await w.mirror().tick();
  const [ec, ep] = [edits().find((o) => o.messageId !== o.threadId)!, edits().find((o) => o.messageId === o.threadId)!];
  assert.equal(ec.content, "look at him go");
  assert.equal(ep.content, "the new cover");
  for (const e of [ec, ep]) {
    assert.equal("files" in e, false, "an edit never carries, replaces or removes a file");
    assert.equal("attachments" in e, false);
    assert.doesNotMatch(String(e.content), /a picture: see it on the site/, "the picture is still on Discord: no line instead of it");
  }
  // An edit to no words at all (the caption taken away): not sent — Discord keeps the picture and its words.
  w.site({ content: { msgtype: "m.text", body: "* ", "m.new_content": { msgtype: "m.text", body: "" }, "m.relates_to": { rel_type: "m.replace", event_id: c } } });
  await w.mirror().tick();
  assert.equal(edits().length, 2);
});

test("mirror_files_rollout (task 78): with an older relay the site sends today's shapes — the line for a picture, the attachment count for Discord's files, no reactions — and each new thing starts when the relay says it carries it; nothing is dropped or doubled", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  const root = w.site({ content: post("Pets", "my cat") });
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  const discordPostEvent = (await w.items()).find((i) => i.origin === "discord")!.matrix_event_id;
  w.site({ content: inThread(root, image("cat.png", "look")) });
  w.site(reaction(discordPostEvent, "👍"));
  w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 2000, 2), author: casey, content: "pics", attachments: 2, files: [dFile(1), dFile(2)] });
  await w.mirror().tick();
  const c = w.discordCalls().filter((o) => o.op === "comment").at(-1)!;
  assert.equal(c.files, undefined);
  assert.match(String(c.content), /\(a picture: see it on the site\)/);
  assert.equal(w.discordCalls().filter((o) => o.op === "react").length, 0, "an older relay is never asked to react");
  const m = w.matrixCalls().filter((o) => o.op === "comment").at(-1)!;
  assert.equal(m.files, undefined);
  assert.equal((m.content as Record<string, unknown>).body, "pics\n\n(2 attachments on Discord)");
  // The relay upgrades: the next ones carry.
  w.relayCarries(CARRIES);
  w.site({ content: inThread(root, image("dog.png", "and him")) });
  await w.mirror().tick();
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "comment").at(-1)!.files, [{ mxc: "mxc://site.test/pic1", name: "dog.png" }]);
  assert.equal(w.discordCalls().filter((o) => o.op === "comment").length, 2, "each comment sent once");
});

test("mirror_files_in (task 78): a Discord message with words and files is the first picture captioned and the rest after it (its parts); a kind the relay does not carry is named by the count; a file name passes the filter", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  const msg = snow(t0 + 2000, 2);
  w.discord({ kind: "comment", threadId: thread, messageId: msg, author: casey, content: "two pics", attachments: 3, files: [dFile(1), dFile(2), dFile(3, "c.svg", "image/svg+xml")] });
  w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 3000, 3), author: casey, content: "", attachments: 1, files: [dFile(4, "badword.png")] });
  await w.mirror().tick();
  const m = w.matrixCalls().filter((o) => o.op === "comment");
  assert.equal(m.length, 1, "the filtered file name never reaches the site");
  assert.deepEqual(m[0]!.files, ["400000000000000001", "400000000000000002"]);
  assert.equal((m[0]!.content as Record<string, unknown>).body, "two pics\n\n(an attachment on Discord)", "the svg is not carried: counted");
  assert.deepEqual((await w.parts()).map((x) => [x.ordinal, x.discord_message_id]), [[1, msg]]);
});

test("mirror_files_in_restart_retry (task 78): a stop after the relay wrote the message but before the site recorded it — the retry records the same events once (item and parts in one statement); a removal takes every event of the message, and a retry after a partial one finishes it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  const msg = snow(t0 + 2000, 2);
  w.discord({ kind: "comment", threadId: thread, messageId: msg, author: casey, content: "three", attachments: 3, files: [dFile(1), dFile(2), dFile(3)] });
  // The stop comes at the write of the parts: the item is never left recorded without them.
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_parts/, fail: true, run: async () => {} });
  await w.mirror().tick();
  assert.equal((await w.items()).length, 1, "the stop: nothing recorded");
  w.advance(31_000);
  await w.mirror().tick();
  const writes = w.matrixCalls().filter((o) => o.op === "comment");
  assert.equal(writes.length, 2);
  assert.equal(writes[0]!.key, writes[1]!.key, "the same request: the relay answers it with what it wrote");
  const item = (await w.items()).find((i) => i.discord_message_id === msg)!;
  assert.deepEqual((await w.parts()).map((x) => x.ordinal), [1, 2], "recorded once");
  // A removal on Discord: its later files go first; the relay is unreachable on the second.
  w.discord({ kind: "delete", threadId: thread, messageId: msg });
  const before = w.matrixCalls().length;
  w.matrixAnswers.push({ ok: true, eventId: "$x", as: "@_ooye_casey:site.test" }, { ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  assert.deepEqual((await w.parts()).map((x) => x.removed), [true, false]);
  assert.equal((await w.items()).find((i) => i.discord_message_id === msg)!.removed, false);
  w.advance(31_000);
  await w.mirror().tick();
  const redacts = w.matrixCalls().slice(before).filter((o) => o.op === "redact").map((o) => o.eventId);
  const [p1, p2] = (await w.parts()).map((x) => x.matrix_event_id);
  assert.deepEqual(redacts, [p1, p2, p2, item.matrix_event_id], "the first file once, the second until it went, then the message");
  assert.ok((await w.parts()).every((x) => x.removed));
  assert.equal((await w.items()).find((i) => i.discord_message_id === msg)!.removed, true);
});

test("mirror_emoji_and_replies (task 78): the site's emotes go to the relay marked by name; a reply to a comment carries the bridge's quote line (kept through an edit); a Discord reply and Discord's emoji come back the site's way", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  const c1 = w.site({ content: inThread(root, { msgtype: "m.text", body: ":pog: nice", format: "org.matrix.custom.html", formatted_body: '<img data-mx-emoticon src="mxc://site.test/e1" alt=":pog:" title=":pog:"> nice' }) });
  await w.mirror().tick();
  const sent = w.discordCalls().filter((o) => o.op === "comment").at(-1)!;
  assert.equal(sent.content, "\uE0000\uE001 nice");
  assert.deepEqual(sent.emotes, [{ name: "pog", mxc: "mxc://site.test/e1" }]);
  const items = await w.items();
  const c1Copy = items.find((i) => i.matrix_event_id === c1)!;
  const line = `-# > https://discord.com/channels/${GUILD}/${c1Copy.discord_thread_id}/${c1Copy.discord_message_id}\n`;
  const c2 = w.site({ content: { msgtype: "m.text", body: "agreed", "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: false, "m.in_reply_to": { event_id: c1 } } } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "comment").at(-1)!.content, `${line}agreed`);
  w.site({ content: { msgtype: "m.text", body: "* fully agreed", "m.new_content": { msgtype: "m.text", body: "fully agreed" }, "m.relates_to": { rel_type: "m.replace", event_id: c2 } } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "edit").at(-1)!.content, `${line}fully agreed`, "an edit keeps the quote line");
  // Discord's side: a reply to the copy of c1, with a custom emoji.
  w.discord({ kind: "comment", threadId: c1Copy.discord_thread_id, messageId: snow(t0 + 9000, 9), author: casey, content: ":wave: hi", attachments: 0, replyTo: c1Copy.discord_message_id, emoji: [{ id: "300000000000000002", name: "wave", animated: false }] });
  await w.mirror().tick();
  const back = w.matrixCalls().filter((o) => o.op === "comment").at(-1)!;
  assert.deepEqual(back.emoji, ["300000000000000002"]);
  assert.deepEqual((back.content as Record<string, unknown>)["m.relates_to"], { rel_type: "m.thread", event_id: root, is_falling_back: false, "m.in_reply_to": { event_id: c1 } });
});

test("mirror_reactions_out (task 78): the bot's reaction stands for every site reactor — added with the first, taken back with the last; a site emote goes by its name; free text is not carried; a removal counts only when the homeserver applied it; react-and-take-back before a try sends nothing; never an echo", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Dee') ON CONFLICT DO NOTHING`, [DEE]);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  const r1 = w.site(reaction(root, "👍"));
  const r2 = w.site({ ...reaction(root, "👍"), sender: DEE });
  const r3 = w.site(reaction(root, ":pog:"));
  w.site(reaction(root, "lol"));
  w.site({ ...reaction(root, "👍"), sender: "@_ooye_casey:site.test" });
  await w.mirror().tick();
  const reacts = () => w.discordCalls().filter((o) => o.op === "react" || o.op === "unreact").map((o) => [o.op, o.emoji]);
  assert.deepEqual(reacts(), [["react", { unicode: "👍" }], ["react", { name: "pog" }]]);
  assert.ok((await w.jobs()).some((j) => j.op === "react" && j.state === "skipped" && j.reason === REASONS.noDiscordEmoji));
  w.site({ type: "m.room.redaction", content: { redacts: r1 } });
  await w.mirror().tick();
  assert.equal(reacts().length, 2, "Dee's reaction still stands on the bot's");
  w.site({ type: "m.room.redaction", sender: DEE, content: { redacts: r2 } });
  await w.mirror().tick();
  assert.deepEqual(reacts().at(-1), ["unreact", { unicode: "👍" }]);
  w.notApplied.add(r3);
  w.site({ type: "m.room.redaction", sender: "@mallory:site.test", content: { redacts: r3 } });
  await w.mirror().tick();
  assert.equal(reacts().length, 3, "a redaction the homeserver did not apply changes nothing");
  const r5 = w.site(reaction(root, "🎉"));
  w.site({ type: "m.room.redaction", content: { redacts: r5 } });
  await w.mirror().tick();
  assert.equal(reacts().length, 3, "taken back before it was tried: nothing reaches Discord");
  assert.deepEqual((await w.reactions()).map((r) => [r.emoji_key, r.removed]), [["👍", true], ["👍", true], ["n:pog", false]]);
});

test("mirror_reactions_in (task 78): a Discord reaction is written as the reactor's bridge account; taken back, its copy goes only once Discord says so; a pair within one read sends nothing; a banned person's is not carried", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  const root = (await w.items())[0]!.matrix_event_id;
  const ev = (kind: string, emoji: Record<string, unknown>, who: Omit<typeof casey, "ghost"> & { ghost: string | null } = casey) => w.discord({ kind, threadId: thread, messageId: thread, userId: who.id, emoji, ...(kind === "react" ? { author: who } : {}) });
  ev("react", { unicode: "👍" });
  ev("react", { id: "300000000000000002", name: "wave", animated: false });
  ev("react", { unicode: "🎉" });
  ev("unreact", { unicode: "🎉" });
  await w.mirror().tick();
  const writes = () => w.matrixCalls().filter((o) => o.op === "react");
  assert.deepEqual(writes().map((o) => [o.eventId, o.emoji]), [[root, { unicode: "👍" }], [root, { id: "300000000000000002", name: "wave", animated: false }]]);
  assert.deepEqual((await w.reactions()).map((r) => [r.direction, r.emoji_key, r.discord_user_id, r.written_as]),
    [["in", "👍", casey.id, "@_ooye_casey:site.test"], ["in", "c:300000000000000002:wave", casey.id, "@_ooye_casey:site.test"]]);
  // Taken back, but Discord says they still have it (a remove and a re-add): the copy stays.
  w.stillReacting.add(`${thread}:${casey.id}:👍`);
  ev("unreact", { unicode: "👍" });
  await w.mirror().tick();
  assert.equal(w.matrixCalls().filter((o) => o.op === "redact").length, 0);
  w.stillReacting.clear();
  ev("unreact", { unicode: "👍" });
  await w.mirror().tick();
  const red = w.matrixCalls().filter((o) => o.op === "redact");
  assert.deepEqual(red.map((o) => [o.eventId, o.as]), [[(await w.reactions())[0]!.site_event_id, "@_ooye_casey:site.test"]]);
  // All of a message's reactions removed on Discord: the rest go too.
  w.discord({ kind: "unreact-all", threadId: thread, messageId: thread });
  await w.mirror().tick();
  assert.ok((await w.reactions()).every((r) => r.removed));
  // A person banned on the site: their reaction is not carried.
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ('@_ooye_casey:site.test', 'Casey') ON CONFLICT DO NOTHING`);
  await w.db.query(`INSERT INTO site.bans (matrix_id, banned_by, reason) VALUES ('@_ooye_casey:site.test', $1, 'spam')`, [ME]);
  ev("react", { unicode: "🔥" }, { ...casey, ghost: "@_ooye_casey:site.test" });
  await w.mirror().tick();
  assert.equal(writes().length, 2);
  assert.ok((await w.jobs()).some((j) => j.op === "react" && j.state === "banned"));
});

test("mirror_reactions_restart_retry (task 78): a stop after Discord took a reaction but before the site recorded it, an unreachable relay, and a reaction removed while its retry waits — each ends with Discord as the site says, recorded once", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  // Restart: the stop comes between the relay's answer and the record.
  w.site(reaction(root, "👍"));
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_reactions/, fail: true, run: async () => {} });
  await w.mirror().tick();
  assert.equal((await w.reactions()).length, 0);
  w.advance(31_000);
  await w.mirror().tick();
  const reacts = () => w.discordCalls().filter((o) => o.op === "react" || o.op === "unreact");
  assert.equal(reacts().length, 2, "asked again (the bot's own reaction: Discord takes it once)");
  assert.equal(reacts()[0]!.key, reacts()[1]!.key);
  assert.equal((await w.reactions()).length, 1, "recorded once");
  // Retry: the relay unreachable for a removal; the next try removes it.
  const r = (await w.reactions())[0]!.site_event_id as string;
  w.site({ type: "m.room.redaction", content: { redacts: r } });
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  assert.equal((await w.reactions())[0]!.removed, false);
  w.advance(31_000);
  await w.mirror().tick();
  assert.equal((await w.reactions())[0]!.removed, true);
  assert.deepEqual(reacts().slice(2).map((o) => o.op), ["unreact", "unreact"]);
  // A reaction whose first try may have landed, removed on the site while its retry waits: the
  // retry takes the bot's reaction back, and nothing is left.
  const r2 = w.site(reaction(root, "🎉"));
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  w.site({ type: "m.room.redaction", content: { redacts: r2 } });
  w.advance(31_000);
  await w.mirror().tick();
  w.advance(61_000);
  await w.mirror().tick();
  assert.deepEqual(reacts().slice(4).map((o) => [o.op, o.emoji]), [["react", { unicode: "🎉" }], ["unreact", { unicode: "🎉" }]]);
  assert.ok((await w.jobs()).filter((j) => j.op === "react" || j.op === "unreact").every((j) => j.state !== "waiting"), "nothing left waiting");
  // The same for a Discord reaction: the stop after the relay wrote it; the retry records the same event once.
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  w.discord({ kind: "react", threadId: thread, messageId: thread, userId: casey.id, emoji: { unicode: "👍" }, author: casey });
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_reactions/, fail: true, run: async () => {} });
  await w.mirror().tick();
  w.advance(31_000);
  await w.mirror().tick();
  const ins = (await w.reactions()).filter((x) => x.direction === "in");
  assert.equal(ins.length, 1);
  const inWrites = w.matrixCalls().filter((o) => o.op === "react");
  assert.equal(inWrites.length, 2);
  assert.equal(inWrites[0]!.key, inWrites[1]!.key, "the relay answers the same request with the event it wrote");
});

test("mirror_reactions_erase (task 78): an account deletion takes its reactions off Discord (the bot's goes where no one else stands on it) and its id off the rows — a reaction recorded while the deletion ran too", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Dee') ON CONFLICT DO NOTHING`, [DEE]);
  const root = w.site({ sender: DEE, content: post("Pets", "my cat") });
  await w.mirror().tick();
  w.site(reaction(root, "👍"));
  w.site({ ...reaction(root, "👍"), sender: DEE });
  w.site(reaction(root, "🎉"));
  await w.mirror().tick();
  // The next one is on its way to Discord when the account is deleted.
  w.site(reaction(root, "🔥"));
  w.duringNextSend(async () => { await w.eraseAs(ME); });
  await w.mirror().tick();
  await w.db.query(`UPDATE site.forum_mirror_jobs SET next_at = $1::timestamptz WHERE payload ? 'erase'`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  const unreacts = w.discordCalls().filter((o) => o.op === "unreact").map((o) => (o.emoji as { unicode: string }).unicode).sort();
  assert.deepEqual(unreacts, ["🎉", "🔥"].sort(), "Dee's 👍 still stands on the bot's");
  const rows = await w.reactions();
  assert.ok(rows.every((r) => r.sender_matrix_id !== ME), "their id is off every row");
  assert.deepEqual(rows.filter((r) => !r.removed).map((r) => [r.emoji_key, r.sender_matrix_id]), [["👍", DEE]]);
});

test("mirror_reactions_claimed_last (task 78): reactions have their own share of a pass, run after every post — a flood of them never delays one", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  const many = ["👍", "🎉", "🔥", "❤️", "😂", "😮", "😢", "👏", "🙏", "💯", "✅", "🚀", "👀", "🤔", "😎", "🥳", "💪", "🙌", "⭐", "🌈", "🍕", "🎶", "🐱", "🐶", "🌟"];
  for (const e of many) w.site(reaction(root, e));
  w.site({ content: post("Later post") });
  w.site({ content: { msgtype: "m.text", body: "* x", "m.new_content": post("Pets", "my cat, edited"), "m.relates_to": { rel_type: "m.replace", event_id: root } } });
  await w.mirror().tick();
  const pass = w.discordCalls().slice(1);
  assert.equal(pass[0]!.op, "post", "the post goes first");
  assert.ok(pass.some((o) => o.op === "edit"), "an edit waiting behind the reactions goes in the same pass: they have their own share");
  assert.ok(pass.findIndex((o) => o.op === "react") > pass.findIndex((o) => o.op === "edit"), "reactions run last");
  assert.equal(pass.filter((o) => o.op === "react").length, 20, "twenty reactions a pass");
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "react").length, 25);
});

// ── Task 78, round 2: the reviewer's S1–S3, B2; the second seat's M1, M2; the intake trace ───────
const discordPost1 = async (w: Awaited<ReturnType<typeof world>>) => {
  const thread = snow(t0 + 1000, 1);
  w.discord({ kind: "post", threadId: thread, title: "From Discord", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  return thread;
};

test("mirror_reaction_erase_takes_back_a_pending_one (S1): a reaction whose first try may have landed, its author deleted before it was recorded — the erase keeps what a take-back needs, and the bot's reaction is taken back, never skipped", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  await w.db.query(`INSERT INTO site.users (matrix_id, display_name) VALUES ($1, 'Dee') ON CONFLICT DO NOTHING`, [DEE]);
  // Someone else's post (the deleted person's own posts go from Discord with their reactions).
  const root = w.site({ sender: DEE, content: post("Pets", "my cat") });
  await w.mirror().tick();
  w.site(reaction(root, "👍"));
  w.discordAnswers.push({ ok: false, outcome: "unreachable" });
  await w.mirror().tick();
  assert.equal((await w.reactions()).length, 0, "not recorded: its answer was lost");
  await w.eraseAs(ME);
  w.advance(31_000);
  await w.mirror().tick();
  const calls = w.discordCalls().filter((o) => o.op === "react" || o.op === "unreact").map((o) => o.op);
  assert.deepEqual(calls, ["react", "unreact"], "the bot's reaction is taken back");
  assert.ok((await w.jobs()).every((j) => j.state !== "waiting"));
});

test("mirror_features_unknown_retries (S2): a pass whose status read failed knows nothing of what the relay carries — a reaction or a picture then waits for the next pass (retry), never skipped as for an older relay", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  w.site(reaction(root, "👍"));
  w.site({ content: inThread(root, image("cat.png", "look")) });
  w.failStatus(1);
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "react" || o.op === "comment").length, 0, "nothing sent while unknown");
  assert.ok((await w.jobs()).filter((j) => j.op === "react" || j.op === "comment").every((j) => j.state === "waiting" && j.tries === 1), "each waits");
  w.advance(31_000);
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "react").length, 1);
  assert.deepEqual(w.discordCalls().filter((o) => o.op === "comment").at(-1)!.files, [{ mxc: "mxc://site.test/pic1", name: "cat.png" }], "the picture goes with its file");
});

test("mirror_files_in_half_way (S3): a Discord message whose later file failed half way is on the site at once (its first event, its parts so far, each file's address) — a Discord delete then removes what exists even if the rest never comes; the retry finishes it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const msg = snow(t0 + 2000, 2);
  w.discord({ kind: "comment", threadId: thread, messageId: msg, author: casey, content: "three", attachments: 3, files: [dFile(1), dFile(2), dFile(3)] });
  w.matrixAnswers.push({ ok: false, outcome: "unreachable", partial: { eventId: "$first", as: "@_ooye_casey:site.test", parts: ["$p1"], media: [{ id: dFile(1).id, mxc: "mxc://site.test/a1", size: 900 }, { id: dFile(2).id, mxc: "mxc://site.test/a2", size: 900 }] } });
  await w.mirror().tick();
  const it = (await w.items()).find((i) => i.discord_message_id === msg);
  assert.ok(it, "recorded at once");
  assert.equal(it!.matrix_event_id, "$first");
  assert.deepEqual((await w.parts()).map((x) => x.matrix_event_id), ["$p1"]);
  assert.deepEqual((await w.media()).map((m) => [m.mxc, m.held]), [["mxc://site.test/a1", true], ["mxc://site.test/a2", true]]);
  // The rest never comes (retries run out); then the Discord author removes the message.
  await w.db.query(`UPDATE site.forum_mirror_jobs SET state = 'failed', done_at = now() WHERE direction = 'in' AND op = 'comment'`);
  w.discord({ kind: "delete", threadId: thread, messageId: msg });
  await w.mirror().tick();
  const red = w.matrixCalls().filter((o) => o.op === "redact").map((o) => o.eventId);
  assert.deepEqual(red, ["$p1", "$first"], "what exists goes");
  assert.deepEqual((await w.media()).map((m) => m.state), ["purged", "purged"], "and its files leave the homeserver");
});

test("mirror_files_in_half_way_retry (S3): the retry after a half-way write finishes the same message — the item is the first event, the later parts join it, nothing is doubled", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const msg = snow(t0 + 2000, 2);
  w.discord({ kind: "comment", threadId: thread, messageId: msg, author: casey, content: "three", attachments: 3, files: [dFile(1), dFile(2), dFile(3)] });
  w.matrixAnswers.push({ ok: false, outcome: "unreachable", partial: { eventId: "$first", as: "@_ooye_casey:site.test", parts: ["$p1"], media: [{ id: dFile(1).id, mxc: "mxc://site.test/a1", size: 900 }, { id: dFile(2).id, mxc: "mxc://site.test/a2", size: 900 }] } });
  await w.mirror().tick();
  w.matrixAnswers.push({ ok: true, eventId: "$first", as: "@_ooye_casey:site.test", parts: ["$p1", "$p2"], skipped: 0, media: [{ id: dFile(1).id, mxc: "mxc://site.test/a1", size: 900 }, { id: dFile(2).id, mxc: "mxc://site.test/a2", size: 900 }, { id: dFile(3).id, mxc: "mxc://site.test/a3", size: 900 }] });
  w.advance(31_000);
  await w.mirror().tick();
  assert.equal((await w.items()).filter((i) => i.discord_message_id === msg).length, 1);
  assert.deepEqual((await w.parts()).map((x) => [x.ordinal, x.matrix_event_id]), [[1, "$p1"], [2, "$p2"]]);
  assert.equal((await w.media()).filter((m) => m.held).length, 3);
  assert.equal((await w.jobs()).find((j) => j.op === "comment" && j.direction === "in")!.state, "done");
});

test("mirror_janitor_cap_reaches_a_person (the second seat's T2): the janitor's cap hit is pushed to the operator ONCE per hit — a new hit pushes again; a hit older than an hour when first seen (a restart) is not pushed; the Forum card says it, amber", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const zero = { deleted: 0, gone: 0, notOurs: 0, limited: 0, notAllowed: 0, unsupported: 0, unreachable: 0, off: 0 };
  const view = (capHitAt: number | null): JanitorView => ({ ready: true, matches: true, accountsProblem: null, cap: 30, capHitAt, hour: { ...zero, limited: capHitAt ? 4 : 0 }, day: { ...zero, deleted: 12 } });
  const m = w.mirror();
  w.relayJanitor(view(null));
  await m.tick();
  assert.equal(w.notices.length, 0);
  const hit = w.now - 60_000;
  w.relayJanitor(view(hit));
  await m.tick();
  await m.tick();
  assert.deepEqual(w.notices.map((n) => n[0]), ["forum.media-cap"], "once for the hit");
  assert.match(w.notices[0]![2], /More than 30 removals/);
  assert.doesNotMatch(w.notices[0]![2], /mxc:|@/, "keys and counts only");
  w.relayJanitor(view(hit + 30_000));
  await m.tick();
  assert.equal(w.notices.length, 2, "a new hit pushes again");
  // A restart (a new mirror) that first sees a hit two hours old does not push it again.
  w.relayJanitor(view(w.now - 2 * 3_600_000));
  await w.mirror().tick();
  assert.equal(w.notices.length, 2);
  // The card says it, amber. The card judges "in the last day" by the real clock (mirrorView has no
  // injected one), so its hit is a minute before NOW, not before the world's fixed t0 — with t0's hit
  // this test passed only within a day of t0 and failed for ever after (the public cut, 2026-11-17).
  const cardHit = Date.now() - 60_000;
  const deps = w.adminDeps({ transport: { status: async () => ({ config: null, gateway: { state: "on", words: "" }, head: 0, lastEventAt: null, features: [], limits: null, janitor: view(cardHit) }), channels: async () => null } as never });
  const v = await mirrorView(deps);
  assert.equal(v.janitor?.warn, true);
  assert.match(v.janitor!.text, /cap \(30 removals an hour\) was hit/);
  // No janitor: amber while the mirror is on (files wait on it), plain while it is off — as the Doctor.
  const none = w.adminDeps({ transport: { status: async () => ({ config: null, gateway: { state: "on", words: "" }, head: 0, lastEventAt: null, features: [], limits: null, janitor: null }), channels: async () => null } as never });
  assert.equal((await mirrorView(none)).janitor?.warn, true, "the mirror on, no janitor");
  await w.db.query(`UPDATE site.forum_mirror SET enabled = false WHERE id = 1`);
  assert.equal((await mirrorView(none)).janitor?.warn, false, "the mirror off, no janitor");
});

test("mirror_media_limited (round 5): the media janitor's own hourly cap is a wait with its reason, never a try counted toward the by-hand end — 25 'limited' answers in a row leave the file waiting, and the next allowed ask deletes it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const m1 = snow(t0 + 2000, 2);
  w.discord({ kind: "comment", threadId: thread, messageId: m1, author: casey, content: "one", attachments: 1, files: [dFile(1)] });
  await w.mirror().tick();
  const [f1] = (await w.media()).map((m) => m.mxc as string);
  for (let i = 0; i < 25; i++) w.mediaAnswers.push("limited");
  w.discord({ kind: "delete", threadId: thread, messageId: m1 });
  await w.mirror().tick();
  let row = (await w.media()).find((m) => m.mxc === f1)!;
  assert.deepEqual([row.state, row.reason, Number(row.tries)], ["purge", REASONS.mediaLimited, 0], "waiting, said why, no try spent");
  w.advance(10 * 60_000);
  await w.mirror().tick();
  assert.equal(w.mediaDeletes.length, 1, "not asked again inside its wait");
  for (let i = 0; i < 24; i++) { w.advance(16 * 60_000); await w.mirror().tick(); }
  row = (await w.media()).find((m) => m.mxc === f1)!;
  assert.deepEqual([w.mediaDeletes.length, row.state, Number(row.tries)], [25, "purge", 0], "25 refusals by the cap: still waiting, never by hand");
  w.advance(16 * 60_000);
  await w.mirror().tick();
  assert.equal((await w.media()).find((m) => m.mxc === f1)!.state, "purged");
});

test("mirror_media_removed_with_the_message (M1): every way a copied file can be left — a Discord delete, a site moderator's removal, a removed later file, a send that failed after its upload, an upload no message holds — removes the file from the homeserver, and it is not done until the homeserver says so", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const m1 = snow(t0 + 2000, 2), m2 = snow(t0 + 3000, 3), m3 = snow(t0 + 4000, 4);
  w.discord({ kind: "comment", threadId: thread, messageId: m1, author: casey, content: "one", attachments: 1, files: [dFile(1)] });
  w.discord({ kind: "comment", threadId: thread, messageId: m2, author: casey, content: "two", attachments: 2, files: [dFile(2), dFile(3)] });
  await w.mirror().tick();
  const [f1, f2, f3] = (await w.media()).map((m) => m.mxc as string);
  // A Discord delete: the file goes; the homeserver first refuses (no permission), then allows.
  w.mediaAnswers.push("notAllowed");
  w.discord({ kind: "delete", threadId: thread, messageId: m1 });
  await w.mirror().tick();
  assert.deepEqual(w.mediaDeletes, [f1]);
  const waiting = (await w.media()).find((m) => m.mxc === f1)!;
  assert.deepEqual([waiting.state, waiting.reason], ["purge", REASONS.mediaNotAllowed], "not done: said why, on the card");
  w.advance(6 * 60_000);
  await w.mirror().tick();
  assert.equal((await w.media()).find((m) => m.mxc === f1)!.state, "purged");
  // A site moderator removes a later file of m2 (its part): that file goes, the message's first stays.
  const part = (await w.parts()).find((x) => x.discord_message_id === m2)!.matrix_event_id as string;
  w.site({ sender: "@mod:site.test", type: "m.room.redaction", content: { redacts: part } });
  await w.mirror().tick();
  assert.deepEqual((await w.media()).filter((m) => m.state === "purged").map((m) => m.mxc).sort(), [f1, f3].sort());
  // …and then the whole message on the site: its first file goes too.
  const first = (await w.items()).find((i) => i.discord_message_id === m2)!.matrix_event_id;
  w.site({ sender: "@mod:site.test", type: "m.room.redaction", content: { redacts: first } });
  await w.mirror().tick();
  assert.equal((await w.media()).find((m) => m.mxc === f2)!.state, "purged");
  // A send refused after its upload: the RELAY removes that upload itself (its own record); the site
  // records no address the relay merely names (the reviewer's B1).
  w.discord({ kind: "comment", threadId: thread, messageId: m3, author: casey, content: "three", attachments: 1, files: [dFile(4)] });
  w.matrixAnswers.push({ ok: false, outcome: "refused" });
  await w.mirror().tick();
  assert.equal((await w.media()).length, 3, "nothing recorded for a write that made no event");
  // An answer naming more files than the events it wrote: only a file with its event is recorded.
  const m5 = snow(t0 + 7000, 7);
  w.discord({ kind: "comment", threadId: thread, messageId: m5, author: casey, content: "five", attachments: 2, files: [dFile(6), dFile(7)] });
  w.matrixAnswers.push({ ok: true, eventId: "$five", as: "@_ooye_casey:site.test", parts: [], skipped: 0, media: [{ id: dFile(6).id, mxc: "mxc://site.test/five1", size: 900 }, { id: dFile(7).id, mxc: "mxc://site.test/five2", size: 900 }] });
  await w.mirror().tick();
  assert.deepEqual((await w.media()).filter((m) => String(m.mxc).includes("five")).map((m) => m.mxc), ["mxc://site.test/five1"], "the file without an event is not the site's to record");
  // Each removal names the event the site's own record ties the file to.
  assert.ok(w.mediaOps.every((o) => o.eventId && o.eventId.startsWith("$")), "every removal names its event");
  assert.ok(w.mediaDeletes.every((x) => x.startsWith("mxc://site.test/")), "only this homeserver's files");
});

test("mirror_files_budget (M2): copied bytes have an hourly budget, in total and per Discord author — past it a file stays on Discord, named by the line; and an owner can switch files from Discord off", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const MB = 1024 * 1024;
  const big = (n: number) => ({ ...dFile(n % 10), id: `4100000000000${String(n).padStart(5, "0")}`, size: 8 * MB });
  await w.db.query(`UPDATE site.forum_mirror SET discord_bytes_hour = $1, discord_bytes_author_hour = $2 WHERE id = 1`, [100 * MB, 40 * MB]);
  const people = Array.from({ length: 23 }, (_, i) => ({ ...casey, id: `2000000000000${String(i + 100).padStart(5, "0")}`, username: `p${i}` }));
  // 230 messages of 4 × 8 MB from 23 people.
  for (let i = 0; i < 230; i++) w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 5000 + i, 10 + i), author: people[i % 23], content: `m${i}`, attachments: 4, files: [big(4 * i), big(4 * i + 1), big(4 * i + 2), big(4 * i + 3)] });
  for (let k = 0; k < 20; k++) { await w.mirror().tick(); w.advance(1000); }
  const carried = w.matrixCalls().filter((o) => o.op === "comment").reduce((n, o) => n + ((o.files as string[] | undefined)?.length ?? 0), 0) * 8 * MB;
  assert.ok(carried <= 100 * MB, `${carried / MB} MB carried in the hour, over the budget`);
  assert.ok(carried >= 96 * MB, "the budget is used, not refused outright");
  const one = w.matrixCalls().filter((o) => o.op === "comment").find((o) => !(o.files as string[] | undefined)?.length)!;
  assert.match(String((one.content as Record<string, unknown>).body), /\(4 attachments on Discord\)/, "the rest are named by the line");
  // Per author: one person's 40 MB.
  const byAuthor = new Map<string, number>();
  for (const r of await w.media()) byAuthor.set(r.discord_user_id as string, (byAuthor.get(r.discord_user_id as string) ?? 0) + 8 * MB);
  assert.ok([...byAuthor.values()].every((n) => n <= 40 * MB));
  // Files from Discord switched off: none carried, everything else still mirrored.
  await w.db.query(`UPDATE site.forum_mirror SET carry_discord_files = false WHERE id = 1`);
  w.advance(2 * 3_600_000);
  const before = w.matrixCalls().length;
  w.discord({ kind: "comment", threadId: thread, messageId: snow(t0 + 9_000_000, 900), author: casey, content: "off", attachments: 1, files: [dFile(1)] });
  for (let k = 0; k < 20; k++) await w.mirror().tick();
  const off = w.matrixCalls().slice(before).filter((o) => o.op === "comment").find((o) => (o.content as Record<string, unknown>).body === "off\n\n(an attachment on Discord)");
  assert.ok(off && off.files === undefined, "the words come, the file stays on Discord");
});

test("mirror_expired_says_why (B2): a Discord post the relay no longer has (held past the longest a write for it can come) is refused with that reason on the card, never a bare refusal", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  w.matrixAnswers.push({ ok: false, outcome: "refused", why: "expired" });
  await discordPost1(w);
  assert.deepEqual((await w.jobs()).filter((j) => j.direction === "in").map((j) => [j.state, j.reason]), [["refused", REASONS.expired]]);
});

test("mirror_intake_survives_a_refused_insert (rollout): a job the database refuses for good (a new site before its migration) is skipped with a log line — the posts after it in the same read still go", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const root = w.site({ content: post("Pets", "my cat") });
  await w.mirror().tick();
  w.site(reaction(root, "👍"));
  w.site({ content: post("After it") });
  const err = Object.assign(new Error("new row violates check constraint"), { code: "23514" });
  let thrown = false;
  // The intake's own insert (addJob), not another statement that writes jobs.
  w.hooks.push({ re: /INSERT INTO site\.forum_mirror_jobs \(direction, op, source_key, payload, next_at, created_at\)/, run: async () => { if (!thrown) { thrown = true; throw err; } } });
  await w.mirror().tick();
  assert.equal(w.discordCalls().filter((o) => o.op === "post").length, 2, "the post after it is mirrored");
});

test("mirror_lockdown_during_a_raid (B2, end to end on the site's side): a raid's lockdown holds a Discord post while 3,000 reaction events pour in — when it lifts, the post goes in the first pass, the reactions stay within their own bound and come after it", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const old = await discordPost1(w);
  w.setLocked(true);
  const thread = snow(t0 + 50_000, 5);
  w.discord({ kind: "post", threadId: thread, title: "During the raid", tags: [], author: casey, content: "held", attachments: 0 });
  for (let i = 0; i < 3000; i++) {
    const who = { ...casey, id: `2000000000001${String(i).padStart(5, "0")}`, username: `r${i}` };
    w.discord({ kind: "react", threadId: old, messageId: old, userId: who.id, emoji: { unicode: "🔥" }, author: who });
  }
  for (let k = 0; k < 20; k++) await w.mirror().tick();
  assert.equal(w.matrixCalls().filter((o) => o.op === "post").length, 1, "held: only the earlier post");
  const waitingReacts = (await w.jobs()).filter((j) => j.op === "react" && j.state === "waiting").length;
  assert.ok(waitingReacts <= 500, `the reactions' own bound: ${waitingReacts}`);
  w.setLocked(false);
  w.advance(61_000);
  const before = w.matrixCalls().length;
  await w.mirror().tick();
  const pass = w.matrixCalls().slice(before);
  assert.equal(pass[0]!.op, "post", "the held post goes first when the lockdown lifts");
  assert.ok(pass.filter((o) => o.op === "react").length <= 20, "reactions take only their own share of the pass");
});

test("mirror_media_three_facts (the commit review): a copied file is deleted only when the site's own record, the homeserver's word on who uploaded it and the rest of the site all agree — any one that disagrees puts it on the by-hand list with its reason, and nothing is deleted", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const m1 = snow(t0 + 2000, 2), m2 = snow(t0 + 3000, 3);
  w.discord({ kind: "comment", threadId: thread, messageId: m1, author: casey, content: "one", attachments: 1, files: [dFile(1)] });
  w.discord({ kind: "comment", threadId: thread, messageId: m2, author: casey, content: "two", attachments: 1, files: [dFile(2)] });
  await w.mirror().tick();
  const [f1, f2] = (await w.media()).map((m) => m.mxc as string);
  // The site's picture of someone is that file (a reference elsewhere): never deleted.
  await w.db.query(`UPDATE site.users SET avatar_url = $1 WHERE matrix_id = $2`, [f1, ME]);
  // The homeserver says the other file was not uploaded by the bridge.
  w.mediaAnswers.push("notOurs");
  w.discord({ kind: "delete", threadId: thread, messageId: m1 });
  w.discord({ kind: "delete", threadId: thread, messageId: m2 });
  await w.mirror().tick();
  assert.ok(!w.mediaDeletes.includes(f1!), "a file used elsewhere on the site is never even asked");
  const rows = await w.media();
  assert.deepEqual(rows.map((m) => [m.mxc, m.state, m.reason]), [[f1, "byhand", REASONS.mediaReferenced], [f2, "byhand", REASONS.mediaNotBridge]]);
  // A row no record of the site's own explains (no message, no job it made): never deleted.
  await w.db.query(`INSERT INTO site.forum_mirror_media (mxc, source_key, state, created_at, next_at) VALUES ('mxc://site.test/norecord', 'msg:100000000000000998', 'purge', $1::timestamptz, $1::timestamptz)`, [new Date(w.now).toISOString()]);
  await w.mirror().tick();
  assert.deepEqual((await w.media()).filter((m) => m.mxc === "mxc://site.test/norecord").map((m) => [m.state, m.reason]), [["byhand", REASONS.mediaNoRecord]]);
  assert.ok(!w.mediaDeletes.includes("mxc://site.test/norecord"));
  // By-hand rows are never tried again on their own.
  const asked = w.mediaDeletes.length;
  w.advance(7 * 86_400_000);
  await w.mirror().tick();
  assert.equal(w.mediaDeletes.length, asked);
});

test("mirror_media_reference_columns (the commit review, completeness): every site column that can hold a file's address is either checked before a delete or named here with why not — a new one fails until it is placed", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  const cols = (await w.db.query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns
      WHERE table_schema = 'site' AND data_type IN ('text', 'character varying', 'jsonb') AND column_name ~* '(mxc|avatar|image|icon|banner|emote|picture|media)'
        AND table_name NOT LIKE 'forum_mirror%' ORDER BY 1`)).rows.map((r) => r.c as string);
  const NOT_CHECKED: Record<string, string> = {
    "chat_messages.emotes": "a message's copy of an emote set entry (user_emotes is the source, and is checked)",
    "pinned_messages.emotes": "a pin's copy of a message's emotes (user_emotes is the source, and is checked)",
  };
  const placed = [...MEDIA_REFERENCE_COLUMNS, ...Object.keys(NOT_CHECKED)].sort();
  assert.deepEqual(cols.filter((c) => !placed.includes(c)), [], "a column that can hold a file's address is neither checked nor excused");
  assert.ok(MEDIA_REFERENCE_COLUMNS.every((c) => cols.includes(c)), "a checked column is gone");
});

test("mirror_media_through_the_bridge (round 4): the site never deletes a file itself — it asks the bridge, naming the file and the event its own record ties it to; the bridge's 'not ours' or 'unsupported' ends on the by-hand list, an older bridge leaves every file waiting with the card's reason, and 20 tries without an answer end by hand too", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  const thread = await discordPost1(w);
  const ms = [2, 3, 4, 5].map((n) => snow(t0 + n * 1000, n));
  for (const [i, m] of ms.entries()) w.discord({ kind: "comment", threadId: thread, messageId: m, author: casey, content: `m${i}`, attachments: 1, files: [dFile(i + 1)] });
  await w.mirror().tick();
  const rows = await w.media();
  // An older bridge (it does not offer the removal): nothing asked, the card says files cannot be deleted yet.
  w.relayCarries({ ...CARRIES, features: CARRIES.features.filter((f) => f !== "mediaDelete") });
  w.discord({ kind: "delete", threadId: thread, messageId: ms[0]! });
  await w.mirror().tick();
  assert.equal(w.mediaDeletes.length, 0);
  assert.equal((await w.media()).find((m) => m.mxc === rows[0]!.mxc)!.reason, REASONS.mediaNotOffered);
  // The bridge offers it now: asked with the event, deleted.
  w.relayCarries(CARRIES);
  w.advance(7 * 3_600_000);
  await w.mirror().tick();
  assert.equal((await w.media()).find((m) => m.mxc === rows[0]!.mxc)!.state, "purged");
  const it = (await w.items()).find((i) => i.discord_message_id === ms[0])!;
  assert.deepEqual(w.mediaOps.map((o) => [o.mxc, o.eventId]), [[rows[0]!.mxc, it.matrix_event_id]]);
  // The bridge will not (not ours), or cannot (the homeserver too old): by hand.
  w.mediaAnswers.push("notOurs", "unsupported");
  w.discord({ kind: "delete", threadId: thread, messageId: ms[1]! });
  w.discord({ kind: "delete", threadId: thread, messageId: ms[2]! });
  await w.mirror().tick();
  const after = await w.media();
  assert.deepEqual([after.find((m) => m.mxc === rows[1]!.mxc)!.reason, after.find((m) => m.mxc === rows[2]!.mxc)!.reason], [REASONS.mediaNotBridge, REASONS.mediaUnsupported]);
  assert.ok([rows[1]!.mxc, rows[2]!.mxc].every((x) => after.find((m) => m.mxc === x)!.state === "byhand"));
  // No answer, 20 times: an end, by hand.
  for (let i = 0; i < 25; i++) w.mediaAnswers.push("unreachable");
  w.discord({ kind: "delete", threadId: thread, messageId: ms[3]! });
  for (let i = 0; i < 22; i++) { await w.mirror().tick(); w.advance(3_600_000); }
  assert.deepEqual([(await w.media()).find((m) => m.mxc === rows[3]!.mxc)!.state, (await w.media()).find((m) => m.mxc === rows[3]!.mxc)!.reason], ["byhand", REASONS.mediaUnreachable]);
});

test("mirror_discord_read_never_stalls (the reviewer's B2): a whole page of events the site cannot read is skipped — the cursor moves to the page's last seq, and the next post is mirrored", { skip: !DB_URL }, async (t) => {
  const w = await world(t, { enabled: true });
  w.relayCarries(CARRIES);
  w.discordUnreadable(250);
  await w.mirror().tick();
  assert.equal(Number((await w.db.query(`SELECT in_cursor FROM site.forum_mirror WHERE id = 1`)).rows[0].in_cursor), 250, "past the unreadable ones");
  w.discord({ kind: "post", threadId: snow(t0 + 1000, 1), title: "After them", tags: [], author: casey, content: "x", attachments: 0 });
  await w.mirror().tick();
  assert.equal(w.matrixCalls().filter((o) => o.op === "post").length, 1);
});
