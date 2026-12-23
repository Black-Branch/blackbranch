// Task 97: the project's own three services (stream-api, stream-ingest, the site) run under an account
// nobody logs in as. Before this they ran as `node`, uid 1000 — on most Linux servers the first login
// account — and that account could read each service's environment (every secret it runs with, the
// database password) through /proc/<pid>/environ, and walk into its files through /proc/<pid>/root.
//
// What is pinned here:
//   - the account: one fixed uid/gid (APP_UID) outside the login range, that no other image here uses;
//     compose runs the three as .env's BB_APP_UID, the images make the account and default to it;
//   - the folders the three write: every read-write mount of theirs in compose.yaml is in the host
//     command's list (a mount added later and not listed is the defect this catches);
//   - the move: `blackbranch up` gives every one of those folders to the account, from a root one-shot
//     container, before the services start — on a box from before only when nothing can go back to a
//     release that runs them as 1000 without putting the files back (an updater from before holds the
//     update lock: it cannot); the updater's way back puts them back before the release it goes back to
//     starts;
//   - a real run (Docker, skipped without it outside CI): a host account that is not root and not the
//     services' uid cannot read a service's environment or walk into it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fakeHome, renderHome, spawnSyncWithin, ended } from "./scratch-home.mjs";
import { dockerScope } from "./docker-scope.mjs";
import { DOCTOR } from "../config/doctor.mjs";

const here = import.meta.dirname;
const read = (f) => readFileSync(path.join(here, f), "utf8");
const bb = read("blackbranch");
const compose = read("compose.yaml");
const dockerfile = read("Dockerfile");
const APP_UID = Number(bb.match(/^APP_UID=(\d+)$/m)?.[1]);
const LEGACY = Number(bb.match(/^APP_UID_LEGACY=(\d+)$/m)?.[1]);
const service = (name) => compose.split(`\n  ${name}:\n`)[1]?.split(/\n {2}[a-z#]/)[0] ?? "";
const APP_SERVICES = ["stream-api", "stream-ingest", "web"];

test("the account: one uid outside the login range, used by no other image or group here; 1000 only as the old one", () => {
  assert.equal(APP_UID, 60790);
  assert.equal(LEGACY, 1000);
  // Outside Debian's and Ubuntu's login range (login.defs UID_MIN 1000 .. UID_MAX 60000) and systemd's
  // dynamic users (61184-65519); not nobody (65534).
  assert.ok(APP_UID > 60000 && APP_UID < 61184);
  const taken = [991, 65532, 1001, 1000, 60791, 60792, 0];
  assert.ok(!taken.includes(APP_UID));
  for (const n of [/^SYNAPSE_UID=(\d+)$/m, /^MAS_UID=(\d+)$/m, /^OOYE_UID=(\d+)$/m, /^JANITOR_UID=(\d+)$/m]) {
    assert.notEqual(Number(bb.match(n)?.[1]), APP_UID, `${n}`);
  }
  for (const g of (bb.match(/^MONEY_KEY_GIDS=\(([^)]*)\)$/m)?.[1] ?? "").split(" ")) assert.notEqual(Number(g), APP_UID, "the journal keys' groups are their own");
  assert.equal(bb.match(/^MONEY_KEY_GIDS=\(([^)]*)\)$/m)?.[1], "60791 60792", "vacuity: the key groups were read");
  // The old names are gone: one source for the uid.
  assert.doesNotMatch(bb, /^(MONEY_JOURNAL_UID|WEB_UID)=/m);
});

test("compose runs the three services as .env's BB_APP_UID (required), and no other service", () => {
  for (const s of APP_SERVICES) {
    assert.match(service(s), /\n {4}user: "\$\{BB_APP_UID:\?[^}]*\}:\$\{BB_APP_UID:\?[^}]*\}"\n/, `${s}`);
  }
  const others = [...compose.matchAll(/\n {2}([a-z][a-z0-9-]*):\n/g)].map((m) => m[1]).filter((s) => !APP_SERVICES.includes(s));
  assert.ok(others.length >= 9, `vacuity: ${others.length} other services`);
  for (const s of others) assert.doesNotMatch(service(s), /BB_APP_UID/, `${s} is not one of the three`);
  // (the bridge has its own account: BB_BRIDGE_UID, task 107 below)
  // .env: a new install's value is the account; a box from before gets 1000 (its folders are 1000's)
  // from the .env migration, until its services are moved.
  assert.match(read(".env.example"), /\nBB_APP_UID=60790\n/);
  assert.match(read("install.sh"), /\nBB_APP_UID=60790\n/);
  const mig = read("migrations/008-app-uid.sh");
  assert.match(mig, /\nenvm_add BB_APP_UID 1000\n/);
  assert.equal(read(".env.example").match(/^BB_ENV_VERSION=(\d+)$/m)?.[1], "11");
});

test("the images make the account, own their writable folders by it, and run as it by default", () => {
  const base = dockerfile.split("FROM ${NODE_IMAGE} AS base\n")[1].split(/\nFROM /)[0];
  assert.match(base, /groupadd -g 60790 blackbranch/);
  assert.match(base, /useradd -u 60790 -g 60790 [^\n]*-d \/home\/blackbranch[^\n]* blackbranch/);
  const stage = (t) => dockerfile.split(new RegExp(`\\nFROM [^\\n]* AS ${t}\\n`))[1]?.split(/\nFROM /)[0] ?? "";
  for (const t of APP_SERVICES) {
    assert.match(stage(t), /\nUSER 60790:60790\n/, `${t}`);
    assert.doesNotMatch(stage(t), /USER node/, `${t}`);
  }
  assert.match(stage("stream-api"), /chown 60790:60790 \/data/);
  assert.match(stage("web"), /chown 60790:60790 \.next\/cache/);
  // Installed as root, run as the account.
  assert.ok(stage("stream-ingest").indexOf("playwright install") < stage("stream-ingest").indexOf("USER 60790:60790"));
});

// Every read-write mount of the three, as compose.yaml has them.
function rwMounts(s) {
  const block = service(s);
  const vols = block.split("\n    volumes:\n")[1]?.split(/\n {4}[a-z]/)[0] ?? "";
  return [...vols.matchAll(/\n? {6}- (\S+)/g)].map((m) => m[1]).filter((m) => !/:ro$/.test(m));
}
test("every folder the three services write is one the host command gives to their account (none is missed)", () => {
  const vols = (bb.match(/^APP_OWN_VOLUMES=\(([^)]*)\)$/m)?.[1] ?? "").split(" ").filter(Boolean);
  const dirs = (bb.match(/^APP_OWN_DIRS=\(([^)]*)\)$/m)?.[1] ?? "").split(" ").filter(Boolean);
  let seen = 0;
  for (const s of APP_SERVICES) {
    for (const m of rwMounts(s)) {
      seen++;
      const [src, dst] = m.split(":");
      if (src.startsWith("./")) assert.ok(dirs.includes(src.slice(2)), `${s}: ${src} is not in APP_OWN_DIRS`);
      else assert.ok(vols.includes(`${s}:${dst}`), `${s}: the volume ${src} at ${dst} is not in APP_OWN_VOLUMES`);
    }
  }
  assert.equal(seen, 7, "vacuity: stream-api 3 (media, its lines, its counts), web 4 (cache, its lines, its counts, requests) — stream-ingest none");
  assert.deepEqual(rwMounts("stream-ingest"), []);
  // And nothing listed that no service writes (a stale entry would chown a folder for nobody).
  for (const d of dirs) assert.ok(APP_SERVICES.some((s) => rwMounts(s).some((m) => m.startsWith(`./${d}:`))), `${d} is written by one of the three`);
  for (const v of vols) { const [s, dst] = v.split(":"); assert.ok(rwMounts(s).some((m) => m.split(":")[1] === dst), `${v}`); }
});

// ── `blackbranch up` against the stand-in Docker ──────────────────────────────────────────────
function upBox(extra = "") {
  const { home } = fakeHome(extra);
  // A box with the folders the services already use; the release in use is this checkout (its .env migrations).
  for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests", "results", "release", "bin"]) mkdirSync(path.join(home, d), { recursive: true });
  symlinkSync(here, path.join(home, "release/install"));
  return home;
}
const env = (home) => readFileSync(path.join(home, ".env"), "utf8");
const calls = (home) => { try { return readFileSync(path.join(home, "fake/calls"), "utf8"); } catch { return ""; } };
const runUp = (home, extraEnv = {}) => spawnSyncWithin(300_000, "bash", [path.join(here, "blackbranch"), "up"], {
  encoding: "utf8",
  env: { ...process.env, BB_HOME: home, FAKE: path.join(home, "fake"), PATH: `${path.join(home, "fake/bin")}:/usr/bin:/bin`,
    BB_BIN_DIR: path.join(home, "bin"), BB_SYSTEMD_DIR: path.join(home, "systemd"), BB_HEALTH_WAIT: "1", FAKE_RUN_STATUS: "0", ...extraEnv },
});
const oneShots = (c) => c.split("\n").filter((l) => /^compose run --rm --no-deps -T --user 0:0 --entrypoint sh /.test(l));
const stamp = (home) => { try { return readFileSync(path.join(home, "state/app-owner"), "utf8").trim(); } catch { return ""; } };
/** Holds the update lock from another process, as a running updater does. */
async function holdLock(home) {
  mkdirSync(path.join(home, "state"), { recursive: true });
  const p = spawn("flock", [path.join(home, "state/update.lock"), "sleep", "60"], { stdio: "ignore", detached: true });
  for (let i = 0; i < 50 && spawnSync("flock", ["-n", path.join(home, "state/update.lock"), "true"]).status === 0; i++) await new Promise((r) => setTimeout(r, 100));
  return p;
}

test("a box from before, started with no update running: its services are stopped, every folder given to the account from a root one-shot, then .env says so — before any of them starts", () => {
  const home = upBox("BB_APP_UID=1000\n");
  try {
    const r = runUp(home);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const c = calls(home);
    const shots = oneShots(c);
    assert.equal(shots.length, 2, c);
    const api = shots.find((l) => / stream-api -c /.test(l)), web = shots.find((l) => / web -c /.test(l));
    for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests"]) {
      assert.ok(api.includes(`-v ${home}/${d}:/bb-own/${d}`), `${d} mounted into the one-shot`);
      assert.ok(api.includes(` /bb-own/${d}`), `${d} given`);
    }
    assert.match(api, / sh 60790 1 \/data /, "the whole of stream-api's media volume, to 60790");
    assert.match(web, / sh 60790 1 \/app\/\.next\/cache$/, "the whole of the site's cache volume");
    const at = (re) => { const m = re.exec(c); assert.ok(m, `no ${re}`); return m.index; };
    const stop = at(/^compose stop web stream-ingest stream-api$/m), first = c.indexOf(shots[0]);
    const start = at(/^compose up -d stream-api stream-ingest$/m);
    assert.ok(stop < first && first < start, "stopped, moved, then started");
    assert.match(env(home), /^BB_APP_UID="?60790"?$/m);
    assert.equal(stamp(home), "60790");
    // Again: nothing to move — no stop, only each folder's top is looked at (a volume made again since).
    rmSync(path.join(home, "fake/calls"));
    const r2 = runUp(home);
    assert.equal(r2.status, 0, r2.stderr);
    assert.doesNotMatch(calls(home), /^compose stop web stream-ingest stream-api$/m);
    for (const l of oneShots(calls(home))) assert.match(l, / sh 60790 0 /, l);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a box from before, started by an updater from before (it holds the update lock and cannot put files back): nothing moves; it stays 1000's, as that updater's way back needs", async () => {
  const home = upBox("BB_APP_UID=1000\n");
  const lock = await holdLock(home);
  try {
    const r = runUp(home);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(env(home), /^BB_APP_UID="?1000"?$/m);
    assert.doesNotMatch(calls(home), /^compose stop web stream-ingest stream-api$/m);
    // Its folders are as that release left them (1000's): only their tops are looked at.
    const shots = oneShots(calls(home));
    assert.equal(shots.length, 2);
    for (const l of shots) assert.match(l, / sh 1000 0 /, l);
    assert.equal(stamp(home), "1000");
    assert.match(r.stdout + r.stderr, /uid 1000/, "said");
  } finally { try { process.kill(-lock.pid, "SIGKILL"); } catch { /* gone */ } rmSync(home, { recursive: true, force: true }); }
});

test("a box from before, started by an updater that puts the files back on its way back (BB_APP_OWNER_RETURNS=1): it moves", async () => {
  const home = upBox("BB_APP_UID=1000\n");
  const lock = await holdLock(home);
  try {
    const r = runUp(home, { BB_APP_OWNER_RETURNS: "1" });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(env(home), /^BB_APP_UID="?60790"?$/m);
    for (const l of oneShots(calls(home))) assert.match(l, / sh 60790 1 /, l);
    assert.equal(stamp(home), "60790");
  } finally { try { process.kill(-lock.pid, "SIGKILL"); } catch { /* gone */ } rmSync(home, { recursive: true, force: true }); }
});

test("a new install: its folders are given to the account once, whole; .env already says so", () => {
  const home = upBox();
  try {
    assert.match(env(home), /^BB_APP_UID=60790$/m, "vacuity: the example's value");
    const r = runUp(home);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    for (const l of oneShots(calls(home))) assert.match(l, / sh 60790 1 /, l);
    assert.equal(stamp(home), "60790");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a move that fails: up stops before any service starts, .env keeps the old account, and the next up moves everything again (never half)", () => {
  const home = upBox("BB_APP_UID=1000\n");
  try {
    writeFileSync(path.join(home, "fake/fail-1"), "compose run --rm --no-deps -T --user 0:0 --entrypoint sh\nchown: changing ownership: Read-only file system\n");
    const r = runUp(home);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /could not give the services' folders to uid 60790/);
    assert.doesNotMatch(calls(home), /^compose up -d stream-api/m, "nothing started on half-moved folders");
    assert.match(env(home), /^BB_APP_UID="?1000"?$/m);
    assert.equal(stamp(home), "moving 60790", "what the folders are is not known: the next run moves them whole");
    rmSync(path.join(home, "fake/fail-1")); rmSync(path.join(home, "fake/calls"));
    const r2 = runUp(home);
    assert.equal(r2.status, 0, r2.stderr);
    for (const l of oneShots(calls(home))) assert.match(l, / sh 60790 1 /, l);
    assert.equal(stamp(home), "60790");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("an account .env names that is neither the services' own nor the old one is refused before anything starts", () => {
  for (const v of ["0", "1001", "abc"]) {
    const home = upBox(`BB_APP_UID=${v}\n`);
    try {
      const r = runUp(home);
      assert.notEqual(r.status, 0, v);
      assert.match(r.stderr, /BB_APP_UID in .* must be 60790/);
      assert.equal(oneShots(calls(home)).length, 0);
      assert.doesNotMatch(calls(home), /^compose up -d/m);
    } finally { rmSync(home, { recursive: true, force: true }); }
  }
});

test("the one-shot's own script: the whole folder when asked, else only a folder whose top is another account's; links are never followed", () => {
  const m = bb.match(/^APP_OWNER_SH='([^']*)'$/m);
  assert.ok(m, "APP_OWNER_SH");
  const sh = m[1];
  assert.match(sh, /chown -R -h "\$u:\$u" "\$p"/);
  // Run it for real on folders this test owns, with a stand-in chown that records what it was asked.
  const dir = mkdtempSync(path.join(tmpdir(), "bb-own-"));
  try {
    const bin = path.join(dir, "bin"); mkdirSync(bin);
    writeFileSync(path.join(bin, "chown"), `#!/bin/sh\necho "$*" >> "${dir}/chowned"\n`, { mode: 0o755 });
    for (const d of ["a", "b"]) mkdirSync(path.join(dir, d));
    const me = process.getuid();
    const run = (u, full) => { rmSync(path.join(dir, "chowned"), { force: true });
      execFileSync("sh", ["-c", sh, "sh", String(u), full, path.join(dir, "a"), path.join(dir, "b"), path.join(dir, "missing")], { env: { PATH: `${bin}:/usr/bin:/bin` } });
      return existsSync(path.join(dir, "chowned")) ? readFileSync(path.join(dir, "chowned"), "utf8").trim().split("\n") : []; };
    assert.deepEqual(run(me, "0"), [], "every top is the account's already: nothing");
    assert.deepEqual(run(me, "1"), [`-R -h ${me}:${me} ${dir}/a`, `-R -h ${me}:${me} ${dir}/b`], "whole, when asked; a missing folder skipped");
    assert.deepEqual(run(me + 1, "0"), [`-R -h ${me + 1}:${me + 1} ${dir}/a`, `-R -h ${me + 1}:${me + 1} ${dir}/b`], "a top that is another account's");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── the doctor's row ───────────────────────────────────────────────────────────────────────────
test("the doctor says which account the services run as, with what the boundary is and is not", () => {
  const row = (host) => DOCTOR.evaluate({ host: { v: 1, at: "2026-11-20T00:00:00Z", ...host }, hostState: "ok", site: {}, siteError: null })
    .find((r) => r.id === "secrets.serviceAccount");
  const own = { uid: 60790, own: 60790, running: { "stream-api": "60790:60790", "stream-ingest": "60790:60790", web: "60790:60790" }, stamp: "60790", hostAccount: null, hostChecked: true };
  let r = row({ serviceAccount: own });
  assert.equal(r.status, "ok"); assert.match(r.detail, /uid 60790, which no account on this server has/); assert.match(r.detail, /root and anyone in the Docker group still control the server/);
  r = row({ serviceAccount: { uid: 1000, own: 60790, running: { "stream-api": "1000:1000", "stream-ingest": "1000:1000", web: "1000:1000" }, stamp: "1000" } });
  assert.equal(r.status, "warn"); assert.match(r.detail, /uid 1000/); assert.match(r.fix, /sudo blackbranch up/);
  r = row({ serviceAccount: { ...own, running: { ...own.running, web: "1000:1000" } } });
  assert.equal(r.status, "fail"); assert.match(r.detail, /the site runs as 1000:1000/); assert.match(r.fix, /sudo blackbranch up/);
  r = row({ serviceAccount: { ...own, running: { ...own.running, web: "" } } });
  assert.equal(r.status, "ok", "a service that is not running says nothing about its account");
  assert.equal(row({}).status, "grey");
});

// ── a real run: what a host account can reach (Docker; skipped without it outside CI) ─────────────
const CI = process.env.CI === "true";
const dockerOk = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const IMG = "node:26.15.1-trixie-slim";
const imageHere = dockerOk && spawnSync("docker", ["image", "inspect", IMG], { stdio: "ignore" }).status === 0;
const realSkip = !dockerOk ? (CI ? false : "docker compose not installed") : process.getuid() === 0 ? "run as root: the check needs a host account that is not" : false;
test("measured: a host account that is not root and not the services' uid cannot read a service's environment or walk into its files", { skip: realSkip }, async (t) => {
  const scope = dockerScope(t);
  if (!imageHere) { const p = spawnSync("docker", ["pull", "-q", IMG], { stdio: "ignore" }); assert.equal(p.status, 0, `could not fetch ${IMG}`); }
  // The user each service runs as, as Compose resolves it for a new install.
  const home = renderHome();
  let user;
  try {
    const cfg = JSON.parse(execFileSync("docker", ["compose", "-f", path.join(here, "compose.yaml"), "--project-directory", home, "--env-file", path.join(home, ".env"),
      "config", "--format", "json"], { encoding: "utf8", env: { ...process.env, COMPOSE_PROFILES: "", COMPOSE_FILE: "" } }));
    const users = APP_SERVICES.map((s) => cfg.services[s].user ?? "");
    assert.deepEqual(users, ["60790:60790", "60790:60790", "60790:60790"], "Compose runs all three as the account");
    user = users[0];
  } finally { rmSync(home, { recursive: true, force: true }); }
  assert.notEqual(Number(user.split(":")[0]), process.getuid(), "this test's own account is not the services'");
  const name = `bb-t97-env-${process.pid}`;
  spawnSync("docker", ["rm", "-fv", name], { stdio: "ignore" });
  const s = spawnSync("docker", ["run", "-d", ...scope.labels, "--name", name, "--user", user, "-e", "T97_STAND_IN=not-a-secret", "--entrypoint", "sh", IMG, "-c", "mkdir -p /tmp/own && exec sleep 120"], { encoding: "utf8" });
  assert.equal(s.status, 0, s.stderr);
  try {
    let pid = 0;
    for (let i = 0; i < 50 && !pid; i++) { pid = Number(spawnSync("docker", ["inspect", "-f", "{{.State.Pid}}", name], { encoding: "utf8" }).stdout.trim()) || 0; if (!pid) await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(pid > 0, "the stand-in runs");
    for (let i = 0; i < 50 && !existsSync(`/proc/${pid}/root/tmp`); i++) await new Promise((r) => setTimeout(r, 100));
    let environ = "denied";
    try { environ = readFileSync(`/proc/${pid}/environ`, "utf8").includes("T97_STAND_IN=") ? "read" : "empty"; } catch { /* EACCES */ }
    assert.equal(environ, "denied", "the environment is not readable");
    let walk = "denied";
    try { readFileSync(`/proc/${pid}/root/etc/hostname`); walk = "read"; } catch { /* EACCES */ }
    assert.equal(walk, "denied", "its files are not reachable through /proc/<pid>/root");
  } finally { spawnSync("docker", ["rm", "-fv", name], { stdio: "ignore" }); }
});
void ended;

// ── task 107 item 6: the Discord bridge has its own account too ──
// It ran as the image's `node`, uid 1000: a host account with uid 1000 read its registration.yaml (its bot and
// app service tokens) through /proc/<pid>/root/config/ while it ran. Its own uid, BRIDGE_UID: not a login
// account's, not the three's (a bridge facing Discord must not read stream-api's secrets through /proc).
const BRIDGE = Number(bb.match(/^BRIDGE_UID=(\d+)$/m)?.[1]);
const DISCORD = "COMPOSE_PROFILES=tunnel,discord\nBB_TLS_MODE=tunnel\nDISCORD_BOT_TOKEN=MTAwMDAwMDAwMDAwMDAwMDAw.Gabcde.bot-token-for-the-test_0123\nDISCORD_CLIENT_SECRET=client-secret-for-the-test_0123\n";
const bstamp = (home) => { try { return readFileSync(path.join(home, "state/bridge-owner"), "utf8").trim(); } catch { return ""; } };
const bridgeShot = (c) => oneShots(c).find((l) => / ooye -c /.test(l));

test("🔴 task 107 item 6: the bridge runs as .env's BB_BRIDGE_UID, its own account; the janitor's handshake follows it", () => {
  assert.equal(BRIDGE, 60793);
  assert.ok(BRIDGE > 60000 && BRIDGE < 61184 && ![991, 65532, 1001, 1000, 60790, 60791, 60792, 0].includes(BRIDGE));
  assert.match(service("ooye"), /\n {4}user: "\$\{BB_BRIDGE_UID:\?[^}]*\}:\$\{BB_BRIDGE_UID:\?[^}]*\}"\n/);
  assert.match(service("ooye-janitor"), /\n {4}group_add: \["\$\{BB_BRIDGE_UID:\?[^}]*\}"\]\n/);
  assert.match(service("ooye-janitor"), /\n {6}BB_JANITOR_SOCKET_GROUP: "\$\{BB_BRIDGE_UID:\?[^}]*\}"\n/);
  assert.doesNotMatch(compose, /group_add: \["1000"\]/);
  const df = read("ooye/Dockerfile");
  assert.match(df, /adduser -S -D -H -u 60793 -G bridge bridge/);
  assert.match(df, /\nUSER 60793:60793\n/); assert.doesNotMatch(df, /\nUSER node\n/);
  assert.match(df, /chown bridge:bridge \/data/); assert.match(df, /chown janitor:bridge \/run\/janitor/);
  assert.match(read(".env.example"), /\nBB_BRIDGE_UID=60793\n/);
  assert.match(read("install.sh"), /\nBB_BRIDGE_UID=60793\n/);
  assert.match(read("migrations/009-bridge-uid.sh"), /\nenvm_add BB_BRIDGE_UID 1000\n/);
  assert.equal(read(".env.example").match(/^BB_ENV_VERSION=(\d+)$/m)?.[1], "11");
  assert.doesNotMatch(bb, /^OOYE_UID=/m, "one source for the bridge's uid: .env");
});

test("🔴 task 107 item 6: a box from before with the bridge on, started with no update running: the bridge is stopped, its folder given whole to its own account, then .env says so", () => {
  const home = upBox(`BB_APP_UID=1000\nBB_BRIDGE_UID=1000\n${DISCORD}`);
  try {
    const r = runUp(home);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const c = calls(home);
    const shot = bridgeShot(c);
    assert.ok(shot, `the bridge's one-shot:\n${c}`);
    assert.match(shot, / sh 60793 1 \/data$/, "the whole of its volume, to 60793");
    assert.ok(c.search(/^compose stop ooye$/m) >= 0 && c.search(/^compose stop ooye$/m) < c.indexOf(shot), "stopped before");
    assert.match(env(home), /^BB_BRIDGE_UID="?60793"?$/m);
    assert.match(env(home), /^BB_APP_UID="?60790"?$/m);
    assert.equal(bstamp(home), "60793");
    assert.match(r.stdout, /the Discord bridge runs as uid 60793, its own account/);
    // Again: only its folder's top is looked at.
    rmSync(path.join(home, "fake/calls"));
    assert.equal(runUp(home).status, 0);
    assert.match(bridgeShot(calls(home)), / sh 60793 0 \/data$/);
    assert.doesNotMatch(calls(home), /^compose stop ooye$/m);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("🔴 task 107 item 6: a box whose three were moved already (a release with task 97) moves only the bridge", () => {
  const home = upBox(`BB_APP_UID=60790\nBB_BRIDGE_UID=1000\n${DISCORD}`);
  try {
    mkdirSync(path.join(home, "state"), { recursive: true }); writeFileSync(path.join(home, "state/app-owner"), "60790\n");
    const r = runUp(home);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const c = calls(home);
    assert.doesNotMatch(c, /^compose stop web stream-ingest stream-api$/m, "the three are not stopped");
    for (const l of oneShots(c).filter((x) => !/ ooye -c /.test(x))) assert.match(l, / sh 60790 0 /, l);
    assert.match(bridgeShot(c), / sh 60793 1 \/data$/);
    assert.match(env(home), /^BB_BRIDGE_UID="?60793"?$/m);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("🔴 task 107 item 6: under an updater that does not give the bridge's folder back (one from before), the bridge stays 1000's; under this release's, it moves", async () => {
  for (const [extra, want] of [[{}, "1000"], [{ BB_APP_OWNER_RETURNS: "1" }, "1000"], [{ BB_APP_OWNER_RETURNS: "1", BB_BRIDGE_OWNER_RETURNS: "1" }, "60793"]]) {
    const home = upBox(`BB_APP_UID=1000\nBB_BRIDGE_UID=1000\n${DISCORD}`);
    const lock = await holdLock(home);
    try {
      const r = runUp(home, extra);
      assert.equal(r.status, 0, `${JSON.stringify(extra)}: ${r.stdout}\n${r.stderr}`);
      assert.match(env(home), new RegExp(`^BB_BRIDGE_UID="?${want}"?$`, "m"), JSON.stringify(extra));
      assert.match(bridgeShot(calls(home)), new RegExp(` sh ${want} ${want === "1000" ? 0 : 1} /data$`), JSON.stringify(extra));
      assert.equal(bstamp(home), want);
    } finally { try { process.kill(-lock.pid, "SIGKILL"); } catch { /* gone */ } rmSync(home, { recursive: true, force: true }); }
  }
});

test("task 107 item 6: the bridge switched off: no one-shot of its image (it may not be here); .env still records its account for the day it is switched on", () => {
  const home = upBox("BB_APP_UID=1000\nBB_BRIDGE_UID=1000\n");
  try {
    const r = runUp(home);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(bridgeShot(calls(home)), undefined);
    assert.match(env(home), /^BB_BRIDGE_UID="?60793"?$/m);
    assert.equal(bstamp(home), "", "no stamp: its folder is given whole when it is switched on");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("task 107 item 6: render gives the bridge's settings to the uid .env names", () => {
  const src = bb.split("\ncmd_render() {")[1] ?? "";
  assert.match(src, /buid=\$\(bridge_uid\)/);
  assert.match(src, /private_dir "\$BB_HOME\/rendered\/ooye" "\$buid"/);
  assert.match(src, /write_if_changed "\$BB_HOME\/rendered\/ooye\/registration\.yaml" 600 "\$buid"/);
});

// Task 107 lab, leg 4: after the bridge moved to 60793, rendered/ooye was 60793's but registration.yaml inside it
// stayed 1000's (mode 600): its content had not changed, so render kept the old file, owner and all, and the bridge
// waited for a settings file it could not read. A file whose owner or mode is not what render gives it is written.
test("🔴 task 107 lab: render rewrites a file whose content is the same but whose owner or mode is not the one it gives", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-wic-"));
  try {
    const fn = bb.match(/\nwrite_if_changed\(\) \{[^\n]*\n[\s\S]*?\n\}\n/)?.[0]; const rf = bb.match(/\nreplace_file\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn && rf, "vacuity: the functions were read");
    const f = path.join(dir, "registration.yaml");
    writeFileSync(f, "same\n", { mode: 0o644 });
    const w = (mode) => spawnSync("bash", ["-c", `set -euo pipefail; ${rf}${fn}printf 'same\\n' | write_if_changed "$1" ${mode}`, "bash", f], { encoding: "utf8" });
    let r = w("600");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "written", "same content, another mode: written");
    assert.equal((readFileSync(f, "utf8")), "same\n");
    assert.equal(spawnSync("stat", ["-c", "%a", f], { encoding: "utf8" }).stdout.trim(), "600");
    r = w("600");
    assert.equal(r.stdout.trim(), "unchanged", "and then unchanged");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Review 2, S2: the test above runs as the tester, so `chown` never runs and only the mode half is seen. Here the
// helper runs past its root gate with stand-ins for everything privileged it calls (`id`, `chown`, `stat`: an owner
// kept per inode in a folder, never a real chown): a kept file of the same content but another owner is written with
// the owner render gives, and then stays unchanged, twice in a row (an owner that flipped at every root up would not).
test("🔴 task 107 review 2: as root, the same content with another owner is written with render's owner, then unchanged twice", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-wic-root-"));
  try {
    const fn = bb.match(/\nwrite_if_changed\(\) \{[^\n]*\n[\s\S]*?\n\}\n/)?.[0]; const rf = bb.match(/\nreplace_file\(\) \{[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn && rf, "vacuity: the functions were read");
    assert.deepEqual([...new Set(fn.match(/\b(id|chown|stat|chmod|mktemp|cmp|cat|rm)\b(?= )/g))].sort(), ["cat", "chmod", "chown", "cmp", "id", "mktemp", "rm", "stat"], "vacuity: what the helper calls (a new privileged call needs its stand-in here)");
    const bin = path.join(dir, "bin"), owners = path.join(dir, "owners"), work = path.join(dir, "rendered");
    for (const d of [bin, owners, work]) mkdirSync(d);
    writeFileSync(path.join(bin, "id"), `#!/bin/bash\nif [ "$*" = "-u" ]; then echo 0; else exec /usr/bin/id "$@"; fi\n`, { mode: 0o755 });
    writeFileSync(path.join(bin, "chown"), `#!/bin/bash\nset -e; o="$1"; shift; for f in "$@"; do echo "$o" > "${owners}/$(/usr/bin/stat -c %i "$f")"; echo "$o $(basename "$f")" >> "${dir}/chowned"; done\n`, { mode: 0o755 });
    writeFileSync(path.join(bin, "stat"), `#!/bin/bash\nif [ "$1" = -c ] && [ "$2" = "%u:%g %a" ]; then i=$(/usr/bin/stat -c %i "$3") || exit 1; o=$(cat "${owners}/$i" 2>/dev/null || /usr/bin/stat -c %u:%g "$3"); echo "$o $(/usr/bin/stat -c %a "$3")"; else exec /usr/bin/stat "$@"; fi\n`, { mode: 0o755 });
    const f = path.join(work, "registration.yaml");
    writeFileSync(f, "same\n", { mode: 0o600 });
    writeFileSync(path.join(owners, spawnSync("/usr/bin/stat", ["-c", "%i", f], { encoding: "utf8" }).stdout.trim()), "1000:1000\n");
    const owner = () => spawnSync("bash", ["-c", `PATH="${bin}:$PATH" stat -c '%u:%g %a' "$1"`, "bash", f], { encoding: "utf8" }).stdout.trim();
    assert.equal(owner(), "1000:1000 600", "vacuity: the kept file is 1000's, mode 600, as leg 4 found it");
    const w = () => spawnSync("bash", ["-c", `set -euo pipefail; PATH="${bin}:$PATH"; ${rf}${fn}printf 'same\\n' | write_if_changed "$1" 600 60793`, "bash", f], { encoding: "utf8" });
    let r = w();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "written", "same content, another owner: written");
    assert.equal(owner(), "60793:60793 600", "with the owner render gives");
    assert.equal(readFileSync(f, "utf8"), "same\n");
    assert.match(readFileSync(path.join(dir, "chowned"), "utf8"), /^60793:60793 \.render\./m, "vacuity: past the root gate, through the stand-in chown");
    for (const n of [1, 2]) { r = w(); assert.equal(r.stdout.trim(), "unchanged", `then unchanged (${n})`); assert.equal(owner(), "60793:60793 600"); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("🔴 task 107 lab: the bridge's move, either way, gives its settings folder on the host to the same uid as its volume", () => {
  const set = bb.match(/\napp_owner_set\(\) \{\n[\s\S]*?\n\}\n/)?.[0] ?? "";
  const shot = set.indexOf('ooye -c "$APP_OWNER_SH" sh "$buid" "$bwhole" /data'), host = set.indexOf('chown -R -h "$buid:$buid" "$BB_HOME/rendered/ooye"');
  assert.ok(shot > 0 && host > shot, "the volume, then rendered/ooye, both to the bridge's uid");
});

// Lead, fix round 7: an owner can see which account the bridge runs as, in the Doctor's row and in status.
test("🔴 task 107 fix 7: the Doctor's account row names the bridge: amber while it is 1000's, red when it runs as another, ok with its uid", () => {
  const own = { uid: 60790, own: 60790, running: { "stream-api": "60790:60790", "stream-ingest": "60790:60790", web: "60790:60790" }, stamp: "60790", hostAccount: null, hostChecked: true };
  const row = (sa) => DOCTOR.evaluate({ host: { serviceAccount: sa }, hostState: "ok", site: null, siteError: null }).find((r) => r.id === "secrets.serviceAccount");
  let r = row({ ...own, bridge: { uid: 1000, own: 60793, running: "1000:1000" } });
  assert.equal(r.status, "warn"); assert.match(r.detail, /the Discord bridge runs as uid 1000: on most servers that is the first login account, which can then read its bot token/);
  assert.match(r.fix, /sudo blackbranch up: it gives stream-api, stream-ingest and the site their own account, and the Discord bridge its own/);
  r = row({ ...own, bridge: { uid: 60793, own: 60793, running: "1000:1000" } });
  assert.equal(r.status, "fail"); assert.match(r.detail, /the Discord bridge runs as 1000:1000, not as uid 60793/);
  r = row({ ...own, bridge: { uid: 60793, own: 60793, running: "60793:60793" } });
  assert.equal(r.status, "ok"); assert.match(r.detail, /the Discord bridge runs as uid 60793, its own account/);
  r = row({ ...own, bridge: null });
  assert.equal(r.status, "ok"); assert.doesNotMatch(r.detail, /bridge/, "switched off: not named");
});

test("🔴 task 107 fix 7: status names the bridge's account when it is switched on, and the host facts carry it", () => {
  const home = upBox(`BB_APP_UID=60790\nBB_BRIDGE_UID=1000\n${DISCORD}`);
  try {
    const go = (...a) => spawnSyncWithin(120_000, "bash", [path.join(here, "blackbranch"), ...a], { encoding: "utf8",
      env: { ...process.env, BB_HOME: home, FAKE: path.join(home, "fake"), PATH: `${path.join(home, "fake/bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(home, "bin"), BB_SYSTEMD_DIR: path.join(home, "systemd"), BB_HEALTH_WAIT: "1" } });
    const st = go("status");
    assert.match(st.stdout, /\n {2}bridge {7}the Discord bridge runs as uid 1000 — on most servers the first login account, which can read its bot token\. sudo blackbranch up gives it its own account/, st.stdout);
    mkdirSync(path.join(home, "requests"), { recursive: true });
    writeFileSync(path.join(home, "requests/doctor.req"), ""); go("process-requests");
    const f = JSON.parse(readFileSync(path.join(home, "results/doctor-host.json"), "utf8")).serviceAccount.bridge;
    assert.equal(f.uid, 1000); assert.equal(f.own, 60793);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// Review 2, L3: a uid in .env that is neither the own account nor 1000 made the row green (bridge) or grey (the three)
// while status said up refuses to start. The facts say "invalid", the row is red, and both carry the same fix.
test("🔴 task 107 review 2 L3: an invalid BB_BRIDGE_UID or BB_APP_UID is red in the Doctor and in status, with the same fix", () => {
  for (const [envLine, key, own] of [["BB_APP_UID=60790\nBB_BRIDGE_UID=12345\n", "BB_BRIDGE_UID", 60793], ["BB_APP_UID=4242\nBB_BRIDGE_UID=60793\n", "BB_APP_UID", 60790]]) {
    const home = upBox(`${envLine}${DISCORD}`);
    try {
      const go = (...a) => spawnSyncWithin(120_000, "bash", [path.join(here, "blackbranch"), ...a], { encoding: "utf8",
        env: { ...process.env, BB_HOME: home, FAKE: path.join(home, "fake"), PATH: `${path.join(home, "fake/bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(home, "bin"), BB_SYSTEMD_DIR: path.join(home, "systemd"), BB_HEALTH_WAIT: "1" } });
      const fixWords = `Set ${key}=${own} in .env`;
      const st = go("status");
      assert.match(st.stdout, new RegExp(`${key} in \\.env names neither ${own} nor 1000: sudo blackbranch up refuses to start until it does\\. ${fixWords} \\(the (bridge's|services') own account\\), then run sudo blackbranch up`), st.stdout);
      mkdirSync(path.join(home, "requests"), { recursive: true });
      writeFileSync(path.join(home, "requests/doctor.req"), ""); go("process-requests");
      const facts = JSON.parse(readFileSync(path.join(home, "results/doctor-host.json"), "utf8")).serviceAccount;
      if (key === "BB_BRIDGE_UID") { assert.equal(facts.bridge.invalid, true); assert.equal(facts.bridge.uid, null); assert.equal(facts.uidInvalid, false); }
      else { assert.equal(facts.uidInvalid, true); assert.equal(facts.uid, null); assert.equal(facts.bridge.invalid, false); }
      const row = DOCTOR.evaluate({ host: { serviceAccount: facts }, hostState: "ok", site: null, siteError: null }).find((r) => r.id === "secrets.serviceAccount");
      assert.equal(row.status, "fail", `${key}: ${row.status} ${row.detail}`);
      assert.match(row.detail, new RegExp(`${key} in \\.env names neither ${own} nor 1000: sudo blackbranch up refuses to start until it does`));
      assert.match(row.fix, new RegExp(`^${fixWords} \\(the (bridge's|services') own account\\), then run sudo blackbranch up`));
    } finally { rmSync(home, { recursive: true, force: true }); }
  }
});

// Fix round 11: write_if_changed compares owner and mode now; two renders in a row with nothing changed must write
// nothing and restart nothing (a file whose owner something else changes would say "written" at every up).
test("🔴 task 107 fix 11: a second render with nothing changed writes nothing and restarts nothing", () => {
  const home = upBox(`BB_APP_UID=60790\nBB_BRIDGE_UID=60793\n${DISCORD}`);
  try {
    const go = () => spawnSyncWithin(120_000, "bash", [path.join(here, "blackbranch"), "render"], { encoding: "utf8",
      env: { ...process.env, BB_HOME: home, FAKE: path.join(home, "fake"), PATH: `${path.join(home, "fake/bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(home, "bin"), BB_SYSTEMD_DIR: path.join(home, "systemd"), BB_HEALTH_WAIT: "1" } });
    const first = go(); assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /registration\.yaml: written/, "vacuity: the first render writes");
    rmSync(path.join(home, "fake/calls"), { force: true });
    const again = go(); assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout, /: written/, again.stdout);
    assert.doesNotMatch(calls(home), /^compose restart /m, "nothing restarted");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("vacuity: this file was read to its end", () => {
  assert.match(readFileSync(new URL(import.meta.url), "utf8").trimEnd(), /this file was read to its end[\s\S]*\}\);\nvoid ended;$/);
});
void ended;
