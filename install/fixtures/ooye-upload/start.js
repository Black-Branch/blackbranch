// A stand-in for OOYE's /opt/ooye/start.js (entrypoint.js BB_OOYE_START), for install/ooye-upload-docker.test.mjs:
// the same setup start.js does (the database, HeatSync, the passthrough), no Discord gateway; then
// OOYE's own upload path (src/matrix/file.js uploadDiscordFileToMxc, the one every Discord file the
// bridge copies goes through: a server's icon, an avatar, an emoji, an attachment) for three files:
// a new one, another new one, and the first again. One line per upload, then it exits 0 and the
// entrypoint starts it again: a new start, as the bridge's own restart is.
"use strict"
const fs = require("fs")
const ooyeRequire = require("module").createRequire("/opt/ooye/start.js")
ooyeRequire("temporal-polyfill-lite/global")
const Sqlite = ooyeRequire("better-sqlite3")
const HeatSync = ooyeRequire("heatsync")
const passthrough = ooyeRequire("./src/passthrough")
const db = new Sqlite("ooye.db")
const sync = new HeatSync({ watchFS: false })
Object.assign(passthrough, { sync, db })
const orm = sync.require("/opt/ooye/src/db/orm")
passthrough.from = orm.from
passthrough.select = orm.select
const file = sync.require("/opt/ooye/src/matrix/file")

;(async () => {
  const run = `${Date.now()}-${process.pid}`
  for (const n of [1, 2, 1]) {
    try {
      const mxc = await file.uploadDiscordFileToMxc(`https://cdn.discordapp.com/icons/1/${run}-${n}.png`)
      console.log(`UPLOAD ${n} ${/^mxc:\/\/example\.test\/\w+$/.test(mxc) ? "ok" : "unexpected"}`)
    } catch (e) {
      console.log(`UPLOAD ${n} failed ${e.code || e.errcode || "error"}`)
    }
  }
  console.log("UPLOADS DONE")
  process.exit(0)
})()
