// The bridge's door (install/ooye/door.js): the same reads and link calls the bundle's host makes
// inside the bridge container, offered over HTTP to a site whose bridge runs on ANOTHER machine.
// Run for real: the door as its own process, the real links.js against OOYE 3.8.3's tables, the real
// link.js against a stand-in of OOYE's /api/* (the h3 session sealed by a stand-in iron-webcrypto,
// so the stand-in can read who the session names). Run: node --test install/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { standIn, ended, killTree } from "./scratch-home.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DOOR = path.join(here, "ooye/door.js");
const GUILD = "100000000000000101";
const CHANNEL = "100000000000000201";
const KEY = "d".repeat(40); // a key of the door's shape (32 to 512 plain characters)
const SVC = "@blackbranch:example.test";

const SCHEMA = `
CREATE TABLE "guild_active" ("guild_id" TEXT NOT NULL, "autocreate" INTEGER NOT NULL, PRIMARY KEY("guild_id")) WITHOUT ROWID;
CREATE TABLE "guild_space" ("guild_id" TEXT NOT NULL, "space_id" TEXT NOT NULL, "privacy_level" INTEGER NOT NULL DEFAULT 0,
  presence INTEGER NOT NULL DEFAULT 1, url_preview INTEGER NOT NULL DEFAULT 1, webhook_profile INTEGER NOT NULL DEFAULT 0, nicknamed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY("guild_id"), FOREIGN KEY("guild_id") REFERENCES "guild_active"("guild_id") ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE "channel_room" ("channel_id" TEXT NOT NULL, "room_id" TEXT NOT NULL UNIQUE, "name" TEXT NOT NULL, "nick" TEXT,
  "thread_parent" TEXT, "custom_avatar" TEXT, "last_bridged_pin_timestamp" INTEGER, "speedbump_checked" INTEGER,
  "guild_id" TEXT NOT NULL, "custom_topic" INTEGER DEFAULT 0, room_mention_role TEXT, PRIMARY KEY("channel_id"),
  FOREIGN KEY("guild_id") REFERENCES "guild_active"("guild_id") ON DELETE CASCADE) WITHOUT ROWID;
CREATE TABLE "sim" ("user_id" TEXT NOT NULL, "username" TEXT NOT NULL, "sim_name" TEXT NOT NULL, "mxid" TEXT NOT NULL, PRIMARY KEY("user_id")) WITHOUT ROWID;`;

// Every stand-in is registered: one a failing step leaves running is stopped when the file ends.
const listen = (srv) => new Promise((r) => standIn(srv).listen(0, "127.0.0.1", () => r(srv.address().port)));
const close = (srv) => new Promise((r) => srv.close(() => r()));

/** A stand-in for OOYE's own web API: records each call and the session it carried; answers `answer`. */
function fakeOoye() {
  const calls = [];
  const state = { answer: { status: 204, body: "" } };
  const srv = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const cookie = /(?:^|;\s*)h3=sealed\.([A-Za-z0-9_-]+)/.exec(req.headers.cookie ?? "")?.[1];
    const session = cookie ? JSON.parse(Buffer.from(cookie, "base64url").toString()) : null;
    calls.push({ method: req.method, path: req.url, body: raw ? JSON.parse(raw) : null, session });
    res.writeHead(state.answer.status, { "Content-Type": "application/json" });
    res.end(state.answer.body);
  });
  return { srv, calls, state };
}

/** A bridge's folders as the door finds them in the container: /config (the registration, the key),
 *  /data (ooye.db, the registration's link), a stand-in OOYE tree for link.js's iron-webcrypto. */
function bridgeDirs(ooyePort, { key = KEY } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-door-"));
  const config = path.join(dir, "config"), data = path.join(dir, "data"), ooye = path.join(dir, "ooye");
  for (const d of [config, data, path.join(ooye, "node_modules/iron-webcrypto")]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(ooye, "node_modules/iron-webcrypto/index.js"),
    `exports.defaults = {}; exports.seal = async (_c, obj) => "sealed." + Buffer.from(JSON.stringify(obj)).toString("base64url");`);
  const reg = { id: "ooye", as_token: "a".repeat(64), hs_token: "b".repeat(64), url: "http://ooye:6693", sender_localpart: "_ooye_bot", socket: ooyePort,
    namespaces: { users: [{ exclusive: true, regex: "@_ooye_.*:example\\.test" }] },
    ooye: { namespace_prefix: "_ooye_", server_name: "example.test", discord_token: "MTAw.x.y" } };
  writeFileSync(path.join(config, "registration.yaml"), JSON.stringify(reg));
  symlinkSync(path.join(config, "registration.yaml"), path.join(data, "registration.yaml"));
  if (key !== null) writeFileSync(path.join(config, "door.key"), `${key}\n`);
  const db = new DatabaseSync(path.join(data, "ooye.db"));
  db.exec(SCHEMA);
  db.prepare("INSERT INTO guild_active VALUES (?, 0)").run(GUILD);
  db.prepare("INSERT INTO guild_space (guild_id, space_id, privacy_level) VALUES (?, '!hub:example.test', 1)").run(GUILD);
  db.prepare("INSERT INTO channel_room (channel_id, room_id, name, guild_id) VALUES (?, '!general:example.test', 'general', ?)").run(CHANNEL, GUILD);
  db.close();
  writeFileSync(path.join(dir, "state"), "running\n");
  return { dir, config, data, ooye };
}

/** The door, started as its own process; resolves with its address once it says it listens. */
function startDoor(b) {
  return new Promise((resolve, reject) => {
    const p = standIn(spawn(process.execPath, [DOOR], { cwd: b.data, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, BB_OOYE_CONFIG: b.config, BB_OOYE_STATE_FILE: path.join(b.dir, "state"), BB_OOYE_ROOT: b.ooye,
        BB_DOOR_PORT: "0", BB_DOOR_HOST: "127.0.0.1" } }));
    let out = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`the door never listened: ${out}`)); }, 8000);
    const on = (c) => {
      out += c;
      const m = /\[door\] listening on (\d+)/.exec(out);
      if (m) { clearTimeout(t); resolve({ p, base: `http://127.0.0.1:${m[1]}`, out: () => out, get exited() { return ended(p, "the door's stop", 15_000, "exit"); } }); }
    };
    p.stdout.on("data", on); p.stderr.on("data", on);
    p.on("exit", (code) => { clearTimeout(t); if (!/listening/.test(out)) reject(new Error(`the door exited ${code}: ${out}`)); });
  });
}

const ask = async (base, p, { method = "GET", body, key = KEY, raw } = {}) => {
  const r = await fetch(`${base}${p}`, { method, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* the test says */ }
  return { status: r.status, json, text };
};

async function withDoor(fn, opts) {
  const o = fakeOoye();
  const port = await listen(o.srv);
  const b = bridgeDirs(port, opts);
  const d = await startDoor(b);
  try { return await fn({ ...b, ...d, ooyeCalls: o.calls, ooye: o }); } finally {
    d.p.kill("SIGTERM"); await d.exited; await close(o.srv); rmSync(b.dir, { recursive: true, force: true });
  }
}

test("door_needs_its_key: no key, a wrong key or a key in another place is 401, and nothing reaches the bridge", async () => {
  await withDoor(async ({ base, ooyeCalls, out }) => {
    for (const key of [null, "wrong", `${KEY}x`, KEY.slice(0, -1)]) {
      for (const [p, method] of [["/v1/state", "GET"], ["/v1/links", "GET"], ["/v1/call", "POST"]]) {
        const r = await ask(base, p, { method, key, body: method === "POST" ? { action: "privacy", mxid: SVC, args: [GUILD] } : undefined });
        assert.equal(r.status, 401, `${p} with ${key}`);
        assert.deepEqual(r.json, { error: "unauthorized" });
      }
    }
    const q = await fetch(`${base}/v1/state?key=${KEY}`); await q.text();
    assert.equal(q.status, 401, "the key in the address is not the key");
    assert.deepEqual(ooyeCalls, []);
    assert.ok(!out().includes(KEY), "the key never reaches the door's log");
    // Vacuity: the right key is let in.
    assert.equal((await ask(base, "/v1/state")).status, 200);
  });
});

test("door_state: the bridge's word, its bot and its user pattern, read from the registration", async () => {
  await withDoor(async ({ base, dir }) => {
    const r = await ask(base, "/v1/state");
    assert.deepEqual(r.json, { v: 1, state: "running", bot: "@_ooye_bot:example.test", userPatterns: ["@_ooye_.*:example\\.test"], usersExclusive: true });
    writeFileSync(path.join(dir, "state"), "retrying\n");
    assert.equal((await ask(base, "/v1/state")).json.state, "retrying");
    assert.ok(!r.text.includes("a".repeat(64)) && !r.text.includes("MTAw"), "no token of the registration's in the answer");
  });
});

test("door_links: the bridge's own record, as links.js reads it", async () => {
  await withDoor(async ({ base }) => {
    const r = await ask(base, "/v1/links");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, {
      v: 1,
      guilds: [{ guildId: GUILD, autocreate: 0, spaceId: "!hub:example.test", privacyLevel: 1 }],
      links: [{ channelId: CHANNEL, roomId: "!general:example.test", guildId: GUILD, name: "general" }],
    });
  });
});

test("door_call: a link call reaches the bridge's own API with a session naming the asked account and the one server", async () => {
  await withDoor(async ({ base, ooyeCalls }) => {
    const r = await ask(base, "/v1/call", { method: "POST", body: { action: "link", mxid: SVC, args: [GUILD, "!room:example.test", CHANNEL] } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { ok: true, status: 204, data: "" });
    assert.equal(ooyeCalls.length, 1);
    assert.equal(ooyeCalls[0].path, "/api/link");
    assert.deepEqual(ooyeCalls[0].body, { guild_id: GUILD, matrix: "!room:example.test", discord: CHANNEL });
    assert.equal(ooyeCalls[0].session.data.mxid, SVC);
    assert.deepEqual(ooyeCalls[0].session.data.managedGuilds, [GUILD]);
    // Each action is the host's call of the same name.
    for (const [action, args, p] of [["privacy", [GUILD], "/api/privacy-level"],
      ["unlink", [GUILD, CHANNEL], "/api/unlink"], ["unlink-space", [GUILD], "/api/unlink-space"]]) {
      assert.equal((await ask(base, "/v1/call", { method: "POST", body: { action, mxid: SVC, args } })).json.ok, true, action);
      assert.equal(ooyeCalls.at(-1).path, p);
    }
    // Linking the space also switches off the bridge's own Discord link previews for that server.
    const n = ooyeCalls.length;
    const linked = await ask(base, "/v1/call", { method: "POST", body: { action: "link-space", mxid: SVC, args: [GUILD, "!hub:example.test"] } });
    assert.deepEqual(linked.json, { ok: true, status: 204, data: "", previews: "off" });
    assert.deepEqual(ooyeCalls.slice(n).map((c) => [c.path, c.body]),
      [["/api/link-space", { guild_id: GUILD, space_id: "!hub:example.test" }], ["/api/url-preview", { guild_id: GUILD }]]);
  });
});

test("door_call_refusal: the bridge's refusal comes back as its answer, not as a door failure", async () => {
  await withDoor(async ({ base, ooye, ooyeCalls }) => {
    ooye.state.answer = { status: 400, body: JSON.stringify({ message: "OOYE needs power level 100 (admin) in the target Matrix room" }) };
    const r = await ask(base, "/v1/call", { method: "POST", body: { action: "link", mxid: SVC, args: [GUILD, "!room:example.test", CHANNEL] } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: false, status: 400, data: "OOYE needs power level 100 (admin) in the target Matrix room" });
    // A refused space link makes no second call.
    const before = ooyeCalls.length;
    const s = await ask(base, "/v1/call", { method: "POST", body: { action: "link-space", mxid: SVC, args: [GUILD, "!hub:example.test"] } });
    assert.equal(s.json.ok, false);
    assert.equal(s.json.previews, undefined);
    assert.deepEqual(ooyeCalls.slice(before).map((c) => c.path), ["/api/link-space"]);
  });
});

test("door_activate: marks a server self-service in the bridge's database and answers the links after", async () => {
  await withDoor(async ({ base, data }) => {
    const NEW = "100000000000000999";
    const r = await ask(base, "/v1/call", { method: "POST", body: { action: "activate", args: [NEW] } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.ok(r.json.links.guilds.some((g) => g.guildId === NEW && g.autocreate === 0));
    const db = new DatabaseSync(path.join(data, "ooye.db"), { readOnly: true });
    assert.deepEqual({ ...db.prepare("SELECT autocreate FROM guild_active WHERE guild_id = ?").get(NEW) }, { autocreate: 0 });
    db.close();
  });
});

test("door_refuses_out_of_shape: a bad action, ids out of shape, another server's account or a big body never reach the bridge", async () => {
  await withDoor(async ({ base, ooyeCalls }) => {
    for (const body of [
      { action: "drop", mxid: SVC, args: [GUILD] },
      { action: "link", mxid: SVC, args: [GUILD, "general", CHANNEL] },
      { action: "link", mxid: SVC, args: [GUILD, "!room:example.test"] },
      { action: "privacy", mxid: SVC, args: [`${GUILD}$(id)`] },
      { action: "privacy", mxid: "@blackbranch:elsewhere.test", args: [GUILD] },
      { action: "privacy", args: [GUILD] },
      { action: "activate", args: ["12"] },
      { action: "privacy", mxid: SVC, args: GUILD },
      [], "privacy", null,
    ]) {
      const r = await ask(base, "/v1/call", { method: "POST", body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(typeof r.json?.error, "string");
    }
    assert.equal((await ask(base, "/v1/call", { method: "POST", raw: "{not json" })).status, 400);
    assert.equal((await ask(base, "/v1/call", { method: "POST", raw: JSON.stringify({ action: "privacy", mxid: SVC, args: [GUILD], pad: "x".repeat(8000) }) })).status, 413);
    assert.equal((await ask(base, "/v1/links", { method: "POST", body: {} })).status, 405);
    assert.equal((await ask(base, "/v1/call")).status, 405);
    assert.equal((await ask(base, "/anything")).status, 404);
    assert.deepEqual(ooyeCalls, [], "the bridge was never called");
    // Vacuity: the same call in shape does reach it.
    assert.equal((await ask(base, "/v1/call", { method: "POST", body: { action: "privacy", mxid: SVC, args: [GUILD] } })).json.ok, true);
    assert.equal(ooyeCalls.length, 1);
  });
});

test("door_retry: with the bridge down a call says so (status null); the same call works once it is back", async () => {
  await withDoor(async ({ base, ooye }) => {
    const port = ooye.srv.address().port;
    await close(ooye.srv);
    const down = await ask(base, "/v1/call", { method: "POST", body: { action: "privacy", mxid: SVC, args: [GUILD] } });
    assert.equal(down.status, 200, down.text);
    assert.deepEqual(down.json, { ok: false, status: null, data: "" });
    await new Promise((r) => standIn(ooye.srv).listen(port, "127.0.0.1", r));
    const back = await ask(base, "/v1/call", { method: "POST", body: { action: "privacy", mxid: SVC, args: [GUILD] } });
    assert.deepEqual(back.json, { ok: true, status: 204, data: "" });
  });
});

test("door_restart: a stop is clean and a second start answers the same", async () => {
  const o = fakeOoye();
  const b = bridgeDirs(await listen(o.srv));
  try {
    const first = await startDoor(b);
    const before = (await ask(first.base, "/v1/links")).json;
    first.p.kill("SIGTERM");
    assert.equal(await first.exited, 0, "a stop exits 0");
    const second = await startDoor(b);
    try {
      assert.deepEqual((await ask(second.base, "/v1/links")).json, before);
      assert.equal((await ask(second.base, "/v1/state")).json.state, "running");
    } finally { second.p.kill("SIGTERM"); await second.exited; }
  } finally { await close(o.srv); rmSync(b.dir, { recursive: true, force: true }); }
});

test("door_off_without_a_good_key: no key file, or a short one, and the door does not open", async () => {
  for (const key of [null, "short"]) {
    const o = fakeOoye();
    const b = bridgeDirs(await listen(o.srv), { key });
    try {
      await assert.rejects(startDoor(b), /the door exited 0: .*\[door\] off: /s, String(key));
    } finally { await close(o.srv); rmSync(b.dir, { recursive: true, force: true }); }
  }
});

test("door_sims: the bridge's account for each linked Discord user, only its own namespace on its own server, ids in shape only", async () => {
  await withDoor(async ({ base, data }) => {
    const A = "300000000000000001", B = "300000000000000002", C = "300000000000000003";
    const db = new DatabaseSync(path.join(data, "ooye.db"));
    db.prepare("INSERT INTO sim VALUES (?, 'casey', 'casey', '@_ooye_casey:example.test')").run(A);
    // A row the bridge's registration does not claim (another server, outside the namespace) is never passed on.
    db.prepare("INSERT INTO sim VALUES (?, 'x', 'x', '@_ooye_x:other.test')").run(B);
    db.prepare("INSERT INTO sim VALUES (?, 'admin', 'admin', '@admin:example.test')").run(C);
    db.close();
    const r = await ask(base, `/v1/sims?ids=${A},${B},${C},300000000000000009`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { v: 1, sims: [{ userId: A, mxid: "@_ooye_casey:example.test" }] });
    for (const q of ["", "?ids=", "?ids=12", `?ids=${A},x`, `?ids=${Array.from({ length: 101 }, (_, i) => `3000000000000${String(i).padStart(5, "0")}`).join(",")}`]) {
      const bad = await ask(base, `/v1/sims${q}`);
      assert.equal(bad.status, 400, q);
      assert.match(bad.json.error, /Discord user ids/);
    }
    assert.equal((await ask(base, `/v1/sims?ids=${A}`, { method: "POST" })).status, 405);
    assert.equal((await ask(base, `/v1/sims?ids=${A}`, { key: "wrong" })).status, 401);
  });
});

test("the image carries the door; the entrypoint opens it only when the bridge's folder holds its key", () => {
  const df = readFileSync(path.join(here, "ooye/Dockerfile"), "utf8");
  assert.match(df, /^COPY entrypoint\.js init\.js links\.js link\.js discord-read\.js door\.js forum\.js forum-media\.js janitor\.js janitor-check\.js NOTICE\.md \/opt\/blackbranch-ooye\/$/m);
  const ep = readFileSync(path.join(here, "ooye/entrypoint.js"), "utf8");
  assert.match(ep, /\nconst DOOR_KEY = path\.join\(CONFIG, "door\.key"\)\n/);
  assert.match(ep, /\n {2}if \(fs\.existsSync\(DOOR_KEY\)\) require\("\.\/door\.js"\)\.startDoor\(/);
  // The bundle never writes that file: its renderer renders the registration only.
  assert.doesNotMatch(readFileSync(path.join(here, "matrix/render.sh"), "utf8"), /door\.key/);
});

test("entrypoint_opens_the_door: run for real, the door answers beside a running bridge, and a stop still exits 0 at once", async () => {
  const o = fakeOoye();
  const b = bridgeDirs(await listen(o.srv));
  const start = path.join(b.dir, "start.js"), init = path.join(b.dir, "init.js");
  writeFileSync(init, "");
  writeFileSync(start, "setInterval(() => {}, 1000)");
  writeFileSync(path.join(b.dir, "state"), "setup\n"); // the entrypoint's own word must replace it
  // Its own process group: the bridge it starts inherits its pipes, so a stop on a failing path kills them both.
  const p = standIn(spawn(process.execPath, [path.join(here, "ooye/entrypoint.js")], { cwd: b.data, stdio: ["ignore", "pipe", "pipe"], detached: true,
    env: { PATH: process.env.PATH, BB_OOYE_CONFIG: b.config, BB_OOYE_INIT: init, BB_OOYE_START: start, BB_OOYE_ROOT: b.ooye,
      BB_OOYE_STATE_FILE: path.join(b.dir, "state"), BB_OOYE_POLL_MS: "50", BB_DOOR_PORT: "0", BB_DOOR_HOST: "127.0.0.1" } }));
  let out = ""; p.stdout.on("data", (c) => { out += c; }); p.stderr.on("data", (c) => { out += c; });
  try {
    const end = Date.now() + 8000;
    while (!/\[door\] listening on \d+/.test(out) || !readFileSync(path.join(b.dir, "state"), "utf8").includes("running")) {
      if (Date.now() > end) assert.fail(`no door: ${out}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    const base = `http://127.0.0.1:${/\[door\] listening on (\d+)/.exec(out)[1]}`;
    assert.equal((await ask(base, "/v1/state")).json.state, "running");
    assert.equal((await ask(base, "/v1/links")).json.links.length, 1);
    const t0 = Date.now();
    p.kill("SIGTERM");
    assert.equal(await ended(p, "the entrypoint's stop", 15_000, "exit"), 0);
    assert.ok(Date.now() - t0 < 2000, "the door never holds a stop up");
  } finally { killTree(p); await close(o.srv); rmSync(b.dir, { recursive: true, force: true }); }
});

// The site's signed-out forum media (web/app/lib/bridgeNamespace.ts) needs POSITIVE knowledge that
// the bridge's names are reserved: true only when every user namespace the registration declares is
// exclusive; a non-exclusive or missing one says false.
test("door_state: usersExclusive is the registration's own word — true only when every user namespace is exclusive", async () => {
  const { usersExclusive } = createRequire(import.meta.url)("./ooye/door.js");
  assert.equal(usersExclusive({ namespaces: { users: [{ exclusive: true, regex: "a" }] } }), true);
  assert.equal(usersExclusive({ namespaces: { users: [{ exclusive: true, regex: "a" }, { exclusive: false, regex: "b" }] } }), false);
  assert.equal(usersExclusive({ namespaces: { users: [{ regex: "a" }] } }), false, "absent is not exclusive");
  assert.equal(usersExclusive({ namespaces: { users: [{ exclusive: "true", regex: "a" }] } }), false, "only the boolean");
  assert.equal(usersExclusive({ namespaces: { users: [] } }), false);
  assert.equal(usersExclusive(null), false);
});
