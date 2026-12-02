// The Discord page's way to a bridge on another machine (discordDoor.ts): the address rule, what is
// sent (and never sent), the deadline, the answer cap, and the handlers (discordAdmin.ts) run on
// top of it against a stand-in door that speaks door.js's three calls (install/ooye-door.test.mjs
// runs the real door). Run: env -u DATABASE_URL node --test app/lib/community/discordDoor.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { askDoor, doorAddress, doorBridgeAccounts, doorBridgeLinks, doorConfigFrom, doorDeps, pinnedBridgeAccounts, type DoorConfig } from "./discordDoor.ts";
import { discordRefreshResponse, discordViewResponse, linkRoomResponse, linksToRecord, RECORD_SQL, unlinkRoomResponse, type DiscordDeps } from "./discordAdmin.ts";

const KEY = "d".repeat(40);
const CFG: DoorConfig = { base: "http://10.0.0.7:6694", key: KEY };
const GUILD = "100000000000000101";
const CH = { general: "100000000000000201", politics: "100000000000000202", alerts: "100000000000000203", other: "100000000000000299" };
const HUB = "!hub:example.test";
const SVC = "@blackbranch:example.test";

test("door_address: a private address over http, any allowed address over https; never a name, loopback, metadata or a public http", () => {
  for (const ok of ["http://10.0.0.7:6694", "http://192.168.1.20:6694/", "http://172.16.5.5:6694/door", "https://203.0.113.9:6694", "http://[fc00::5]:6694"]) {
    assert.equal(doorAddress(ok).ok, true, ok);
  }
  assert.deepEqual(doorAddress("http://192.168.1.20:6694/door/"), { ok: true, base: "http://192.168.1.20:6694/door" });
  for (const bad of ["http://bridge.example.test:6694", "https://bridge.example.test", "http://127.0.0.1:6694", "http://localhost:6694", "http://169.254.169.254",
    "http://100.100.100.200", "http://203.0.113.9:6694", "http://[::1]:6694", "http://[::ffff:127.0.0.1]:6694", "ftp://10.0.0.7", "http://u:p@10.0.0.7:6694",
    "http://10.0.0.7:6694/?k=1", "http://10.0.0.7:6694/#x", "", "not a url", "http://0.0.0.0:6694"]) {
    assert.equal(doorAddress(bad).ok, false, bad);
  }
  assert.equal(doorConfigFrom(null, KEY), null, "no address: the bundle's host");
  assert.equal(doorConfigFrom("http://10.0.0.7:6694", null), "bad", "an address with no key is set wrongly, never the host");
  assert.equal(doorConfigFrom("http://10.0.0.7:6694", "short"), "bad");
  assert.equal(doorConfigFrom("http://127.0.0.1:6694", KEY), "bad");
  assert.deepEqual(doorConfigFrom("http://10.0.0.7:6694", KEY), CFG);
});

type Sent = { url: string; init: RequestInit };
const jsonRes = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("ask_door: the key as a bearer, no redirect followed, one deadline, a capped answer; a failure is null, never thrown", async () => {
  const sent: Sent[] = [];
  const a = await askDoor(CFG, "/v1/state", { method: "GET" }, 1000, async (url, init) => { sent.push({ url, init }); return jsonRes(200, { v: 1 }); });
  assert.deepEqual(a, { status: 200, json: { v: 1 } });
  assert.equal(sent[0]?.url, "http://10.0.0.7:6694/v1/state");
  assert.equal((sent[0]?.init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`);
  assert.equal(sent[0]?.init.redirect, "manual");
  assert.ok(sent[0]?.init.signal instanceof AbortSignal, "a deadline");
  assert.equal(await askDoor(CFG, "/v1/state", { method: "GET" }, 1000, async () => new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/" } })), null);
  assert.equal(await askDoor(CFG, "/v1/links", { method: "GET" }, 1000, async () => new Response("x".repeat(1_048_577), { status: 200 })), null, "over the cap");
  assert.equal(await askDoor(CFG, "/v1/links", { method: "GET" }, 1000, async () => new Response("not json", { status: 200 })), null);
  assert.equal(await askDoor(CFG, "/v1/links", { method: "GET" }, 1000, async () => { throw new Error(`connect ECONNREFUSED 10.0.0.7 ${KEY}`); }), null);
  // The deadline holds when the door never answers.
  const t0 = Date.now();
  const hung = await askDoor(CFG, "/v1/links", { method: "GET" }, 50, (_u, init) => new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))));
  assert.equal(hung, null);
  assert.ok(Date.now() - t0 < 2000);
});

/** A stand-in door: door.js's three calls, over the bridge's own record. */
function standInDoor(o: { links?: { channelId: string; roomId: string; guildId: string; name: string }[]; state?: string; refuse?: number; down?: boolean } = {}) {
  const record = { v: 1, guilds: [{ guildId: GUILD, autocreate: 0, spaceId: HUB, privacyLevel: 1 }], links: [...(o.links ?? [])] };
  const calls: { path: string; body: Record<string, unknown> | null; auth: string }[] = [];
  const f = async (url: string, init: RequestInit) => {
    if (o.down) throw new Error("ECONNREFUSED");
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    const auth = (init.headers as Record<string, string>).Authorization ?? "";
    calls.push({ path, body, auth });
    if (auth !== `Bearer ${KEY}`) return jsonRes(401, { error: "unauthorized" });
    if (path === "/v1/state") return jsonRes(200, { v: 1, state: o.state ?? "running", bot: "@_ooye_bot:example.test", userPatterns: ["@_ooye_.*:example\\.test"] });
    if (path === "/v1/links") return jsonRes(200, record);
    if (path === "/v1/call" && body) {
      if (o.refuse) return jsonRes(200, { ok: false, status: o.refuse, data: "OOYE needs power level 100 (admin) in the target Matrix room" });
      const args = body.args as string[];
      if (body.action === "link") record.links.push({ channelId: args[2]!, roomId: args[1]!, guildId: args[0]!, name: "x" });
      if (body.action === "unlink") record.links = record.links.filter((l) => l.channelId !== args[1]);
      if (body.action === "activate") return jsonRes(200, { ok: true, links: record });
      return jsonRes(200, { ok: true, status: 204, data: "" });
    }
    return jsonRes(404, { error: "not found" });
  };
  return { f, calls, record };
}

type Row = { id: number; name: string; see_rule: string; post_rule: string; archived: boolean; matrix_room_id: string | null; discord_channel_id: string | null; encrypted: boolean; discord_import_id: null };
const row = (id: number, name: string, over: Partial<Row> = {}): Row => ({ id, name, see_rule: "everyone", post_rule: "everyone", archived: false,
  matrix_room_id: `!${name}:example.test`, discord_channel_id: null, encrypted: false, discord_import_id: null, ...over });

/** The rows as a pool: the view's read, the one-row read, the record and link writes. */
function rowsPool(rows: Row[]) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const pool = {
    query: async <R extends object>(sql: string, params: unknown[] = []) => {
      const q = sql.replace(/\s+/g, " ").trim();
      if (/^UPDATE site\.community_rooms SET discord_channel_id = \$2, updated_at = now\(\) WHERE id = \$1 AND discord_channel_id IS NULL AND see_rule = .everyone. AND post_rule = .everyone. AND NOT archived AND NOT encrypted AND NOT EXISTS/.test(q)) {
        writes.push({ sql: q, params });
        const r = rows.find((x) => x.id === params[0]);
        if (!r || r.discord_channel_id || r.see_rule !== "everyone" || r.post_rule !== "everyone" || r.archived || r.encrypted || rows.some((x) => x.discord_channel_id === params[1])) return { rows: [] as R[] };
        r.discord_channel_id = params[1] as string; return { rows: [{ id: r.id }] as unknown as R[] };
      }
      if (/^UPDATE site\.community_rooms SET discord_channel_id = \$2, updated_at = now\(\) WHERE id = \$1 AND discord_channel_id IS NULL$/.test(q)) {
        writes.push({ sql: q, params }); const r = rows.find((x) => x.id === params[0]); if (r && !r.discord_channel_id) r.discord_channel_id = params[1] as string; return { rows: [] as R[] };
      }
      if (/^UPDATE site\.community_rooms SET discord_channel_id = NULL/.test(q)) {
        writes.push({ sql: q, params }); const r = rows.find((x) => x.id === params[0]); if (r && r.discord_channel_id === params[1]) r.discord_channel_id = null; return { rows: [] as R[] };
      }
      if (/^SELECT matrix_room_id FROM site\.community_rooms WHERE discord_channel_id = \$1 AND see_rule = 'everyone'/.test(q)) {
        return { rows: rows.filter((r) => r.discord_channel_id === params[0] && r.see_rule === "everyone" && r.post_rule === "everyone" && !r.archived && !r.encrypted) as unknown as R[] };
      }
      if (/^SELECT id FROM site\.community_rooms WHERE discord_channel_id = \$1 AND id <> \$2/.test(q)) return { rows: rows.filter((r) => r.discord_channel_id === params[0] && r.id !== params[1]) as unknown as R[] };
      if (/^SELECT id, name, see_rule.* WHERE id = \$1/.test(q)) return { rows: rows.filter((r) => r.id === params[0]) as unknown as R[] };
      if (/^SELECT id, name, see_rule/.test(q)) return { rows: rows as unknown as R[] };
      // The forum mirror's channel (none here): the Link refuses only that one.
      if (/^SELECT 1 FROM site\.forum_mirror WHERE discord_channel_id = \$1$/.test(q)) return { rows: [] as R[] };
      throw new Error(`unexpected SQL: ${q}`);
    },
  };
  return { pool, writes };
}

function remoteDeps(door: ReturnType<typeof standInDoor>, rows: Row[], config: () => DoorConfig | null | "bad" = () => CFG) {
  const { pool, writes } = rowsPool(rows);
  const logged: string[] = [];
  const deps: DiscordDeps = {
    pool, hubRoomId: async () => HUB, reconcile: null, runFinishedSince: async () => true,
    ...doorDeps({ config, pool, hubRoomId: async () => HUB, serviceUserId: () => SVC, fetch: door.f }),
    sleep: async () => {}, waits: { hostMs: 3, runMs: 3, stepMs: 1 },
    log: { log: (m: string) => { logged.push(m); }, error: (m: string) => { logged.push(m); } }, admin: "@admin:example.test",
  };
  return { deps, writes, logged };
}
const json = (body: unknown, method = "POST") => new Request("http://x/api/admin/community/discord", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const read = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });

/** An install whose links were made by hand on the bridge: rows that name none of them. */
const handMade = () => [
  { channelId: CH.general, roomId: "!general:example.test", guildId: GUILD, name: "general" },
  { channelId: CH.politics, roomId: "!politics:example.test", guildId: GUILD, name: "politics" },
  { channelId: CH.alerts, roomId: "!alerts:example.test", guildId: GUILD, name: "alerts" },
];

test("records_hand_made_links: the view counts them, a refresh writes each on its row and logs it, the view then shows them linked", async () => {
  const door = standInDoor({ links: handMade() });
  const rows = [row(1, "general"), row(2, "politics"), row(3, "alerts", { post_rule: "mods", discord_channel_id: CH.alerts }), row(4, "tech")];
  const { deps, writes, logged } = remoteDeps(door, rows);
  const before = (await read(await discordViewResponse(deps))).body;
  assert.equal(before.unrecorded, 2);
  assert.equal(before.remote, true);
  assert.equal(before.guildId, GUILD, "the hub's server link, read from the bridge");
  assert.deepEqual((before.bridge as { state: string }).state, "on");
  const r = await read(await discordRefreshResponse(deps));
  assert.equal(r.status, 200);
  assert.equal(r.body.recorded, 2);
  assert.deepEqual(writes.map((w) => w.params), [[1, CH.general], [2, CH.politics]]);
  assert.equal(logged.filter((l) => /recorded #(general|politics)'s link to Discord channel \d+ \(the bridge already held it\)/.test(l)).length, 2);
  const after = (await read(await discordViewResponse(deps))).body;
  assert.equal(after.unrecorded, 0);
  const view = after.rooms as { name: string; bridged: boolean; channelId: string | null }[];
  assert.deepEqual(view.map((v) => [v.name, v.bridged]), [["general", true], ["politics", true], ["alerts", true], ["tech", false]]);
  // Retry: a second refresh records nothing more and writes nothing.
  const again = await read(await discordRefreshResponse(deps));
  assert.equal(again.body.recorded, 0);
  assert.equal(writes.length, 2);
});

test("links_to_record: never an encrypted or archived row, a row with another channel, a channel another row names, or another server's link", () => {
  const links = { guilds: [{ guildId: GUILD, spaceId: HUB, privacyLevel: 1 }, { guildId: "100000000000000777", spaceId: null, privacyLevel: null }], links: [
    { channelId: CH.general, roomId: "!general:example.test", guildId: GUILD, name: "" },
    { channelId: CH.politics, roomId: "!secret:example.test", guildId: GUILD, name: "" },
    { channelId: CH.alerts, roomId: "!old:example.test", guildId: GUILD, name: "" },
    { channelId: CH.other, roomId: "!named:example.test", guildId: GUILD, name: "" },
    { channelId: "100000000000000888", roomId: "!foreign:example.test", guildId: "100000000000000777", name: "" },
    { channelId: "100000000000000889", roomId: "!taken:example.test", guildId: GUILD, name: "" },
  ] };
  const rows = [row(1, "general"), row(2, "secret", { encrypted: true }), row(3, "old", { archived: true }), row(4, "named", { discord_channel_id: "100000000000000555" }),
    row(5, "foreign"), row(6, "taken"), row(7, "holder", { discord_channel_id: "100000000000000889" })];
  assert.deepEqual(linksToRecord(rows, links, HUB).record, [{ id: 1, name: "general", channelId: CH.general }]);
  assert.deepEqual(linksToRecord(rows, links, null).record, [], "no hub: nothing");
  assert.deepEqual(linksToRecord(rows, null, HUB).record, [], "unknown links: nothing");
});

test("remote_link_and_unlink: the room comes from the site's row, the call names the community's account; the bridge's record decides", async () => {
  const door = standInDoor();
  const rows = [row(4, "tech")];
  const { deps } = remoteDeps(door, rows);
  const l = await read(await linkRoomResponse(json({ roomId: 4, channelId: CH.other }), deps));
  assert.equal(l.status, 200, JSON.stringify(l.body));
  const call = door.calls.find((c) => c.path === "/v1/call");
  assert.deepEqual(call?.body, { action: "link", mxid: SVC, args: [GUILD, "!tech:example.test", CH.other] });
  assert.equal(rows[0]?.discord_channel_id, CH.other);
  const u = await read(await unlinkRoomResponse(json({ roomId: 4 }, "DELETE"), deps));
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.deepEqual(door.calls.filter((c) => c.path === "/v1/call").at(-1)?.body, { action: "unlink", mxid: SVC, args: [GUILD, CH.other] });
  assert.equal(rows[0]?.discord_channel_id, null);
});

test("remote_refusal_and_retry: the bridge's refusal in plain words, the wish kept for a retry; the door down is said, nothing invented", async () => {
  const refusing = standInDoor({ refuse: 400 });
  const rows = [row(4, "tech")];
  const r = await read(await linkRoomResponse(json({ roomId: 4, channelId: CH.other }), remoteDeps(refusing, rows).deps));
  assert.equal(r.status, 202);
  assert.match(String(r.body.words), /does not have full power there yet[\s\S]*community keeper is off/);
  assert.equal(rows[0]?.discord_channel_id, CH.other, "the wish stays: a retry links it");
  const ok = standInDoor();
  const again = await read(await linkRoomResponse(json({ roomId: 4, channelId: CH.other }), remoteDeps(ok, rows).deps));
  assert.equal(again.status, 200, JSON.stringify(again.body));
  // The door down: the view says so and reads nothing as linked.
  const down = remoteDeps(standInDoor({ down: true }), [row(1, "general", { discord_channel_id: CH.general })]).deps;
  const v = (await read(await discordViewResponse(down))).body;
  assert.deepEqual(v.bridge, { state: "waiting", words: "The site cannot reach the bridge's door at its address." });
  assert.equal(v.linksKnown, false);
  assert.equal((v.rooms as { bridged: boolean }[])[0]?.bridged, false);
});

test("remote_key_and_setting: a wrong key is said in fixed words; a bad setting refuses everything; the key never reaches an answer or a log", async () => {
  const door = standInDoor();
  const wrong = remoteDeps(door, [row(4, "tech")], () => ({ ...CFG, key: "e".repeat(40) }));
  const v = (await read(await discordViewResponse(wrong.deps))).body;
  assert.deepEqual(v.bridge, { state: "waiting", words: "The bridge's door did not accept the site's key." });
  const l = await read(await linkRoomResponse(json({ roomId: 4, channelId: CH.other }), wrong.deps));
  assert.notEqual(l.status, 200);
  const bad = remoteDeps(door, [row(4, "tech")], () => "bad");
  const bv = (await read(await discordViewResponse(bad.deps))).body;
  assert.equal((bv.bridge as { state: string }).state, "off");
  assert.equal(bv.canCall, false);
  const before = door.calls.length;
  assert.equal((await discordRefreshResponse(bad.deps)).status, 409);
  assert.equal(door.calls.length, before, "a bad setting reaches no door");
  const all = JSON.stringify([v, l, bv, wrong.logged, bad.logged]);
  assert.ok(!all.includes(KEY) && !all.includes("e".repeat(40)), "no key anywhere");
});

const TEMPLATE = "_ooye_{{.Username}}";
const PINNED = { bot: "@_ooye_bot:example.test", userPatterns: ["@_ooye_.*:example\\.test"] };
const NONE = { bot: null, userPatterns: [] };

test("the feed: the bridge's bot and pattern when the door confirms the ones the site's own setting names; its links; nothing when it cannot answer", async () => {
  const door = standInDoor({ links: handMade() });
  assert.deepEqual(await doorBridgeAccounts(CFG, "example.test", TEMPLATE, door.f), PINNED);
  assert.deepEqual(pinnedBridgeAccounts(TEMPLATE, "example.test"), PINNED, "from the username template alone");
  assert.equal(pinnedBridgeAccounts("discord_{{.}}", "example.test"), null, "mautrix's shape names no door bridge");
  assert.equal(pinnedBridgeAccounts(null, "example.test"), null);
  assert.deepEqual(await doorBridgeAccounts(CFG, "example.test", null, door.f), NONE, "no template: no bridge account from a door");
  assert.deepEqual(await doorBridgeAccounts(CFG, "other.test", TEMPLATE, door.f), NONE, "another server's bot is no bot");
  assert.equal((await doorBridgeLinks(CFG, door.f))?.links.length, 3);
  const down = standInDoor({ down: true });
  assert.deepEqual(await doorBridgeAccounts(CFG, "example.test", TEMPLATE, down.f), NONE);
  assert.equal(await doorBridgeLinks(CFG, down.f), null);
  assert.equal(await doorBridgeLinks("bad", door.f), null);
});

test("a_lying_door_widens_nothing: another account named as the bot, a catch-all or a wider pattern, and the feed gets no bridge account at all", async () => {
  const lying = (state: Record<string, unknown>) => async (url: string) => (new URL(url).pathname === "/v1/state" ? jsonRes(200, { v: 1, state: "running", ...state }) : jsonRes(404, {}));
  for (const [what, state] of [
    ["a person named as the bot", { bot: "@admin:example.test", userPatterns: PINNED.userPatterns }],
    ["a catch-all pattern", { bot: PINNED.bot, userPatterns: [".*"] }],
    ["every account on the server", { bot: PINNED.bot, userPatterns: ["@.*:example\\.test"] }],
    ["a pattern added beside the right one", { bot: PINNED.bot, userPatterns: [...PINNED.userPatterns, "@admin:example\\.test"] }],
    ["the prefix widened", { bot: PINNED.bot, userPatterns: ["@_.*:example\\.test"] }],
  ] as const) {
    assert.deepEqual(await doorBridgeAccounts(CFG, "example.test", TEMPLATE, lying(state)), NONE, what);
  }
  // Vacuity: the true answer is taken.
  assert.deepEqual(await doorBridgeAccounts(CFG, "example.test", TEMPLATE, lying(PINNED)), PINNED);
});

test("restricted_rooms_are_not_recorded: a bridge link to a room not everyone may see and post in is listed, never written", async () => {
  const door = standInDoor({ links: handMade() });
  const rows = [row(1, "general", { see_rule: "supporters" }), row(2, "politics", { post_rule: "mods" }), row(4, "tech")];
  const { deps, writes } = remoteDeps(door, rows);
  const v = (await read(await discordViewResponse(deps))).body;
  assert.equal(v.unrecorded, 0);
  assert.deepEqual(v.restricted, ["general", "politics"]);
  const r = await read(await discordRefreshResponse(deps));
  assert.equal(r.body.recorded, 0);
  assert.match(String(r.body.words), /#general, #politics/);
  assert.deepEqual(writes, [], "nothing written for a restricted room");
  assert.deepEqual(rows.map((x) => x.discord_channel_id), [null, null, null]);
  // The write itself carries the rule too (a row narrowed between the read and the write).
  assert.ok(RECORD_SQL.replace(/\s+/g, " ").includes("see_rule = 'everyone' AND post_rule = 'everyone' AND NOT archived AND NOT encrypted"));
  // Vacuity: opened to everyone, the same link is recorded.
  rows[0]!.see_rule = "everyone";
  assert.equal((await read(await discordRefreshResponse(deps))).body.recorded, 1);
  assert.equal(rows[0]?.discord_channel_id, CH.general);
});
