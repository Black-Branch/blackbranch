// A stand-in for what a box reaches over the network during an update, run as its OWN process (the
// host command runs synchronously in the tests that use it): the release feed (files of <feed dir>),
// and the parts of the site and homeserver the update's health probes ask (install/update/probe.mjs):
// the WebSocket's first frame, the site's sign-in start and the account server's answer, a token's
// whoami and logout. Prints its port on stdout, then serves until killed. Not a test file.
//   node install/standin-server.cjs <feed dir>
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");

const feed = process.argv[2];
let base = "";
const server = http.createServer((req, res) => {
  const send = (code, body, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(body ? JSON.stringify(body) : ""); };
  const url = req.url.split("?")[0];
  if (req.method === "POST" && url === "/api/auth/mas-initiate") return send(200, { authorizationUrl: `${base}/auth/authorize?client_id=c&redirect_uri=x` });
  if (url.startsWith("/auth/authorize")) return send(303, null, { Location: "/auth/login" });
  if (url === "/_matrix/client/v3/account/whoami") return send(401, { errcode: "M_UNKNOWN_TOKEN" });
  if (url === "/_matrix/client/v3/logout") return send(200, {});
  const f = path.join(feed, decodeURIComponent(url).replace(/^\/+/, ""));
  if (!f.startsWith(feed) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(404, {});
  res.writeHead(200); res.end(fs.readFileSync(f));
});
server.on("upgrade", (req, socket) => {
  const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const payload = Buffer.from(JSON.stringify({ type: "timerState" }));
  socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
});
server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}`; console.log(server.address().port); });
