// `blackbranch user reset-password <name>`: the new password is read from standard input and set
// through MAS's admin API from inside the site's container, so it is on no command line — not
// sudo's (which logs the whole line), not docker's. The host command runs for real on a scratch
// install home with a stand-in docker (scratch-home.mjs); the script the container runs is run for
// real by this node against a stand-in MAS on a local port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeHome, spawnSyncWithin } from "./scratch-home.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const bb = path.join(here, "blackbranch");
const PW = "Made-up horse battery 42";

function reset(h, input, args = ["robin"], extraEnv = {}) {
  return spawnSyncWithin(60_000, "bash", [bb, "user", "reset-password", ...args], {
    input, encoding: "utf8",
    env: { ...process.env, BB_HOME: h.home, FAKE: h.fake, PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin`, ...extraEnv },
  });
}
const sent = (h) => { try { return readFileSync(path.join(h.fake, "reset-stdin"), "utf8"); } catch { return null; } };

test("piped: the password reaches the container on stdin only, never in an argument", () => {
  const h = fakeHome();
  try {
    const r = reset(h, `${PW}\n`);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /the password for @robin:example\.test is set/);
    assert.equal(sent(h), PW, "exactly the line, no newline");
    assert.match(h.calls(), /^\}\); robin http:\/\/mas:8080\/oauth2\/token$/m, "the script, then the username and the token URL");
    assert.ok(!h.calls().includes("horse"), "the password is in no command's arguments");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("an empty password is refused before anything is asked", () => {
  for (const input of ["", "\n"]) {
    const h = fakeHome();
    try {
      const r = reset(h, input);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /the password is empty: nothing changed/);
      assert.equal(sent(h), null);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  }
});

// (Typed-ahead input is echoed by the terminal before `read -s` turns echo off, so echo is not asserted.)
test("on a terminal: asked twice; a mismatch is refused, a match is set", (t) => {
  if (spawnSync("script", ["--version"], { encoding: "utf8" }).status !== 0) { t.skip("no script(1) for a terminal"); return; }
  for (const [lines, status, says] of [[`${PW}\n${PW}x\n`, 1, /the two passwords differ: nothing changed/], [`${PW}\n${PW}\n`, 0, /is set/]]) {
    const h = fakeHome();
    try {
      const cmd = `bash ${bb} user reset-password robin`;
      const r = spawnSyncWithin(60_000, "script", ["-qec", cmd, "/dev/null"], {
        input: lines, encoding: "utf8",
        env: { ...process.env, BB_HOME: h.home, FAKE: h.fake, PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin` },
      });
      assert.equal(r.status, status, r.stdout);
      assert.match(r.stdout, /New password for @robin:example\.test: /);
      assert.match(r.stdout, says);
      assert.equal(sent(h), status === 0 ? PW : null);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  }
});

test("the answer is one line: no such account, deactivated, refused with MAS's reason, no admin access, no answer", () => {
  for (const [out, says] of [
    ["missing", /no account @robin:example\.test/],
    ["deactivated", /@robin:example\.test is deactivated: nothing changed/],
    ["weak Password is too weak", /the password was refused: Password is too weak/],
    ["not_allowed", /refused the site's admin access/],
    ["unreachable", /did not answer \(unreachable\): nothing changed/],
  ]) {
    const h = fakeHome();
    try {
      writeFileSync(path.join(h.fake, "reset-out"), `${out}\n`);
      const r = reset(h, `${PW}\n`);
      assert.equal(r.status, 1, out);
      assert.match(r.stderr, says, out);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  }
});

test("a wrong name, another server's account or a stopped service is refused before the password is read", () => {
  for (const [args, env, says] of [
    [["Robin Smith"], {}, /not an account name/],
    [["@robin:elsewhere.test"], {}, /not an account on this server/],
    [[], {}, /usage: blackbranch user reset-password <name>/],
    [["robin", "extra"], {}, /usage/],
    [["robin"], { FAKE_STATE: "exited" }, /\(mas\) is not running/],
  ]) {
    const h = fakeHome();
    try {
      const r = reset(h, `${PW}\n`, args, env);
      assert.equal(r.status, 1, args.join(" "));
      assert.match(r.stderr, says, args.join(" "));
      assert.equal(sent(h), null, args.join(" "));
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  }
  const h = fakeHome();
  try {
    const r = reset(h, `${PW}\n`, ["@robin:example.test"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(h.calls(), / robin http:\/\/mas:8080\/oauth2\/token/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("help names the verb", () => {
  const h = fakeHome();
  try {
    const r = h.run("help");
    assert.match(r.stdout, /blackbranch user reset-password <name>/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

// The script the site's container runs, against a stand-in MAS: the token as the site's client,
// the account by name, the password in the JSON body.
const JS = /RESET_PW_JS=\$\(cat <<'JS'\n([\s\S]*?)\nJS\n\)/.exec(readFileSync(bb, "utf8"))?.[1];

async function runScript(user, account, setStatus = 204, setBody = "") {
  const seen = [];
  const srv = createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; }).on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const json = (s, j) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
      if (req.url === "/oauth2/token") return json(200, { access_token: "tok-1" });
      if (req.headers.authorization !== "Bearer tok-1") return json(401, {});
      if (req.url.startsWith("/admin/users/by-username/")) return account ? json(200, { data: { id: "01ACCOUNT", attributes: account } }) : json(404, {});
      if (req.url === "/admin/users/01ACCOUNT/set-password") { res.writeHead(setStatus, { "Content-Type": "application/json" }); return res.end(setBody); }
      json(404, {});
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const p = spawn(process.execPath, ["-e", JS, user, `${base}/oauth2/token`], {
      env: { PATH: process.env.PATH, MAS_ADMIN_URL: `${base}/admin/`, MATRIX_OAUTH_CLIENT_ID: "client-a", MATRIX_OAUTH_CLIENT_SECRET: "secret-b" },
    });
    let out = ""; p.stdout.on("data", (c) => { out += c; });
    p.stdin.end(PW);
    const status = await new Promise((r) => p.on("close", r));
    return { status, out: out.trim(), seen };
  } finally { srv.close(); }
}

test("the container's script: client token, lookup by name, the password in the body only", async () => {
  assert.ok(JS, "the script was not found");
  const r = await runScript("robin", { deactivated_at: null });
  assert.equal(r.out, "set"); assert.equal(r.status, 0);
  const [tok, look, set] = r.seen;
  assert.equal(tok.auth, `Basic ${Buffer.from("client-a:secret-b").toString("base64")}`);
  assert.equal(new URLSearchParams(tok.body).get("grant_type"), "client_credentials");
  assert.equal(new URLSearchParams(tok.body).get("scope"), "urn:mas:admin");
  assert.equal(look.url, "/admin/users/by-username/robin");
  assert.deepEqual(JSON.parse(set.body), { password: PW, skip_password_check: false });
  assert.ok(r.seen.every((s) => !s.url.includes("horse")), "never in a URL");
});

test("the container's script: no such account, deactivated, a refused password with MAS's reason", async () => {
  assert.equal((await runScript("robin", null)).out, "missing");
  const d = await runScript("robin", { deactivated_at: "2026-01-01T00:00:00Z" });
  assert.equal(d.out, "deactivated"); assert.equal(d.seen.length, 2, "nothing set on a deactivated account");
  const w = await runScript("robin", { deactivated_at: null }, 400, JSON.stringify({ errors: [{ title: "Password is too weak" }] }));
  assert.equal(w.out, "weak Password is too weak"); assert.equal(w.status, 2);
});
