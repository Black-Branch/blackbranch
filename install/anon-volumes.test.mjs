// No service of the bundle makes an anonymous volume (task 107, the lab's leftover). Run: node --test install/
// An image that declares a VOLUME the service does not mount gets an anonymous volume; once Compose has recreated
// that container (a new image: every release for the bridge's image), `docker compose down -v` no longer removes it
// (measured on Docker 29.10 / Compose 5.8), so an owner's disk keeps it. Every such path gets a mount of its own: a
// tmpfs where nothing is kept there. The backup one-offs (`compose run --rm`) take theirs with them, and a stopped
// one's container is removed with -v (docker rm -fv).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dockerScope } from "./docker-scope.mjs";
import { fakeHome } from "./scratch-home.mjs";

const here = import.meta.dirname;
const CI = process.env.CI === "true";
const docker = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const skip = docker ? false : CI ? assert.fail("docker compose is required in CI") : "docker compose not installed";
const compose = readFileSync(path.join(here, "compose.yaml"), "utf8");
const block = (svc) => compose.split(`\n  ${svc}:\n`)[1]?.split(/\n {2}[a-z#]/)[0] ?? "";
// The VOLUMEs each image declares: our bridge image's from its Dockerfile; the pinned pgvector/pgvector:pg18 declares
// /var/lib/postgresql (docker image inspect, 2026-11-24).
const OOYE = [...readFileSync(path.join(here, "ooye/Dockerfile"), "utf8").matchAll(/^VOLUME (\S+)$/gm)].map((m) => m[1]);
const PGVECTOR = ["/var/lib/postgresql"];
const mounts = (b) => [...b.matchAll(/\n {6}- (?:[^:\n]+:)?(\/[^:\n]+)(?::ro)?\n/g)].map((m) => m[1]).concat([...b.matchAll(/\n {4}tmpfs: \[([^\]]*)\]/g)].flatMap((m) => m[1].split(",").map((x) => x.trim().split(":")[0])));

test("every long-running service whose image declares a VOLUME mounts something there (no anonymous volume)", () => {
  assert.deepEqual(OOYE, ["/data"], "vacuity: the bridge image's VOLUME was read");
  const cases = [["ooye", OOYE], ["ooye-janitor", OOYE], ["postgres", PGVECTOR], ["migrate", PGVECTOR]];
  for (const [svc, vols] of cases) {
    const b = block(svc); assert.ok(b, `vacuity: ${svc}`);
    for (const v of vols) assert.ok(mounts(`\n${b}\n`).includes(v), `${svc}: nothing is mounted at ${v} (its image's VOLUME): an anonymous volume`);
  }
  assert.match(block("ooye-janitor"), /\n {4}tmpfs: \[\/data\]/);
  assert.match(block("migrate"), /\n {4}tmpfs: \[\/var\/lib\/postgresql\]/);
});

// The mechanism, for real: a stand-in image with a VOLUME, recreated once (a new image), then down -v.
test("real Docker: recreated with a new image, a service's unmounted VOLUME outlives down -v; a tmpfs there leaves nothing", { skip, timeout: 300_000 }, (t) => {
  const scope = dockerScope(t);
  const dir = mkdtempSync(path.join(tmpdir(), "bb-anon-"));
  const anon = () => spawnSync("docker", ["volume", "ls", "-q", "--filter", "dangling=true"], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
  try {
    writeFileSync(path.join(dir, "Dockerfile"), "FROM alpine:3.20\nARG N\nRUN mkdir -p /data && echo $N > /n\nVOLUME /data\n");
    const tag = (n) => `bbanon${process.pid}:${n}`;
    for (const n of ["one", "two"]) assert.equal(spawnSync("docker", ["build", "-q", ...scope.imageLabels, "--build-arg", `N=${n}`, "-t", tag(n), dir], { encoding: "utf8" }).status, 0);
    const left = {};
    for (const [name, extra] of [["without", ""], ["tmpfs", "    tmpfs: [/data]\n"]]) {
      const project = scope.project(`bbanon${process.pid}${name === "tmpfs" ? "1" : "0"}`);
      const p = path.join(dir, name); spawnSync("mkdir", ["-p", p]);
      const mine = new Set(); // the volumes mounted at /data in this project's containers: this test's own
      for (const n of ["one", "two"]) {
        writeFileSync(path.join(p, "compose.yaml"), `services:\n  j:\n    image: ${tag(n)}\n    command: ["sleep", "600"]\n${extra}`);
        const ov = scope.composeLabels(p, [path.join(p, "compose.yaml")]);
        const r = spawnSync("docker", ["compose", "-p", project, "--project-directory", p, "-f", path.join(p, "compose.yaml"), "-f", ov, "up", "-d"], { encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
        for (const v of spawnSync("bash", ["-c", `docker ps -aq --filter label=com.docker.compose.project=${project} | xargs -r docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}} {{end}}{{end}}'`], { encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean)) mine.add(v);
      }
      spawnSync("docker", ["compose", "-p", project, "--project-directory", p, "-f", path.join(p, "compose.yaml"), "down", "-v"], { encoding: "utf8" });
      left[name] = [...mine].filter((v) => anon().includes(v));
      for (const v of left[name]) spawnSync("docker", ["volume", "rm", v]); // this test's own, by name
    }
    assert.equal(left.without.length, 1, `vacuity: the mechanism (an unmounted VOLUME, recreated) leaves one here (${left.without.length})`);
    assert.equal(left.tmpfs.length, 0, "a tmpfs at the VOLUME's path leaves nothing");
    for (const n of ["one", "two"]) spawnSync("docker", ["image", "rm", tag(n)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Lab run of the fix round: on a box from before, Compose carries the old container's anonymous volume over to the
// recreated one, tmpfs or not (it mounted both at /data). So up retires such a container with its volume first.
test("🔴 up removes, with its anonymous volume, a janitor or migrate container that still holds one where its tmpfs now is", () => {
  const h = fakeHome(`COMPOSE_PROFILES=tunnel,discord\nBB_TLS_MODE=tunnel\nDISCORD_BOT_TOKEN=MTAwMDAwMDAwMDAwMDAwMDAw.Gabcde.bot-token-for-the-test_0123\nDISCORD_CLIENT_SECRET=client-secret-for-the-test_0123\n`);
  try {
    for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests", "results", "release", "bin"]) spawnSync("mkdir", ["-p", path.join(h.home, d)]);
    symlinkSync(here, path.join(h.home, "release/install"));
    writeFileSync(path.join(h.fake, "anon-ooye-janitor"), "");
    writeFileSync(path.join(h.fake, "anon-id-ooye-janitor"), `volume ${"a".repeat(64)} /data\nvolume janitor-socket /run/janitor\n`);
    writeFileSync(path.join(h.fake, "anon-migrate"), "");
    writeFileSync(path.join(h.fake, "anon-id-migrate"), "bind - /migrations\n");
    const r = h.runWith({ BB_BIN_DIR: path.join(h.home, "bin"), BB_SYSTEMD_DIR: path.join(h.home, "systemd"), BB_HEALTH_WAIT: "1", FAKE_RUN_STATUS: "0" }, "up");
    assert.equal(r.status, 0, r.stderr);
    const c = readFileSync(path.join(h.fake, "calls"), "utf8");
    // Neither compose rm -v nor docker rm -v takes a volume Compose carried over (measured): it is removed by name.
    const rm = c.search(/^compose rm -sf ooye-janitor$/m), vol = c.search(new RegExp(`^volume rm -- ${"a".repeat(64)}$`, "m")), start = c.search(/^compose up -d$/m);
    assert.ok(rm >= 0 && vol > rm && start > vol, `the janitor's container, then its volume by name, before everything starts:\n${c}`);
    assert.doesNotMatch(c, /^compose rm -sf migrate$/m, "a container with no anonymous volume stays");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

// The same retirement, for real: a container Compose recreated carries its old anonymous volume; the host command's
// own anon_volumes_retire (run as it is, with this project as its compose) removes the container and that volume.
test("real Docker: anon_volumes_retire removes a carried-over anonymous volume that compose rm -v and docker rm -v leave", { skip, timeout: 300_000 }, (t) => {
  const scope = dockerScope(t);
  const dir = mkdtempSync(path.join(tmpdir(), "bb-anon-"));
  try {
    writeFileSync(path.join(dir, "Dockerfile"), "FROM alpine:3.20\nARG N\nRUN echo $N > /n\nVOLUME /data\n");
    const tag = (n) => `bbanonr${process.pid}:${n}`;
    for (const n of ["one", "two"]) assert.equal(spawnSync("docker", ["build", "-q", ...scope.imageLabels, "--build-arg", `N=${n}`, "-t", tag(n), dir], { encoding: "utf8" }).status, 0);
    const project = scope.project(`bbanonr${process.pid}`);
    const file = path.join(dir, "compose.yaml");
    let vol = "";
    for (const n of ["one", "two"]) {
      writeFileSync(file, `services:\n  j:\n    image: ${tag(n)}\n    command: ["sleep", "600"]\n`);
      const ov = scope.composeLabels(dir, [file]);
      assert.equal(spawnSync("docker", ["compose", "-p", project, "--project-directory", dir, "-f", file, "-f", ov, "up", "-d"], { encoding: "utf8" }).status, 0);
      vol = spawnSync("bash", ["-c", `docker inspect -f '{{range .Mounts}}{{.Name}}{{end}}' $(docker ps -aq --filter label=com.docker.compose.project=${project})`], { encoding: "utf8" }).stdout.trim();
    }
    assert.match(vol, /^[0-9a-f]{64}$/, "vacuity: the recreated container holds an anonymous volume");
    const fn = readFileSync(path.join(here, "blackbranch"), "utf8").match(/\nanon_volumes_retire\(\) \{\n[\s\S]*?\n\}\n/)?.[0];
    assert.ok(fn, "vacuity: the function was read");
    const r = spawnSync("bash", ["-c", `set -euo pipefail; info() { echo "$*"; }; compose() { docker compose -p "${project}" --project-directory "${dir}" -f "${file}" "$@"; }; ANON_RETIRE=(j:/data); ${fn} anon_volumes_retire`], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /j: removed its old container and the unused anonymous volume it held at \/data/);
    assert.notEqual(spawnSync("docker", ["volume", "inspect", vol]).status, 0, "the carried-over volume is gone");
    for (const n of ["one", "two"]) spawnSync("docker", ["image", "rm", tag(n)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
