// The bridge's door: what the bundle's host does inside this container (links.js, link.js), offered
// over HTTP to a site whose Discord bridge runs on ANOTHER machine, where no host can reach in.
// It opens only when the bridge's settings folder holds `door.key` (the bundle never writes one,
// so a bundle's bridge has no door); every request must carry that key as a bearer token.
//
//   GET  /v1/state  {v, state, bot, userPatterns}: the entrypoint's word, the bridge's bot and its
//                   user namespace, from the registration (never a token of it)
//   GET  /v1/links  what the bridge has linked: links.js dump, as is
//   GET  /v1/sims?ids=A,B  the bridge's Matrix account for each of these Discord users (links.js
//                   sims): at most 100 ids of 17 to 20 digits; an account outside the bridge's own
//                   namespace on its own server is left out. Read only (task 70: the bridged
//                   account of a person who linked their Discord account on the site)
//   POST /v1/call   {action, mxid, args}: link.js <action> <mxid> <args…>, its JSON line as is
//                   {action: "activate", args: [server]}: links.js activate <server> → {ok, links}
//   The forum mirror's relay (forum.js), in this process:
//   GET  /v1/forum                  its state: the pairing it holds, its Discord session, its event head
//   POST /v1/forum/config           {channelId, guildId, roomId, hubId, on}: the pairing (the site's setting)
//   GET  /v1/forum/events?after=N   what Discord said in the forum since event N
//   POST /v1/forum/discord          a post, comment, edit or delete to send to the forum on Discord
//   POST /v1/forum/matrix           a Discord post or comment (or its edit / removal) to write into the room
//   GET  /v1/forum/channels?guild=G the server's forum channels the bot can see, with their tags
//
// The as_token never leaves the container: link.js seals each page session here, as for the host.
// One call at a time (the bridge's API and its database are not for a crowd); a short queue, then
// "busy". Every answer is JSON; a failure is one of a few fixed sentences. The log line names the
// path and the status only. `node door.js` runs it alone (the tests); the entrypoint requires it.
// BB_DOOR_PORT / BB_DOOR_HOST move where it listens (default 0.0.0.0:6694).
"use strict"
const http = require("http")
const fs = require("fs")
const path = require("path")
const crypto = require("crypto")
const { spawn } = require("child_process")

const GUILD = /^\d{17,20}$/
const ROOM = /^![A-Za-z0-9._~+/=:-]{1,255}$/
const MXID = /^@[a-z0-9._=/+-]{1,255}:[A-Za-z0-9.:-]{1,255}$/
const ACTIONS = { "link-space": [GUILD, ROOM], privacy: [GUILD], link: [GUILD, ROOM, GUILD], unlink: [GUILD, GUILD], "unlink-space": [GUILD] }
const MAX_SIMS = 100
const MAX_BODY = 4096
const FORUM_BODY = 65_536
const FORUM_ROUTES = { "/v1/forum": "GET", "/v1/forum/config": "POST", "/v1/forum/events": "GET", "/v1/forum/discord": "POST", "/v1/forum/matrix": "POST", "/v1/forum/channels": "GET",
  // Task 78: the removal of a file the bridge copied from Discord, by the relay beside the homeserver.
  "/v1/forum/media/delete": "POST" }
const MAX_OUT = 1_048_576
const CHILD_MS = 45_000
const QUEUE_MAX = 4
const KEY_MIN = 32
const KEY_MAX = 512
const STATE_WORDS = /^(waiting-settings|waiting-storage|setup|running|retrying)$/

/** The key, or why the door stays shut. */
function readKey(file) {
  let text
  try { text = fs.readFileSync(file, "utf8") } catch { return { error: `no key at ${file}` } }
  const key = text.trim()
  if (key.length < KEY_MIN || key.length > KEY_MAX || !/^[\x21-\x7e]+$/.test(key)) return { error: `the key in ${file} is not ${KEY_MIN} to ${KEY_MAX} plain characters` }
  return { key }
}

function registration(config) {
  try { return JSON.parse(fs.readFileSync(path.join(config, "registration.yaml"), "utf8")) } catch { return null }
}

/** The bridge's bot and its user namespace (the registration's own regexes, unchanged). */
function accounts(reg) {
  const server = reg?.ooye?.server_name
  const local = reg?.sender_localpart
  const bot = typeof server === "string" && typeof local === "string" && MXID.test(`@${local}:${server}`) ? `@${local}:${server}` : null
  const users = Array.isArray(reg?.namespaces?.users) ? reg.namespaces.users : []
  const userPatterns = users.map((u) => u?.regex).filter((r) => typeof r === "string" && r.length > 0 && r.length <= 300).slice(0, 4)
  return { bot, userPatterns, server: typeof server === "string" ? server : null }
}

/** Whether the bridge's registration FILE reserves its account names: every user namespace it declares
 *  is exclusive. The file's word, not proof the homeserver loaded it. The site's signed-out forum media
 *  relies on it, and fails closed without it (web/app/lib/bridgeNamespace.ts). */
function usersExclusive(reg) {
  const users = Array.isArray(reg?.namespaces?.users) ? reg.namespaces.users : []
  return users.length > 0 && users.every((u) => u?.exclusive === true)
}

/** One of this folder's scripts, run to its end: its last stdout line, or null (no answer in time, too long, failed). */
function run(script, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", path.join(__dirname, script), ...args], { cwd, stdio: ["ignore", "pipe", "ignore"] })
    let out = ""
    let over = false
    const timer = setTimeout(() => child.kill("SIGKILL"), CHILD_MS)
    child.stdout.on("data", (c) => {
      if (over) return
      out += c
      if (out.length > MAX_OUT) { over = true; child.kill("SIGKILL") }
    })
    child.on("error", () => {})
    child.on("close", (code) => {
      clearTimeout(timer)
      if (over || code !== 0) return resolve(null)
      resolve(out.trim().split("\n").at(-1) ?? null)
    })
  })
}

const sha = (s) => crypto.createHash("sha256").update(s).digest()

/** The request's body, its bytes collected and decoded once (a character split across two chunks
 *  stays whole), or null when it is over `max` bytes. */
async function bodyOf(req, max) {
  const parts = []
  let size = 0
  let big = false
  for await (const c of req) { if (big) continue; size += c.length; if (size > max) big = true; else parts.push(c) }
  return big ? null : Buffer.concat(parts).toString("utf8")
}

function startDoor({ config, data, stateFile, port = Number(process.env.BB_DOOR_PORT ?? 6694), host = process.env.BB_DOOR_HOST || "0.0.0.0", log = (m) => console.log(`[door] ${m}`), forum }) {
  const got = readKey(path.join(config, "door.key"))
  if (got.error) { log(`off: ${got.error}`); return null }
  // The forum relay lives as long as the door: it is only reachable through it.
  const relay = forum ?? require("./forum.js").createForumRelay({ config, data })
  relay.start()
  const want = sha(`Bearer ${got.key}`)
  let pending = 0
  let chain = Promise.resolve()
  /** One job at a time, in order; null when the queue is full. */
  const queued = (job) => {
    if (pending >= QUEUE_MAX) return null
    pending++
    const p = chain.then(job, job)
    chain = p.catch(() => {}).finally(() => { pending-- })
    return p
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      res.end(typeof body === "string" ? body : JSON.stringify(body))
      log(`${req.method} ${url} ${status}`)
    }
    const [url, query = ""] = (req.url || "").split("?")
    const auth = req.headers.authorization
    if (typeof auth !== "string" || !crypto.timingSafeEqual(sha(auth), want)) { req.resume(); return send(401, { error: "unauthorized" }) }
    if (Object.hasOwn(FORUM_ROUTES, url)) {
      if (req.method !== FORUM_ROUTES[url]) { req.resume(); return send(405, { error: "method not allowed" }) }
      const params = new URLSearchParams(query)
      if (url === "/v1/forum") return send(200, relay.status())
      if (url === "/v1/forum/events") {
        const after = /^\d{1,12}$/.test(params.get("after") ?? "") ? Number(params.get("after")) : 0
        // Reactions only to a site that asks (an older site never parses them: B2).
        return send(200, relay.events(after, { reactions: params.get("reactions") === "1" }))
      }
      if (url === "/v1/forum/channels") {
        const list = await relay.channels(params.get("guild"))
        return list ? send(200, { channels: list }) : send(503, { error: "Discord did not list the server's channels" })
      }
      const raw = await bodyOf(req, FORUM_BODY)
      if (raw === null) return send(413, { error: "too large" })
      let body
      try { body = JSON.parse(raw) } catch { return send(400, { error: "not JSON" }) }
      if (!body || typeof body !== "object" || Array.isArray(body)) return send(400, { error: "not a request" })
      try {
        if (url === "/v1/forum/config") return send(200, await relay.configure(body))
        if (url === "/v1/forum/discord") return send(200, await relay.discord(body))
        if (url === "/v1/forum/media/delete") return send(200, await relay.mediaDelete(body))
        return send(200, await relay.matrix(body))
      } catch {
        return send(503, { error: "the forum relay could not do it" })
      }
    }
    const route = { "/v1/state": "GET", "/v1/links": "GET", "/v1/sims": "GET", "/v1/call": "POST" }[url]
    if (!route) { req.resume(); return send(404, { error: "not found" }) }
    if (req.method !== route) { req.resume(); return send(405, { error: "method not allowed" }) }

    if (url === "/v1/state") {
      let word = "unknown"
      try { const w = fs.readFileSync(stateFile, "utf8").trim(); if (STATE_WORDS.test(w)) word = w } catch { /* not started yet */ }
      const reg = registration(config)
      const a = accounts(reg)
      return send(200, { v: 1, state: word, bot: a.bot, userPatterns: a.userPatterns, usersExclusive: usersExclusive(reg) })
    }
    if (url === "/v1/links") {
      const job = queued(() => run("links.js", ["dump"], data))
      if (!job) return send(429, { error: "busy" })
      const line = await job
      return line && line.startsWith('{"v":1,') ? send(200, line) : send(503, { error: "the bridge's links could not be read" })
    }
    if (url === "/v1/sims") {
      const ids = [...new Set((new URLSearchParams(query).get("ids") ?? "").split(","))]
      if (!ids.length || ids.length > MAX_SIMS || !ids.every((id) => GUILD.test(id))) return send(400, { error: `1 to ${MAX_SIMS} Discord user ids, each 17 to 20 digits` })
      const a = accounts(registration(config))
      const job = queued(() => run("links.js", ["sims", ...ids], data))
      if (!job) return send(429, { error: "busy" })
      const line = await job
      let got = null
      try { got = line ? JSON.parse(line) : null } catch { /* said below */ }
      if (got?.v !== 1 || !Array.isArray(got.sims) || !a.server) return send(503, { error: "the bridge's accounts could not be read" })
      // Only the bridge's own accounts: on its server, inside the namespace its registration claims.
      const own = a.userPatterns.map((r) => { try { return new RegExp(`^(?:${r})$`) } catch { return null } }).filter(Boolean)
      const sims = got.sims
        .filter((x) => typeof x?.userId === "string" && ids.includes(x.userId) && typeof x.mxid === "string"
          && MXID.test(x.mxid) && x.mxid.endsWith(`:${a.server}`) && own.some((re) => re.test(x.mxid)))
        .map((x) => ({ userId: x.userId, mxid: x.mxid }))
      return send(200, { v: 1, sims })
    }

    const raw = await bodyOf(req, MAX_BODY)
    if (raw === null) return send(413, { error: "too large" })
    let body
    try { body = JSON.parse(raw) } catch { return send(400, { error: "not JSON" }) }
    if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.args)) return send(400, { error: "not a call" })
    const { action, args, mxid } = body
    if (action === "activate") {
      if (args.length !== 1 || typeof args[0] !== "string" || !GUILD.test(args[0])) return send(400, { error: "a Discord server id is 17 to 20 digits" })
      const job = queued(() => run("links.js", ["activate", args[0]], data))
      if (!job) return send(429, { error: "busy" })
      const line = await job
      let links = null
      try { links = line ? JSON.parse(line) : null } catch { /* said below */ }
      return links?.v === 1 ? send(200, { ok: true, links }) : send(503, { error: "the bridge's database could not be written" })
    }
    const shape = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null
    if (!shape) return send(400, { error: "not a call the door makes" })
    if (args.length !== shape.length || !shape.every((re, i) => typeof args[i] === "string" && re.test(args[i]))) return send(400, { error: "the ids are not in their shape" })
    const hsName = accounts(registration(config)).server
    if (typeof mxid !== "string" || !MXID.test(mxid) || !hsName || !mxid.endsWith(`:${hsName}`)) return send(400, { error: "not an account of this bridge's server" })
    const job = queued(() => run("link.js", [action, mxid, ...args], data))
    if (!job) return send(429, { error: "busy" })
    const line = await job
    let answer = null
    try { answer = line ? JSON.parse(line) : null } catch { /* said below */ }
    if (!answer || typeof answer.ok !== "boolean") return send(503, { error: "the bridge call could not be made" })
    const out = { ok: answer.ok, status: answer.status ?? null, data: typeof answer.data === "string" ? answer.data : "" }
    if (answer.previews === "off" || answer.previews === "unchanged") out.previews = answer.previews
    return send(200, out)
  })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  server.on("error", (e) => log(`stopped: ${e.code || "it could not listen"}`))
  server.on("close", () => relay.stop())
  server.listen(port, host, () => log(`listening on ${server.address().port}`))
  return server
}

module.exports = { startDoor, usersExclusive, accounts, registration }

if (require.main === module) {
  const config = process.env.BB_OOYE_CONFIG || "/config"
  const door = startDoor({ config, data: process.cwd(), stateFile: process.env.BB_OOYE_STATE_FILE || "/tmp/bridge-state" })
  if (!door) process.exit(0)
  const stop = () => { door.close(() => process.exit(0)); door.closeAllConnections() }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}
