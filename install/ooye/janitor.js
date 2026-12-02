// The media janitor (task 78 round 5, the lead's decision; the second seat's shape A): the ONE program
// that holds the homeserver admin token the forum mirror needs, so that the Discord bridge's own
// process — the Discord gateway, message and image conversion, all its dependencies — never can.
//
// Its own program, its own start command, its own user (uid 1001 in the bundle's image; its own
// container on a hand-run install). It listens on a unix socket only (BB_JANITOR_SOCKET), in a folder the
// bridge's group may enter and nothing else may; it takes no URL, path or method from anyone.
//
// Its whole interface: POST {mxc, uploader} → { outcome: deleted · gone · notOurs · limited ·
// unreachable · off }. "notOurs" ONLY when the homeserver itself names another uploader; anything the
// janitor cannot read or trust (its accounts file, a name it does not hold) is "off" with its reason,
// which nobody keeps as a final answer. It deletes only when, checked by ITSELF:
//   1. the file is on THIS homeserver (an address on another server is never even asked about);
//   2. the expected uploader is one of the Discord bridge's OWN accounts — the registration's
//      exclusive user namespace, read by the door's own functions (door.js accounts / usersExclusive:
//      the one definition) — and never the bridge's bot (its uploads are the bridge's emoji, avatars
//      and stickers, never the mirror's). The janitor is NOT given the registration: that file holds
//      the bridge's application-service token, a power over every bridge account far beyond this
//      one. It reads `accounts.json` in its own folder (BB_JANITOR_CONFIG): the registration's bot
//      name, user namespace and server name ONLY (install/matrix/render.sh
//      mx_render_janitor_accounts on the bundle; derived from the bridge's own registration file on a
//      hand-run install). The file is refused whole, with its reason, when it carries anything else
//      (a token), when anyone but its owner may write it, when its owner is neither this user nor
//      root, or when its namespace is broader than one prefix on this server (`@<prefix>.*:<server>`:
//      a `.*` there would turn "the bridge's uploads" into "any local file whose uploader the
//      caller names");
//   3. the homeserver's own word on who uploaded it (GET /_synapse/admin/v1/media/<server>/<id>,
//      media_info.user_id) is that same account.
// Then it deletes (DELETE on the same path). The bridge's relay checks the rest before it asks (its
// own record of writing the file into an event, and the event itself). A break-in to the bridge can
// therefore ask for the removal of files a bridge account uploaded, and nothing else — and that is
// bounded too: BB_JANITOR_HOURLY_MAX removals an hour (default 30), with a loud log line when the cap
// is hit. Every process in the bridge's container can reach the socket, so a break-in to the bridge
// itself can skip the relay's checks: what reaches a person is the janitor's read-only `GET /status`
// (its accounts, the cap and when it was last hit, the last hour's and day's outcomes), which the
// relay reports in its status, the site shows on its Forum card and its Doctor, and a cap hit pushes
// to the operator's alert topic.
//
// The token: BB_JANITOR_TOKEN_FILE (default media-admin.token in its folder), read at EACH use, never
// cached, never logged, and refused unless the file is owned by this process's own user and closed to
// everyone else (mode 0400 or 0600).
// The admin address: BB_SYNAPSE_ADMIN_URL, which must be inside the machine (loopback, a private
// address or a service name — never the public route). Any of them missing: every answer is "off",
// and nothing is deleted (fail closed). Log lines carry outcomes only — never an address, never a token.
"use strict"
const fs = require("node:fs")
const http = require("node:http")
const path = require("node:path")
const { accounts, usersExclusive } = require("./door.js")
const media = require("./forum-media.js")

const MXC = /^mxc:\/\/([^/\s]+)\/([A-Za-z0-9_-]{1,255})$/
const MXID = /^@[^\s:]{1,255}:[^\s]{1,255}$/
const BODY_MAX = 4096
const ASK_MS = 15_000

/** The admin address, only when it is inside the machine. */
function insideOrigin(raw) {
  let u
  try { u = new URL(raw ?? "") } catch { return null }
  const h = u.hostname.replace(/^\[|\]$/g, "")
  const inside = h === "localhost" || h === "::1" || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^[a-z][a-z0-9-]*$/i.test(h)
  return (u.protocol === "http:" || u.protocol === "https:") && inside && !u.username && !u.password ? u.origin : null
}

/** The bridge's accounts as the janitor may know them: `accounts.json`, holding the registration's
 *  sender_localpart, namespaces.users and ooye.server_name and NOTHING else. Read at each use.
 *  → { accounts } or { problem } (the reason, in words; never the file's content). */
const ACCOUNT_KEYS = { "": ["sender_localpart", "namespaces", "ooye"], namespaces: ["users"], ooye: ["server_name"] }
const SERVER_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?$/
const LOCALPART = /^[a-z0-9._=/-]{1,64}$/
/** The one namespace shape: `@<prefix>.*:<this server>` (anchors optional), the prefix a literal
 *  (letters, digits, _ = / -, and dots written `\.`), at least one character. */
const NAMESPACE = /^\^?@((?:[a-z0-9_=/-]|\\\.){1,64})\.\*:(.+?)\$?$/
function checkAccounts(dir, uid = process.getuid?.()) {
  const file = path.join(dir, "accounts.json")
  let st
  try { st = fs.statSync(file) } catch { return { problem: "no accounts file" } }
  if (!st.isFile()) return { problem: "the accounts file is not a file" }
  // Its owner is this user (the bundle's render) or root (a role that writes it 0444); nobody else
  // may write it — the one way to widen the namespace is to edit this file.
  if (typeof uid === "number" && st.uid !== uid && st.uid !== 0) return { problem: "the accounts file belongs to another user" }
  if ((st.mode & 0o022) !== 0) return { problem: "the accounts file may be written by others (group or world)" }
  let j
  try { j = JSON.parse(fs.readFileSync(file, "utf8")) } catch { return { problem: "the accounts file is not JSON" } }
  const only = (o, keys) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k))
  if (!only(j, ACCOUNT_KEYS[""]) || !only(j.namespaces, ACCOUNT_KEYS.namespaces) || !only(j.ooye, ACCOUNT_KEYS.ooye)) return { problem: "the accounts file carries more than the bridge's bot, namespace and server name" }
  const users = Array.isArray(j.namespaces.users) ? j.namespaces.users : []
  if (!users.length || users.length > 4 || !users.every((u) => only(u, ["regex", "exclusive"]))) return { problem: "the accounts file's namespace is missing or carries more than its pattern" }
  const server = j.ooye.server_name
  if (typeof server !== "string" || !SERVER_NAME.test(server)) return { problem: "the accounts file names no server" }
  if (typeof j.sender_localpart !== "string" || !LOCALPART.test(j.sender_localpart)) return { problem: "the accounts file names no bot" }
  const escaped = server.replace(/\./g, "\\.")
  for (const u of users) {
    if (u.exclusive !== true) return { problem: "the accounts file's namespace is not exclusive" }
    const m = typeof u.regex === "string" ? NAMESPACE.exec(u.regex) : null
    if (!m) return { problem: "the accounts file's namespace is not one prefix (@<prefix>.*:<server>)" }
    // OOYE's own generated registration writes the server name unescaped (`@_ooye_.*:example.com`,
    // src/matrix/read-registration.js); the bundle's render escapes it. Either names this server
    // only, because every account is also checked to end in `:<server>` exactly (mayAct).
    if (m[2] !== escaped && m[2] !== server) return { problem: "the accounts file's namespace is not on its own server" }
  }
  return { accounts: j }
}
/** checkAccounts' accounts, or null. */
function readAccounts(dir, uid) { return checkAccounts(dir, uid).accounts ?? null }

/** The token, read now — or null when the file is missing, malformed, not this user's, or open to anyone else. */
function readToken(file, uid = process.getuid?.()) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || (typeof uid === "number" && st.uid !== uid) || (st.mode & 0o077) !== 0) return null
    const t = fs.readFileSync(file, "utf8").trim()
    return /^[\x21-\x7e]{20,512}$/.test(t) ? t : null
  } catch { return null }
}

const HOURLY_MAX_DEFAULT = 30
const OUTCOMES = ["deleted", "gone", "notOurs", "limited", "notAllowed", "unsupported", "unreachable", "off"]

function createJanitor({ configDir, tokenFile, adminUrl, hourlyMax = HOURLY_MAX_DEFAULT, fetchImpl = fetch, now = Date.now, log = (m) => console.log(`[janitor] ${m}`) }) {
  const origin = insideOrigin(adminUrl)
  const recent = []
  /** Every answer of the last day, by time and outcome (for /status; nothing else is kept). */
  const answers = []
  let capHitAt = null
  let lastProblem = null
  let capLogged = 0
  /** Is this file and this account one it may act on, by its accounts file? → { ok } or { why }.
   *  Every "no" here is the janitor's OWN reading (its file may be missing, refused or out of date),
   *  never the homeserver's word: it answers "off" with the reason, which the relay never keeps and
   *  the site tries again (the reviewer, round 5: an unknown is never a final answer). */
  const mayAct = (server, mxid) => {
    const c = checkAccounts(configDir)
    // A refused file is said once in the log (its reason, never its content), and on /status.
    if (c.problem !== lastProblem) { lastProblem = c.problem ?? null; if (c.problem) log(`REFUSING the accounts file: ${c.problem}`) }
    const reg = c.accounts
    if (!reg) return { why: c.problem }
    const a = accounts(reg)
    if (!a.server || server !== a.server) return { why: "a file on another server" }
    if (typeof mxid !== "string" || !MXID.test(mxid) || !mxid.endsWith(`:${a.server}`)) return { why: "not an account on this server" }
    if (mxid === a.bot) return { why: "the bridge's bot" }
    if (!usersExclusive(reg)) return { why: "the namespace is not exclusive" }
    const matched = a.userPatterns.some((r) => { try { return new RegExp(`^(?:${r})$`).test(mxid) } catch { return false } })
    return matched ? { ok: true } : { why: "not one of the bridge's accounts by its accounts file" }
  }
  const ask = async (method, server, id, token) => {
    try {
      const res = await fetchImpl(`${origin}/_synapse/admin/v1/media/${encodeURIComponent(server)}/${encodeURIComponent(id)}`, {
        method, redirect: "error", signal: AbortSignal.timeout(ASK_MS),
        headers: { Authorization: `Bearer ${token}`, ...(method === "DELETE" ? { "Content-Type": "application/json" } : {}) },
        ...(method === "DELETE" ? { body: "{}" } : {}),
      })
      return { status: res.status, json: await res.json().catch(() => null) }
    } catch { return { status: null, json: null } }
  }
  /** → { outcome } (and `why` with an "off": its own reason, in words) */
  async function remove(b) {
    const out = (outcome, why) => {
      log(`a removal: ${outcome}${why ? ` (${why})` : ""}`)
      answers.push({ t: now(), outcome })
      while (answers.length && (answers[0].t < now() - 86_400_000 || answers.length > 20_000)) answers.shift()
      return why ? { outcome, why } : { outcome }
    }
    if (!b || typeof b !== "object" || typeof b.mxc !== "string" || typeof b.uploader !== "string") return out("off", "not a request")
    const token = origin ? readToken(tokenFile) : null
    if (!token) return out("off", origin ? "no usable token file" : "no inside admin address")
    const m = MXC.exec(b.mxc)
    if (!m) return out("off", "not a file address")
    const may = mayAct(m[1], b.uploader)
    if (!may.ok) return out("off", may.why)
    // The cap: a break-in to the bridge can ask only for bridge uploads, and only this many an hour.
    const t = now()
    while (recent.length && recent[0] < t - 3_600_000) recent.shift()
    if (recent.length >= hourlyMax) {
      capHitAt = t
      if (t - capLogged > 3_600_000) { capLogged = t; console.error(`[janitor] REFUSING: more than ${hourlyMax} removals asked within an hour — the bridge may be misbehaving or broken into`) }
      return out("limited")
    }
    recent.push(t)
    const q = await ask("GET", m[1], m[2], token)
    const v = media.adminVerdict(q.status, q.json)
    if (v === "gone") return out("gone")
    if (v !== "ok") return out(v === "notAllowed" || v === "unsupported" ? v : "unreachable")
    // The ONE "not ours": the homeserver itself names another uploader.
    if (media.uploaderOf(q.json) !== b.uploader) return out("notOurs")
    const d = await ask("DELETE", m[1], m[2], token)
    // Deleted only when the homeserver names THIS file as deleted.
    const dv = media.deleteVerdict(d.status, d.json, m[2])
    return out(dv === "ok" ? "deleted" : dv === "gone" ? "gone" : dv === "notAllowed" || dv === "unsupported" ? dv : "unreachable")
  }
  /** The read-only view (GET /status): what it takes the bridge's accounts to be, the cap and when
   *  it was last hit, and the last hour's and day's outcomes by kind. No address, no token. */
  function status() {
    const c = checkAccounts(configDir)
    const a = c.accounts ? accounts(c.accounts) : null
    const t = now()
    const count = (since) => Object.fromEntries(OUTCOMES.map((o) => [o, answers.filter((x) => x.t >= since && x.outcome === o).length]))
    return {
      v: 1, ready: !!(origin && readToken(tokenFile)),
      accounts: a ? { bot: a.bot, userPatterns: a.userPatterns, server: a.server, usersExclusive: usersExclusive(c.accounts) } : null,
      accountsProblem: c.problem ?? null,
      cap: hourlyMax, capHitAt,
      hour: count(t - 3_600_000), day: count(t - 86_400_000),
    }
  }
  return { remove, status, enabled: () => !!(origin && readToken(tokenFile)) }
}

/** Serve on a unix socket: POST / (a removal: a small JSON body, one at a time) and GET /status
 *  (read-only). Anything else is a 404. */
function serve(janitor, socketPath, log = (m) => console.log(`[janitor] ${m}`), group = null) {
  try { fs.unlinkSync(socketPath) } catch { /* none left */ }
  let chain = Promise.resolve()
  const server = http.createServer((req, res) => {
    const send = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)) }
    if (req.method === "GET" && req.url === "/status") { req.resume(); return send(200, janitor.status()) }
    if (req.method !== "POST" || (req.url ?? "") !== "/") { req.resume(); return send(404, { error: "not found" }) }
    const parts = []
    let size = 0
    req.on("data", (c) => { size += c.length; if (size <= BODY_MAX) parts.push(c) })
    req.on("end", () => {
      if (size > BODY_MAX) return send(413, { error: "too large" })
      let b
      try { b = JSON.parse(Buffer.concat(parts).toString("utf8")) } catch { return send(400, { error: "not JSON" }) }
      chain = chain.then(() => janitor.remove(b)).then((a) => send(200, a), () => send(200, { outcome: "unreachable" }))
    })
  })
  server.listen(socketPath, () => {
    // The bridge's group may connect, nobody else. The group is SET here, never left to the folder's
    // setgid bit (a volume copy may drop it — the reviewer, round 5): the janitor's container is given
    // that group (compose group_add), so it may hand the socket to it. If it cannot, it says so and
    // stops: a socket the bridge cannot reach would look present and answer nothing.
    try {
      if (group !== null) {
        fs.chownSync(socketPath, -1, group)
        // Its folder too (the janitor owns it): a volume made by an image or a release whose bridge had another
        // group keeps that group, and the bridge could not enter. Only its group may come in (setgid, 2750).
        const dir = path.dirname(socketPath)
        if (fs.statSync(dir).uid === process.getuid()) { fs.chownSync(dir, -1, group); fs.chmodSync(dir, 0o2750) }
      }
      fs.chmodSync(socketPath, 0o660)
    } catch (e) {
      console.error(`[janitor] REFUSING to run: its socket cannot be given to the bridge's group ${group} (${e && e.code ? e.code : "error"}) — the janitor needs that group (compose group_add)`)
      server.close(() => process.exit(1))
      return
    }
    log("listening")
  })
  return server
}

module.exports = { createJanitor, serve, readToken, readAccounts, checkAccounts, insideOrigin, HOURLY_MAX_DEFAULT }

if (require.main === module) {
  const config = process.env.BB_JANITOR_CONFIG || "/config"
  const janitor = createJanitor({
    configDir: config,
    tokenFile: process.env.BB_JANITOR_TOKEN_FILE || path.join(config, "media-admin.token"),
    adminUrl: process.env.BB_SYNAPSE_ADMIN_URL,
    hourlyMax: Number.isInteger(Number(process.env.BB_JANITOR_HOURLY_MAX)) && Number(process.env.BB_JANITOR_HOURLY_MAX) > 0 && Number(process.env.BB_JANITOR_HOURLY_MAX) <= 1000 ? Number(process.env.BB_JANITOR_HOURLY_MAX) : HOURLY_MAX_DEFAULT,
  })
  console.log(`[janitor] ${janitor.enabled() ? "ready" : "off: no usable token file, or no inside admin address — nothing will be deleted"}`)
  // The bridge's group (node, gid 1000 in the bundle's image) — the only one that may connect.
  const g = Number(process.env.BB_JANITOR_SOCKET_GROUP ?? 1000)
  const server = serve(janitor, process.env.BB_JANITOR_SOCKET || "/run/janitor/janitor.sock", undefined, Number.isInteger(g) && g >= 0 ? g : 1000)
  const stop = () => server.close(() => process.exit(0))
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}
