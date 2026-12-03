// Run INSIDE a release image by tools/release-check.mjs (`node -` with this file on stdin): does the
// image's Node survive one malformed answer to fetch()? A stand-in server on 127.0.0.1 answers with
// six stacked content codings and closes before any body; a child process fetches it and catches the
// rejection. Node's own undici below 2026-12's fix crashed the process here, past any catch
// (found 2026-12-02 in a signed release candidate). Prints one JSON line:
//   { test: "fetch-crash", node, undici, survived: true|false, exit, detail }
// Self-contained, loopback only, ends by itself within a few seconds.
"use strict";
const net = require("net");
const { spawn } = require("child_process");

const CHILD = `
(async () => {
  try { const r = await fetch(process.argv[1]); await r.text(); console.log("fetch answered " + r.status); }
  catch (e) { console.log("fetch rejected and was caught: " + String((e.cause && e.cause.message) || e.message).slice(0, 80)); }
  await new Promise((r) => setTimeout(r, 1500));
  console.log("still alive after 1.5 s"); process.exit(0);
})();
`;

const srv = net.createServer((s) => {
  s.on("error", () => {});
  s.once("data", () => {
    s.write("HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-encoding: gzip, gzip, gzip, gzip, gzip, gzip\r\ncontent-length: 1000\r\n\r\n");
    setTimeout(() => s.destroy(), 50);
  });
});
srv.listen(0, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const c = spawn(process.execPath, ["-e", CHILD, url], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  c.stdout.on("data", (d) => { out += d; });
  c.stderr.on("data", (d) => { out += d; });
  const timer = setTimeout(() => c.kill("SIGKILL"), 15_000);
  c.on("exit", (code, sig) => {
    clearTimeout(timer);
    srv.close();
    const detail = out.trim().split("\n").filter(Boolean).slice(0, 4).join(" | ").slice(0, 400);
    process.stdout.write(`${JSON.stringify({ test: "fetch-crash", node: process.version, undici: process.versions.undici, survived: code === 0, exit: sig ? `signal ${sig}` : code, detail })}\n`);
  });
});
