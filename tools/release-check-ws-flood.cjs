// Run INSIDE a release image by tools/release-check.mjs (`node - <ws package folder>` with this file on
// stdin): does that copy of `ws` let one client exhaust the server's memory? The advisory's
// demonstration, bounded: a client on 127.0.0.1 floods pings and stops reading; the server's memory
// is watched for 6 s and the run stops early past LIMIT_MB. Prints one JSON line:
//   { test: "ws-flood", ws, path, grewMb, held: true|false, detail }
// held = the growth stayed under LIMIT_MB. Self-contained, loopback only, ends by itself.
"use strict";
const path = require("path");

const LIMIT_MB = 256;
const dir = process.argv[2];
const print = (o) => process.stdout.write(`${JSON.stringify({ test: "ws-flood", path: dir, ...o })}\n`);
let mod, ver;
try {
  mod = require(path.resolve(dir));
  ver = require(path.resolve(dir, "package.json")).version;
} catch (e) {
  print({ ws: null, grewMb: null, held: false, detail: `could not load ws: ${String(e.message).slice(0, 120)}` });
  process.exit(0);
}
const WebSocket = mod.WebSocket || mod;
const Server = mod.WebSocketServer || mod.Server;
const start = process.memoryUsage().rss;
let peak = start, closed = "";
const wss = new Server({ port: 0, host: "127.0.0.1" }, () => {
  const ws = new WebSocket(`ws://127.0.0.1:${wss.address().port}`);
  const data = Buffer.alloc(125);
  ws.on("open", () => { if (typeof ws.pause === "function") ws.pause(); else ws._socket.pause(); (function ping() { ws.ping(data, (err) => { if (!err) setImmediate(ping); }); })(); });
  ws.on("error", () => {});
  ws.on("close", (c) => { closed = closed || `client closed ${c}`; });
});
wss.on("connection", (s) => { s.on("error", () => {}); s.on("close", (c) => { closed = `the server closed the flooding socket, code ${c}`; }); });
const t = setInterval(() => {
  peak = Math.max(peak, process.memoryUsage().rss);
  if (peak - start > LIMIT_MB * 1048576) done(`passed ${LIMIT_MB} MB`);
}, 50);
function done(why) {
  clearInterval(t);
  const grewMb = Math.round((peak - start) / 1048576);
  print({ ws: ver, grewMb, held: grewMb <= LIMIT_MB, detail: `${why}${closed ? `; ${closed}` : ""}` });
  process.exit(0);
}
setTimeout(() => done("6 s elapsed"), 6000);
