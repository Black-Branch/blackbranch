// Checks a RUNNING media janitor setup (task 78; install/ooye/JANITOR.md): the owners and modes of the
// janitor's folder, token and accounts file, the socket's group and mode, who can connect, and the
// janitor's own read-only status — the same status the relay reports and the site's Doctor row
// (discord.janitor) and Forum card judge. Read-only: it never asks for a removal, never prints a token.
//
// Run it three ways (each prints "ok …" / "FAIL …" lines and exits 1 on any FAIL):
//   in the janitor's container:          node /opt/blackbranch-ooye/janitor-check.js janitor
//   in the bridge's container:           node /opt/blackbranch-ooye/janitor-check.js bridge
//   as any other user, in the bridge's:  node /opt/blackbranch-ooye/janitor-check.js outsider
"use strict"
const fs = require("node:fs")
const http = require("node:http")
const path = require("node:path")

const MODE = process.argv[2]
const CONFIG = process.env.BB_JANITOR_CONFIG || "/config"
const TOKEN = process.env.BB_JANITOR_TOKEN_FILE || path.join(CONFIG, "media-admin.token")
const SOCKET = process.env.BB_JANITOR_SOCKET || "/run/janitor/janitor.sock"
const GROUP = Number(process.env.BB_JANITOR_SOCKET_GROUP ?? 1000)
let failed = 0
const ok = (m) => console.log(`ok    ${m}`)
const fail = (m) => { failed++; console.log(`FAIL  ${m}`) }
const octal = (n) => (n & 0o7777).toString(8).padStart(4, "0")

/** GET /status over the socket → { code } (a connect error's code) or { status, json }. */
const askStatus = () => new Promise((resolve) => {
  const req = http.request({ socketPath: SOCKET, method: "GET", path: "/status", timeout: 5000 }, (res) => {
    let t = ""; res.setEncoding("utf8"); res.on("data", (c) => { if (t.length < 8192) t += c })
    res.on("end", () => { let j = null; try { j = JSON.parse(t) } catch { /* not JSON */ } resolve({ status: res.statusCode, json: j }) })
  })
  req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })))
  req.on("error", (e) => resolve({ code: e.code || "error" }))
  req.end()
})

/** The janitor's own status, judged as the site's janitorState judges it. */
function judgeStatus(j) {
  if (!j || j.v !== 1) return fail("the janitor's status is not one it gives")
  ok(`status: ready=${j.ready === true} cap=${j.cap} an hour`)
  if (j.ready !== true) fail("the janitor has no usable token file or inside admin address (every answer is \"off\")")
  if (j.accountsProblem) fail(`the janitor refuses its accounts file: ${j.accountsProblem}`)
  else ok(`accounts: bot ${j.accounts?.bot} · server ${j.accounts?.server} · ${j.accounts?.userPatterns?.length ?? 0} namespace pattern(s)`)
  if (Number.isFinite(j.capHitAt) && Date.now() - j.capHitAt < 86_400_000) fail(`its cap was hit at ${new Date(j.capHitAt).toISOString()}`)
  else ok("its cap was not hit in the last day")
  ok(`the last day: ${["deleted", "gone", "notOurs", "limited", "off", "unreachable"].map((k) => `${k} ${j.day?.[k] ?? 0}`).join(", ")}`)
}

async function asJanitor() {
  const uid = process.getuid()
  if (uid === 0) fail("the janitor runs as root")
  else ok(`runs as uid ${uid}`)
  try {
    const d = fs.statSync(CONFIG)
    if ((d.mode & 0o077) !== 0) fail(`its folder ${CONFIG} is open to others (mode ${octal(d.mode)}; want 0700)`)
    else ok(`its folder is closed to others (mode ${octal(d.mode)})`)
  } catch { fail(`no folder ${CONFIG}`) }
  try {
    const t = fs.statSync(TOKEN)
    if (t.uid !== uid) fail(`the token file belongs to uid ${t.uid}, not the janitor's`)
    else if ((t.mode & 0o077) !== 0) fail(`the token file is open to others (mode ${octal(t.mode)}; want 0400)`)
    else ok(`the token file is the janitor's alone (mode ${octal(t.mode)})`)
  } catch { fail("no token file: every removal is \"off\"") }
  const { checkAccounts } = require("./janitor.js")
  const c = checkAccounts(CONFIG, uid)
  if (c.problem) fail(`the accounts file is refused: ${c.problem}`)
  else ok("the accounts file is accepted")
  try {
    const s = fs.statSync(SOCKET)
    if (!s.isSocket()) fail(`${SOCKET} is not a socket`)
    else if (s.gid !== GROUP) fail(`the socket's group is ${s.gid}, not the bridge's ${GROUP}: the bridge cannot connect`)
    else if ((s.mode & 0o777) !== 0o660) fail(`the socket's mode is ${octal(s.mode)} (want 0660)`)
    else ok(`the socket is the bridge's group's (${GROUP}, mode 0660)`)
  } catch { fail(`no socket at ${SOCKET}`) }
  const a = await askStatus()
  if (a.status === 200) judgeStatus(a.json)
  else fail(`the janitor's status did not answer (${a.code ?? a.status})`)
}

async function asBridge() {
  const a = await askStatus()
  if (a.status === 200) { ok("the bridge's user connects to the janitor"); judgeStatus(a.json) }
  else fail(`the bridge's user cannot connect to the janitor (${a.code ?? a.status})`)
  // The bridge never holds the janitor's folder: neither its token nor its accounts file is here.
  for (const f of [TOKEN, path.join(CONFIG, "media-admin.token")]) {
    try { fs.readFileSync(f); fail(`the bridge can read a token file at ${f}`) } catch (e) {
      if (e.code === "ENOENT") ok(`no token file at ${f} in the bridge's container`)
      else ok(`the bridge cannot read ${f} (${e.code})`)
    }
  }
}

async function asOutsider() {
  const a = await askStatus()
  if (a.code === "EACCES") ok(`uid ${process.getuid()} (not in the bridge's group) cannot connect: EACCES`)
  else fail(`uid ${process.getuid()} reached the janitor (${a.code ?? a.status}): the socket is open to more than the bridge's group`)
}

;(async () => {
  if (MODE === "janitor") await asJanitor()
  else if (MODE === "bridge") await asBridge()
  else if (MODE === "outsider") await asOutsider()
  else { console.log("usage: janitor-check.js janitor | bridge | outsider"); process.exit(2) }
  process.exit(failed ? 1 : 0)
})()
