// The forum mirror's relay (install/ooye/forum.js) behind the bridge's door, run for real: the door
// as its own process, a stand-in Discord (its REST API, its gateway as a real WebSocket, its picture
// CDN) and a stand-in homeserver, each on loopback and recording every call. Nothing here can reach
// the real Discord: forum.js only takes a loopback address for each. Run: node --test install/
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, statSync, readFileSync, readdirSync, chmodSync } from "node:fs";
import { spawn } from "node:child_process";
import { standIn } from "./scratch-home.mjs";
import { createServer, request as httpRequest } from "node:http";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const DOOR = path.join(here, "ooye/door.js");
const { simNameFor } = createRequire(import.meta.url)("./ooye/forum.js");
const KEY = "f".repeat(40);
const GUILD = "100000000000000101";
const FORUM = "100000000000000301";
const OTHER = "100000000000000302";
const BOT = "100000000000000901";
const APP = "100000000000000902";
const WEBHOOK = "100000000000000801";
// A second forum of the same server (a re-pairing), with its own webhook.
const FORUM2 = "100000000000000304";
const WEBHOOK2 = "100000000000000802";
/** A message the mirror's webhook wrote for Robin (a webhook message carries the name it was sent with). */
const ROBIN = { id: WEBHOOK, username: "Robin", bot: true };
const ROOM = "!content:example.test";
const HUB = "!hub:example.test";
// Snowflakes made "now" and "an hour ago" (Discord's epoch is 2015-01-01).
const snow = (ms, n = 0) => String(((BigInt(ms) - 1420070400000n) << 22n) + BigInt(n));
// Every stand-in is registered: one a failing setup step leaves running is stopped when the file ends.
const listen = (srv) => new Promise((r) => standIn(srv).listen(0, "127.0.0.1", () => r(srv.address().port)));
const close = (srv) => new Promise((r) => { srv.endAll?.(); srv.closeAllConnections?.(); srv.close(() => r()); });
const until = async (what, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await what(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 25)); }
};

/** A WebSocket server by hand (RFC 6455, text frames only): enough of Discord's gateway to test against. */
function gatewayServer() {
  const srv = createServer();
  const conns = [];
  /** auto: { closeAfterMs, resumeOk } — answer like Discord by itself, then drop the session. */
  const ctl = { auto: null };
  const socks = new Set();
  srv.on("upgrade", (req, sock) => {
    socks.add(sock);
    sock.on("end", () => sock.end());
    sock.on("close", () => socks.delete(sock));
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const c = { got: [], closed: false };
    const frame = (op, payload) => {
      const len = payload.length;
      const head = len < 126 ? Buffer.from([0x80 | op, len]) : Buffer.from([0x80 | op, 126, len >> 8, len & 255]);
      if (!sock.destroyed) sock.write(Buffer.concat([head, payload]));
    };
    c.send = (obj) => frame(1, Buffer.from(JSON.stringify(obj)));
    c.close = (code) => { const b = Buffer.alloc(2); b.writeUInt16BE(code); frame(8, b); sock.end(); c.closed = true; };
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15;
        let len = buf[1] & 127;
        let at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4);
        const data = Buffer.from(buf.subarray(at + 4, at + 4 + len)).map((b, i) => b ^ mask[i % 4]);
        buf = buf.subarray(at + 4 + len);
        if (op === 1) {
          const p = JSON.parse(data.toString("utf8"));
          c.got.push(p);
          const a = ctl.auto;
          if (a && (p.op === 2 || p.op === 6)) {
            const port = srv.address().port;
            if (p.op === 2) c.send({ op: 0, s: 1, t: "READY", d: { user: { id: BOT }, session_id: "sess", resume_gateway_url: `ws://127.0.0.1:${port}` } });
            else if (a.resumeOk) c.send({ op: 0, s: 2, t: "RESUMED", d: {} });
            else c.send({ op: 9, d: false });
            if (a.closeAfterMs) setTimeout(() => { if (!c.closed) c.close(4000); }, a.closeAfterMs);
          }
        }
        if (op === 8) { c.closed = true; sock.end(); }
      }
    });
    sock.on("close", () => { c.closed = true; });
    sock.on("error", () => {});
    conns.push(c);
    c.send({ op: 10, d: { heartbeat_interval: 600000 } });
  });
  srv.endAll = () => { for (const k of socks) k.destroy(); };
  return { srv, conns, ctl };
}

/** A multipart/form-data body → { payload (payload_json), files: [{ field, filename, type, bytes }] }, or null. */
function multipart(type, buf) {
  const b = /^multipart\/form-data;\s*boundary=(.+)$/.exec(type ?? "")?.[1]?.replace(/^"|"$/g, "");
  if (!b) return null;
  const sep = Buffer.from(`--${b}`);
  const out = { payload: null, files: [] };
  let at = buf.indexOf(sep);
  while (at !== -1) {
    const next = buf.indexOf(sep, at + sep.length);
    if (next === -1) break;
    const part = buf.subarray(at + sep.length + 2, next - 2);
    const head = part.indexOf(Buffer.from("\r\n\r\n"));
    const headers = part.subarray(0, head).toString("utf8");
    const bytes = part.subarray(head + 4);
    const field = /name="([^"]+)"/.exec(headers)?.[1];
    const filename = /filename="([^"]*)"/.exec(headers)?.[1];
    if (field === "payload_json") out.payload = JSON.parse(bytes.toString("utf8"));
    else if (field) out.files.push({ field, filename, type: /Content-Type: ([^\r\n]+)/i.exec(headers)?.[1] ?? null, bytes: Buffer.from(bytes) });
    at = next;
  }
  return out;
}

/** A stand-in Discord REST API + CDN: records each call, answers like Discord, and `next` overrides one answer. */
function fakeDiscord() {
  const calls = [];
  const state = { webhooks: [], threads: {}, messages: {}, next: [], seq: 0, gone: new Set(), byHook: new Map(), slowMs: 0 };
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const rawBuf = Buffer.concat(chunks);
    const form = multipart(req.headers["content-type"], rawBuf);
    const body = form ? form.payload : rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : null;
    const url = new URL(req.url, "http://x");
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, files: form?.files ?? null, auth: req.headers.authorization ?? null, at: Date.now() });
    // `landThenHang`: Discord does the request (the message lands) and its answer never comes back.
    let swallow = false;
    const reply = (status, json) => { if (swallow) return; res.writeHead(status, { "Content-Type": "application/json" }); res.end(json === undefined ? "" : JSON.stringify(json)); };
    const forced = state.next.find((n) => n.match(req.method, url.pathname));
    if (forced) { state.next.splice(state.next.indexOf(forced), 1); if (forced.landThenHang) swallow = true; else if (forced.hang) return; else return reply(forced.status, forced.json); }
    if (state.slowMs && url.pathname.startsWith("/webhooks/")) await new Promise((r) => setTimeout(r, state.slowMs));
    if (req.method === "GET" && url.pathname === `/channels/${FORUM}`) return reply(200, { id: FORUM, type: 15, guild_id: GUILD, name: "content-suggestions" });
    // A forum of ANOTHER server the bot is in, which the bridge does not link.
    if (req.method === "GET" && url.pathname === "/channels/100000000000000303") return reply(200, { id: "100000000000000303", type: 15, guild_id: "100000000000000199", name: "elsewhere" });
    if (req.method === "GET" && url.pathname === `/channels/${OTHER}`) return reply(200, { id: OTHER, type: 0, guild_id: GUILD, name: "general" });
    let m;
    if (url.pathname === `/avatars/200000000000000001/${"a".repeat(32)}.png`) { res.writeHead(200, { "Content-Type": "image/png" }); return res.end(Buffer.from("PNGDATA")); }
    if (req.method === "GET" && url.pathname === `/channels/${FORUM}/webhooks`) return reply(200, state.webhooks);
    if (req.method === "GET" && url.pathname === `/channels/${FORUM2}`) return reply(200, { id: FORUM2, type: 15, guild_id: GUILD, name: "second-forum" });
    if (req.method === "GET" && url.pathname === `/channels/${FORUM2}/webhooks`) return reply(200, state.webhooks2 ?? []);
    if (req.method === "POST" && url.pathname === `/channels/${FORUM2}/webhooks`) {
      const w = { id: WEBHOOK2, type: 1, name: body.name, token: "hooktoken2", user: { id: BOT }, application_id: APP }; (state.webhooks2 ??= []).push(w); return reply(200, w);
    }
    if (req.method === "GET" && url.pathname === `/channels/${FORUM2}/threads/archived/public`) return reply(200, { threads: state.archived2 ?? [], has_more: false });
    if (req.method === "GET" && url.pathname === "/users/@me") return reply(200, { id: BOT, username: "the bridge", bot: true });
    // Task 78: the server's custom emoji, the bot's own reactions, and the file server (CDN).
    if (req.method === "GET" && url.pathname === `/guilds/${GUILD}/emojis`) return reply(200, state.guildEmojis ?? []);
    if ((m = /^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)\/@me$/.exec(url.pathname))) {
      (state.reactions ??= []).push({ method: req.method, threadId: m[1], messageId: m[2], emoji: decodeURIComponent(m[3]) });
      if (state.reactionStatus) return reply(state.reactionStatus, state.reactionJson ?? {});
      res.writeHead(204); return res.end();
    }
    // Who reacted with an emoji (Discord's list, by user id, from `after`): state.reactors[emoji].
    if (req.method === "GET" && (m = /^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)$/.exec(url.pathname))) {
      (state.reactorReads ??= []).push(decodeURIComponent(m[3]));
      const after = BigInt(url.searchParams.get("after") ?? "0");
      const ids = (state.reactors?.[decodeURIComponent(m[3])] ?? []).filter((id) => BigInt(id) > after).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
      return reply(200, ids.slice(0, Number(url.searchParams.get("limit") ?? 25)).map((id) => ({ id, username: "x" })));
    }
    if (req.method === "GET" && (url.pathname.startsWith("/attachments/") || url.pathname.startsWith("/emojis/"))) {
      const file = (state.cdn ?? {})[url.pathname];
      if (!file) return reply(404, {});
      res.writeHead(200, { "Content-Type": file.type ?? "application/octet-stream" }); return res.end(file.bytes);
    }
    if (req.method === "GET" && url.pathname === "/applications/@me") { if (state.slowAppMs) await new Promise((r) => setTimeout(r, state.slowAppMs)); return reply(200, { id: APP }); }
    if (req.method === "GET" && url.pathname === `/guilds/${GUILD}/threads/active` && state.activeFails > 0) { state.activeFails--; return reply(500, {}); }
    if (req.method === "POST" && url.pathname === `/channels/${FORUM}/webhooks`) {
      const w = { id: WEBHOOK, type: 1, name: body.name, token: "hooktoken", user: { id: BOT }, application_id: APP }; state.webhooks.push(w); return reply(200, w);
    }
    if ((m = /^\/webhooks\/(\d+)\/([^/]+)$/.exec(url.pathname)) && req.method === "POST") {
      const id = snow(Date.now(), ++state.seq);
      const channel = url.searchParams.get("thread_id") ?? id;
      if (!url.searchParams.get("thread_id")) state.threads[id] = { id, parent_id: FORUM, name: body.thread_name, applied_tags: body.applied_tags };
      state.byHook.set(id, m[1]);
      // `store`: Discord keeps what it got — the words (trimmed, as Discord does) and each file by
      // the name and size it came with — for a lost send's search to find.
      if (state.store) {
        const msg = { id, channel_id: channel, type: 0, content: String(body.content ?? "").trim(), webhook_id: m[1], author: { id: m[1], username: body.username, bot: true },
          attachments: (form?.files ?? []).map((x) => ({ filename: x.filename, size: x.bytes.length })) };
        (state.messages[channel] ??= []).push(msg);
        if (!url.searchParams.get("thread_id")) (state.starter ??= {})[id] = msg;
      }
      return reply(200, { id, channel_id: channel, content: body.content, webhook_id: m[1] });
    }
    if ((m = /^\/webhooks\/\d+\/[^/]+\/messages\/(\d+)$/.exec(url.pathname))) return reply(req.method === "DELETE" ? 204 : 200, req.method === "DELETE" ? undefined : { id: m[1] });
    if ((m = /^\/channels\/(\d+)$/.exec(url.pathname)) && req.method === "GET") return state.threads[m[1]] ? reply(200, state.threads[m[1]]) : reply(404, { code: 10003 });
    if ((m = /^\/channels\/(\d+)$/.exec(url.pathname)) && req.method === "DELETE") return reply(403, { code: 50013, message: "Missing Permissions" });
    if (req.method === "GET" && url.pathname === `/guilds/${GUILD}/threads/active`) return reply(200, { threads: state.active ?? [] });
    // Discord's archived (gone quiet) posts of a forum: newest archived first, `before` an ISO time, `limit` ≤ 100.
    if (req.method === "GET" && url.pathname === `/channels/${FORUM}/threads/archived/public`) {
      if (state.archivedFails > 0) { state.archivedFails--; return reply(500, {}); }
      const before = url.searchParams.get("before");
      const limit = Math.min(100, Number(url.searchParams.get("limit") ?? 50));
      const all = [...(state.archived ?? [])].sort((a, b) => Date.parse(b.thread_metadata.archive_timestamp) - Date.parse(a.thread_metadata.archive_timestamp))
        .filter((t) => !before || Date.parse(t.thread_metadata.archive_timestamp) < Date.parse(before));
      return reply(200, { threads: all.slice(0, limit), has_more: all.length > limit });
    }
    if ((m = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(url.pathname)) && req.method === "DELETE") { state.gone.add(m[2]); res.writeHead(204); return res.end(); }
    if ((m = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(url.pathname)) && req.method === "GET" && state.starter?.[m[2]]) return reply(200, state.starter[m[2]]);
    if ((m = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(url.pathname)) && req.method === "GET") {
      if (state.gone.has(m[2])) return reply(404, { code: 10008 });
      const hook = state.byHook.get(m[2]);
      return reply(200, { id: m[2], channel_id: m[1], type: 0, content: "still here", author, ...(hook ? { webhook_id: hook } : {}) });
    }
    if ((m = /^\/channels\/(\d+)\/messages$/.exec(url.pathname))) {
      // As Discord: `after` an id, at most `limit` (≤ 100) of the messages just after it, newest first.
      const after = url.searchParams.get("after");
      const limit = Math.min(100, Number(url.searchParams.get("limit") ?? 50));
      const list = (state.messages[m[1]] ?? []).filter((x) => !after || BigInt(x.id) > BigInt(after)).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      return reply(200, list.slice(0, limit).reverse());
    }
    if (req.method === "GET" && url.pathname === `/guilds/${GUILD}/channels`) {
      return reply(200, [{ id: FORUM, type: 15, name: "content-suggestions", available_tags: [{ id: "100000000000000401", name: "idea" }] }, { id: OTHER, type: 0, name: "general" }]);
    }
    return reply(404, { code: 0 });
  });
  return { srv, calls, state };
}

/** A stand-in homeserver for the appservice's calls: registers, joins, sends, redacts, uploads. */
function fakeHomeserver() {
  const calls = [];
  const state = { users: new Set(["@_ooye_known:example.test"]), events: 0, sendStatus: 200, next: [], sent: new Map(), media: {}, uploads: [] };
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, "http://x");
    const as = url.searchParams.get("user_id");
    let body = null; try { body = raw.length ? JSON.parse(raw.toString()) : null; } catch { body = { bytes: raw.length }; }
    calls.push({ method: req.method, path: decodeURIComponent(url.pathname), as, body, auth: req.headers.authorization });
    const reply = (s, j) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
    const forced = state.next.find((n) => n.match(req.method, url.pathname));
    if (forced) { state.next.splice(state.next.indexOf(forced), 1); return reply(forced.status, forced.json); }
    if (url.pathname === "/_matrix/client/v3/register") {
      const id = `@${body.username}:example.test`;
      if (state.users.has(id)) return reply(400, { errcode: "M_USER_IN_USE" });
      state.users.add(id); return reply(200, { user_id: id });
    }
    if (url.pathname === "/_matrix/media/v3/upload") {
      const filename = url.searchParams.get("filename");
      if (filename === "avatar.png") return reply(200, { content_uri: "mxc://example.test/face" });
      state.uploads.push({ as, filename, type: req.headers["content-type"], size: raw.length, bytes: raw });
      return reply(200, { content_uri: `mxc://example.test/up${state.uploads.length}` });
    }
    const dl = /^\/_matrix\/client\/v1\/media\/download\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (dl && req.method === "GET") {
      if (state.mediaStatus) return reply(state.mediaStatus, {});
      const file = state.media[dl[2]];
      if (!file || dl[1] !== "example.test") return reply(404, { errcode: "M_NOT_FOUND" });
      res.writeHead(200, { "Content-Type": "application/octet-stream" }); return res.end(file);
    }
    if (/\/send\/m\.reaction\//.test(url.pathname)) { const id = `$react${++state.events}`; state.sent.set(id, as); return reply(200, { event_id: id }); }
    if (/\/send\/m\.room\.message\//.test(url.pathname)) {
      if (state.sendStatus !== 200) return reply(state.sendStatus, { errcode: "M_FORBIDDEN" });
      // `sendFailAt`: the Nth message send from now fails once (the homeserver had a moment).
      state.sendCount = (state.sendCount ?? 0) + 1;
      if (state.sendFailAt !== undefined && state.sendCount === state.sendFailAt) { state.sendFailAt = undefined; return reply(502, { errcode: "M_UNKNOWN" }); }
      const id = `$ev${++state.events}`; state.sent.set(id, as); (state.content ??= new Map()).set(id, body); return reply(200, { event_id: id });
    }
    // Synapse's admin media API (its documented shapes: the uploader nested under media_info).
    const am = /^\/_synapse\/admin\/v1\/media\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (am) {
      (state.adminCalls ??= []).push({ method: req.method, server: am[1], id: am[2], auth: req.headers.authorization ?? null });
      if (state.adminUnsupported) return reply(404, { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" });
      if (req.headers.authorization !== `Bearer ${state.adminToken}`) return reply(401, { errcode: "M_UNKNOWN_TOKEN" });
      const has = Object.hasOwn(state.adminMedia ?? {}, am[2]);
      if (!has) return reply(404, { errcode: "M_NOT_FOUND", error: "Unknown media" });
      if (req.method === "GET") return reply(200, { media_info: { media_origin: am[1], media_id: am[2], media_length: 9, upload_name: "a.png", created_ts: 1, last_access_ts: 1, quarantined_by: null, safe_from_quarantine: false, user_id: state.adminMedia[am[2]] } });
      if (req.method === "DELETE") { delete state.adminMedia[am[2]]; return reply(200, { deleted_media: [am[2]], total: 1 }); }
    }
    const ev = /\/rooms\/[^/]+\/event\/([^/]+)$/.exec(decodeURIComponent(url.pathname));
    if (ev && req.method === "GET") return state.sent.has(ev[1]) ? reply(200, { event_id: ev[1], sender: state.sent.get(ev[1]), content: state.content?.get(ev[1]) ?? {} }) : reply(404, { errcode: "M_NOT_FOUND" });
    if (/\/redact\//.test(url.pathname)) return reply(200, { event_id: `$red${++state.events}` });
    return reply(200, {});
  });
  return { srv, calls, state };
}

function bridgeDirs(hsPort) {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-forum-"));
  const config = path.join(dir, "config"), data = path.join(dir, "data");
  for (const d of [config, data]) mkdirSync(d, { recursive: true });
  const reg = { id: "ooye", as_token: "a".repeat(64), hs_token: "b".repeat(64), url: "http://ooye:6693", sender_localpart: "_ooye_bot",
    namespaces: { users: [{ exclusive: true, regex: "@_ooye_.*:example\\.test" }] },
    ooye: { namespace_prefix: "_ooye_", server_name: "example.test", server_origin: `http://127.0.0.1:${hsPort}`, discord_token: "MTAw.bot.token", bridge_origin: "https://bridge.example.test" } };
  writeFileSync(path.join(config, "registration.yaml"), JSON.stringify(reg));
  symlinkSync(path.join(config, "registration.yaml"), path.join(data, "registration.yaml"));
  writeFileSync(path.join(config, "door.key"), `${KEY}\n`);
  const db = new DatabaseSync(path.join(data, "ooye.db"));
  db.exec(`CREATE TABLE "guild_space" ("guild_id" TEXT NOT NULL, "space_id" TEXT NOT NULL, PRIMARY KEY("guild_id")) WITHOUT ROWID;`);
  db.prepare("INSERT INTO guild_space VALUES (?, ?)").run(GUILD, HUB);
  db.exec(`CREATE TABLE "sim" ("user_id" TEXT NOT NULL, "username" TEXT NOT NULL, "sim_name" TEXT NOT NULL UNIQUE, "mxid" TEXT NOT NULL UNIQUE, PRIMARY KEY("user_id")) WITHOUT ROWID;`);
  db.prepare("INSERT INTO sim VALUES (?, ?, ?, ?)").run("200000000000000009", "known", "known", "@_ooye_known:example.test");
  db.prepare("INSERT INTO sim VALUES (?, ?, ?, ?)").run("200000000000000077", "casey", "casey", "@_ooye_casey:example.test");
  // OOYE v3.8.3's own emoji table (src/db/orm-defs.d.ts; as v3.7's), with one emoji the bridge already knows.
  db.exec(`CREATE TABLE "emoji" ("emoji_id" TEXT NOT NULL, "name" TEXT NOT NULL, "animated" INTEGER NOT NULL, "mxc_url" TEXT NOT NULL, PRIMARY KEY("emoji_id")) WITHOUT ROWID;`);
  db.prepare("INSERT INTO emoji VALUES (?, ?, ?, ?)").run("300000000000000001", "known", 0, "mxc://example.test/bridge-known");
  db.close();
  writeFileSync(path.join(dir, "state"), "running\n");
  return { dir, config, data };
}

function startDoor(b, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--no-warnings", DOOR], { cwd: b.data, stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, BB_OOYE_CONFIG: b.config, BB_OOYE_STATE_FILE: path.join(b.dir, "state"), BB_DOOR_PORT: "0", BB_DOOR_HOST: "127.0.0.1", ...env } });
    let out = "";
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`the door never listened: ${out}`)); }, 8000);
    const on = (c) => {
      out += c;
      const m = /\[door\] listening on (\d+)/.exec(out);
      if (m) { clearTimeout(t); resolve({ p, base: `http://127.0.0.1:${m[1]}`, out: () => out, exited: new Promise((r) => p.on("exit", (code) => r(code))) }); }
    };
    p.stdout.on("data", on); p.stderr.on("data", on);
  });
}

/** SIGTERM, and its exit code — or a failure (and a SIGKILL) when it does not stop in 15 s: a stop
 *  that hangs is a defect, never a test that waits forever. */
async function stopped(door) {
  door.p.kill("SIGTERM");
  let t;
  const late = new Promise((r) => { t = setTimeout(() => r("late"), 15_000); });
  const code = await Promise.race([door.exited, late]);
  clearTimeout(t);
  if (code === "late") { door.p.kill("SIGKILL"); await door.exited; assert.fail(`the door did not stop within 15 s:\n${door.out().slice(-2000)}`); }
  return code;
}

const ask = async (base, p, body) => {
  const r = await fetch(`${base}${p}`, { method: body === undefined ? "GET" : "POST", headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

/** A child that has exited: asked to stop, and killed outright if it has not within 5 s. */
function gone(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 5000);
    child.once("exit", () => { clearTimeout(t); resolve(); });
    try { child.kill("SIGTERM"); } catch { /* gone */ }
  });
}

async function world(fn, extraEnv = {}) {
  const d = fakeDiscord(), g = gatewayServer(), h = fakeHomeserver();
  const [dp, gp, hp] = [await listen(d.srv), await listen(g.srv), await listen(h.srv)];
  const b = bridgeDirs(hp);
  // Short deadlines and waits (forum.js TIMING, honoured only against these loopback stand-ins): a
  // "Discord did not answer" case takes a second, never the production 15 s.
  const env = { BB_DISCORD_API: `http://127.0.0.1:${dp}`, BB_DISCORD_CDN: `http://127.0.0.1:${dp}`, BB_DISCORD_GATEWAY: `ws://127.0.0.1:${gp}/`,
    BB_FORUM_TIMING: JSON.stringify(TEST_TIMING), BB_JANITOR_SOCKET: path.join(b.dir, "janitor.sock"), ...extraEnv };
  const janitors = [];
  let door = null;
  const w = {
    ...b, discord: d, gateway: g, hs: h, discordBase: `http://127.0.0.1:${dp}`, janitors, env,
    get base() { return door.base; },
    out: () => door.out(),
    /** Stop the door (SIGTERM) and start it again on the same folders: a container restart.
     *  `between` runs while it is stopped (an edit to its data volume). */
    async restart(between) { assert.equal(await stopped(door), 0, "the door stops cleanly"); await between?.(); door = await startDoor(b, env); },
    pair: () => ask(door.base, "/v1/forum/config", { channelId: FORUM, guildId: GUILD, roomId: ROOM, hubId: HUB, on: true }),
    /** The REAL media janitor (janitor.js), as its own process: its own folder (the bridge's accounts
     *  as the render writes them, WITHOUT its tokens; its token file, 0600, this user's), the stand-in
     *  homeserver's admin API, the socket the relay asks. */
    async startJanitor(token) {
      const jdir = path.join(b.dir, "janitor");
      mkdirSync(jdir, { recursive: true });
      const reg = JSON.parse(readFileSync(path.join(b.config, "registration.yaml"), "utf8"));
      writeFileSync(path.join(jdir, "accounts.json"), JSON.stringify({ sender_localpart: reg.sender_localpart, namespaces: { users: reg.namespaces.users }, ooye: { server_name: reg.ooye.server_name } }));
      const tokenFile = path.join(jdir, "media-admin.token");
      writeFileSync(tokenFile, `${token}\n`);
      chmodSync(tokenFile, 0o600);
      const child = spawn(process.execPath, [path.join(import.meta.dirname, "ooye", "janitor.js")], { stdio: ["ignore", "pipe", "pipe"],
        env: { PATH: process.env.PATH, BB_JANITOR_SOCKET_GROUP: String(process.getgid()), BB_JANITOR_CONFIG: jdir, BB_JANITOR_SOCKET: env.BB_JANITOR_SOCKET, BB_SYNAPSE_ADMIN_URL: `http://127.0.0.1:${hp}` } });
      janitors.push(child);
      let out = "";
      child.stdout.on("data", (c) => { out += c; });
      await until(() => out.includes("listening"));
      return child;
    },
    /** The newest live gateway connection, once it has identified. */
    session: () => until(() => { const c = g.conns.at(-1); return c && !c.closed && c.got.some((p) => p.op === 2) ? c : null; }),
  };
  let failed = false;
  try {
    door = await startDoor(b, env);
    return await fn(w);
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    // A last stop that hangs is a defect: it fails the case (after the cleanup) — unless the case
    // already failed, whose own reason is the one to see.
    let stopErr = null;
    if (door) await stopped(door).catch((e) => { stopErr = e; try { door.p.kill("SIGKILL"); } catch { /* gone */ } });
    // Each janitor has EXITED before its folder is removed: it removes its own socket as it stops, and
    // a removal of the folder running at that moment stops part-way without an error (rmSync with
    // force), leaving the folder behind (seen on CI 2026-12-02; reproduced on one core, 92 of 150).
    await Promise.all(janitors.map(gone));
    for (const s of [d.srv, g.srv, h.srv]) await close(s);
    rmSync(b.dir, { recursive: true, force: true });
    if (stopErr && !failed) throw stopErr;
  }
}

const NOW = Date.now();
/** The relay's timings in these tests (forum.js TIMING; production values pinned in ooye-forum-timing.test.mjs). */
const TEST_TIMING = { restMs: 1000, matrixMs: 1000, saveMs: 50, backoffMs: 50, backoffMaxMs: 400 };
/** Every case ends: a wait that never returns is a failure with a reason, not a file that hangs. */
const T = { timeout: 120_000 };
const author = { id: "200000000000000001", username: "Casey.Two", global_name: "Casey", discriminator: "0", avatar: "a".repeat(32) };

/** A new Discord forum post: the thread, then its first message (same id), as the gateway sends them. */
function newPost(c, { id = snow(Date.now() + 1000, 1), title = "A suggestion", content = "Watch this <@200000000000000002>", by = author, tags = [] } = {}) {
  c.send({ op: 0, s: 2, t: "THREAD_CREATE", d: { id, parent_id: FORUM, guild_id: GUILD, name: title, applied_tags: tags, newly_created: true } });
  c.send({ op: 0, s: 3, t: "MESSAGE_CREATE", d: { id, channel_id: id, type: 0, content, author: by, mentions: [{ id: "200000000000000002", username: "dee" }], attachments: [{ id: "1" }] } });
  return id;
}
const ready = (c) => { c.send({ op: 0, s: 1, t: "READY", d: { user: { id: BOT }, session_id: "s" } }); };

test("forum_relay_off_by_default: an unpaired relay opens no Discord session and sends nothing", T, async () => {
  await withQuiet(async (w) => {
    const s = await ask(w.base, "/v1/forum");
    assert.equal(s.status, 200);
    assert.equal(s.json.config, null);
    assert.equal(s.json.gateway.state, "off");
    const refused = await ask(w.base, "/v1/forum/discord", { key: "k1", op: "post", title: "x", content: "y", username: "Casey" });
    assert.equal(refused.json.ok, false);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(w.gateway.conns.length, 0, "no gateway session while off");
    assert.deepEqual(w.discord.calls, [], "no Discord call while off");
    // Paired but off: still nothing.
    await ask(w.base, "/v1/forum/config", { channelId: FORUM, guildId: GUILD, roomId: ROOM, hubId: HUB, on: false });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(w.gateway.conns.length, 0);
    // Vacuity: switched on, it does connect.
    await w.pair();
    await w.session();
  });
});
// The world under its usual name; separate so the off test reads as its own case.
const withQuiet = world;

test("forum_relay_events: a new post and its comments in THE forum become events; other channels, the mirror's own webhook and older posts do not", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    const id = c.got.find((p) => p.op === 2);
    assert.equal(id.d.intents, 1 | 512 | 1024 | 32768, "GUILDS + GUILD_MESSAGES + GUILD_MESSAGE_REACTIONS (task 78) + MESSAGE_CONTENT");
    ready(c);
    const post = newPost(c);
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.length === 1);
    // The mirror sends once, so it knows its own webhook.
    const seeded = await ask(w.base, "/v1/forum/discord", { key: "seed-webhook", op: "comment", threadId: post, content: "from the site", username: "Robin" });
    assert.equal(seeded.json.ok, true, JSON.stringify(seeded.json));
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: snow(Date.now() + 2000, 2), channel_id: post, type: 0, content: "a comment", author } });
    // Not the forum: a thread of another channel, a message in another channel.
    c.send({ op: 0, s: 5, t: "THREAD_CREATE", d: { id: snow(Date.now() + 3000, 3), parent_id: OTHER, name: "elsewhere" } });
    c.send({ op: 0, s: 6, t: "MESSAGE_CREATE", d: { id: snow(Date.now() + 3000, 3), channel_id: snow(Date.now() + 3000, 3), type: 0, content: "no", author } });
    // The mirror's own webhook (an echo of a site post), and the very message it sent.
    c.send({ op: 0, s: 7, t: "MESSAGE_CREATE", d: { id: snow(Date.now() + 4000, 4), channel_id: post, type: 0, content: "echo", author: { id: WEBHOOK, username: "Site person" }, webhook_id: WEBHOOK } });
    c.send({ op: 0, s: 7, t: "MESSAGE_CREATE", d: { id: seeded.json.messageId, channel_id: post, type: 0, content: "from the site", author: { id: WEBHOOK, username: "Robin" } } });
    c.send({ op: 0, s: 8, t: "MESSAGE_CREATE", d: { id: snow(Date.now() + 5000, 5), channel_id: post, type: 0, content: "echo 2", author: { id: WEBHOOK, username: "Robin" }, webhook_id: WEBHOOK } });
    // A post from before the pairing (its id is older than the pairing).
    newPost(c, { id: snow(NOW - 3_600_000, 9), title: "old" });
    c.send({ op: 0, s: 9, t: "MESSAGE_UPDATE", d: { id: snow(Date.now() + 2000, 2), channel_id: post, content: "a comment, edited" } });
    // Another message of the post removed (a removed message's own create and edits are not served).
    c.send({ op: 0, s: 10, t: "MESSAGE_DELETE", d: { id: snow(Date.now() + 6000, 6), channel_id: post } });
    const ev = await until(async () => { const r = await ask(w.base, "/v1/forum/events?after=0"); return r.json.events.length >= 4 ? r.json : null; });
    await new Promise((r) => setTimeout(r, 200));
    const all = (await ask(w.base, "/v1/forum/events?after=0")).json.events;
    assert.deepEqual(all.map((e) => e.kind), ["post", "comment", "edit", "delete"], JSON.stringify(all));
    assert.equal(all[0].title, "A suggestion");
    assert.equal(all[0].content, "Watch this @dee", "a mention is a name, never a ping");
    assert.equal(all[0].attachments, 1);
    assert.equal(all[0].author.globalName, "Casey");
    assert.equal(ev.head, all.at(-1).seq);
    // The cursor: after the second event only the last two.
    assert.deepEqual((await ask(w.base, `/v1/forum/events?after=${all[1].seq}`)).json.events.map((e) => e.kind), ["edit", "delete"]);
  });
});

test("forum_relay_discord_send: a site post goes out through the mirror's own webhook, with no pings, and a repeat (retry) is the same post, not a second", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const op = { key: "out:post:$abc", op: "post", title: "From the site", content: "@everyone look", username: "Robin", avatarUrl: "https://site.test/api/forum/face/k", tags: ["100000000000000401"] };
    const a = await ask(w.base, "/v1/forum/discord", op);
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const exec = w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/"));
    assert.equal(exec.length, 1);
    assert.deepEqual(exec[0].body, { content: "@everyone look", username: "Robin", allowed_mentions: { parse: [] }, avatar_url: op.avatarUrl, thread_name: "From the site", applied_tags: ["100000000000000401"] });
    assert.equal(exec[0].query.wait, "true");
    assert.equal(exec[0].auth, null, "the webhook is called with its own token, never the bot's");
    assert.ok(w.discord.calls.some((c) => c.method === "POST" && c.path === `/channels/${FORUM}/webhooks`), "the mirror made its own webhook");
    // retry: the same key again is the first answer, and Discord is not asked again.
    const b = await ask(w.base, "/v1/forum/discord", op);
    assert.deepEqual(b.json, a.json);
    assert.equal(w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/")).length, 1);
    // Its own message may be edited; a message it did not send may not.
    const edit = await ask(w.base, "/v1/forum/discord", { key: "out:edit:1", op: "edit", threadId: a.json.threadId, messageId: a.json.messageId, content: "fixed" });
    assert.equal(edit.json.ok, true);
    const foreign = await ask(w.base, "/v1/forum/discord", { key: "out:edit:2", op: "edit", threadId: a.json.threadId, messageId: snow(NOW, 77), content: "x" });
    assert.equal(foreign.json.ok, false);
    assert.equal(foreign.json.outcome, "refused");
    // A delete of its post: the bot may not delete the thread here (403), so its first message goes.
    const del = await ask(w.base, "/v1/forum/discord", { key: "out:del:1", op: "delete", threadId: a.json.threadId, messageId: a.json.threadId });
    assert.equal(del.json.ok, true);
    assert.ok(w.discord.calls.some((c) => c.method === "DELETE" && c.path.endsWith(`/messages/${a.json.threadId}`)));
    // Names Discord refuses are refused here first, so nothing half-sends.
    for (const username of ["Discord fan", "everyone", "", "x".repeat(81)]) {
      const r = await ask(w.base, "/v1/forum/discord", { key: `bad-${username.length}-${username.slice(0, 3)}`, op: "comment", threadId: a.json.threadId, content: "x", username });
      assert.equal(r.json.outcome, "refused", username);
    }
  });
});

test("forum_relay_discord_retry: Discord down then back; a lost answer to a post is 'unsure' and never sent twice", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.next.push({ match: (m, p) => m === "GET" && p === `/channels/${FORUM}/webhooks`, status: 502, json: {} });
    const first = await ask(w.base, "/v1/forum/discord", { key: "retry-1", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(first.json.outcome, "unreachable", "a 502 before anything was sent can be tried again");
    const second = await ask(w.base, "/v1/forum/discord", { key: "retry-1", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(second.json.ok, true, "the retry is really tried");
    // Unsure: Discord took the request and never answered.
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/"), hang: true });
    const lost = await ask(w.base, "/v1/forum/discord", { key: "retry-2", op: "post", title: "t2", content: "c", username: "Robin" });
    assert.equal(lost.json.outcome, "unsure");
    const again = await ask(w.base, "/v1/forum/discord", { key: "retry-2", op: "post", title: "t2", content: "c", username: "Robin" });
    assert.equal(again.json.outcome, "unsure", "never a second post");
  });
});

test("forum_relay_matrix_write: a Discord post is written as that person's bridge account, claimed the way OOYE claims it; an echo never comes back", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.length === 1);
    const content = { msgtype: "m.text", body: "A suggestion\n\nWatch this @dee", "m.mentions": {} };
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:post:${post}`, op: "post", discordMessageId: post, content });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    // OOYE's own name rule: "Casey.Two" → casey.two; "casey" is taken by another person already.
    assert.equal(a.json.as, "@_ooye_casey.two:example.test");
    const db = new DatabaseSync(path.join(w.data, "ooye.db"));
    assert.deepEqual({ ...db.prepare("SELECT * FROM sim WHERE user_id = ?").get(author.id) },
      { user_id: author.id, username: "Casey.Two", sim_name: "casey.two", mxid: "@_ooye_casey.two:example.test" }, "the claim is OOYE's own row");
    db.close();
    const calls = w.hs.calls.map((x) => `${x.method} ${x.path} ${x.as ?? ""}`);
    const at = (s) => calls.findIndex((x) => x.startsWith(s));
    assert.ok(at("POST /_matrix/client/v3/register") >= 0);
    assert.ok(at(`POST /_matrix/client/v3/rooms/${HUB}/invite`) < at(`POST /_matrix/client/v3/join/${HUB}`), "seated in the main space first");
    assert.ok(at(`POST /_matrix/client/v3/join/${HUB}`) < at(`POST /_matrix/client/v3/join/${ROOM}`));
    const member = w.hs.calls.find((x) => x.method === "PUT" && x.path.includes("/state/m.room.member/"));
    assert.deepEqual(member.body, { membership: "join", displayname: "Casey", avatar_url: "mxc://example.test/face" });
    const sent = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/"));
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body, content);
    assert.ok(w.hs.calls.every((x) => x.auth === `Bearer ${"a".repeat(64)}`));
    // The same key again (a retry after a lost answer): the first answer, no second send.
    assert.deepEqual((await ask(w.base, "/v1/forum/matrix", { key: `in:post:${post}`, op: "post", discordMessageId: post, content })).json, a.json);
    assert.equal(w.hs.calls.filter((x) => x.path.includes("/send/")).length, 1);
    // Only messages it saw on Discord, in the room it is set to.
    const unseen = await ask(w.base, "/v1/forum/matrix", { key: "in:post:x", op: "post", discordMessageId: snow(NOW, 55), content });
    assert.equal(unseen.json.outcome, "refused");
    // An edit and a removal of what it wrote; never of anything else.
    const edit = await ask(w.base, "/v1/forum/matrix", { key: "in:edit:1", op: "edit", discordMessageId: post, eventId: a.json.eventId, as: a.json.as,
      content: { msgtype: "m.text", body: "* x", "m.new_content": { msgtype: "m.text", body: "x" }, "m.relates_to": { rel_type: "m.replace", event_id: a.json.eventId } } });
    assert.equal(edit.json.ok, true);
    const wrongTarget = await ask(w.base, "/v1/forum/matrix", { key: "in:edit:2", op: "edit", discordMessageId: post, eventId: "$someone-else", as: a.json.as,
      content: { msgtype: "m.text", body: "* x", "m.new_content": { msgtype: "m.text", body: "x" }, "m.relates_to": { rel_type: "m.replace", event_id: "$someone-else" } } });
    assert.equal(wrongTarget.json.outcome, "refused");
    // Another bridge account than the one that wrote it, or a site account: refused.
    for (const as of ["@_ooye_known:example.test", "@robin:example.test", "@_ooye_bot:example.test"]) {
      const r = await ask(w.base, "/v1/forum/matrix", { key: `in:red:as:${as}`, op: "redact", discordMessageId: post, eventId: a.json.eventId, as });
      assert.equal(r.json.outcome, "refused", as);
    }
    const red = await ask(w.base, "/v1/forum/matrix", { key: "in:red:1", op: "redact", discordMessageId: post, eventId: a.json.eventId, as: a.json.as });
    assert.equal(red.json.ok, true);
    assert.ok(w.hs.calls.some((x) => x.path.includes(`/redact/${a.json.eventId}/`) && x.as === a.json.as));
  });
});

test("forum_relay_existing_account: a person OOYE already knows keeps that account; nothing is registered", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c, { by: { id: "200000000000000009", username: "renamed", discriminator: "0" } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.length === 1);
    const a = await ask(w.base, "/v1/forum/matrix", { key: "k-known", op: "post", discordMessageId: post, content: { msgtype: "m.text", body: "x" } });
    assert.equal(a.json.as, "@_ooye_known:example.test");
    assert.ok(!w.hs.calls.some((x) => x.path.endsWith("/register")));
  });
});

test("forum_relay_restart: after a restart it keeps its pairing, its events, its webhook and its answers, reconnects, and catches up on what was said meanwhile", T, async () => {
  await world(async (w) => {
    await w.pair();
    let c = await w.session();
    ready(c);
    const post = newPost(c);
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.length === 1);
    const sent = await ask(w.base, "/v1/forum/discord", { key: "before-restart", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(sent.json.ok, true);
    const made = w.discord.calls.filter((x) => x.method === "POST" && x.path === `/channels/${FORUM}/webhooks`).length;
    const file = path.join(w.data, "forum-relay.json");
    assert.equal(statSync(file).mode & 0o777, 0o600, "its state (with the webhook's token) is the bridge's alone");
    assert.ok(!readFileSync(file, "utf8").includes("MTAw.bot.token"), "the bot token is not copied into it");
    // While it is down, a comment lands on Discord.
    const missed = snow(Date.now() + 9000, 9);
    w.discord.state.messages[post] = [{ id: missed, channel_id: post, type: 0, content: "said while down", author }];
    await w.restart();
    c = await w.session();
    ready(c);
    c.send({ op: 0, s: 2, t: "GUILD_CREATE", d: { id: GUILD, threads: [{ id: post, parent_id: FORUM, name: "A suggestion", last_message_id: missed }] } });
    const ev = await until(async () => { const r = (await ask(w.base, "/v1/forum/events?after=0")).json; return r.events.length === 2 ? r : null; });
    assert.deepEqual(ev.events.map((e) => [e.kind, e.content]), [["post", "Watch this @dee"], ["comment", "said while down"]]);
    assert.deepEqual((await ask(w.base, "/v1/forum/discord", { key: "before-restart", op: "post", title: "t", content: "c", username: "Robin" })).json, sent.json, "the answer survives a restart");
    await ask(w.base, "/v1/forum/discord", { key: "after-restart", op: "comment", threadId: post, content: "c", username: "Robin" });
    assert.equal(w.discord.calls.filter((x) => x.method === "POST" && x.path === `/channels/${FORUM}/webhooks`).length, made, "the same webhook, not a new one");
    // A second restart (the first signal reaches the old process): the same again.
    await w.restart();
    await w.session();
    assert.equal((await ask(w.base, "/v1/forum/events?after=0")).json.events.length, 2);
  });
});

test("forum_relay_refused_session: Discord refusing the bot's intents stops it trying; switching off closes the session", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    c.close(4014);
    await until(async () => (await ask(w.base, "/v1/forum")).json.gateway.state === "refused");
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(w.gateway.conns.length, 1, "no reconnect loop on a refusal");
    await w.pair();
    const again = await w.session();
    await ask(w.base, "/v1/forum/config", { channelId: FORUM, guildId: GUILD, roomId: ROOM, hubId: HUB, on: false });
    await until(() => again.closed);
    assert.equal((await ask(w.base, "/v1/forum")).json.gateway.state, "off");
  });
});

test("forum_relay_channels: the server's forum channels and their tags, nothing else", T, async () => {
  await world(async (w) => {
    const r = await ask(w.base, `/v1/forum/channels?guild=${GUILD}`);
    assert.deepEqual(r.json, { channels: [{ id: FORUM, name: "content-suggestions", tags: [{ id: "100000000000000401", name: "idea" }] }] });
    assert.equal((await ask(w.base, "/v1/forum/channels?guild=nope")).status, 503);
  });
});

test("forum_relay_sim_name: OOYE's rule for a new account name", () => {
  assert.equal(simNameFor({ id: "1", username: "Casey Two", discriminator: "0" }, new Set()), "casey_two");
  assert.equal(simNameFor({ id: "1", username: "casey", discriminator: "0" }, new Set(["casey", "casey2"])), "casey3");
  assert.equal(simNameFor({ id: "1", username: "old", discriminator: "1234" }, new Set(["old"])), "old1234");
  assert.equal(simNameFor({ id: "123456789012345678", username: "é", discriminator: "0" }, new Set()), "123456789012345678");
});

test("forum_relay_bridge_account_and_gone: an event names the person's bridge account when OOYE has one (null when none); Discord's own word on a removal, never kept", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const known = newPost(c, { id: snow(Date.now() + 1000, 1), by: { id: "200000000000000077", username: "casey", discriminator: "0" } });
    const fresh = newPost(c, { id: snow(Date.now() + 2000, 2) });
    const ev = await until(async () => { const r = (await ask(w.base, "/v1/forum/events?after=0")).json; return r.events.length === 2 ? r.events : null; });
    assert.equal(ev[0].author.ghost, "@_ooye_casey:example.test");
    assert.equal(ev[1].author.ghost, null, "no account yet: nobody's account can be banned");
    w.discord.state.threads[known] = { id: known, parent_id: FORUM, name: "A suggestion" };
    const still = await ask(w.base, "/v1/forum/discord", { key: "g1", op: "gone", threadId: known, messageId: known });
    assert.deepEqual(still.json, { ok: true, gone: false });
    w.discord.state.gone.add(known);
    const gone = await ask(w.base, "/v1/forum/discord", { key: "g1", op: "gone", threadId: known, messageId: known });
    assert.deepEqual(gone.json, { ok: true, gone: true }, "the same key asks Discord again: an answer about now is never kept");
    // The ids are the site's record (the relay may have forgotten the post): Discord decides.
    w.discord.state.gone.add(snow(Date.now(), 98));
    const forgotten = await ask(w.base, "/v1/forum/discord", { key: "g2", op: "gone", threadId: snow(Date.now(), 97), messageId: snow(Date.now(), 98) });
    assert.deepEqual(forgotten.json, { ok: true, gone: true });
    const junk = await ask(w.base, "/v1/forum/discord", { key: "g3", op: "gone", threadId: "x", messageId: "y" });
    assert.equal(junk.json.outcome, "refused");
    void fresh;
  });
});

// ── The security seat's findings (2026-11-11) ─────────────────────────────────────────────────

test("forum_relay_configure_checks_the_channel (seat 5): only a forum channel of the server the bridge links; anything else is refused and opens no session", T, async () => {
  await world(async (w) => {
    const text = await ask(w.base, "/v1/forum/config", { channelId: OTHER, guildId: GUILD, roomId: ROOM, hubId: HUB, on: true });
    assert.equal(text.json.ok, false);
    const elsewhere = await ask(w.base, "/v1/forum/config", { channelId: FORUM, guildId: "100000000000000199", roomId: ROOM, hubId: HUB, on: true });
    assert.equal(elsewhere.json.ok, false);
    // A real forum channel of another server the bot is in — but not the server the bridge links.
    const otherServer = await ask(w.base, "/v1/forum/config", { channelId: "100000000000000303", guildId: "100000000000000199", roomId: ROOM, hubId: HUB, on: true });
    assert.equal(otherServer.json.ok, false);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(w.gateway.conns.length, 0);
    assert.equal((await w.pair()).json.ok, true, "vacuity: the forum is accepted");
  });
});

test("forum_relay_acts_on_discords_word (seat 4a): after its memory is lost it still edits and removes the mirror's own messages — Discord says they are its webhook's — and still refuses anyone else's", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const sent = await ask(w.base, "/v1/forum/discord", { key: "mem-1", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(sent.json.ok, true);
    // The relay's file is lost (no backup), the bridge restarts.
    await w.restart();
    rmSync(path.join(w.data, "forum-relay.json"), { force: true });
    await w.restart();
    await w.pair();
    ready(await w.session());
    const edit = await ask(w.base, "/v1/forum/discord", { key: "mem-2", op: "edit", threadId: sent.json.threadId, messageId: sent.json.messageId, content: "fixed" });
    assert.equal(edit.json.ok, true, JSON.stringify(edit.json));
    const patch = w.discord.calls.filter((c) => c.method === "PATCH" && c.path.includes("/messages/")).at(-1);
    assert.deepEqual(patch.body.allowed_mentions, { parse: [] }, "an edit pings nobody either");
    const del = await ask(w.base, "/v1/forum/discord", { key: "mem-3", op: "delete", threadId: sent.json.threadId, messageId: sent.json.messageId });
    assert.equal(del.json.ok, true);
    const someone = await ask(w.base, "/v1/forum/discord", { key: "mem-4", op: "delete", threadId: sent.json.threadId, messageId: snow(Date.now(), 55) });
    assert.equal(someone.json.outcome, "refused", "a message Discord says is not the webhook's");
  });
});

test("forum_relay_same_key_in_flight (seat 5, 9a): a second request with the same key while Discord is still answering the first is the same post, never a second", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.slowMs = 600; // below the test REST deadline (1 s)
    const op = { key: "slow-1", op: "post", title: "t", content: "c", username: "Robin" };
    const [a, b] = await Promise.all([ask(w.base, "/v1/forum/discord", op), ask(w.base, "/v1/forum/discord", op)]);
    assert.deepEqual(a.json, b.json);
    assert.equal(w.discord.calls.filter((c) => c.method === "POST" && /^\/webhooks\/\d+\/[^/]+$/.test(c.path)).length, 1);
  });
});

test("forum_relay_busy (seat 5): at most four calls at once and a short queue; past it, busy (the site tries again), never a pile-up", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    await ask(w.base, "/v1/forum/discord", { key: "warm", op: "post", title: "t", content: "c", username: "Robin" });
    w.discord.state.slowMs = 400;
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => ask(w.base, "/v1/forum/discord", { key: `b-${i}`, op: "post", title: "t", content: "c", username: "Robin" })));
    const busy = answers.filter((a) => a.json.ok === false && a.json.outcome === "unreachable").length;
    assert.ok(busy >= 30 - 4 - 16, `busy ${busy}`);
    assert.ok(answers.filter((a) => a.json.ok).length <= 20);
  });
});

// Task 113a round 2: the site stops waiting for a send's answer after its own deadline (mirrorDoor.ts
// SEND_MS, the relay's siteWaitMs); a post still queued then is never handed to Discord, so no copy
// lands later than the site's twin check counts on (mirror.ts LOST_TWIN_S). Nothing is kept for its
// key: the site's next try really sends.
test("forum_relay_never_sends_after_the_site_stopped_waiting (task 113a round 2): a send queued past the site's wait is answered unreachable, never reaches Discord, and its next try sends", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    await ask(w.base, "/v1/forum/discord", { key: "warm", op: "post", title: "t", content: "c", username: "Robin" });
    w.discord.state.slowMs = 500;
    const posts = () => w.discord.calls.filter((c) => c.method === "POST" && /^\/webhooks\/\d+\/[^/]+$/.test(c.path)).length;
    const before = posts();
    // Four take every slot for 500 ms; the fifth waits past the site's 300 ms.
    const answers = await Promise.all(Array.from({ length: 5 }, (_, i) => ask(w.base, "/v1/forum/discord", { key: `w-${i}`, op: "post", title: "t", content: "c", username: "Robin" })));
    assert.equal(answers.filter((a) => a.json.ok === true).length, 4, "vacuity: four sent");
    const late = answers.findIndex((a) => a.json.ok === false);
    assert.equal(answers[late]?.json.outcome, "unreachable");
    assert.equal(posts() - before, 4, "a send the site no longer waits for reached Discord");
    w.discord.state.slowMs = 0;
    const again = await ask(w.base, "/v1/forum/discord", { key: `w-${late}`, op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(again.json.ok, true, "its next try sends");
    assert.equal(posts() - before, 5);
  }, { BB_FORUM_TIMING: JSON.stringify({ ...TEST_TIMING, siteWaitMs: 300 }) });
});

test("forum_relay_gateway_resumes (seat 8): a session dropped soon after it starts is RESUMED (no new sign-on), and the wait grows instead of starting again at 1 s", T, async () => {
  await world(async (w) => {
    w.gateway.ctl.auto = { closeAfterMs: 300, resumeOk: true };
    await w.pair();
    // Wait for the two RESUMEs themselves, not for a third socket to exist: a socket is counted as
    // soon as it connects, before it has sent anything (under load that race lost — twice in full
    // runs, never alone).
    await until(() => w.gateway.conns.flatMap((c) => c.got).filter((p) => p.op === 6).length >= 2, 12_000);
    const identifies = w.gateway.conns.flatMap((c) => c.got).filter((p) => p.op === 2).length;
    const resumes = w.gateway.conns.flatMap((c) => c.got).filter((p) => p.op === 6);
    assert.equal(identifies, 1, "one sign-on in all");
    assert.ok(resumes.length >= 2 && resumes.every((p) => p.d.session_id === "sess"));
  });
});

test("forum_relay_identify_budget (seat 8): when Discord will not resume, fresh sign-ons stop at the day's budget, and the relay says so", T, async () => {
  await world(async (w) => {
    w.gateway.ctl.auto = { closeAfterMs: 200, resumeOk: false };
    await w.pair();
    const st = await until(async () => { const s = (await ask(w.base, "/v1/forum")).json; return s.gateway.state === "paused" ? s : null; }, 20_000);
    assert.match(st.gateway.words, /sign-ons for today/);
    const identifies = w.gateway.conns.flatMap((c) => c.got).filter((p) => p.op === 2).length;
    assert.equal(identifies, 2);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(w.gateway.conns.flatMap((c) => c.got).filter((p) => p.op === 2).length, 2, "no more after the budget");
  }, { BB_FORUM_IDENTIFY_MAX: "2" });
});

test("forum_relay_name_in_use (seat 9): a new Discord person whose OOYE name is already an account on the homeserver gets the next name, never that account", T, async () => {
  await world(async (w) => {
    w.hs.state.users.add("@_ooye_casey.two:example.test");
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.length === 1);
    const a = await ask(w.base, "/v1/forum/matrix", { key: "niu", op: "post", discordMessageId: post, content: { msgtype: "m.text", body: "x" } });
    assert.equal(a.json.as, "@_ooye_casey.two2:example.test");
  });
});

test("forum_relay_safe_name (seat 2): a Discord name the site's filter stops is shown as the neutral name", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.length === 1);
    await ask(w.base, "/v1/forum/matrix", { key: "sn", op: "post", discordMessageId: post, content: { msgtype: "m.text", body: "x" }, safeName: false });
    const member = w.hs.calls.find((x) => x.method === "PUT" && x.path.includes("/state/m.room.member/"));
    assert.equal(member.body.displayname, "Discord member");
  });
});

test("forum_relay_forgets_removed_words (seat 6): a message removed on Discord keeps its ids in the relay's file, not its words or names", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c, { content: "words to forget" });
    c.send({ op: 0, s: 9, t: "MESSAGE_DELETE", d: { id: post, channel_id: post } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.kind === "delete"));
    // A newer site is no longer served the removed message (B2: it moves by `last`); an older one is
    // served it scrubbed (B1), with a placeholder author its door reads.
    assert.ok(!(await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.some((e) => e.kind === "post"));
    const old = (await ask(w.base, "/v1/forum/events?after=0")).json.events.find((e) => e.kind === "post");
    assert.ok(old && old.content === "" && old.author.id !== author.id && /^\d{17,20}$/.test(old.author.id));
    await new Promise((r) => setTimeout(r, 300));
    const p = JSON.parse(readFileSync(path.join(w.data, "forum-relay.json"), "utf8")).events.find((e) => e.kind === "post");
    assert.equal(p.content, "");
    assert.equal(p.author.globalName, null);
    assert.equal(p.forgotten, true);
    await new Promise((r) => setTimeout(r, 300)); // the file is written within TEST_TIMING.saveMs
    assert.doesNotMatch(readFileSync(path.join(w.data, "forum-relay.json"), "utf8"), /words to forget|Casey/);
  });
});

test("door_body_whole_characters (seat 9): a character split across two chunks of the request arrives whole", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const body = Buffer.from(JSON.stringify({ key: "utf", op: "post", title: "Café ☕ ok", content: "c", username: "Robin" }));
    const cut = body.indexOf(Buffer.from("☕")) + 1;
    const port = Number(new URL(w.base).port);
    const answer = await new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/v1/forum/discord", method: "POST", headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "Content-Length": body.length } }, (res) => {
        let t = ""; res.setEncoding("utf8"); res.on("data", (d) => { t += d; }); res.on("end", () => resolve(JSON.parse(t)));
      });
      req.on("error", reject);
      req.write(body.subarray(0, cut));
      setTimeout(() => req.end(body.subarray(cut)), 50);
    });
    assert.equal(answer.ok, true);
    assert.equal(w.discord.calls.find((c) => c.method === "POST" && c.body?.thread_name).body.thread_name, "Café ☕ ok");
  });
});

// ── The reviewer's FIX FIRST (B2, S4) ─────────────────────────────────────────────────────────

test("forum_relay_refused_removal_is_tried_again (review B2): a removal Discord refused is asked of Discord again on the next try — a stored refusal is never replayed for a removal", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const sent = await ask(w.base, "/v1/forum/discord", { key: "rr-post", op: "post", title: "t", content: "c", username: "Robin" });
    w.discord.state.next.push({ match: (m, p) => m === "DELETE" && p.includes("/messages/"), status: 403, json: { code: 50013 } });
    const op = { key: "out:erase:$x", op: "delete", threadId: sent.json.threadId, messageId: sent.json.threadId, webhookId: sent.json.webhookId };
    const first = await ask(w.base, "/v1/forum/discord", op);
    assert.equal(first.json.outcome, "refused");
    const second = await ask(w.base, "/v1/forum/discord", op);
    assert.equal(second.json.ok, true, "the same key, asked again, really asks Discord again");
  });
});

test("forum_relay_removes_an_earlier_webhooks_copy (review B2): after the webhook is deleted on Discord and a new one made, the copy the OLD one wrote is still removed (by the bot), from the site's record of who wrote it", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const sent = await ask(w.base, "/v1/forum/discord", { key: "old-1", op: "comment", threadId: snow(Date.now(), 1), content: "c", username: "Robin" }).catch(() => null);
    void sent;
    const post = await ask(w.base, "/v1/forum/discord", { key: "old-2", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(post.json.webhookId, WEBHOOK);
    // Someone deletes the webhook on Discord; the next send makes a new one.
    w.discord.state.webhooks.length = 0;
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith(`/webhooks/${WEBHOOK}/`), status: 404, json: { code: 10015 } });
    const NEW = "100000000000000802";
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p === `/channels/${FORUM}/webhooks`, status: 200, json: { id: NEW, type: 1, name: "Black Branch forum", token: "t2", user: { id: BOT }, application_id: APP } });
    const fresh = await ask(w.base, "/v1/forum/discord", { key: "old-3", op: "post", title: "t2", content: "c2", username: "Robin" });
    assert.equal(fresh.json.webhookId, NEW, "the new copy names the new webhook");
    // The thread delete is refused (no Manage Threads): the old copy's message goes by the bot's own right.
    w.discord.state.next.push({ match: (m, p) => m === "DELETE" && p === `/channels/${post.json.threadId}`, status: 403, json: { code: 50013 } });
    const del = await ask(w.base, "/v1/forum/discord", { key: "old-del", op: "delete", threadId: post.json.threadId, messageId: post.json.threadId, webhookId: post.json.webhookId });
    assert.equal(del.json.ok, true, JSON.stringify(del.json));
    const bot = w.discord.calls.filter((c) => c.method === "DELETE" && c.path === `/channels/${post.json.threadId}/messages/${post.json.threadId}`);
    assert.equal(bot.length, 1);
    assert.match(bot[0].auth ?? "", /^Bot /, "removed by the bot, not by a webhook token");
    // Without the record (or with someone else's webhook id) it is not the mirror's to remove.
    // A copy that some OTHER webhook wrote is not the mirror's to remove.
    const other = await ask(w.base, "/v1/forum/discord", { key: "old-del-2", op: "delete", threadId: fresh.json.threadId, messageId: fresh.json.threadId, webhookId: "100000000000000999" });
    assert.equal(other.json.outcome, "refused");
  });
});

test("forum_relay_finds_a_lost_send (review S4): a post whose answer was lost is looked for on Discord when asked what was sent; found, it is the kept answer", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    const lost = await ask(w.base, "/v1/forum/discord", { key: "lost-1", op: "post", title: "Lost title", content: "lost words", username: "Robin" });
    assert.equal(lost.json.outcome, "unsure");
    // It did land on Discord (the stand-in made it, as Discord would have).
    const tid = snow(Date.now(), 42);
    w.discord.state.threads[tid] = { id: tid, parent_id: FORUM, name: "Lost title", applied_tags: [] };
    w.discord.state.byHook.set(tid, WEBHOOK);
    w.discord.state.messages[tid] = [];
    w.discord.state.active = [{ id: tid, parent_id: FORUM, name: "Lost title" }];
    w.discord.state.starter = { [tid]: { id: tid, channel_id: tid, content: "lost words", webhook_id: WEBHOOK, author: ROBIN } };
    const found = await ask(w.base, "/v1/forum/discord", { key: "lost-1", op: "answered" });
    assert.deepEqual(found.json, { ok: true, threadId: tid, messageId: tid, webhookId: WEBHOOK });
    // A key the relay has no record of (never sent here, or its file was lost): it cannot tell.
    const nothing = await ask(w.base, "/v1/forum/discord", { key: "never-sent", op: "answered" });
    assert.equal(nothing.json.outcome, "unsure");
  });
});

test("forum_relay_ready_deadline (seat R5): a connection that never says ready is dropped and tried again", T, async () => {
  await world(async (w) => {
    await w.pair();
    await until(() => w.gateway.conns.length >= 2, 10_000);
  }, { BB_FORUM_READY_MS: "500" });
});

test("forum_relay_owns_only_its_own (review: ownership): a caller naming another webhook, another webhook's message, a message elsewhere, a post that is not the mirror's — all refused; its own copies, even an earlier webhook's, are not", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const mine = await ask(w.base, "/v1/forum/discord", { key: "own-1", op: "post", title: "t", content: "c", username: "Robin" });
    const FOREIGN = "100000000000000888";
    // Someone else's post in the same forum, written by another webhook (or a person).
    const theirs = snow(Date.now(), 61);
    w.discord.state.threads[theirs] = { id: theirs, parent_id: FORUM, name: "theirs" };
    w.discord.state.byHook.set(theirs, FOREIGN);
    // A message in another channel, written by the mirror's own webhook id (a channel the bot can manage).
    const elsewhere = snow(Date.now(), 62);
    w.discord.state.threads[elsewhere] = { id: elsewhere, parent_id: OTHER, name: "elsewhere" };
    w.discord.state.byHook.set(elsewhere, WEBHOOK);
    const cases = [
      ["naming the foreign webhook for a foreign post", { threadId: theirs, messageId: theirs, webhookId: FOREIGN }],
      ["a foreign post, no webhook named", { threadId: theirs, messageId: theirs }],
      ["the mirror's webhook id, in another channel", { threadId: elsewhere, messageId: elsewhere, webhookId: WEBHOOK }],
      ["the mirror's own post, naming a foreign webhook", { threadId: mine.json.threadId, messageId: mine.json.threadId, webhookId: FOREIGN }],
    ];
    for (const [i, [what, ids]] of cases.entries()) {
      const r = await ask(w.base, "/v1/forum/discord", { key: `own-case-${i}`, op: "delete", ...ids });
      assert.equal(r.json.outcome, "refused", what);
      assert.equal(r.json.words, "That message was not sent by the mirror.", `${what}: refused for the right reason`);
      // The site reads the cause (it tells the admin the copy cannot be proven the mirror's — not "fix permissions").
      assert.equal(r.json.why, "notOurs", what);
    }
    assert.ok(!w.discord.calls.some((c) => c.method === "DELETE" && (c.path.includes(theirs) || c.path.includes(elsewhere))), "nothing of theirs was touched");
    // Its own post is removed.
    const del = await ask(w.base, "/v1/forum/discord", { key: "own-del", op: "delete", threadId: mine.json.threadId, messageId: mine.json.threadId, webhookId: mine.json.webhookId });
    assert.equal(del.json.ok, true);
  });
});

test("forum_relay_lost_send_keeps_no_words (review: kept text): a lost send keeps a hash, not the words; looked for once, the entry goes; forget drops it", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "lk-1", op: "post", title: "Private title", content: "private words", username: "Robin" });
    await new Promise((r) => setTimeout(r, 300));
    const file = readFileSync(path.join(w.data, "forum-relay.json"), "utf8");
    assert.doesNotMatch(file, /Private title|private words/);
    await ask(w.base, "/v1/forum/discord", { key: "lk-1", op: "answered" });
    const after = JSON.parse(readFileSync(path.join(w.data, "forum-relay.json"), "utf8"));
    assert.ok(!JSON.stringify(after.done).includes("hash"), "looked for once: the hash is gone");
    await ask(w.base, "/v1/forum/discord", { key: "lk-1", op: "forget" });
    assert.ok(!readFileSync(path.join(w.data, "forum-relay.json"), "utf8").includes("hash"));
  });
});

test("forum_relay_forget_never_reopens_a_send (seat round 3): forget drops a lost send's hash but keeps that the key was used — a repeat of the key is never a second post; a definite answer is not forgotten", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const posts = () => w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/") && !c.path.includes("/messages/")).length;
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "fg-1", op: "post", title: "t", content: "c", username: "Robin" });
    const before = posts();
    assert.ok(readFileSync(path.join(w.data, "forum-relay.json"), "utf8").includes('"fp":"'), "vacuity: the lost send keeps a fingerprint");
    await ask(w.base, "/v1/forum/discord", { key: "fg-1", op: "forget" });
    assert.ok(!readFileSync(path.join(w.data, "forum-relay.json"), "utf8").includes('"fp":"'), "the fingerprint is gone");
    const again = await ask(w.base, "/v1/forum/discord", { key: "fg-1", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(again.json.ok, false);
    assert.equal(posts(), before, "not posted a second time");
    // A send that worked: forget changes nothing; its repeat is the same answer.
    const ok = await ask(w.base, "/v1/forum/discord", { key: "fg-2", op: "post", title: "t2", content: "c2", username: "Robin" });
    await ask(w.base, "/v1/forum/discord", { key: "fg-2", op: "forget" });
    const ok2 = await ask(w.base, "/v1/forum/discord", { key: "fg-2", op: "post", title: "t2", content: "c2", username: "Robin" });
    assert.deepEqual(ok2.json, ok.json);
    assert.equal(posts(), before + 1);
  });
});

test("forum_relay_never_adopts_an_impostor (review: adoption): a webhook with the mirror's name made by someone else — before READY and after — is never the mirror's", T, async () => {
  await world(async (w) => {
    const IMPOSTOR = "100000000000000877";
    // Already in the channel when the relay starts: same name, another user's.
    w.discord.state.webhooks.push({ id: IMPOSTOR, type: 1, name: "Black Branch forum", token: "x", user: { id: "100000000000000555" }, application_id: null });
    const post = snow(Date.now(), 71);
    w.discord.state.threads[post] = { id: post, parent_id: FORUM, name: "theirs" };
    w.discord.state.byHook.set(post, IMPOSTOR);
    await w.pair();
    // Before READY: a removal is asked for at once.
    const before = await ask(w.base, "/v1/forum/discord", { key: "imp-1", op: "delete", threadId: post, messageId: post });
    assert.equal(before.json.outcome, "refused");
    assert.equal(before.json.words, "That message was not sent by the mirror.");
    ready(await w.session());
    const after = await ask(w.base, "/v1/forum/discord", { key: "imp-2", op: "delete", threadId: post, messageId: post, webhookId: IMPOSTOR });
    assert.equal(after.json.words, "That message was not sent by the mirror.");
    // Nor does the mirror send through it: it makes its own.
    const sent = await ask(w.base, "/v1/forum/discord", { key: "imp-3", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(sent.json.webhookId, WEBHOOK);
    assert.ok(!w.discord.calls.some((c) => c.path.startsWith(`/webhooks/${IMPOSTOR}/`)));
  });
});

test("forum_relay_lost_send_search_must_finish (review: erase completion): a search Discord did not answer is 'unreachable' and keeps the hash; when it works the copy is found", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "lf-1", op: "post", title: "Lost", content: "words", username: "Robin" });
    const tid = snow(Date.now(), 43);
    w.discord.state.active = [{ id: tid, parent_id: FORUM, name: "Lost" }];
    w.discord.state.starter = { [tid]: { id: tid, channel_id: tid, content: "words", webhook_id: WEBHOOK, author: ROBIN } };
    w.discord.state.activeFails = 1;
    const failed = await ask(w.base, "/v1/forum/discord", { key: "lf-1", op: "answered" });
    assert.equal(failed.json.outcome, "unreachable", "never 'nothing there' on a search that did not finish");
    const found = await ask(w.base, "/v1/forum/discord", { key: "lf-1", op: "answered" });
    assert.deepEqual(found.json, { ok: true, threadId: tid, messageId: tid, webhookId: WEBHOOK });
  });
});

test("forum_relay_lost_send_in_an_archived_post (seat round 3, E1): a lost post that has gone quiet (archived by Discord, past a hundred newer archived ones) is found; an archive too long to search to the send time is never 'nothing there'", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "ar-1", op: "post", title: "Quiet now", content: "old words", username: "Robin" });
    const tid = snow(Date.now(), 44);
    const iso = (ms) => new Date(ms).toISOString();
    // It landed, then went quiet; 150 other posts went quiet after it (newer in the archive).
    w.discord.state.archived = [{ id: tid, parent_id: FORUM, name: "Quiet now", thread_metadata: { archived: true, archive_timestamp: iso(Date.now() + 1000) } }];
    for (let i = 0; i < 150; i++) {
      const o = snow(Date.now(), 500 + i);
      w.discord.state.archived.push({ id: o, parent_id: FORUM, name: `other ${i}`, thread_metadata: { archived: true, archive_timestamp: iso(Date.now() + 2000 + i * 1000) } });
    }
    w.discord.state.starter = { [tid]: { id: tid, channel_id: tid, content: "old words", webhook_id: WEBHOOK, author: ROBIN } };
    const found = await ask(w.base, "/v1/forum/discord", { key: "ar-1", op: "answered" });
    assert.deepEqual(found.json, { ok: true, threadId: tid, messageId: tid, webhookId: WEBHOOK });
    assert.ok(w.discord.calls.some((c) => c.path === `/channels/${FORUM}/threads/archived/public` && c.query.before), "vacuity: it read a second page");
    // A listing that fails part way: unreachable, never "nothing there".
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "ar-2", op: "post", title: "Never found", content: "w", username: "Robin" });
    w.discord.state.archivedFails = 1;
    const failed = await ask(w.base, "/v1/forum/discord", { key: "ar-2", op: "answered" });
    assert.equal(failed.json.outcome, "unreachable");
    // An archive too long to reach the send time within the bound: said plainly, never "nothing there".
    w.discord.state.archived = [];
    for (let i = 0; i < 2500; i++) w.discord.state.archived.push({ id: snow(Date.now(), 1000 + i), parent_id: FORUM, name: `n ${i}`, thread_metadata: { archived: true, archive_timestamp: iso(Date.now() + 5000 + i * 1000) } });
    const long = await ask(w.base, "/v1/forum/discord", { key: "ar-2", op: "answered" });
    assert.equal(long.json.ok, false);
    assert.equal(long.json.outcome, "unsure");
    assert.equal(long.json.why, "tooMany");
    // The search reached its end: nothing there is the true answer only now.
    w.discord.state.archived = [];
    const none = await ask(w.base, "/v1/forum/discord", { key: "ar-2", op: "answered" });
    assert.deepEqual(none.json, { ok: true });
  });
});

test("forum_relay_lost_send_hash_is_what_discord_stores (seat round 3, E2): a title cut to end in a space, and words with spaces around them, are found as Discord stores them (trimmed); what is sent is that same form", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "tr-1", op: "post", title: "A title cut at a space ", content: "  the words \n", username: "Robin" });
    const sent = w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/")).at(-1);
    assert.deepEqual([sent.body.thread_name, sent.body.content], ["A title cut at a space", "the words"], "sent in the stored form");
    const tid = snow(Date.now(), 45);
    w.discord.state.active = [{ id: tid, parent_id: FORUM, name: "A title cut at a space" }];
    w.discord.state.starter = { [tid]: { id: tid, channel_id: tid, content: "the words", webhook_id: WEBHOOK, author: ROBIN } };
    const found = await ask(w.base, "/v1/forum/discord", { key: "tr-1", op: "answered" });
    assert.deepEqual(found.json, { ok: true, threadId: tid, messageId: tid, webhookId: WEBHOOK });
    // A comment the same way.
    const post = await ask(w.base, "/v1/forum/discord", { key: "tr-2", op: "post", title: "p", content: "c", username: "Robin" });
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "tr-3", op: "comment", threadId: post.json.threadId, content: "a reply  ", username: "Robin" });
    const cid = snow(Date.now() + 5000, 46);
    w.discord.state.messages[post.json.threadId] = [{ id: cid, channel_id: post.json.threadId, content: "a reply", webhook_id: WEBHOOK, author: ROBIN }];
    const c = await ask(w.base, "/v1/forum/discord", { key: "tr-3", op: "answered" });
    assert.deepEqual(c.json, { ok: true, threadId: post.json.threadId, messageId: cid, webhookId: WEBHOOK });
    // A busy post: the lost comment is past the first hundred messages after the send — still found.
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });
    await ask(w.base, "/v1/forum/discord", { key: "tr-4", op: "comment", threadId: post.json.threadId, content: "late reply", username: "Robin" });
    const busy = [];
    for (let i = 0; i < 150; i++) busy.push({ id: snow(Date.now() + 6000, 100 + i), channel_id: post.json.threadId, content: `chatter ${i}`, author });
    const late = snow(Date.now() + 6000, 400);
    busy.push({ id: late, channel_id: post.json.threadId, content: "late reply", webhook_id: WEBHOOK, author: ROBIN });
    w.discord.state.messages[post.json.threadId] = busy;
    const c2 = await ask(w.base, "/v1/forum/discord", { key: "tr-4", op: "answered" });
    assert.deepEqual(c2.json, { ok: true, threadId: post.json.threadId, messageId: late, webhookId: WEBHOOK });
  });
});

const hangNextSend = (w) => w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/") && !p.includes("/messages/"), hang: true });

// ── Task 78: files, emoji, reactions, replies ────────────────────────────────────────────────────
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG\r\n\x1a\n", "latin1"), Buffer.from("png bytes")]);
const WEBP = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 webp", "latin1")]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');

test("forum_relay_edit_keeps_the_file (task 78): an edit of a picture message changes its words only — the PATCH names no attachments and carries no file, so Discord keeps the picture (an edit never removes a file)", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.hs.state.media = { pic1: PNG };
    const a = await ask(w.base, "/v1/forum/discord", { key: "k-1", op: "post", title: "With a picture", content: "the words", username: "Robin", files: [{ mxc: "mxc://example.test/pic1", name: "p.png" }] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const e = await ask(w.base, "/v1/forum/discord", { key: "k-2", op: "edit", threadId: a.json.threadId, messageId: a.json.messageId, content: "new words" });
    assert.equal(e.json.ok, true, JSON.stringify(e.json));
    const patch = w.discord.calls.filter((c) => c.method === "PATCH" && c.path.includes("/messages/")).at(-1);
    assert.equal(patch.body.content, "new words");
    assert.equal("attachments" in patch.body, false, "an attachments list in an edit is what removes files on Discord: never sent");
    assert.equal((patch.files ?? []).length, 0, "no file is re-sent or replaced");
  });
});

test("forum_relay_sends_files (task 78): a site picture goes to Discord as the file itself — read from the site's own homeserver, typed by its bytes; another server's file is refused, a file that is not a carried type is skipped, a homeserver that does not answer is 'unreachable'", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.hs.state.media = { pic1: PNG, fake: SVG };
    const a = await ask(w.base, "/v1/forum/discord", { key: "f-1", op: "post", title: "With a picture", content: "the words", username: "Robin",
      files: [{ mxc: "mxc://example.test/pic1", name: "holiday photo.png" }, { mxc: "mxc://example.test/fake", name: "nice.png" }] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    assert.deepEqual([a.json.files, a.json.skipped], [1, 1], "the SVG named .png is not carried");
    const call = w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/")).at(-1);
    assert.equal(call.body.content, "the words");
    assert.deepEqual(call.body.attachments, [{ id: 0, filename: "holiday_photo.png" }]);
    assert.deepEqual(call.files.map((x) => [x.field, x.filename, x.type, x.bytes.equals(PNG)]), [["files[0]", "holiday_photo.png", "image/png", true]]);
    // A picture with no words (a bare media event on the site): a Discord message with only the file.
    const thread = a.json.threadId;
    const bare = await ask(w.base, "/v1/forum/discord", { key: "f-2", op: "comment", threadId: thread, content: "", username: "Robin", files: [{ mxc: "mxc://example.test/pic1", name: "p.png" }] });
    assert.equal(bare.json.ok, true);
    // No words and nothing carried: refused (nothing to send).
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "f-3", op: "comment", threadId: thread, content: "", username: "Robin", files: [{ mxc: "mxc://example.test/fake", name: "x" }] })).json.outcome, "refused");
    // Another server's media: never fetched.
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "f-4", op: "comment", threadId: thread, content: "w", username: "Robin", files: [{ mxc: "mxc://evil.test/pic1", name: "x.png" }] })).json.skipped, 1);
    assert.ok(!w.hs.calls.some((c) => c.path.includes("/media/download/evil.test/")), "another server's file is never asked for");
    // Too many files: refused.
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "f-5", op: "comment", threadId: thread, content: "w", username: "Robin", files: Array.from({ length: 5 }, () => ({ mxc: "mxc://example.test/pic1", name: "p.png" })) })).json.outcome, "refused");
    // The homeserver not answering: tried again, never sent without its picture.
    w.hs.state.mediaStatus = 502;
    const down = await ask(w.base, "/v1/forum/discord", { key: "f-6", op: "comment", threadId: thread, content: "w", username: "Robin", files: [{ mxc: "mxc://example.test/pic1", name: "p.png" }] });
    assert.equal(down.json.outcome, "unreachable");
  });
});

test("forum_relay_emotes_out (task 78): a site emote becomes the Discord server's emoji of that name, else its :name: (never a link: OOYE's media route serves only what it registered)", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.guildEmojis = [{ id: "300000000000000002", name: "Wave", animated: false }, { id: "300000000000000003", name: "spin", animated: true }];
    const a = await ask(w.base, "/v1/forum/discord", { key: "e-1", op: "post", title: "t", username: "Robin",
      content: "hi \u{E000}0\u{E001} \u{E000}1\u{E001} \u{E000}2\u{E001} \u{E000}3\u{E001} stray\u{E000}",
      emotes: [{ name: "wave", mxc: "mxc://example.test/w" }, { name: "spin", mxc: "mxc://example.test/s" }, { name: "siteonly", mxc: "mxc://example.test/abc" }, { name: "nomxc" }] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const call = w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/")).at(-1);
    assert.equal(call.body.content, "hi <:Wave:300000000000000002> <a:spin:300000000000000003> :siteonly: :nomxc: stray");
  });
});

test("forum_relay_reactions_out (task 78): a site reaction is the bot's own reaction on the Discord message (it stands for every site reactor); only in a post of the paired forum; a removal done on Discord's 2xx or 404", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const post = await ask(w.base, "/v1/forum/discord", { key: "r-0", op: "post", title: "t", content: "c", username: "Robin" });
    const t = post.json.threadId;
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "r-1", op: "react", threadId: t, messageId: t, emoji: { unicode: "👍" } })).json.ok, true);
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "r-2", op: "react", threadId: t, messageId: t, emoji: { id: "300000000000000002", name: "Wave" } })).json.ok, true);
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "r-3", op: "unreact", threadId: t, messageId: t, emoji: { unicode: "👍" } })).json.ok, true);
    assert.deepEqual(w.discord.state.reactions.map((r) => [r.method, r.emoji]), [["PUT", "👍"], ["PUT", "Wave:300000000000000002"], ["DELETE", "👍"]], "only ever …/@me: the bot's own");
    // Free text is no reaction; a post outside the paired forum is not the mirror's to react on.
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "r-4", op: "react", threadId: t, messageId: t, emoji: { unicode: "lol" } })).json.outcome, "refused");
    const elsewhere = snow(Date.now(), 90);
    w.discord.state.threads[elsewhere] = { id: elsewhere, parent_id: OTHER, name: "elsewhere" };
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "r-5", op: "react", threadId: elsewhere, messageId: elsewhere, emoji: { unicode: "👍" } })).json.outcome, "refused");
    assert.equal(w.discord.state.reactions.length, 3, "nothing sent for those");
    // Discord says the emoji does not exist: refused with that reason (not retried).
    w.discord.state.reactionStatus = 400; w.discord.state.reactionJson = { code: 10014 };
    const no = await ask(w.base, "/v1/forum/discord", { key: "r-6", op: "react", threadId: t, messageId: t, emoji: { id: "300000000000000009", name: "gone" } });
    assert.deepEqual([no.json.outcome, no.json.why], ["refused", "noEmoji"]);
    // A removal Discord answers 404 for (already gone): done.
    w.discord.state.reactionStatus = 404; w.discord.state.reactionJson = { code: 10008 };
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "r-7", op: "unreact", threadId: t, messageId: t, emoji: { unicode: "👍" } })).json.ok, true);
  });
});

test("forum_relay_reacted_read (task 78): whether a Discord person still has a reaction is Discord's own answer (a read, never remembered, never a write) — the site's confirmation before it removes a reaction's copy", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const t = (await ask(w.base, "/v1/forum/discord", { key: "q-0", op: "post", title: "t", content: "c", username: "Robin" })).json.threadId;
    const other = "200000000000000002";
    w.discord.state.reactors = { "👍": [author.id, other], "wave:300000000000000002": [other] };
    const asks = (key, userId, emoji) => ask(w.base, "/v1/forum/discord", { key, op: "reacted", threadId: t, messageId: t, userId, emoji });
    assert.deepEqual((await asks("q-1", author.id, { unicode: "👍" })).json, { ok: true, reacted: true });
    assert.deepEqual((await asks("q-2", author.id, { id: "300000000000000002", name: "wave" })).json, { ok: true, reacted: false }, "the next reactor is someone else");
    w.discord.state.reactors["👍"] = [other];
    assert.deepEqual((await asks("q-1", author.id, { unicode: "👍" })).json, { ok: true, reacted: false }, "asked again, answered again");
    assert.equal((await asks("q-3", author.id, { unicode: "lol" })).json.outcome, "refused");
    assert.equal(w.discord.state.reactions, undefined, "nothing written");
  });
});

test("forum_relay_reaction_in_restart (task 78): a Discord reaction seen before a restart is still written after it (the relay's saved event list, not its memory), and only one the relay saw", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    c.send({ op: 0, s: 4, t: "MESSAGE_REACTION_ADD", d: { user_id: author.id, channel_id: post, message_id: post, emoji: { id: null, name: "👍" }, member: { user: author } } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.some((e) => e.kind === "react"));
    await w.restart();
    await w.restart();
    const r = await ask(w.base, "/v1/forum/matrix", { key: `in:react:${post}`, op: "react", discordMessageId: post, eventId: "$root", userId: author.id, emoji: { unicode: "👍" } });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal((await ask(w.base, "/v1/forum/matrix", { key: "in:react:other", op: "react", discordMessageId: post, eventId: "$root", userId: author.id, emoji: { unicode: "🎉" } })).json.outcome, "refused", "an emoji the relay never saw");
  });
});

test("forum_relay_reactions_out_site_emote (task 78): a site emote's reaction is the Discord server's emoji of the same name (the bridge's way); with none, it is not carried and says so", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.guildEmojis = [{ id: "300000000000000002", name: "Wave", animated: false }];
    const t = (await ask(w.base, "/v1/forum/discord", { key: "e-0", op: "post", title: "t", content: "c", username: "Robin" })).json.threadId;
    assert.equal((await ask(w.base, "/v1/forum/discord", { key: "e-1", op: "react", threadId: t, messageId: t, emoji: { name: "wave" } })).json.ok, true);
    assert.deepEqual(w.discord.state.reactions.map((r) => [r.method, r.emoji]), [["PUT", "Wave:300000000000000002"]]);
    const no = await ask(w.base, "/v1/forum/discord", { key: "e-2", op: "react", threadId: t, messageId: t, emoji: { name: "nosuch" } });
    assert.deepEqual([no.json.outcome, no.json.why], ["refused", "noEmoji"]);
    assert.equal(w.discord.state.reactions.length, 1, "nothing sent for an emote the server lacks");
  });
});

test("forum_relay_feed_carries_files_emoji_replies_reactions (task 78): Discord's files, custom emoji and replies ride on the message's event; reactions are events of their own; the bot's own reactions never come back", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const reply = snow(Date.now() + 2000, 7);
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: reply, channel_id: post, type: 19, content: "yes <:wave:300000000000000002> <a:spin:300000000000000003>", author,
      message_reference: { message_id: post, channel_id: post },
      attachments: [{ id: "400000000000000001", filename: "a.png", size: 9, content_type: "image/png", width: 4, height: 3, url: "https://cdn.discordapp.com/attachments/1/2/a.png", description: "a cat" }] } });
    c.send({ op: 0, s: 5, t: "MESSAGE_REACTION_ADD", d: { user_id: author.id, channel_id: post, message_id: post, emoji: { id: null, name: "👍" }, member: { user: author } } });
    c.send({ op: 0, s: 6, t: "MESSAGE_REACTION_ADD", d: { user_id: BOT, channel_id: post, message_id: post, emoji: { id: null, name: "👍" }, member: { user: { id: BOT, username: "bot", bot: true } } } });
    c.send({ op: 0, s: 7, t: "MESSAGE_REACTION_REMOVE", d: { user_id: author.id, channel_id: post, message_id: post, emoji: { id: "300000000000000002", name: "wave" } } });
    const events = await until(async () => { const e = (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events; return e.length >= 4 ? e : null; });
    const cm = events.find((e) => e.kind === "comment");
    assert.deepEqual(cm.files, [{ id: "400000000000000001", filename: "a.png", size: 9, contentType: "image/png", width: 4, height: 3, description: "a cat", url: "https://cdn.discordapp.com/attachments/1/2/a.png" }]);
    assert.deepEqual(cm.emoji, [{ id: "300000000000000002", name: "wave", animated: false }, { id: "300000000000000003", name: "spin", animated: true }]);
    assert.equal(cm.replyTo, post);
    assert.equal(cm.attachments, 1, "the old count stays (an older site reads it)");
    const reacts = events.filter((e) => e.kind === "react" || e.kind === "unreact");
    assert.deepEqual(reacts.map((e) => [e.kind, e.userId, e.emoji]), [["react", author.id, { unicode: "👍" }], ["unreact", author.id, { id: "300000000000000002", name: "wave", animated: false }]], "the bot's own reaction is not read back");
  });
});

test("forum_relay_matrix_files (task 78): a Discord message with words and two files becomes the site's own family — the first file captioned with the words, the second a bare media event pointing at it in the post's thread; files only from Discord's file server, only the ones Discord sent", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const cid = snow(Date.now() + 3000, 8);
    w.discord.state.cdn = { "/attachments/1/a.png": { bytes: PNG, type: "image/png" }, "/attachments/1/b.png": { bytes: PNG, type: "image/png" }, "/attachments/1/c.svg": { bytes: SVG, type: "image/png" } };
    const cdn = w.discordBase;
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "two pictures", author, attachments: [
      { id: "400000000000000011", filename: "a.png", size: PNG.length, content_type: "image/png", width: 4, height: 3, url: `${cdn}/attachments/1/a.png` },
      { id: "400000000000000012", filename: "b.png", size: PNG.length, content_type: "image/png", width: 5, height: 6, url: `${cdn}/attachments/1/b.png`, description: "the second" },
      { id: "400000000000000013", filename: "c.png", size: SVG.length, content_type: "image/png", url: `${cdn}/attachments/1/c.svg` },
      { id: "400000000000000014", filename: "d.png", size: 9, content_type: "image/png", url: "https://evil.test/d.png" }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    const root = "$root-event";
    const content = { msgtype: "m.text", body: "two pictures", "m.relates_to": { rel_type: "m.thread", event_id: root } };
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, content,
      files: ["400000000000000011", "400000000000000012", "400000000000000013", "400000000000000014"] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    assert.equal(a.json.skipped, 2, "the SVG and the file elsewhere are not carried");
    const sent = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).map((x) => x.body);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0], { msgtype: "m.image", body: "two pictures", "m.relates_to": { rel_type: "m.thread", event_id: root }, url: "mxc://example.test/up1", filename: "a.png", info: { mimetype: "image/png", size: PNG.length, w: 4, h: 3 } });
    assert.deepEqual(sent[1], { msgtype: "m.image", url: "mxc://example.test/up2", body: "the second", filename: "b.png", info: { mimetype: "image/png", size: PNG.length, w: 5, h: 6 },
      "m.relates_to": { rel_type: "m.thread", event_id: root, is_falling_back: false, "m.in_reply_to": { event_id: a.json.eventId } } });
    assert.deepEqual(a.json.parts.length, 1);
    assert.ok(w.hs.state.uploads.every((u) => u.as === a.json.as), "uploaded as the author's bridge account");
    assert.ok(!w.discord.calls.some((x) => x.path.includes("evil")), "never fetched from anywhere else");
    // An attachment id Discord did not send with that message: refused.
    const nope = await ask(w.base, "/v1/forum/matrix", { key: "in:msg:x", op: "comment", discordMessageId: cid, content, files: ["400000000000000099"] });
    assert.equal(nope.json.outcome, "refused");
  });
});

test("forum_relay_emoji_and_reactions_in (task 78): Discord's custom emoji show as the bridge's own picture (its emoji table: a row it wrote is reused, a new one INSERT OR IGNOREd); a reaction is written as the reactor's bridge account; a table of an unknown shape is never written", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    w.discord.state.guildEmojis = [{ id: "300000000000000002", name: "wave", animated: false }];
    w.discord.state.cdn = { "/emojis/300000000000000002.webp": { bytes: WEBP, type: "image/webp" } };
    const cid = snow(Date.now() + 3000, 9);
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "<:known:300000000000000001> <:wave:300000000000000002>", author } });
    c.send({ op: 0, s: 5, t: "MESSAGE_REACTION_ADD", d: { user_id: author.id, channel_id: post, message_id: cid, emoji: { id: "300000000000000002", name: "wave" }, member: { user: author } } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.some((e) => e.kind === "react"));
    const content = { msgtype: "m.text", body: ":known: :wave:", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } };
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, content, emoji: ["300000000000000001", "300000000000000002"] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const sent = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).at(-1).body;
    assert.equal(sent.format, "org.matrix.custom.html");
    assert.equal(sent.formatted_body, '<img data-mx-emoticon height="32" src="mxc://example.test/bridge-known" title=":known:" alt=":known:"> <img data-mx-emoticon height="32" src="mxc://example.test/up1" title=":wave:" alt=":wave:">');
    const db = new DatabaseSync(path.join(w.data, "ooye.db"));
    assert.deepEqual(db.prepare("SELECT emoji_id, name, animated, mxc_url FROM emoji ORDER BY emoji_id").all().map((r) => ({ ...r })),
      [{ emoji_id: "300000000000000001", name: "known", animated: 0, mxc_url: "mxc://example.test/bridge-known" }, { emoji_id: "300000000000000002", name: "wave", animated: 0, mxc_url: "mxc://example.test/up1" }], "the bridge's row untouched; the new one added the bridge's way");
    db.close();
    // The reaction, as the reactor's bridge account: the custom emoji's mxc and its shortcode.
    const r = await ask(w.base, "/v1/forum/matrix", { key: `in:react:${cid}`, op: "react", discordMessageId: cid, eventId: a.json.eventId, userId: author.id, emoji: { id: "300000000000000002", name: "wave", animated: false } });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const reaction = w.hs.calls.find((x) => x.path.includes("/send/m.reaction/"));
    assert.equal(reaction.as, a.json.as);
    // The bridge's `shortcode` and the site's own spelling of it (useRoomActions.ts): one pile on the site.
    assert.deepEqual(reaction.body, { "m.relates_to": { rel_type: "m.annotation", event_id: a.json.eventId, key: "mxc://example.test/up1" }, shortcode: ":wave:", "com.beeper.reaction.shortcode": ":wave:" });
    // A reaction the relay never saw on Discord: refused.
    assert.equal((await ask(w.base, "/v1/forum/matrix", { key: "in:react:x", op: "react", discordMessageId: cid, eventId: a.json.eventId, userId: "200000000000000099", emoji: { unicode: "👍" } })).json.outcome, "refused");
    // A custom emoji whose picture cannot be had: not carried, and the site is told why.
    c.send({ op: 0, s: 6, t: "MESSAGE_REACTION_ADD", d: { user_id: author.id, channel_id: post, message_id: cid, emoji: { id: "300000000000000008", name: "nopic" }, member: { user: author } } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.filter((e) => e.kind === "react").length >= 2);
    const np = await ask(w.base, "/v1/forum/matrix", { key: "in:react:np", op: "react", discordMessageId: cid, eventId: a.json.eventId, userId: author.id, emoji: { id: "300000000000000008", name: "nopic", animated: false } });
    assert.deepEqual([np.json.outcome, np.json.why], ["refused", "noEmoji"]);
    // A bridge upgrade that changed the emoji table: nothing written, the card says why.
    const db2 = new DatabaseSync(path.join(w.data, "ooye.db"));
    db2.exec("ALTER TABLE emoji ADD COLUMN extra TEXT");
    db2.close();
    const cid2 = snow(Date.now() + 4000, 10);
    c.send({ op: 0, s: 7, t: "MESSAGE_CREATE", d: { id: cid2, channel_id: post, type: 0, content: "<:fresh:300000000000000005>", author } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid2));
    const b = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid2}`, op: "comment", discordMessageId: cid2, content: { ...content, body: ":fresh:" }, emoji: ["300000000000000005"] });
    assert.equal(b.json.ok, true);
    assert.equal(w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).at(-1).body.formatted_body, undefined, "words only: no picture from an unknown table");
    const db3 = new DatabaseSync(path.join(w.data, "ooye.db"));
    assert.equal(db3.prepare("SELECT count(*) AS n FROM emoji").get().n, 2, "nothing written");
    db3.close();
    assert.equal((await ask(w.base, "/v1/forum")).json.emojiTable, "unknown shape");
  });
});

test("forum_relay_caption_edit (task 78): editing the words of a captioned picture edits its caption the Matrix way — the picture's fields stay, only the words change", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const cid = snow(Date.now() + 3000, 11);
    w.discord.state.cdn = { "/attachments/1/a.png": { bytes: PNG, type: "image/png" } };
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "first words", author, attachments: [
      { id: "400000000000000021", filename: "a.png", size: PNG.length, content_type: "image/png", width: 4, height: 3, url: `${w.discordBase}/attachments/1/a.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, content: { msgtype: "m.text", body: "first words", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } }, files: ["400000000000000021"] });
    w.hs.state.events = 0;
    // The stand-in homeserver answers the event read with what was sent (the picture).
    const first = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).at(-1).body;
    w.hs.state.next.push({ match: (m, p) => m === "GET" && p.includes("/event/"), status: 200, json: { event_id: a.json.eventId, sender: a.json.as, content: first } });
    const e = await ask(w.base, "/v1/forum/matrix", { key: `in:edit:${cid}`, op: "edit", discordMessageId: cid, eventId: a.json.eventId, as: a.json.as,
      content: { msgtype: "m.text", body: "* better words", "m.new_content": { msgtype: "m.text", body: "better words" }, "m.relates_to": { rel_type: "m.replace", event_id: a.json.eventId } } });
    assert.equal(e.json.ok, true, JSON.stringify(e.json));
    const edit = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).at(-1).body;
    assert.deepEqual(edit["m.new_content"], { msgtype: "m.image", body: "better words", url: "mxc://example.test/up1", filename: "a.png", info: { mimetype: "image/png", size: PNG.length, w: 4, h: 3 } });
    assert.equal(edit.msgtype, "m.image");
    assert.equal(edit.url, "mxc://example.test/up1");
  });
});

test("forum_relay_status_features (task 78): the relay says what it carries, so the site sends files, emotes and reactions only to one that does", T, async () => {
  await world(async (w) => {
    const s = (await ask(w.base, "/v1/forum")).json;
    assert.deepEqual(s.features, ["files", "emoji", "reactions", "replies"]);
    assert.deepEqual(s.limits, { fileMax: 8 * 1024 * 1024, filesMax: 4, types: ["image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/webm", "application/pdf", "text/plain"], siteWaitMs: 60_000 }, "its wait for the site too (task 113a)");
  });
});

test("forum_relay_lost_post_found_by_its_words (seat round 4, N1): a lost post a Discord mod has RENAMED is still found (the words decide; the title only picks between equal words); two equal-worded copies the title cannot tell apart are 'cannot be checked', never a guess", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "rn-1", op: "post", title: "My suggestion", content: "the words of it", username: "Robin" });
    const tid = snow(Date.now(), 47);
    w.discord.state.active = [{ id: tid, parent_id: FORUM, name: "Renamed by a mod" }];
    w.discord.state.starter = { [tid]: { id: tid, channel_id: tid, content: "the words of it", webhook_id: WEBHOOK, author: ROBIN } };
    const found = await ask(w.base, "/v1/forum/discord", { key: "rn-1", op: "answered" });
    assert.deepEqual(found.json, { ok: true, threadId: tid, messageId: tid, webhookId: WEBHOOK });
    // Two posts with the same words since the send: the one with the sent title is the one.
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "rn-2", op: "post", title: "Same words, mine", content: "same words", username: "Robin" });
    const [a, b] = [snow(Date.now(), 48), snow(Date.now(), 49)];
    w.discord.state.active = [{ id: a, parent_id: FORUM, name: "Same words, theirs" }, { id: b, parent_id: FORUM, name: "Same words, mine" }];
    w.discord.state.starter = { [a]: { id: a, channel_id: a, content: "same words", webhook_id: WEBHOOK, author: ROBIN }, [b]: { id: b, channel_id: b, content: "same words", webhook_id: WEBHOOK, author: ROBIN } };
    const picked = await ask(w.base, "/v1/forum/discord", { key: "rn-2", op: "answered" });
    assert.equal(picked.json.threadId, b);
    // …and when neither has it (both renamed): cannot be checked — never one picked at random.
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "rn-3", op: "post", title: "Third", content: "twin words", username: "Robin" });
    const [c, d] = [snow(Date.now(), 50), snow(Date.now(), 51)];
    w.discord.state.active = [{ id: c, parent_id: FORUM, name: "x" }, { id: d, parent_id: FORUM, name: "y" }];
    w.discord.state.starter = { [c]: { id: c, channel_id: c, content: "twin words", webhook_id: WEBHOOK, author: ROBIN }, [d]: { id: d, channel_id: d, content: "twin words", webhook_id: WEBHOOK, author: ROBIN } };
    const twin = await ask(w.base, "/v1/forum/discord", { key: "rn-3", op: "answered" });
    assert.deepEqual([twin.json.ok, twin.json.outcome, twin.json.why], [false, "unsure", "ambiguous"]);
  });
});

test("forum_relay_lost_send_never_the_wrong_copy (review of 1e41a729): a lost send is found only when exactly ONE message fits all of it — the mirror's webhook, its forum, made within the send's window, under the name it was sent with, with its words; another person's same words, a later repeat, or two of its own are never taken for it", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const CASEY = { id: WEBHOOK, username: "Casey", bot: true };
    const post = (id, name, content, author) => ({ t: { id, parent_id: FORUM, name }, m: { id, channel_id: id, content, webhook_id: WEBHOOK, author } });
    const put = (...ps) => {
      w.discord.state.active = ps.map((p) => p.t);
      w.discord.state.starter = Object.fromEntries(ps.map((p) => [p.t.id, p.m]));
    };
    // 1. Another site member posted the same words (and title) inside the window: only mine is mine.
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "wc-1", op: "post", title: "Shared", content: "shared words", username: "Robin" });
    const [theirs, mine] = [snow(Date.now(), 60), snow(Date.now(), 61)];
    put(post(theirs, "Shared", "shared words", CASEY), post(mine, "Shared", "shared words", ROBIN));
    const one = await ask(w.base, "/v1/forum/discord", { key: "wc-1", op: "answered" });
    assert.deepEqual(one.json, { ok: true, threadId: mine, messageId: mine, webhookId: WEBHOOK });
    // 2. Two of my own with the same words and title inside the window: cannot be checked.
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "wc-2", op: "post", title: "Twice", content: "twice words", username: "Robin" });
    const [x, y] = [snow(Date.now(), 62), snow(Date.now(), 63)];
    put(post(x, "Twice", "twice words", ROBIN), post(y, "Twice", "twice words", ROBIN));
    const two = await ask(w.base, "/v1/forum/discord", { key: "wc-2", op: "answered" });
    assert.deepEqual([two.json.ok, two.json.outcome, two.json.why], [false, "unsure", "ambiguous"]);
    // 3. A later identical post (made well after the send's window): not the copy; the search is
    //    complete, so nothing landed is the true answer.
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "wc-3", op: "post", title: "Later", content: "later words", username: "Robin" });
    const later = snow(Date.now() + 10 * 60_000, 64);
    put(post(later, "Later", "later words", ROBIN));
    const none = await ask(w.base, "/v1/forum/discord", { key: "wc-3", op: "answered" });
    assert.deepEqual(none.json, { ok: true });
    // 4. A comment: another person's same words beside mine — mine; a later repeat ignored.
    const p = await ask(w.base, "/v1/forum/discord", { key: "wc-4", op: "post", title: "p", content: "c", username: "Robin" });
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "wc-5", op: "comment", threadId: p.json.threadId, content: "me too", username: "Robin" });
    const [c1, c2, c3] = [snow(Date.now(), 65), snow(Date.now(), 66), snow(Date.now() + 10 * 60_000, 67)];
    w.discord.state.messages[p.json.threadId] = [
      { id: c1, channel_id: p.json.threadId, content: "me too", webhook_id: WEBHOOK, author: CASEY },
      { id: c2, channel_id: p.json.threadId, content: "me too", webhook_id: WEBHOOK, author: ROBIN },
      { id: c3, channel_id: p.json.threadId, content: "me too", webhook_id: WEBHOOK, author: ROBIN },
    ];
    const c = await ask(w.base, "/v1/forum/discord", { key: "wc-5", op: "answered" });
    assert.deepEqual(c.json, { ok: true, threadId: p.json.threadId, messageId: c2, webhookId: WEBHOOK });
    // 5. My own post inside the window with OTHER words: not the copy (the words decide too).
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "wc-6", op: "post", title: "Mine", content: "these words", username: "Robin" });
    const other = snow(Date.now(), 68);
    put(post(other, "Mine", "other words", ROBIN));
    assert.deepEqual((await ask(w.base, "/v1/forum/discord", { key: "wc-6", op: "answered" })).json, { ok: true });
    // 6. A busy post: thousands of messages after the window — the search stops at the window's end
    //    (complete), it does not run out of pages and give up.
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "wc-7", op: "comment", threadId: p.json.threadId, content: "busy reply", username: "Robin" });
    const mineC = snow(Date.now(), 69);
    const busy = [{ id: mineC, channel_id: p.json.threadId, content: "busy reply", webhook_id: WEBHOOK, author: ROBIN }];
    for (let i = 0; i < 2500; i++) busy.push({ id: snow(Date.now() + 10 * 60_000, 1000 + i), channel_id: p.json.threadId, content: `later ${i}`, author });
    w.discord.state.messages[p.json.threadId] = busy;
    assert.deepEqual((await ask(w.base, "/v1/forum/discord", { key: "wc-7", op: "answered" })).json, { ok: true, threadId: p.json.threadId, messageId: mineC, webhookId: WEBHOOK });
  });
});

test("forum_relay_lost_send_window_from_the_webhook_call (M1, clock margin): the window is measured from the moment the webhook call is made (not the request's start, which slow lookups may precede by a minute), and reaches 30 s before it (a relay clock running ahead of Discord's)", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    // A cold relay: the bot's application id lookup is slow before the webhook call.
    w.discord.state.slowAppMs = 600; // below the test REST deadline (1 s)
    hangNextSend(w);
    const asked = Date.now();
    await ask(w.base, "/v1/forum/discord", { key: "mw-1", op: "post", title: "Slow", content: "slow words", username: "Robin" });
    const call = w.discord.calls.find((c) => c.method === "POST" && c.path.startsWith("/webhooks/"));
    const st = JSON.parse(readFileSync(path.join(w.data, "forum-relay.json"), "utf8"));
    const kept = st.done.find(([k]) => k === "d:mw-1")[1].sent;
    assert.ok(call.at - asked >= 550, "vacuity: the webhook call came after the slow lookup");
    assert.ok(kept.at >= call.at - 100 && kept.at <= call.at + 100, `the send time is the webhook call's (${kept.at - call.at} ms off), not the request's (${kept.at - asked} ms after it)`);
    // A copy whose Discord time is 20 s BEFORE the relay's send time (the relay's clock ahead): found.
    const early = snow(kept.at - 20_000, 70);
    w.discord.state.active = [{ id: early, parent_id: FORUM, name: "Slow" }];
    w.discord.state.starter = { [early]: { id: early, channel_id: early, content: "slow words", webhook_id: WEBHOOK, author: ROBIN } };
    assert.deepEqual((await ask(w.base, "/v1/forum/discord", { key: "mw-1", op: "answered" })).json, { ok: true, threadId: early, messageId: early, webhookId: WEBHOOK });
    // 45 s before: outside even a badly synced clock's margin — not the copy.
    w.discord.state.slowAppMs = 0;
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "mw-2", op: "post", title: "Old", content: "old words", username: "Robin" });
    const st2 = JSON.parse(readFileSync(path.join(w.data, "forum-relay.json"), "utf8"));
    const at2 = st2.done.find(([k]) => k === "d:mw-2")[1].sent.at;
    const tooEarly = snow(at2 - 45_000, 71);
    w.discord.state.active = [{ id: tooEarly, parent_id: FORUM, name: "Old" }];
    w.discord.state.starter = { [tooEarly]: { id: tooEarly, channel_id: tooEarly, content: "old words", webhook_id: WEBHOOK, author: ROBIN } };
    assert.deepEqual((await ask(w.base, "/v1/forum/discord", { key: "mw-2", op: "answered" })).json, { ok: true });
  });
});

test("forum_relay_lost_post_searched_in_its_own_forum (seat round 4, N2): after the mirror is paired with another forum, a lost send is still searched for in the forum it was sent to", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "pf-1", op: "post", title: "In the first forum", content: "first forum words", username: "Robin" });
    const tid = snow(Date.now(), 52);
    // It landed in the first forum and went quiet there.
    w.discord.state.archived = [{ id: tid, parent_id: FORUM, name: "In the first forum", thread_metadata: { archived: true, archive_timestamp: new Date(Date.now() + 1000).toISOString() } }];
    w.discord.state.starter = { [tid]: { id: tid, channel_id: tid, content: "first forum words", webhook_id: WEBHOOK, author: ROBIN } };
    // The mirror is paired with another forum of the same server.
    const re = await ask(w.base, "/v1/forum/config", { channelId: FORUM2, guildId: GUILD, roomId: ROOM, hubId: HUB, on: true });
    assert.equal(re.json?.ok, true, `vacuity: paired again (${JSON.stringify(re.json)})`);
    const found = await ask(w.base, "/v1/forum/discord", { key: "pf-1", op: "answered" });
    assert.deepEqual(found.json, { ok: true, threadId: tid, messageId: tid, webhookId: WEBHOOK });
    assert.ok(w.discord.calls.some((c) => c.path === `/channels/${FORUM}/threads/archived/public`), "the first forum's archive was read");
  });
});

test("forum_relay_forget_is_never_nothing_there (seat round 4): forget on a lost send's key — by the site or anyone holding the door key — leaves it 'cannot be checked' (the admin's list), never 'searched, nothing found'", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    hangNextSend(w);
    await ask(w.base, "/v1/forum/discord", { key: "fz-1", op: "post", title: "t", content: "c", username: "Robin" });
    await ask(w.base, "/v1/forum/discord", { key: "fz-1", op: "forget" });
    const a = await ask(w.base, "/v1/forum/discord", { key: "fz-1", op: "answered" });
    assert.deepEqual([a.json.ok, a.json.outcome, a.json.why], [false, "unsure", "noRecord"]);
    assert.ok(!readFileSync(path.join(w.data, "forum-relay.json"), "utf8").includes("hash"), "the hash is still gone");
  });
});

test("forum_relay_state_is_a_claim (review: stale trust): a webhook id written into the state file by anything else is not trusted, and a cached webhook Discord no longer says is the bot's is not used", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    await ask(w.base, "/v1/forum/discord", { key: "sc-1", op: "post", title: "t", content: "c", username: "Robin" });
    await w.restart();
    // Someone writes a foreign webhook into the relay's file, unsealed, and replaces the cached one.
    const file = path.join(w.data, "forum-relay.json");
    const st = JSON.parse(readFileSync(file, "utf8"));
    const FOREIGN = "100000000000000866";
    st.hooks.push({ id: FOREIGN, seal: "0".repeat(64) });
    st.hooks.push(FOREIGN);
    st.webhook = { id: FOREIGN, token: "stolen", channelId: FORUM };
    writeFileSync(file, JSON.stringify(st));
    await w.restart();
    await w.pair();
    ready(await w.session());
    const theirs = snow(Date.now(), 81);
    w.discord.state.threads[theirs] = { id: theirs, parent_id: FORUM, name: "theirs" };
    w.discord.state.byHook.set(theirs, FOREIGN);
    const r = await ask(w.base, "/v1/forum/discord", { key: "sc-2", op: "delete", threadId: theirs, messageId: theirs });
    assert.equal(r.json.words, "That message was not sent by the mirror.");
    const sent = await ask(w.base, "/v1/forum/discord", { key: "sc-3", op: "post", title: "t", content: "c", username: "Robin" });
    assert.equal(sent.json.webhookId, WEBHOOK, "the mirror's own webhook, not the cached foreign one");
    assert.ok(!w.discord.calls.some((c) => c.path.startsWith(`/webhooks/${FOREIGN}/`)));
  });
});

// ── Task 78, round 2 (the reviewer's B1, B2, S3, S4; the second seat's M1, M4, M5) ────────────────
const media = (await import("node:module")).createRequire(import.meta.url)("./ooye/forum-media.js");
const relayState = (w) => JSON.parse(readFileSync(path.join(w.data, "forum-relay.json"), "utf8"));
const statusOf = async (w) => (await ask(w.base, "/v1/forum")).json;

test("forum_relay_lost_file_message_found (B1): a send whose answer was lost — with a site emote the server has, one it lacks, a file and a reply line — keeps the fingerprint of exactly what Discord stored, and the search finds it", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.guildEmojis = [{ id: "300000000000000002", name: "Wave", animated: false }];
    w.discord.state.store = true;
    w.hs.state.media = { pic1: PNG };
    const t = (await ask(w.base, "/v1/forum/discord", { key: "lf-0", op: "post", title: "t", content: "c", username: "Robin" })).json.threadId;
    const line = `-# > https://discord.com/channels/${GUILD}/${t}/${t}\n`;
    w.discord.state.next.push({ match: (m, p) => m === "POST" && p.startsWith("/webhooks/"), landThenHang: true });
    const lost = await ask(w.base, "/v1/forum/discord", { key: "lf-1", op: "comment", threadId: t, username: "Robin",
      content: `${line}hi \uE0000\uE001 and \uE0001\uE001`, emotes: [{ name: "wave", mxc: "mxc://example.test/e1" }, { name: "pog", mxc: "mxc://example.test/e2" }],
      files: [{ mxc: "mxc://example.test/pic1", name: "a b.png" }] });
    assert.equal(lost.json.outcome, "unsure");
    const stored = w.discord.state.messages[t].at(-1);
    assert.equal(stored.content, `${line}hi <:Wave:300000000000000002> and :pog:`.trim());
    assert.deepEqual(stored.attachments, [{ filename: "a_b.png", size: PNG.length }]);
    const rec = new Map(relayState(w).done).get("d:lf-1").sent;
    assert.equal(rec.fp, media.fingerprint(stored), "the saved fingerprint is the fingerprint of what Discord stored");
    const found = await ask(w.base, "/v1/forum/discord", { key: "lf-1", op: "answered" });
    assert.deepEqual([found.json.ok, found.json.messageId], [true, stored.id], JSON.stringify(found.json));
  });
});

test("forum_relay_reactions_never_evict_messages (B2): a raid of reactions while a post is held never pushes the post out — reactions have their own bounded list, and an add taken back before the site read it is never shown", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const head0 = (await statusOf(w)).head;
    let s = 100;
    const user = (i) => String(200000000000100000n + BigInt(i));
    for (let i = 0; i < 1500; i++) {
      const u = { id: user(i), username: `r${i}`, global_name: null, discriminator: "0", avatar: null };
      c.send({ op: 0, s: s++, t: "MESSAGE_REACTION_ADD", d: { user_id: u.id, channel_id: post, message_id: post, emoji: { id: null, name: "👍" }, member: { user: u } } });
      c.send({ op: 0, s: s++, t: "MESSAGE_REACTION_REMOVE", d: { user_id: u.id, channel_id: post, message_id: post, emoji: { id: null, name: "👍" } } });
    }
    for (let i = 1500; i < 4000; i++) {
      const u = { id: user(i), username: `r${i}`, global_name: null, discriminator: "0", avatar: null };
      c.send({ op: 0, s: s++, t: "MESSAGE_REACTION_ADD", d: { user_id: u.id, channel_id: post, message_id: post, emoji: { id: null, name: "🔥" }, member: { user: u } } });
    }
    await until(async () => (await statusOf(w)).head >= head0 + 4000, 60_000);
    let all = [], after = 0;
    for (;;) { const page = (await ask(w.base, `/v1/forum/events?after=${after}&reactions=1`)).json.events; if (!page.length) break; all = all.concat(page); after = page.at(-1).seq; }
    assert.ok(all.some((e) => e.kind === "post" && e.threadId === post), "the held post is still there");
    assert.equal(all.filter((e) => e.kind === "unreact").length, 0, "an add taken back before it was read is never shown, nor its removal");
    assert.equal(all.filter((e) => e.kind === "react" && e.emoji?.unicode === "👍").length, 0);
    const reacts = all.filter((e) => e.kind === "react");
    assert.ok(reacts.length <= 2000 && reacts.length >= 1900, `the reactions' own bound: ${reacts.length}`);
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:post:${post}`, op: "post", discordMessageId: post, content: { msgtype: "m.text", body: "x" } });
    assert.equal(a.json.ok, true, "its write, when the hold lifts, works");
    // Once read, a removal is shown (the site has the add).
    const u = { id: user(1), username: "r1", global_name: null, discriminator: "0", avatar: null };
    c.send({ op: 0, s: s++, t: "MESSAGE_REACTION_ADD", d: { user_id: u.id, channel_id: post, message_id: post, emoji: { id: null, name: "🎉" }, member: { user: u } } });
    await until(async () => (await ask(w.base, `/v1/forum/events?after=${after}&reactions=1`)).json.events.some((e) => e.kind === "react"));
    c.send({ op: 0, s: s++, t: "MESSAGE_REACTION_REMOVE", d: { user_id: u.id, channel_id: post, message_id: post, emoji: { id: null, name: "🎉" } } });
    await until(async () => (await ask(w.base, `/v1/forum/events?after=${after}&reactions=1`)).json.events.some((e) => e.kind === "unreact"));
  });
});

test("forum_relay_held_post_expires_with_a_reason (B2): a post kept past the longest a write for it can come (the site's hold and its retries) leaves the list — a write for it then says why (expired), never a bare refusal", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await new Promise((r) => setTimeout(r, 400));
    let s = 100;
    for (let i = 0; i < 1001; i++) c.send({ op: 0, s: s++, t: "MESSAGE_CREATE", d: { id: snow(Date.now() + 10_000, 1000 + i), channel_id: post, type: 0, content: `c${i}`, author } });
    // A new request key each time: the relay keeps the first answer per key.
    let probe = 0;
    await until(async () => { const r = await ask(w.base, "/v1/forum/matrix", { key: `in:post:${post}:probe${++probe}`, op: "post", discordMessageId: post, content: { msgtype: "m.text", body: "x" } }); return r.json.why === "expired" ? r : null; }, 30_000);
  }, { BB_FORUM_TIMING: JSON.stringify({ ...TEST_TIMING, messageKeepMs: 300 }) });
});

test("forum_relay_multi_file_resume (S3, M1): a message whose later file fails half way says what it wrote (its first event, its parts, each file's address); the retry — after two restarts — continues from the part that failed, never writes or uploads anything twice, with the same transaction ids", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const cid = snow(Date.now() + 3000, 8);
    const cdn = w.discordBase;
    w.discord.state.cdn = { "/attachments/1/a.png": { bytes: PNG, type: "image/png" }, "/attachments/1/b.png": { bytes: PNG, type: "image/png" }, "/attachments/1/c.png": { bytes: PNG, type: "image/png" } };
    const att = (n, f) => ({ id: `40000000000000002${n}`, filename: f, size: PNG.length, content_type: "image/png", width: 4, height: 3, url: `${cdn}/attachments/1/${f}` });
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "three", author, attachments: [att(1, "a.png"), att(2, "b.png"), att(3, "c.png")] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    const op = { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, content: { msgtype: "m.text", body: "three", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } },
      files: ["400000000000000021", "400000000000000022", "400000000000000023"] };
    w.hs.state.sendCount = 0;
    w.hs.state.sendFailAt = 3;
    const half = await ask(w.base, "/v1/forum/matrix", op);
    assert.equal(half.json.outcome, "unreachable");
    assert.equal(half.json.partial.parts.length, 1);
    assert.equal(half.json.partial.media.length, 2, "each written file's address, for the site to keep");
    const first = half.json.partial.eventId;
    const sendsBefore = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).map((x) => x.path);
    assert.equal(w.hs.state.uploads.length, 3);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(relayState(w).uploads.map((u) => u.mxc).sort(), ["mxc://example.test/up1", "mxc://example.test/up2", "mxc://example.test/up3"], "every upload is kept, for its reuse and for the relay's own removal of any never held");
    await w.restart();
    await w.restart();
    const done = await ask(w.base, "/v1/forum/matrix", op);
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal(done.json.eventId, first, "the first event is not written again");
    assert.equal(done.json.parts.length, 2);
    assert.deepEqual(done.json.media.map((m) => [m.id, m.mxc]), [["400000000000000021", "mxc://example.test/up1"], ["400000000000000022", "mxc://example.test/up2"], ["400000000000000023", "mxc://example.test/up3"]]);
    assert.equal(w.hs.state.uploads.length, 3, "nothing uploaded twice (kept across the restarts)");
    const sendsAfter = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).map((x) => x.path).slice(sendsBefore.length);
    assert.deepEqual(sendsAfter, [sendsBefore.at(-1)], "only the failed part again, under the same transaction id");
  });
});

test("forum_relay_upload_deadline_scales (S4): a send with files has a deadline that grows with its bytes (TIMING.uploadBytesPerS) — a big file on a slow line lands; a words-only send keeps the short one; the lost-send window grows with it", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    w.hs.state.media = { big };
    w.discord.state.slowMs = 1500;
    const a = await ask(w.base, "/v1/forum/discord", { key: "dl-1", op: "post", title: "big", content: "", username: "Robin", files: [{ mxc: "mxc://example.test/big", name: "big.png" }] });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const b = await ask(w.base, "/v1/forum/discord", { key: "dl-2", op: "post", title: "words", content: "only words", username: "Robin" });
    assert.equal(b.json.outcome, "unsure", "a words-only send keeps the short deadline");
    const rec = new Map(relayState(w).done).get("d:dl-2").sent;
    assert.equal(rec.deadline, TEST_TIMING.restMs);
  });
});

test("forum_relay_emote_never_a_link (M5): a site emote the Discord server lacks goes as its :name: — never a link to the bridge's media route, whatever server its picture names (OOYE's route serves only what OOYE registered)", T, async () => {
  await world(async (w) => {
    await w.pair();
    ready(await w.session());
    w.discord.state.guildEmojis = [];
    const a = await ask(w.base, "/v1/forum/discord", { key: "em-1", op: "post", title: "t", username: "Robin", content: "\uE0000\uE001 \uE0001\uE001",
      emotes: [{ name: "pog", mxc: "mxc://evil.test/abc" }, { name: "kek", mxc: "mxc://example.test/abc" }] });
    assert.equal(a.json.ok, true);
    const call = w.discord.calls.filter((c) => c.method === "POST" && c.path.startsWith("/webhooks/")).at(-1);
    assert.equal(call.body.content, ":pog: :kek:");
    assert.doesNotMatch(JSON.stringify(call.body), /download/);
  });
});

test("forum_relay_emoji_rows_only_this_servers (M4): only the Discord server's own emoji are fetched and written to the bridge's table, under the name Discord's API gives — a typed name never shadows one, another server's emoji is never fetched", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    w.discord.state.guildEmojis = [{ id: "300000000000000002", name: "wave", animated: false }];
    w.discord.state.cdn = { "/emojis/300000000000000002.webp": { bytes: WEBP, type: "image/webp" }, "/emojis/300000000000000009.webp": { bytes: WEBP, type: "image/webp" } };
    const cid = snow(Date.now() + 3000, 9);
    c.send({ op: 0, s: 4, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "<:typed:300000000000000002> <:other:300000000000000009>", author } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, emoji: ["300000000000000002", "300000000000000009"],
      content: { msgtype: "m.text", body: ":typed: :other:", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } } });
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    const db = new DatabaseSync(path.join(w.data, "ooye.db"));
    const rows = db.prepare("SELECT emoji_id, name FROM emoji WHERE emoji_id IN ('300000000000000002', '300000000000000009') ORDER BY emoji_id").all().map((r) => ({ ...r }));
    db.close();
    assert.deepEqual(rows, [{ emoji_id: "300000000000000002", name: "wave" }], "the API's name; no row for another server's emoji");
    assert.ok(!w.discord.calls.some((x) => x.path.includes("300000000000000009")), "another server's emoji is never fetched");
  });
});

test("forum_relay_forget_one_matcher (the reviewer, round 5): a post's first message deleted on Discord — alone or in a bulk delete — forgets the POST's record too (its words, title and author), as a post's delete does; one matcher for all three", T, async () => {
  for (const how of ["single", "bulk", "thread"]) {
    await world(async (w) => {
      await w.pair();
      const c = await w.session();
      ready(c);
      const post = newPost(c, { title: `Secret title ${how}`, content: `secret words ${how}` });
      await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.kind === "post" && e.threadId === post));
      await new Promise((r) => setTimeout(r, 200));
      const before = readFileSync(path.join(w.data, "forum-relay.json"), "utf8");
      assert.ok(before.includes(`secret words ${how}`) && before.includes(`Secret title ${how}`), "vacuity: the post's words are in the file before");
      if (how === "single") c.send({ op: 0, s: 60, t: "MESSAGE_DELETE", d: { id: post, channel_id: post, guild_id: GUILD } });
      if (how === "bulk") c.send({ op: 0, s: 60, t: "MESSAGE_DELETE_BULK", d: { ids: [post], channel_id: post, guild_id: GUILD } });
      if (how === "thread") c.send({ op: 0, s: 60, t: "THREAD_DELETE", d: { id: post, parent_id: FORUM, guild_id: GUILD, type: 11 } });
      await until(() => relayState(w).events.some((e) => e.kind === "post" && e.threadId === post && e.forgotten === true));
      await new Promise((r) => setTimeout(r, 200));
      const after = readFileSync(path.join(w.data, "forum-relay.json"), "utf8");
      const where = Object.entries(JSON.parse(after)).filter(([, v]) => JSON.stringify(v).includes(`secret words ${how}`) || JSON.stringify(v).includes(`Secret title ${how}`)).map(([k]) => k);
      // The post itself still lives on Discord when only its first message went: the relay keeps the
      // POST's title in `threads` (the post's own, while it lives, to see a retitle); nothing else.
      assert.deepEqual(where, how === "thread" ? [] : where.filter((k) => k === "threads"), `${how}: the post's words and title are gone from the file`);
      if (how !== "thread") assert.ok(!JSON.stringify(JSON.parse(after).threads ?? {}).includes(`secret words ${how}`), "never its words");
      const rec = relayState(w).events.find((e) => e.kind === "post" && e.threadId === post);
      assert.equal(rec.author.id, null, `${how}: its author is gone`);
      // And it is never served again as it was.
      const served = (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.filter((e) => e.threadId === post && e.kind === "post");
      assert.ok(served.every((e) => e.title !== `Secret title ${how}`), `${how}: not served`);
    });
  }
});

test("forum_relay_lost_sends_have_their_own_list (the reviewer, round 5): a lost send's record is never pushed out by other answers — an older file's 3,500 writes and removals move to their own list (bounded at 3,000), and among 20,000+ creates the answered ones leave first", T, async () => {
  await world(async (w) => {
    await w.pair();
    const lost = (at) => ({ ok: false, outcome: "unsure", status: null, words: "x", sent: { op: "post", forum: FORUM, guild: GUILD, threadId: null, fp: "f".repeat(64), nameHash: "n".repeat(64), deadline: 15000, titleHash: "t".repeat(64), at } });
    const others = Array.from({ length: 3500 }, (_, i) => [i % 2 ? `m:in:msg:${i}` : `x:media:${i}`, { ok: true, eventId: `$e${i}` }]);
    const oks = Array.from({ length: 20_000 }, (_, i) => [`d:out:post:ok-${i}`, { ok: true, messageId: String(100000000000000000n + BigInt(i)), threadId: null }]);
    // Small first: an older file's single list is split on load — the creates' list holds creates only.
    await w.restart(() => {
      const file = path.join(w.data, "forum-relay.json");
      const st = JSON.parse(readFileSync(file, "utf8"));
      st.done = [["d:out:post:lost-S", lost(Date.now() - 60_000)], ["m:in:msg:s1", { ok: true, eventId: "$s1" }], ["x:media:s2", { mxc: "mxc://example.test/s2", eventId: "$s2", outcome: "gone" }]];
      delete st.doneOther;
      writeFileSync(file, JSON.stringify(st));
    });
    await ask(w.base, "/v1/forum/discord", { key: "out:post:lost-S", op: "answered" });
    await new Promise((r) => setTimeout(r, 1500));
    const small = relayState(w);
    assert.deepEqual(small.done.map(([k]) => k), ["d:out:post:lost-S"], "the creates' list: creates only");
    assert.deepEqual(small.doneOther.map(([k]) => k).sort(), ["m:in:msg:s1", "x:media:s2"]);
    await w.restart(() => {
      const file = path.join(w.data, "forum-relay.json");
      const st = JSON.parse(readFileSync(file, "utf8"));
      // The older shape: ONE list. The oldest record is a lost send; then 3,500 other answers, then
      // 20,000 answered creates, then a second lost send.
      st.done = [["d:out:post:lost-A", lost(Date.now() - 3_600_000)], ...others, ...oks, ["d:out:post:lost-B", lost(Date.now() - 60_000)]];
      delete st.doneOther;
      writeFileSync(file, JSON.stringify(st));
    });
    // The site asks for lost-B: its search runs and its answer is kept (20,002 creates: two leave).
    const a = await ask(w.base, "/v1/forum/discord", { key: "out:post:lost-B", op: "answered" });
    assert.notEqual(a.json.why, "noRecord", JSON.stringify(a.json));
    await new Promise((r) => setTimeout(r, 1500));
    const st = relayState(w);
    const done = new Map(st.done);
    assert.ok(done.has("d:out:post:lost-A"), "the oldest record, a lost send, is kept");
    assert.ok(done.has("d:out:post:lost-B"));
    assert.equal(done.size, 20_000, "the bound");
    assert.ok(!done.has("d:out:post:ok-0") && !done.has("d:out:post:ok-1"), "the two oldest ANSWERED creates left instead");
    assert.ok([...done.keys()].every((k) => k.startsWith("d:")), "only creates in the creates' list");
    assert.ok(Array.isArray(st.doneOther) && st.doneOther.length === 3500, "the other answers moved to their own list");
    // Asking for lost-A still finds its record (never "no record").
    const b = await ask(w.base, "/v1/forum/discord", { key: "out:post:lost-A", op: "answered" });
    assert.notEqual(b.json.why, "noRecord", JSON.stringify(b.json));
    // A new other answer: its list keeps its own bound (3,000), and the creates are untouched.
    await ask(w.base, "/v1/forum/media/delete", { key: "media:z", mxc: "mxc://example.test/nope", eventId: "$nope" });
    const c2 = await w.session();
    ready(c2);
    const post = newPost(c2);
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.threadId === post));
    const r = await ask(w.base, "/v1/forum/matrix", { key: `in:post:${post}`, op: "post", discordMessageId: post, content: { msgtype: "m.text", body: "x" } });
    assert.ok(r.json.ok || r.json.outcome, JSON.stringify(r.json));
    await new Promise((r2) => setTimeout(r2, 1500));
    const st2 = relayState(w);
    assert.ok(st2.doneOther.length <= 3000, `the other answers' bound: ${st2.doneOther.length}`);
    assert.ok(new Map(st2.done).has("d:out:post:lost-A"), "still kept");
  });
});

test("forum_relay_janitor_unknown_is_never_final (the reviewer, round 5): a janitor that cannot read or trust its accounts file answers 'off', which the relay never keeps — fixed, the same request deletes; a janitor that died (its socket left behind) is not offered and every removal is 'off'", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const f = await copiedFile(w, c, post, 1);
    const acc = path.join(w.dir, "janitor", "accounts.json");
    const good = readFileSync(acc, "utf8");
    writeFileSync(acc, JSON.stringify({ ...JSON.parse(good), as_token: "a".repeat(64) }));
    assert.deepEqual((await removeFile(w, { key: "media:u1", mxc: f.mxc, eventId: f.eventId })).json, { outcome: "off" });
    assert.ok(!(w.hs.state.adminCalls ?? []).some((x) => x.method === "DELETE"));
    writeFileSync(acc, good);
    assert.deepEqual((await removeFile(w, { key: "media:u1", mxc: f.mxc, eventId: f.eventId })).json, { outcome: "deleted" }, "the same key, now fixed: deleted");
    // The janitor dies hard: its socket stays on disk, nothing answers on it.
    const f2 = await copiedFile(w, c, post, 2);
    // A fresh view first (the relay re-reads after a removal): so the next ask goes straight to the
    // socket — the dead janitor is found by the refused connection itself.
    await statusOf(w);
    await new Promise((r) => setTimeout(r, 300));
    for (const j of w.janitors) j.kill("SIGKILL");
    await Promise.all(w.janitors.map((j) => (j.exitCode !== null || j.signalCode !== null ? null : new Promise((r) => j.once("exit", r)))));
    assert.ok(statSync(w.env.BB_JANITOR_SOCKET).isSocket(), "vacuity: the socket file is still there");
    assert.deepEqual((await removeFile(w, { key: "media:u2", mxc: f2.mxc, eventId: f2.eventId })).json, { outcome: "off" }, "nothing answers: off, never final");
    await until(async () => !(await statusOf(w)).features.includes("mediaDelete"));
    assert.deepEqual((await removeFile(w, { key: "media:u2", mxc: f2.mxc, eventId: f2.eventId })).json, { outcome: "off" }, "and again: never kept");
  });
});

test("forum_relay_reports_its_janitor (the second seat's T2): the relay's status carries the janitor's own view — ready, its cap, its outcomes — and whether its accounts are the bridge's own registration's; an accounts file written for another prefix shows as a mismatch", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const f = await copiedFile(w, c, post, 1);
    await removeFile(w, { key: "media:r1", mxc: f.mxc, eventId: f.eventId });
    let j;
    await until(async () => { j = (await statusOf(w)).janitor; return j && j.day.deleted === 1; });
    assert.deepEqual([j.ready, j.matches, j.accountsProblem, j.cap], [true, true, null, 30]);
    const acc = path.join(w.dir, "janitor", "accounts.json");
    const a = JSON.parse(readFileSync(acc, "utf8"));
    const server = a.ooye.server_name.replace(/\./g, "\\.");
    writeFileSync(acc, JSON.stringify({ ...a, namespaces: { users: [{ exclusive: true, regex: `@_other_.*:${server}` }] } }));
    await until(async () => (await statusOf(w)).janitor?.matches === false, 12_000);
    assert.equal((await statusOf(w)).janitor.accountsProblem, null, "a valid file, but not the bridge's accounts");
  });
});

test("forum_relay_forget_scrubs_every_list (commit review 2): a person's records of every kind in a post — the post, a comment, an edit, reactions added and taken back — and Discord deletes the post: the saved state holds their id nowhere but the bridge account's picture cache; every list of records in the file is one forget() reads", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const me = author.id;
    const cid = snow(Date.now() + 2000, 31);
    // Their comment has a file, with its name and their alt text: the relay's upload record keeps both.
    w.discord.state.cdn = { "/attachments/7/secretname.png": { bytes: PNG, type: "image/png" } };
    c.send({ op: 0, s: 40, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "mine", author,
      attachments: [{ id: "400000000000000777", filename: "secretname.png", size: PNG.length, content_type: "image/png", description: "my alt words", url: `${w.discordBase}/attachments/7/secretname.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    w.hs.state.sendStatus = 502;
    await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, files: ["400000000000000777"], content: { msgtype: "m.text", body: "mine", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } } });
    w.hs.state.sendStatus = 200;
    c.send({ op: 0, s: 41, t: "MESSAGE_UPDATE", d: { id: cid, channel_id: post, type: 0, content: "mine, edited", author } });
    c.send({ op: 0, s: 42, t: "MESSAGE_REACTION_ADD", d: { user_id: me, channel_id: post, message_id: cid, emoji: { id: null, name: "👍" }, member: { user: author } } });
    c.send({ op: 0, s: 43, t: "MESSAGE_REACTION_ADD", d: { user_id: me, channel_id: post, message_id: post, emoji: { id: null, name: "🎉" }, member: { user: author } } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.filter((e) => e.kind === "react").length >= 2);
    c.send({ op: 0, s: 44, t: "MESSAGE_REACTION_REMOVE", d: { user_id: me, channel_id: post, message_id: post, emoji: { id: null, name: "🎉" } } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json.events.some((e) => e.kind === "unreact"));
    await new Promise((r) => setTimeout(r, 200));
    const before = readFileSync(path.join(w.data, "forum-relay.json"), "utf8");
    assert.ok(before.includes(me), "vacuity: their id is in the file before");
    assert.ok(before.includes("secretname") && before.includes("my alt words"), "vacuity: their file's name and alt text are in the file before");
    c.send({ op: 0, s: 45, t: "THREAD_DELETE", d: { id: post, parent_id: FORUM, guild_id: GUILD, type: 11 } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.kind === "thread-delete"));
    await new Promise((r) => setTimeout(r, 200));
    const state = JSON.parse(readFileSync(path.join(w.data, "forum-relay.json"), "utf8"));
    const { avatars, ...rest } = state;
    void avatars;
    assert.ok(!JSON.stringify(rest).includes(me), "their id is nowhere in the saved records");
    assert.ok(!JSON.stringify(state).includes("secretname") && !JSON.stringify(state).includes("my alt words"), "nor their file's name or alt text");
    // Every key of the saved state is a declared one (STATE_KEYS): no list can live outside the registry.
    const { STATE_KEYS } = (await import("node:module")).createRequire(import.meta.url)("./ooye/forum.js");
    assert.deepEqual(Object.keys(state).filter((k) => !Object.hasOwn(STATE_KEYS, k)), []);
    // Every list of records the file holds (arrays of seq-numbered entries) is one forget() reads.
    const lists = Object.entries(state).filter(([, v]) => Array.isArray(v) && v.some((x) => x && typeof x === "object" && "seq" in x)).map(([k]) => k).sort();
    const { RECORD_LISTS } = (await import("node:module")).createRequire(import.meta.url)("./ooye/forum.js");
    const registered = RECORD_LISTS.map((l) => l.name);
    assert.ok(lists.length >= 1 && lists.every((k) => registered.includes(k)), `a list of records forget() does not read: ${lists.filter((k) => !registered.includes(k))}`);
    assert.ok(registered.every((k) => Array.isArray(state[k])), "each registered list is in the file");
  });
});

// ── Task 78, round 4 (the lead's decision; the reviewer's B1): the copied file's removal, behind the door ──
const ADMIN_TOKEN = "admintoken-" + "x".repeat(40);
/** The removal on: the real janitor beside the door, holding the token the stand-in homeserver knows. */
const mediaOn = async (w) => { w.hs.state.adminToken = ADMIN_TOKEN; await w.startJanitor(ADMIN_TOKEN); await until(async () => (await statusOf(w)).features.includes("mediaDelete")); };
const removeFile = (w, body) => ask(w.base, "/v1/forum/media/delete", body);
/** A Discord message with one file, written onto the site through the relay (its own record of it). */
async function copiedFile(w, c, post, n) {
  const cid = snow(Date.now() + 3000 + n, 60 + n);
  w.discord.state.cdn = { ...(w.discord.state.cdn ?? {}), [`/attachments/9/f${n}.png`]: { bytes: PNG, type: "image/png" } };
  c.send({ op: 0, s: 100 + n, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: `file ${n}`, author,
    attachments: [{ id: `40000000000000090${n}`, filename: `f${n}.png`, size: PNG.length, content_type: "image/png", url: `${w.discordBase}/attachments/9/f${n}.png` }] } });
  await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
  const a = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, files: [`40000000000000090${n}`],
    content: { msgtype: "m.text", body: `file ${n}`, "m.relates_to": { rel_type: "m.thread", event_id: "$root" } } });
  assert.equal(a.json.ok, true, JSON.stringify(a.json));
  const mxc = a.json.media[0].mxc;
  (w.hs.state.adminMedia ??= {})[mxc.split("/").pop()] = a.json.as;
  return { eventId: a.json.eventId, mxc, as: a.json.as };
}

test("forum_relay_media_delete (round 4): the door removes a file only when its own record wrote that file into that event as one of its own accounts, the event (read from the homeserver) was sent by that account and names the file, and the homeserver says that account uploaded it — with the media admin token from its own file, never the appservice's; a repeat does nothing twice; a file already gone is 'gone'", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const f1 = await copiedFile(w, c, post, 1);
    assert.ok((await statusOf(w)).features.includes("mediaDelete"), "offered once its token file is there");
    assert.deepEqual((await removeFile(w, { key: "media:1", mxc: f1.mxc, eventId: f1.eventId })).json, { outcome: "deleted" });
    const id = f1.mxc.split("/").pop();
    assert.deepEqual(w.hs.state.adminCalls.map((x) => [x.method, x.id, x.auth]), [["GET", id, `Bearer ${ADMIN_TOKEN}`], ["DELETE", id, `Bearer ${ADMIN_TOKEN}`]]);
    assert.ok(w.hs.calls.some((x) => x.method === "GET" && x.path.endsWith(`/event/${f1.eventId}`) && x.as === f1.as), "the event is read from the homeserver, as the account that sent it");
    assert.ok(!w.hs.calls.some((x) => x.path.startsWith("/_synapse/admin") && x.auth === `Bearer ${"a".repeat(64)}`), "the appservice token never goes to the admin API");
    assert.deepEqual((await removeFile(w, { key: "media:1", mxc: f1.mxc, eventId: f1.eventId })).json, { outcome: "deleted" }, "a repeat answers as the first");
    assert.equal(w.hs.state.adminCalls.filter((x) => x.method === "DELETE").length, 1, "and does nothing again");
    const f2 = await copiedFile(w, c, post, 2);
    delete w.hs.state.adminMedia[f2.mxc.split("/").pop()];
    assert.deepEqual((await removeFile(w, { key: "media:2", mxc: f2.mxc, eventId: f2.eventId })).json, { outcome: "gone" });
  });
});

test("forum_relay_media_delete_refuses (round 4, the reviewer's B1 sequence): whatever the request names — a file of an event the relay did not write, the bridge bot's emoji or a picture under a real mirrored event, a file another account uploaded, an event someone else sent or that names another file, a file on another server — nothing is deleted; a key reused for another file, a stale request, a request without the door's key are refused", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const f = await copiedFile(w, c, post, 1);
    const g = await copiedFile(w, c, post, 2);
    const h = await copiedFile(w, c, post, 3);
    const k = await copiedFile(w, c, post, 4);
    w.hs.state.adminMedia = { ...w.hs.state.adminMedia, emoji1: "@_ooye_bot:example.test", avatar1: "@_ooye_casey:example.test", chat1: "@_ooye_casey:example.test" };
    const cases = [
      ["an event the relay never wrote", { mxc: "mxc://example.test/chat1", eventId: "$someone-elses" }],
      ["the bot's emoji under a real mirrored event", { mxc: "mxc://example.test/emoji1", eventId: f.eventId }],
      ["a bridged chat attachment under a real mirrored event", { mxc: "mxc://example.test/chat1", eventId: f.eventId }],
      ["another server's file", { mxc: "mxc://elsewhere.test/x", eventId: f.eventId }],
    ];
    for (const [n, [why, b]] of cases.entries()) assert.deepEqual((await removeFile(w, { key: `media:case${n}`, ...b })).json, { outcome: "notOurs" }, why);
    // The homeserver says someone else uploaded it.
    w.hs.state.adminMedia[g.mxc.split("/").pop()] = "@robin:example.test";
    assert.deepEqual((await removeFile(w, { key: "media:g", mxc: g.mxc, eventId: g.eventId })).json, { outcome: "notOurs" }, "another uploader");
    // The event was sent by someone else, or names another file now.
    w.hs.state.sent.set(h.eventId, "@robin:example.test");
    assert.deepEqual((await removeFile(w, { key: "media:h", mxc: h.mxc, eventId: h.eventId })).json, { outcome: "notOurs" }, "another sender");
    w.hs.state.content.set(k.eventId, { ...w.hs.state.content.get(k.eventId), url: "mxc://example.test/other" });
    assert.deepEqual((await removeFile(w, { key: "media:k", mxc: k.mxc, eventId: k.eventId })).json, { outcome: "notOurs" }, "an event that names another file");
    // A REDACTED event (its content gone, so it no longer names any file): only the relay's own record
    // can say which file it held — another file the same account uploaded is never deleted under it.
    w.hs.state.content.set(f.eventId, {});
    assert.deepEqual((await removeFile(w, { key: "media:redacted", mxc: "mxc://example.test/chat1", eventId: f.eventId })).json, { outcome: "notOurs" }, "another file under a redacted event");
    assert.ok(!w.hs.state.adminCalls.some((x) => x.method === "DELETE"), "nothing deleted");
    assert.ok(!w.hs.state.adminCalls.some((x) => ["emoji1", "chat1", "avatar1"].includes(x.id) || x.server === "elsewhere.test"), "never even asked about");
    // A key used for another file; no door key. (No time window: a caller sets its own clock — S4.)
    assert.deepEqual((await removeFile(w, { key: "media:g", mxc: f.mxc, eventId: f.eventId })).json, { outcome: "refused" });
    const r = await fetch(`${w.base}/v1/forum/media/delete`, { method: "POST", headers: { Authorization: "Bearer wrong", "Content-Type": "application/json" }, body: JSON.stringify({ key: "media:x", mxc: f.mxc, eventId: f.eventId, at: Date.now() }) });
    assert.equal(r.status, 401);
    assert.ok(!w.hs.state.adminCalls.some((x) => x.method === "DELETE"));
  });
});

test("forum_relay_media_delete_off (round 5): without the janitor beside it the removal is off — not offered, nothing asked; the relay holds no admin token in its process or its files; a homeserver without the media query is 'unsupported', never 'deleted'", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const f = await copiedFile(w, c, post, 1);
    assert.ok(!(await statusOf(w)).features.includes("mediaDelete"));
    assert.deepEqual((await removeFile(w, { key: "media:o1", mxc: f.mxc, eventId: f.eventId })).json, { outcome: "off" });
    assert.equal((w.hs.state.adminCalls ?? []).length, 0);
    await mediaOn(w);
    await until(async () => (await statusOf(w)).features.includes("mediaDelete"));
    w.hs.state.adminUnsupported = true;
    assert.deepEqual((await removeFile(w, { key: "media:o3", mxc: f.mxc, eventId: f.eventId })).json, { outcome: "unsupported" });
    w.hs.state.adminUnsupported = false;
    // The bridge's own files hold no admin token.
    for (const dir of [w.config, w.data]) for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isFile()) assert.ok(!readFileSync(full).includes(ADMIN_TOKEN), `${name} holds the admin token`);
    }
  });
});

test("forum_relay_one_file_one_event (round 5, the reviewer's S1): a file the relay's record holds under TWO events — an edited state file can make a second write reuse another post's upload — is never deleted, under either event; and a reused upload must be this same account's", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const f1 = await copiedFile(w, c, post, 1);
    // An attacker with the bridge's data volume records the same file under a second event.
    const db = new DatabaseSync(path.join(w.data, "forum-files.db"));
    db.prepare("INSERT INTO written (event_id, mxc, mxid, room, at) VALUES (?, ?, ?, ?, ?)").run("$second", f1.mxc, f1.as, ROOM, Date.now());
    db.close();
    w.hs.state.sent.set("$second", f1.as);
    w.hs.state.content.set("$second", { url: f1.mxc });
    assert.deepEqual((await removeFile(w, { key: "media:s1", mxc: f1.mxc, eventId: f1.eventId })).json, { outcome: "notOurs" });
    assert.deepEqual((await removeFile(w, { key: "media:s2", mxc: f1.mxc, eventId: "$second" })).json, { outcome: "notOurs" });
    assert.ok(!(w.hs.state.adminCalls ?? []).some((x) => x.method === "DELETE"));
  });
});

test("forum_relay_files_record_or_retry (round 5, the reviewer's S3): a send begun is marked BEFORE it goes, so the sweep never removes an upload that may be live; if the record cannot be written, the write is 'unreachable' and nothing is sent", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const cid = snow(Date.now() + 3000, 88);
    w.discord.state.cdn = { "/attachments/9/m.png": { bytes: PNG, type: "image/png" } };
    c.send({ op: 0, s: 210, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "m", author, attachments: [{ id: "400000000000000888", filename: "m.png", size: PNG.length, content_type: "image/png", url: `${w.discordBase}/attachments/9/m.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    const op = { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, files: ["400000000000000888"], content: { msgtype: "m.text", body: "m", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } } };
    // The homeserver does not answer the send (it may or may not have made the event): the mark stays.
    w.hs.state.sendStatus = 502;
    assert.equal((await ask(w.base, "/v1/forum/matrix", op)).json.outcome, "unreachable");
    const db = new DatabaseSync(path.join(w.data, "forum-files.db"), { readOnly: true });
    const up = relayState(w).uploads.at(-1);
    assert.ok(db.prepare("SELECT 1 FROM attempted WHERE mxc = ?").get(up.mxc), "the send was marked before it went");
    db.close();
    assert.ok(!(w.hs.state.adminCalls ?? []).some((x) => x.method === "DELETE"), "never swept");
    // The retry is then refused outright: the first send may still have made an event, so the upload
    // keeps its mark and is never swept (only a file refused on its FIRST send may be).
    w.hs.state.adminMedia = Object.fromEntries(w.hs.state.uploads.map((u, i) => [`up${i + 1}`, u.as]));
    w.hs.state.sendStatus = 403;
    assert.equal((await ask(w.base, "/v1/forum/matrix", op)).json.outcome, "refused");
    assert.ok(!(w.hs.state.adminCalls ?? []).some((x) => x.method === "DELETE"), "a file sent once is never swept on a later refusal");
    const db1 = new DatabaseSync(path.join(w.data, "forum-files.db"), { readOnly: true });
    assert.ok(db1.prepare("SELECT 1 FROM attempted WHERE mxc = ?").get(up.mxc), "its mark stays");
    db1.close();
    // A record that cannot be written (the database read-only): the write is unreachable, nothing is sent.
    w.hs.state.sendStatus = 200;
    chmodSync(path.join(w.data, "forum-files.db"), 0o444);
    const sends = w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).length;
    const cid2 = snow(Date.now() + 4000, 89);
    c.send({ op: 0, s: 211, t: "MESSAGE_CREATE", d: { id: cid2, channel_id: post, type: 0, content: "n", author, attachments: [{ id: "400000000000000889", filename: "m.png", size: PNG.length, content_type: "image/png", url: `${w.discordBase}/attachments/9/m.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid2));
    await w.restart();
    const r = await ask(w.base, "/v1/forum/matrix", { ...op, key: `in:msg:${cid2}`, discordMessageId: cid2, files: ["400000000000000889"] });
    assert.equal(r.json.outcome, "unreachable", JSON.stringify(r.json));
    assert.equal(w.hs.calls.filter((x) => x.path.includes("/send/m.room.message/")).length, sends, "nothing sent without its record");
    chmodSync(path.join(w.data, "forum-files.db"), 0o644);
    await w.restart();
    // The mark is written but the record of the event it made is NOT (the database refuses that one
    // insert): the write is "unreachable", never "ok" — the site retries, the upload stays marked and
    // is never swept, and the retry (the same transaction id, the same event) records it.
    const cid3 = snow(Date.now() + 5000, 90);
    const c2 = await w.session();
    ready(c2);
    c2.send({ op: 0, s: 212, t: "MESSAGE_CREATE", d: { id: cid3, channel_id: post, type: 0, content: "o", author, attachments: [{ id: "400000000000000890", filename: "m.png", size: PNG.length, content_type: "image/png", url: `${w.discordBase}/attachments/9/m.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid3));
    const tdb = new DatabaseSync(path.join(w.data, "forum-files.db"));
    tdb.exec("CREATE TRIGGER t78_no_written BEFORE INSERT ON written BEGIN SELECT RAISE(ABORT, 'refused by the test'); END;");
    tdb.close();
    const op3 = { ...op, key: `in:msg:${cid3}`, discordMessageId: cid3, files: ["400000000000000890"] };
    const r3 = await ask(w.base, "/v1/forum/matrix", op3);
    assert.equal(r3.json.outcome, "unreachable", JSON.stringify(r3.json));
    assert.match(w.out(), /could not record a file it wrote/, "it was the record that failed, not the mark");
    assert.ok(!(w.hs.state.adminCalls ?? []).some((x) => x.method === "DELETE"), "never swept");
    const tdb2 = new DatabaseSync(path.join(w.data, "forum-files.db"));
    tdb2.exec("DROP TRIGGER t78_no_written");
    tdb2.close();
    const again = await ask(w.base, "/v1/forum/matrix", op3);
    assert.equal(again.json.ok, true, JSON.stringify(again.json));
    const rdb = new DatabaseSync(path.join(w.data, "forum-files.db"), { readOnly: true });
    assert.ok(rdb.prepare("SELECT 1 FROM written WHERE event_id = ?").get(again.json.eventId), "the retry recorded it");
    rdb.close();
  });
});

test("forum_relay_reused_upload_is_this_accounts (round 5, the reviewer's S1): an upload kept for a retry is reused only by the account that made it — a state file edited to hand another account's (or another) file to this write is not reused; a fresh upload is made", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    const cid = snow(Date.now() + 3000, 91);
    w.discord.state.cdn = { "/attachments/9/r.png": { bytes: PNG, type: "image/png" } };
    c.send({ op: 0, s: 220, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "r", author, attachments: [{ id: "400000000000000991", filename: "r.png", size: PNG.length, content_type: "image/png", url: `${w.discordBase}/attachments/9/r.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    const op = { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, files: ["400000000000000991"], content: { msgtype: "m.text", body: "r", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } } };
    w.hs.state.sendStatus = 502;
    assert.equal((await ask(w.base, "/v1/forum/matrix", op)).json.outcome, "unreachable");
    const made = w.hs.state.uploads.length;
    const PLANTED = "mxc://example.test/planted";
    // Someone with the bridge's data volume rewrites the kept upload: another account's, another file.
    await w.restart(() => {
      const file = path.join(w.data, "forum-relay.json");
      const s = JSON.parse(readFileSync(file, "utf8"));
      const u = s.uploads.find((x) => x.key === op.key);
      assert.ok(u, "the upload was kept for the retry");
      u.as = "@_ooye_someone_else:example.test";
      u.mxc = PLANTED;
      writeFileSync(file, JSON.stringify(s));
    });
    w.hs.state.sendStatus = 200;
    const r = await ask(w.base, "/v1/forum/matrix", op);
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.notEqual(r.json.media?.[0]?.mxc, PLANTED, "the planted file is not written into this event");
    assert.equal(w.hs.state.uploads.length, made + 1, "a fresh upload, as this account");
    assert.equal(w.hs.state.uploads.at(-1).as, r.json.as);
  });
});

test("forum_relay_drops_unheld_uploads (round 4): a Discord file uploaded for a message whose write the homeserver then refuses for good is removed by the relay itself, on its own record of having just uploaded it as that account — never on anyone's later word", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    await mediaOn(w);
    const cid = snow(Date.now() + 3000, 77);
    w.discord.state.cdn = { "/attachments/9/z.png": { bytes: PNG, type: "image/png" } };
    c.send({ op: 0, s: 200, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "z", author, attachments: [{ id: "400000000000000999", filename: "z.png", size: PNG.length, content_type: "image/png", url: `${w.discordBase}/attachments/9/z.png` }] } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.messageId === cid));
    w.hs.state.sendStatus = 403;
    w.hs.state.adminMedia = { up1: "@_ooye_casey.two:example.test" };
    const a = await ask(w.base, "/v1/forum/matrix", { key: `in:msg:${cid}`, op: "comment", discordMessageId: cid, files: ["400000000000000999"], content: { msgtype: "m.text", body: "z", "m.relates_to": { rel_type: "m.thread", event_id: "$root" } } });
    assert.equal(a.json.outcome, "refused");
    const up = w.hs.state.uploads.at(-1);
    assert.ok(w.hs.state.adminCalls.some((x) => x.method === "DELETE"), `its own upload is removed (uploaded as ${up.as})`);
  });
});

test("forum_relay_events_for_older_sites (round 4, the reviewer's B2): a site that does not ask for reactions never gets one, a message Discord deleted is never served, and every page says its last seq — so no run of events a site cannot read is a wall", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    let s = 300;
    for (let i = 0; i < 250; i++) {
      const u = { id: String(200000000000300000n + BigInt(i)), username: `r${i}`, global_name: null, discriminator: "0", avatar: null };
      c.send({ op: 0, s: s++, t: "MESSAGE_REACTION_ADD", d: { user_id: u.id, channel_id: post, message_id: post, emoji: { id: null, name: "🔥" }, member: { user: u } } });
    }
    const cid = snow(Date.now() + 5000, 99);
    c.send({ op: 0, s: s++, t: "MESSAGE_CREATE", d: { id: cid, channel_id: post, type: 0, content: "after the raid", author } });
    await until(async () => (await statusOf(w)).head >= 252);
    // An older site's read: no reactions, and the comment after 250 of them on its first page.
    const old = (await ask(w.base, "/v1/forum/events?after=0")).json;
    assert.ok(old.events.every((e) => !["react", "unreact", "unreact-all"].includes(e.kind)));
    assert.ok(old.events.some((e) => e.messageId === cid), "the comment is there for an older site");
    // A new site asks for them, and moves to each page's last seq.
    const p1 = (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json;
    assert.equal(p1.events.length, 200);
    assert.equal(p1.last, p1.events.at(-1).seq);
    // Discord deletes the comment: a newer site is never served it again (it moves by `last`)…
    c.send({ op: 0, s: s++, t: "MESSAGE_DELETE", d: { id: cid, channel_id: post } });
    await until(async () => (await ask(w.base, "/v1/forum/events?after=0")).json.events.some((e) => e.kind === "delete" && e.messageId === cid));
    const fresh = (await ask(w.base, "/v1/forum/events?after=0&reactions=1")).json;
    assert.ok(!fresh.events.some((e) => e.kind === "comment" && e.messageId === cid), "the deleted comment is not served to a newer site");
    // …while an older site is served it scrubbed, with an author its door can read, so its cursor moves.
    const old2 = (await ask(w.base, "/v1/forum/events?after=0")).json;
    const scrubbed = old2.events.find((e) => e.kind === "comment" && e.messageId === cid);
    assert.ok(scrubbed && scrubbed.content === "" && /^\d{17,20}$/.test(scrubbed.author.id) && scrubbed.author.id !== author.id, JSON.stringify(scrubbed));
  });
});

test("forum_relay_older_site_never_stalls (round 5, the reviewer's B1): the site falls 200+ events behind, Discord's mods bulk-delete those messages — an older site (no reactions asked) is still served every one of them, scrubbed, each with an author its door reads, so its cursor moves past them", T, async () => {
  await world(async (w) => {
    await w.pair();
    const c = await w.session();
    ready(c);
    const post = newPost(c);
    let s = 400;
    const ids = [];
    for (let i = 0; i < 220; i++) { const id = snow(Date.now() + 6000 + i, 500 + i); ids.push(id); c.send({ op: 0, s: s++, t: "MESSAGE_CREATE", d: { id, channel_id: post, type: 0, content: `c${i}`, author } }); }
    await until(async () => (await statusOf(w)).head >= 221);
    c.send({ op: 0, s: s++, t: "MESSAGE_DELETE_BULK", d: { ids: ids.slice(0, 100), channel_id: post } });
    c.send({ op: 0, s: s++, t: "MESSAGE_DELETE_BULK", d: { ids: ids.slice(100, 200), channel_id: post } });
    await until(async () => (await statusOf(w)).head >= 421);
    const first = (await ask(w.base, "/v1/forum/events?after=1")).json;
    assert.equal(first.events.length, 200, "a whole page");
    assert.ok(first.events.every((e) => e.kind !== "comment" || /^\d{17,20}$/.test(e.author?.id ?? "")), "every comment has an author an older door reads");
    assert.ok(first.events.every((e) => e.kind !== "comment" || e.content === "" || !ids.slice(0, 200).includes(e.messageId)), "the deleted ones scrubbed");
    assert.ok(first.events.at(-1).seq > 1, "the page moves the cursor");
  });
});
