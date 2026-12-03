// Task 97, after the review: a one-shot left running cannot fight the way back. RUN in Docker (skipped
// without it outside CI, like the other Docker suites), with the host command's own one-shot script
// (APP_OWNER_SH) and its own clean-up (app_owner_leftovers_clear), over a real volume with many files:
//   1. TERM ends the one-shot at once (its sh is PID 1: without a trap it ignores TERM and chowns on);
//   2. the client killed mid-run (as an update stopped mid-move kills its `docker compose run`) leaves the
//      container running; the clean-up removes it, and afterwards no file changes owner any more.
// Local names only (bb-t97-own-*); everything it makes is removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dockerScope } from "./docker-scope.mjs";

const here = import.meta.dirname;
const CI = process.env.CI === "true";
const docker = spawnSync("docker", ["version"], { stdio: "ignore" }).status === 0;
const skip = docker ? false : CI ? assert.fail("docker is required in CI") : "docker not installed";
const IMG = "node:26.13.1-trixie-slim";
const ID = `bb-t97-own-${process.pid}`;
const PROJECT = `bbt97own${process.pid}`;
const bb = readFileSync(path.join(here, "blackbranch"), "utf8");
const SH = bb.match(/^APP_OWNER_SH='([^']*)'$/m)?.[1];
const d = (args, opts = {}) => spawnSync("docker", args, { encoding: "utf8", ...opts });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Files in the volume NOT owned by uid, counted from a container of its own.
const notOwned = (vol, uid, labels = []) => Number(d(["run", "--rm", ...labels, "--network", "none", "-v", `${vol}:/t:ro`, IMG, "sh", "-c", `find /t ! -uid ${uid} | wc -l`]).stdout.trim());
// The labels Compose puts on a `run` one-off of a service, and the owner one-shot's own.
const labels = (svc) => ["--label", `com.docker.compose.project=${PROJECT}`, "--label", "com.docker.compose.oneoff=True",
  "--label", `com.docker.compose.service=${svc}`, "--label", "com.blackbranch.owner-move=1"];

test("the owner one-shot ends on TERM, and one whose client was killed is removed by the clean-up: no file changes after", { skip, timeout: 600_000 }, async (t) => {
  assert.ok(SH, "APP_OWNER_SH");
  const scope = dockerScope(t);
  if (d(["image", "inspect", IMG]).status !== 0) assert.equal(d(["pull", "-q", IMG]).status, 0, `could not fetch ${IMG}`);
  const vol = `${ID}-vol`;
  d(["volume", "rm", "-f", vol]);
  assert.equal(d(["volume", "create", ...scope.labels, vol]).status, 0);
  const work = mkdtempSync(path.join(tmpdir(), "bb-t97-own-"));
  try {
    // A large tree, uid 1000's (a box from before): 400 folders × 1000 files; the one-shots get 5 % of a CPU,
    // so a whole chown takes far longer than the moments this test waits (a slow disk, a busy box).
    const fill = d(["run", "--rm", ...scope.labels, "--network", "none", "-v", `${vol}:/t`, IMG, "sh", "-c",
      "cd /t && for i in $(seq 1 400); do mkdir d$i && (cd d$i && seq 1 1000 | xargs touch); done && chown -R 1000:1000 /t && find /t | wc -l"]);
    assert.equal(fill.status, 0, fill.stderr);
    assert.ok(Number(fill.stdout.trim()) > 400_000, "vacuity: the tree is large");

    // 1. TERM: the container ends within a few seconds, and the files stop changing.
    const a = `${ID}-a`;
    d(["rm", "-fv", a]);
    assert.equal(d(["run", "-d", ...scope.labels, "--name", a, ...labels("stream-api"), "--user", "0:0", "--cpus", "0.05", "-v", `${vol}:/t`, "--entrypoint", "sh", IMG, "-c", SH, "sh", "60790", "1", "/t"]).status, 0);
    await sleep(300);
    const t0 = Date.now();
    d(["kill", "-s", "TERM", a]);
    let state = "";
    for (let i = 0; i < 50; i++) { state = d(["inspect", "-f", "{{.State.Running}}", a]).stdout.trim(); if (state === "false") break; await sleep(100); }
    assert.equal(state, "false", "the one-shot ended on TERM");
    assert.ok(Date.now() - t0 < 5000, `it took ${Date.now() - t0} ms`);
    const afterTerm = notOwned(vol, 60790, scope.labels);
    await sleep(1500);
    assert.equal(notOwned(vol, 60790, scope.labels), afterTerm, "no file changed after it ended");
    assert.ok(afterTerm > 0, "vacuity: it was stopped part-way (some files still 1000's)");
    d(["rm", "-fv", a]);

    // 2. The client killed mid-run: the container runs on; the clean-up removes it; nothing changes after.
    d(["run", "--rm", ...scope.labels, "--network", "none", "-v", `${vol}:/t`, IMG, "chown", "-R", "1000:1000", "/t"]);
    const b = `${ID}-b`;
    const client = spawn("docker", ["run", ...scope.labels, "--name", b, ...labels("web"), "--user", "0:0", "--cpus", "0.05", "-v", `${vol}:/t`, "--entrypoint", "sh", IMG, "-c", SH, "sh", "60790", "1", "/t"], { stdio: "ignore" });
    for (let i = 0; i < 100 && d(["inspect", "-f", "{{.State.Running}}", b]).stdout.trim() !== "true"; i++) await sleep(50);
    await sleep(200);
    client.kill("SIGKILL");
    await sleep(300);
    assert.equal(d(["inspect", "-f", "{{.State.Running}}", b]).stdout.trim(), "true", "vacuity: the container outlived its client, as a killed `compose run` leaves it");
    // The host command's own clean-up, for this project (its function, run as written).
    const fn = bb.match(/^app_owner_leftovers_clear\(\) \{[\s\S]*?\n\}\n/m)?.[0];
    assert.ok(fn, "app_owner_leftovers_clear");
    writeFileSync(path.join(work, "env"), `COMPOSE_PROJECT_NAME=${PROJECT}\n`);
    const r = spawnSync("bash", ["-c", `env_get() { sed -n "s/^$1=//p" "$ENV_FILE"; }; info() { echo "$*"; }; ${fn}\napp_owner_leftovers_clear`],
      { encoding: "utf8", env: { ...process.env, ENV_FILE: path.join(work, "env") } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(d(["inspect", b]).status, 1, "the leftover one-shot is gone");
    const after = notOwned(vol, 60790, scope.labels);
    await sleep(1500);
    assert.equal(notOwned(vol, 60790, scope.labels), after, "no file changed after the clean-up");
  } finally {
    for (const c of [`${ID}-a`, `${ID}-b`]) d(["rm", "-fv", c]);
    d(["volume", "rm", "-f", vol]);
    rmSync(work, { recursive: true, force: true });
  }
});
