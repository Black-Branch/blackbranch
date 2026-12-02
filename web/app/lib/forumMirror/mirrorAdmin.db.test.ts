// Admin Panel › Site › Discord › Forum against a real Postgres (v188), with a recording relay: what
// the save refuses, what it keeps, when it starts the pairing again, and what the page shows mods.
// Each case is one transaction, rolled back. Run as mirror.db.test.ts says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { REASONS } from "./mirror.ts";
import { mirrorView, saveMirrorResponse, type MirrorAdminDeps } from "./mirrorAdmin.ts";
import type { MirrorTransport, Query } from "./mirror.ts";
import type { BridgeLinks } from "../community/discordLinks.ts";

const DB_URL = process.env.SQL_PARSE_DATABASE_URL || "";
const GUILD = "100000000000000101";
const FORUM = "100000000000000301";
const LINKED = "100000000000000302";
const HUB = "!hub:site.test";
const ADMIN = "@admin:site.test";

async function world(t: { after: (fn: () => Promise<void>) => void }) {
  const db = new Client({ connectionString: DB_URL });
  await db.connect();
  await db.query("BEGIN");
  t.after(async () => { await db.query("ROLLBACK"); await db.end(); });
  const query: Query = (sql, params) => db.query(sql, params as unknown[]) as unknown as ReturnType<Query>;
  await db.query(`UPDATE site.forum_mirror SET enabled = false, discord_channel_id = NULL, discord_guild_id = NULL, room_row_id = NULL, tag_map = '[]'`);
  await db.query(`DELETE FROM site.forum_mirror_jobs`);
  const space = (await db.query(`INSERT INTO site.community_spaces (kind, name, order_key) VALUES ('category', 'Talk', 'a') RETURNING id`)).rows[0].id;
  const add = async (name: string, kind: string, see = "everyone", post = "everyone", room: string | null = `!${name}:site.test`) =>
    (await db.query(`INSERT INTO site.community_rooms (space_id, kind, name, order_key, see_rule, post_rule, matrix_room_id) VALUES ($1, $2, $3, 'a', $4, $5, $6) RETURNING id`, [space, kind, name, see, post, room])).rows[0].id as number;
  const rows = { content: await add("Content", "forum"), staffOnly: await add("Staff ideas", "forum", "staff"), text: await add("chat", "text"), unmade: await add("Later", "forum", "everyone", "everyone", null) };
  const repairs: string[] = [];
  /** What the relay's status says beside its gateway (task 78): what it carries. */
  const said: { extra: Record<string, unknown> } = { extra: {} };
  const transport: MirrorTransport = {
    status: async () => ({ config: null, gateway: { state: "off", words: "off" }, head: 0, lastEventAt: null, ...said.extra }),
    configure: async () => true,
    events: async () => ({ head: 0, events: [] }),
    discord: async () => ({ ok: true }), matrix: async () => ({ ok: true }),
    channels: async (g) => (g === GUILD ? [{ id: FORUM, name: "content-suggestions", tags: [{ id: "100000000000000401", name: "idea" }, { id: "100000000000000402", name: "bug" }] }] : null),
  };
  const LINKS: BridgeLinks = { guilds: [{ guildId: GUILD, spaceId: HUB, privacyLevel: 1 }], links: [{ channelId: LINKED, roomId: "!general:site.test", guildId: GUILD, name: "general" }] };
  /** The deps, as this install has them: a door or none, links readable or not. ONE database connection per case. */
  const depsFor = (o: { door?: boolean; links?: BridgeLinks | null } = {}): MirrorAdminDeps => ({
    query, transport: o.door === false ? null : transport, links: async () => (o.links === undefined ? LINKS : o.links), hubRoomId: async () => HUB,
    repair: async (by) => { repairs.push(by); }, modLog: async () => {}, log: { log() {} },
  });
  const deps = depsFor();
  const save = async (body: unknown, d: MirrorAdminDeps = deps) => {
    const res = await saveMirrorResponse(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), d, ADMIN);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { db, deps, depsFor, rows, repairs, save, said };
}

const good = (rows: { content: number }) => ({ enabled: true, channelId: FORUM, roomRowId: rows.content, tagMap: [{ discordTagId: "100000000000000401", tag: "idea" }, { discordTagId: "100000000000000499", tag: "ghost" }] });

test("mirror_admin_save: pairs, keeps only the forum's own tags, starts the pairing once; a repeat save does not start it again", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  const r = await w.save(good(w.rows));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = (await w.db.query(`SELECT enabled, discord_guild_id, discord_channel_id, room_row_id, tag_map, updated_by FROM site.forum_mirror`)).rows[0];
  assert.deepEqual(row, { enabled: true, discord_guild_id: GUILD, discord_channel_id: FORUM, room_row_id: w.rows.content, tag_map: [{ discordTagId: "100000000000000401", tag: "idea" }], updated_by: ADMIN });
  assert.deepEqual(w.repairs, [ADMIN]);
  await w.save(good(w.rows));
  assert.deepEqual(w.repairs, [ADMIN], "the same pairing: nothing starts again");
  await w.save({ ...good(w.rows), enabled: false });
  assert.equal(w.repairs.length, 2, "switching off drops what was waiting");
});

test("mirror_admin_refusals: no door, a linked channel, a channel the bot cannot see, a forum not everyone can see, a text room, an unmade forum", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  const cases: [unknown, number, RegExp][] = [
    [{ ...good(w.rows), channelId: LINKED }, 409, /stay unlinked in the bridge/],
    [{ ...good(w.rows), channelId: "100000000000000777" }, 409, /not a forum channel the bridge's bot can see/],
    [{ ...good(w.rows), roomRowId: w.rows.staffOnly }, 409, /everyone can see and post in/],
    [{ ...good(w.rows), roomRowId: w.rows.text }, 409, /not a forum/],
    [{ ...good(w.rows), roomRowId: w.rows.unmade }, 409, /not made yet/],
    [{ ...good(w.rows), channelId: "12" }, 400, /17 to 20 digits/],
    [{ enabled: true, channelId: null, roomRowId: null }, 400, /Pick the Discord forum/],
    [{ ...good(w.rows), enabled: "yes" }, 400, /on/],
  ];
  for (const [body, status, re] of cases) {
    const r = await w.save(body);
    assert.equal(r.status, status, JSON.stringify(body));
    assert.match(String(r.body.error), re);
  }
  assert.equal((await w.save(good(w.rows), w.depsFor({ door: false }))).status, 409);
  assert.match(String((await w.save(good(w.rows), w.depsFor({ links: null }))).body.error), /cannot read what the Discord bridge has linked/);
  assert.deepEqual(w.repairs, [], "nothing refused was saved");
  assert.equal((await w.db.query(`SELECT enabled FROM site.forum_mirror`)).rows[0].enabled, false);
});

test("mirror_admin_view: the forums with why each can or cannot pair, the bot's forum channels, and what was not mirrored — never the words the filter stopped", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, reason, done_at) VALUES
    ('in', 'post', 'post:1', '{"title":"a slur here"}', 'filtered', 'The word filter stopped it.', now()),
    ('out', 'post', 'msg:$a', '{"content":{"body":"Banned person post\\nmore"}}', 'banned', 'Its author is banned on the site.', now()),
    ('out', 'post', 'msg:$b', '{"content":{"body":"fine"}}', 'done', NULL, now())`);
  const v = await mirrorView(w.deps);
  assert.equal(v.available, true);
  assert.deepEqual(v.forums.map((f) => [f.name, f.ok]), [["Content", true], ["Later", false], ["Staff ideas", false]]);
  assert.deepEqual(v.channels?.map((c) => c.id), [FORUM]);
  assert.deepEqual(v.problems.map((p) => [p.side, p.title, p.reason]), [
    ["to Discord", null, "Its author is banned on the site."],
    ["to the site", null, "The word filter stopped it."],
  ]);
  assert.ok(v.lastToDiscord);
  assert.equal(v.lastToSite, null);
  const nv = await mirrorView(w.depsFor({ door: false }));
  assert.equal(nv.available, false);
  assert.equal(nv.relay, null);
});

test("mirror_admin_carries (task 78): the card says what the bridge carries and its file limits, says when Discord's emoji cannot be shown (the bridge's emoji table in a shape the mirror does not know), and counts reactions not mirrored apart from the list of posts", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  const old = await mirrorView(w.deps);
  assert.deepEqual(old.carries, { features: [], fileMax: null, filesMax: null, emojiTable: null }, "an older bridge: words only");
  w.said.extra = { features: ["files", "emoji", "reactions", "replies"], limits: { fileMax: 8388608, filesMax: 4, types: ["image/png"] }, emojiTable: "unknown shape" };
  await w.db.query(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, state, reason, done_at)
    VALUES ('out', 'post', 'msg:$a', '{}', 'filtered', 'The word filter stopped it.', now()),
           ('out', 'react', 'react:$b', '{}', 'skipped', $1, now()), ('in', 'react', 'react:1', '{}', 'banned', 'Its author is banned on the site.', now())`, [REASONS.noDiscordEmoji]);
  const v = await mirrorView(w.deps);
  assert.deepEqual(v.carries, { features: ["files", "emoji", "reactions", "replies"], fileMax: 8388608, filesMax: 4, emojiTable: "unknown shape" });
  assert.deepEqual(v.problems.map((p) => p.what), ["a post"], "reactions never push a post off the list");
  assert.equal(v.reactionsStopped, 2);
  const none = await mirrorView(w.depsFor({ door: false }));
  assert.equal(none.carries, null);
});

test("mirror_admin_files (task 78, M2/M3): the card shows whether files from Discord are copied and the hour's budgets (total and per author), an admin changes them, nonsense is refused; and the copied files whose removal waits, with why", { skip: !DB_URL }, async (t) => {
  const w = await world(t);
  const v = await mirrorView(w.deps);
  assert.deepEqual(v.files, { carry: true, hourMb: 500, authorHourMb: 50, removalsWaiting: 0, removalNotes: [], byHand: [] }, "the defaults");
  const ok = await w.save({ enabled: false, channelId: null, roomRowId: null, tagMap: [], files: { carry: false, hourMb: 200, authorHourMb: 20 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const saved = (await mirrorView(w.deps)).files;
  assert.deepEqual([saved.carry, saved.hourMb, saved.authorHourMb], [false, 200, 20]);
  for (const bad of [{ carry: "yes", hourMb: 1, authorHourMb: 1 }, { carry: true, hourMb: -1, authorHourMb: 0 }, { carry: true, hourMb: 10, authorHourMb: 11 }, { carry: true, hourMb: 100_001, authorHourMb: 1 }]) {
    assert.equal((await w.save({ enabled: false, channelId: null, roomRowId: null, tagMap: [], files: bad })).status, 400, JSON.stringify(bad));
  }
  // A save without `files` (an older page) leaves them as they are.
  await w.save({ enabled: false, channelId: null, roomRowId: null, tagMap: [] });
  assert.equal((await mirrorView(w.deps)).files.hourMb, 200);
  await w.db.query(`DELETE FROM site.forum_mirror_media`);
  await w.db.query(`INSERT INTO site.forum_mirror_media (mxc, source_key, state, reason) VALUES ('mxc://site.test/a', 'msg:1', 'purge', $1), ('mxc://site.test/b', 'msg:2', 'purge', NULL), ('mxc://site.test/c', 'msg:3', 'purged', NULL)`, [REASONS.mediaNotAllowed]);
  const after = await mirrorView(w.deps);
  assert.equal(after.files.removalsWaiting, 2);
  assert.deepEqual(after.files.removalNotes, [REASONS.mediaNotAllowed]);
  // Files the mirror will not delete (the three facts did not agree): each listed for an admin, with why.
  await w.db.query(`INSERT INTO site.forum_mirror_media (mxc, source_key, state, reason) VALUES ('mxc://site.test/d', 'msg:4', 'byhand', $1)`, [REASONS.mediaNotBridge]);
  assert.deepEqual((await mirrorView(w.deps)).files.byHand, [{ mxc: "mxc://site.test/d", reason: REASONS.mediaNotBridge }]);
});
