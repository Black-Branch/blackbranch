// Task 97, after the review: nothing starts stream-api, stream-ingest or the site on folders that are not
// their account's; the move in `up` is decided and done under the update lock; a one-shot left running is
// removed before another one starts; every sentence about who can read what is true as written.
//
// The guard (`app_owner_guard`): before any command of the host command starts or revives one of the three
// outside `up`'s own move, an unfinished move (the stamp says "moving …") or a stamp that disagrees with
// .env is either given whole to the account .env names (`give`: only where the caller holds the update
// lock — an update's own put-back) or refused with the one command that finishes it (`refuse`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fakeHome, spawnSyncWithin } from "./scratch-home.mjs";
import { DOCTOR } from "../config/doctor.mjs";

const here = import.meta.dirname;
const bb = readFileSync(path.join(here, "blackbranch"), "utf8");

// ── 1. every starter of the three is guarded (the list is read from the script) ─────────────────
// Each statement (backslash continuations joined) that runs `compose … up|restart|start|create|run`, or a
// compose function's `run`, with the function it is in.
function starters() {
  const lines = bb.split("\n");
  const out = [];
  let fn = "", body = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^([a-z_]+)\(\) *\{/.exec(lines[i]);
    if (m) { fn = m[1]; body = []; }
    let stmt = lines[i];
    while (/\\$/.test(stmt) && i + 1 < lines.length) stmt = stmt.slice(0, -1) + " " + lines[++i].trim();
    body.push(stmt);
    const code = stmt.replace(/(^|\s)#.*$/, "");
    if (/^\s*#/.test(stmt)) continue;
    if (/\b(compose|compose_next)\s+(?:--[a-z-]+\s+\S+\s+)*(up|restart|start|create|run)\b/.test(code) || /"\$1" run\b/.test(code)) {
      out.push({ fn, stmt: code.trim(), before: body.slice(0, -1).join("\n") });
    }
  }
  return out;
}
const SERVICES = [...readFileSync(path.join(here, "compose.yaml"), "utf8").split("\nnetworks:")[0].matchAll(/\n {2}([a-z][a-z0-9-]*):\n/g)].map((m) => m[1]);
const OURS = ["stream-api", "stream-ingest", "web"];
// A one-off that runs a script of the release in a service's image and writes no folder of the three.
const SCRIPT_ONE_OFF = /--entrypoint node (stream-api|web) "?\/(bb-matrix|bb-backup|bb-alerts|bb\/install|bbu)\//;
function classify(s) {
  if (s.fn === "app_owner_set") return "the owner one-shot itself (root, --rm)";
  if (s.fn === "backup_run") return "the backup image's one-shots";
  if (SCRIPT_ONE_OFF.test(s.stmt) && /--rm/.test(s.stmt)) return "a script one-off (--rm, writes none of the three's folders)";
  // The services the statement names after its subcommand: a run names one (its first service word);
  // up/restart/start/create name the ones listed, a variable ("$svc") or none (= every service).
  const sub = /\b(up|restart|start|create|run)\b/.exec(s.stmt)[1];
  const words = s.stmt.slice(s.stmt.search(/\b(up|restart|start|create|run)\b/) + sub.length).replace(/>.*$/, "").split(/\s+/).filter(Boolean);
  const named = words.filter((w) => SERVICES.includes(w));
  const variable = words.some((w) => /^"\$[a-z]/.test(w));
  const target = sub === "run" ? named.slice(0, 1) : named;
  if (!variable && target.length && !target.some((w) => OURS.includes(w))) return "not one of the three";
  if (s.fn === "cmd_up" && /\bapp_owner_up\b/.test(s.before)) return "after app_owner_up (the move itself)";
  if (/\bapp_owner_guard\b/.test(s.before)) return "guarded";
  return null;
}
test("every place the host command starts or revives stream-api, stream-ingest or the site is guarded (read from the script)", () => {
  const all = starters();
  assert.ok(all.length >= 30, `vacuity: only ${all.length} starters read`);
  const bare = all.filter((s) => classify(s) === null).map((s) => `${s.fn}: ${s.stmt.slice(0, 120)}`);
  assert.deepEqual(bare, [], "a start of one of the three without app_owner_guard before it");
  // Each place, by its function, and the decision there (give only where the caller holds the update lock).
  const guards = [];
  let fn = "";
  for (const l of bb.split("\n")) {
    const m = /^([a-z_]+)\(\) *\{/.exec(l); if (m) fn = m[1];
    if (/^\s*#/.test(l) || fn === "app_owner_guard") continue;
    const g = /\bapp_owner_guard (give|refuse)\b/.exec(l); if (g) guards.push(`${fn} ${g[1]}`);
  }
  guards.sort();
  assert.deepEqual(guards, ["cmd_apply_install refuse", "cmd_restart refuse", "cmd_set refuse", "cmd_setup_link refuse", "community_switch refuse",
    "export_lab_ca refuse", "u_restart_twice give", "u_start_again give", "update_build give", "web_candidate refuse"].sort());
});

// ── behavior, against the stand-in Docker ─────────────────────────────────────────────────────
function box(extra = "BB_APP_UID=1000\n") {
  const h = fakeHome(extra);
  for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests", "results", "release", "bin", "state/update"]) mkdirSync(path.join(h.home, d), { recursive: true });
  symlinkSync(here, path.join(h.home, "release/install"));
  // The stand-in Docker names the bundle's services when asked (restart checks the name first).
  const dk = readFileSync(path.join(h.fake, "bin/docker"), "utf8").replace('case "$*" in\n', 'case "$*" in\n  "compose config --services") printf \'stream-api\\nstream-ingest\\nweb\\npostgres\\n\'; exit 0 ;;\n');
  writeFileSync(path.join(h.fake, "bin/docker"), dk, { mode: 0o755 });
  return h;
}
const runIn = (h, args, extra = {}) => spawnSyncWithin(300_000, "bash", [path.join(here, "blackbranch"), ...args], {
  encoding: "utf8",
  env: { ...process.env, BB_HOME: h.home, FAKE: h.fake, PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(h.home, "bin"),
    BB_SYSTEMD_DIR: path.join(h.home, "systemd"), BB_HEALTH_WAIT: "1", FAKE_RUN_STATUS: "0", ...extra },
});
const stamp = (h) => { try { return readFileSync(path.join(h.home, "state/app-owner"), "utf8").trim(); } catch { return ""; } };
const shots = (c) => c.split("\n").filter((l) => /--user 0:0 --entrypoint sh /.test(l));

test("an unfinished move: restart, set, apply-install and the setup link refuse with the one command; nothing of the three starts", () => {
  const h = box();
  try {
    writeFileSync(path.join(h.home, "state/app-owner"), "moving 60790\n");
    for (const args of [["restart", "stream-api"], ["restart", "web"], ["set", "SITE_TAGLINE", "x"], ["setup-link", "--new"]]) {
      rmSync(path.join(h.fake, "calls"), { force: true });
      const r = runIn(h, args);
      assert.notEqual(r.status, 0, args.join(" "));
      assert.match(r.stderr, /the services' folders are part-way through a move to another account \(moving 60790\).*run: sudo blackbranch up/, args.join(" "));
      assert.doesNotMatch(h.calls(), /^compose (restart|up)/m, `${args.join(" ")}: nothing started`);
    }
    // A stamp that disagrees with .env is the same fault.
    writeFileSync(path.join(h.home, "state/app-owner"), "60790\n");
    const r = runIn(h, ["restart", "stream-api"]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /run: sudo blackbranch up/);
    // Consistent: the restart runs.
    writeFileSync(path.join(h.home, "state/app-owner"), "1000\n"); rmSync(path.join(h.fake, "calls"), { force: true });
    const ok = runIn(h, ["restart", "stream-api"]);
    assert.equal(ok.status, 0, ok.stderr); assert.match(h.calls(), /^compose restart stream-api$/m);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("a whole move in up removes the three's stopped containers after the stop: none carrying the old user is left to restart", () => {
  const h = box();
  try {
    const r = runIn(h, ["up"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const c = h.calls();
    const stop = c.search(/^compose stop web stream-ingest stream-api$/m), rm = c.search(/^compose rm -f web stream-ingest stream-api$/m);
    const first = c.indexOf(shots(c)[0]);
    assert.ok(stop >= 0 && rm > stop && first > rm, "stop, remove, then move");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

// ── 2. a one-shot left running is removed before the next one starts ─────────────────────────────
test("before its one-shots, the move removes this project's leftover owner one-shots of stream-api and the site (and only those)", () => {
  const h = box();
  try {
    // The stand-in Docker lists one leftover for each service when asked by the owner one-shot's labels.
    const docker = readFileSync(path.join(h.fake, "bin/docker"), "utf8").replace('case "$*" in\n', `case "$*" in
  "ps -aq --filter label=com.docker.compose.project="*" --filter label=com.docker.compose.oneoff=True --filter label=com.docker.compose.service=stream-api --filter label=${"com.blackbranch.owner-move=1"}") echo leftover-api; exit 0 ;;
  "ps -aq --filter label=com.docker.compose.project="*" --filter label=com.docker.compose.oneoff=True --filter label=com.docker.compose.service=web --filter label=${"com.blackbranch.owner-move=1"}") echo leftover-web; exit 0 ;;
`);
    writeFileSync(path.join(h.fake, "bin/docker"), docker, { mode: 0o755 });
    const r = runIn(h, ["up"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const c = h.calls();
    const rmAt = c.search(/^rm -fv leftover-api leftover-web$/m);
    assert.ok(rmAt >= 0, c);
    assert.ok(rmAt < c.indexOf(shots(c)[0]), "removed before the first one-shot starts");
    for (const l of shots(c)) assert.match(l, /--label com\.blackbranch\.owner-move=1/, "each one-shot carries the label its clean-up looks for");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("the one-shot's own script ends on TERM: its chown runs as a child it waits for, and a trap stops both", () => {
  const sh = bb.match(/^APP_OWNER_SH='([^']*)'$/m)?.[1] ?? "";
  assert.match(sh, /trap '?[^;]*kill[^;]*' TERM INT|trap "[^"]*kill[^"]*" TERM INT/);
  assert.match(sh, /chown -R -h "\$u:\$u" "\$p" & c=\$!; wait "\$c"/);
});

// ── 3. the move is decided and done under its own lock; the update lock is only tested ───────────
test("up's move holds the move's own lock (state/app-owner.lock) while its one-shots run, and only tests the update lock", () => {
  const h = box();
  try {
    // The stand-in one-shot records what it sees of both locks while it runs.
    const docker = readFileSync(path.join(h.fake, "bin/docker"), "utf8").replace('case "$*" in\n', `case "$*" in
  *"--user 0:0 --entrypoint sh"*) { flock -n "$BB_HOME/state/app-owner.lock" true && echo owner-free || echo owner-held; flock -n "$BB_HOME/state/update.lock" true && echo update-free || echo update-held; } >> "$FAKE/lock-seen"; exit 0 ;;
`);
    writeFileSync(path.join(h.fake, "bin/docker"), docker, { mode: 0o755 });
    writeFileSync(path.join(h.home, "state/update.lock.up"), "4242\n");
    const r = runIn(h, ["up"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const seen = readFileSync(path.join(h.fake, "lock-seen"), "utf8").trim().split("\n");
    assert.deepEqual(seen, ["owner-held", "update-free", "owner-held", "update-free"]);
    assert.equal(spawnSync("flock", ["-n", path.join(h.home, "state/app-owner.lock"), "true"]).status, 0, "released after the move");
    assert.ok(!existsSync(path.join(h.home, "state/update.lock.up")), "an earlier build's mark is removed (nothing reads it)");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("update_running is what it was before this task: it never waits for or reports up's move (the nightly backup does not wait on it)", async () => {
  const h = box("");
  const holder = spawn("flock", [path.join(h.home, "state/app-owner.lock"), "sleep", "30"], { stdio: "ignore", detached: true });
  try {
    for (let i = 0; i < 50 && spawnSync("flock", ["-n", path.join(h.home, "state/app-owner.lock"), "true"]).status === 0; i++) await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    const r = runIn(h, ["backup", "--scheduled"], { BB_BACKUP_TARGET_FILE: "/nonexistent" });
    assert.ok(Date.now() - t0 < 10_000, "the backup did not wait for a move");
    assert.doesNotMatch(r.stdout + r.stderr, /an update is running/);
    assert.match(bb, /^update_running\(\) \{ \[ -f "\$STATE\/update\.lock" \] && ! flock -n "\$STATE\/update\.lock" true; \}$/m);
  } finally { try { process.kill(-holder.pid, "SIGKILL"); } catch { /* gone */ } rmSync(h.home, { recursive: true, force: true }); }
});

// ── 4. every sentence true as written ──────────────────────────────────────────────────────────
test("status and the doctor look the services' uid up: a host account with it is named (red); 'no login account' only when none; 'not checked' without getent", () => {
  const h = box("BB_APP_UID=60790\n");
  try {
    writeFileSync(path.join(h.home, "state/app-owner"), "60790\n");
    writeFileSync(path.join(h.fake, "bin/getent"), '#!/bin/sh\n[ "$1 $2" = "passwd 60790" ] && { echo "casey:x:60790:60790::/home/casey:/bin/bash"; exit 0; }\nexit 2\n', { mode: 0o755 });
    let st = runIn(h, ["status"]);
    assert.match(st.stdout, /account {6}the host account casey has uid 60790, the one stream-api, stream-ingest and the site run as: it can read what they run with/);
    writeFileSync(path.join(h.fake, "bin/getent"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    st = runIn(h, ["status"]);
    assert.match(st.stdout, /account {6}stream-api, stream-ingest and the site run as uid 60790, which no login account has/);
    writeFileSync(path.join(h.home, "state/app-owner"), "moving 60790\n");
    st = runIn(h, ["status"]);
    assert.match(st.stdout, /account {6}NOT FINISHED: the services' folders are part-way through a move/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
  const row = (sa) => DOCTOR.evaluate({ host: { v: 1, at: "2026-11-20T00:00:00Z", serviceAccount: sa }, hostState: "ok", site: {}, siteError: null }).find((r) => r.id === "secrets.serviceAccount");
  const run = { "stream-api": "60790:60790", "stream-ingest": "60790:60790", web: "60790:60790" };
  let r = row({ uid: 60790, own: 60790, running: run, stamp: "60790", hostAccount: "casey", hostChecked: true });
  assert.equal(r.status, "fail"); assert.match(r.detail, /the host account casey has uid 60790/); assert.match(r.fix, /uid 60790/);
  r = row({ uid: 60790, own: 60790, running: run, stamp: "60790", hostAccount: null, hostChecked: false });
  assert.equal(r.status, "grey"); assert.match(r.detail, /not checked/);
  r = row({ uid: 60790, own: 60790, running: run, stamp: "moving 60790", hostAccount: null, hostChecked: true });
  assert.equal(r.status, "fail"); assert.match(r.detail, /part-way through a move/);
  r = row({ uid: 1000, own: 60790, running: run, stamp: "60790", hostAccount: null, hostChecked: true });
  assert.equal(r.status, "fail", "the stamp and .env disagree");
  r = row({ uid: 60790, own: 60790, running: run, stamp: "60790", hostAccount: null, hostChecked: true });
  assert.equal(r.status, "ok"); assert.match(r.detail, /which no account on this server has/);
});

test("the comments say who owns what as it is", () => {
  assert.doesNotMatch(bb, /1000 the site's drop box\s+# and its recovery sheet|1000 the site's drop box\n\s*# and its recovery sheet/);
  assert.doesNotMatch(bb, /65532 owns cloudflared\/, 1000 the site's drop box/);
  const compose = readFileSync(path.join(here, "compose.yaml"), "utf8");
  assert.doesNotMatch(compose, /owned by the image's user/);
  const fix = DOCTOR.CHECKS.find((c) => c.id === "secrets.serviceAccount").fix;
  assert.doesNotMatch(fix, /a few seconds/);
});

// Vacuity: this file was read to its end.
test("vacuity: the guard test file ends here", () => { assert.ok(true); });
