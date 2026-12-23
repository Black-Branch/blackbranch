// How the project's own images reach a box (task 74): a released install PULLS every one of them by
// digest and builds none; a checkout builds them from its source. Run with `node --test install/`.
// Every host command here runs against scratch-home's stand-in docker and systemctl (never the real ones).
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeHome, standIn, deadline, killTree } from "./scratch-home.mjs";
import { APP_IMAGE_NAMES, pinAppImages } from "./update/release.mjs";
import { DOCTOR } from "../config/doctor.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const D = (c) => `sha256:${c.repeat(64)}`;
const REF = Object.fromEntries(APP_IMAGE_NAMES.map((n, i) => [n, `ghcr.io/black-branch/blackbranch-${n}:9.9.9@${D("abcde"[i])}`]));

// A home whose release is a checkout (the repo's own install/, build lines and all) or a published
// release's shape (the same files, with every image of ours pinned by digest as `cut` writes it).
function home(shape, extra = "") {
  const h = fakeHome(`BB_TLS_MODE=direct\n${extra}`);
  mkdirSync(path.join(h.home, "release")); mkdirSync(path.join(h.home, "bin")); mkdirSync(path.join(h.home, "systemd"));
  symlinkSync(path.join(root, "config"), path.join(h.home, "release/config"));
  if (shape === "checkout") symlinkSync(here, path.join(h.home, "release/install"));
  else {
    cpSync(here, path.join(h.home, "release/install"), { recursive: true, filter: (f) => !f.includes(`${path.sep}node_modules`) });
    const pinned = pinAppImages(readFileSync(path.join(here, "compose.yaml"), "utf8"), REF);
    assert.deepEqual(pinned.missing, []);
    writeFileSync(path.join(h.home, "release/install/compose.yaml"), pinned.text);
  }
  const up = (env = {}) => h.runWith({ BB_BIN_DIR: path.join(h.home, "bin"), BB_SYSTEMD_DIR: path.join(h.home, "systemd"), BB_HEALTH_WAIT: "1", FAKE_RUN_STATUS: "0", ...env }, "up");
  const done = () => rmSync(h.home, { recursive: true, force: true });
  return { ...h, up, done };
}
// A bash snippet run with the home's stand-in docker first on PATH.
const spawnSyncBash = (script, h) => spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, FAKE: h.fake, FAKE_TRACK_TAGS: "1", PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin` } });
const pulls = (calls) => calls.split("\n").filter((l) => l.startsWith("pull -q ")).map((l) => l.slice(8));
const builds = (calls) => calls.split("\n").filter((l) => / build( |$)/.test(l));

test("a released install pulls every image of ours by digest and builds none (the bridge's only where it runs)", () => {
  const h = home("release");
  try {
    const r = h.up();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(pulls(h.calls()).sort(), [REF.backup, REF["stream-api"], REF["stream-ingest"], REF.web].sort());
    assert.deepEqual(builds(h.calls()), [], "nothing is built on a released box");
    assert.match(r.stdout, /Fetching the images of release local by digest \(stream-api stream-ingest web backup\)/);
    assert.doesNotMatch(r.stdout, /Building the images/);
  } finally { h.done(); }
  const b = home("release", "COMPOSE_PROFILES=discord");
  try {
    const r = b.up();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok(pulls(b.calls()).includes(REF.ooye), "the bridge's image, where the bridge is on");
    assert.deepEqual(builds(b.calls()), []);
  } finally { b.done(); }
});

test("a checkout builds every image of ours from its source, and fetches none of them", () => {
  const h = home("checkout");
  try {
    const r = h.up();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(builds(h.calls()), ["compose --profile backup build stream-api stream-ingest web backup"]);
    assert.deepEqual(pulls(h.calls()), []);
  } finally { h.done(); }
  const b = home("checkout", "COMPOSE_PROFILES=discord");
  try {
    const r = b.up();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(builds(b.calls()), ["compose --profile backup build stream-api stream-ingest web backup ooye"], "the bridge's, where it runs");
  } finally { b.done(); }
});

// What Docker says when a pull fails, as the box meets it: each becomes a plain reason, and nothing starts.
const PULL_FAILURES = [
  ["registry unreachable", 'Error response from daemon: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io on 127.0.0.53:53: no such host',
    /could not reach the internet to download \(DNS or the connection failed\)/],
  ["refused connection", 'Error response from daemon: Get "https://ghcr.io/v2/": dial tcp 140.82.112.33:443: connect: connection refused',
    /could not reach the internet to download/],
  ["rate limit", "Error response from daemon: toomanyrequests: retry-after: 120ms, allowed: 44000/minute",
    /the image registry's download limit for this server's address was reached/],
  ["digest not found", `Error response from daemon: manifest for ${REF["stream-api"]} not found: manifest unknown: manifest unknown`,
    /the image registry has no image by the digest the release names \(digest not found\)/],
  ["not public", `Error response from daemon: Head "https://ghcr.io/v2/black-branch/blackbranch-stream-api/manifests/${D("b")}": denied`,
    /the image registry refused to hand the image over \(denied\)/],
  ["registry down", "Error response from daemon: received unexpected HTTP status: 503 Service Unavailable",
    /the image registry is not answering properly right now \(it answered with a server error/],
];
test("a pull that fails says what failed in plain words, and nothing is started", () => {
  for (const [what, text, says] of PULL_FAILURES) {
    const h = home("release");
    try {
      writeFileSync(path.join(h.fake, "fail-1"), `pull -q ${REF["stream-api"]}\n${text}\n`);
      const r = h.up();
      assert.notEqual(r.status, 0, what);
      assert.match(r.stderr, new RegExp(`the stream-api image of release local could not be fetched \\(ghcr\\.io/black-branch/blackbranch-stream-api:9\\.9\\.9@sha256:b{12}…\\) — `), what);
      assert.match(r.stderr, says, `${what}\n${r.stderr}`);
      assert.ok(r.stderr.includes(text), `${what}: Docker's own words are shown too`);
      assert.doesNotMatch(h.calls(), /^compose up/m, `${what}: nothing was started`);
    } finally { h.done(); }
  }
});

test("restart: `up` again with the registry down starts from the images already here, fetching nothing", () => {
  const h = home("release");
  try {
    let r = h.up();
    assert.equal(r.status, 0, r.stderr);
    // The registry is now down for every image, and the box restarts (its record of the images is gone too).
    for (const f of ["state/images", "state/images.local"]) rmSync(path.join(h.home, f), { force: true });
    for (const [i, n] of APP_IMAGE_NAMES.entries()) writeFileSync(path.join(h.fake, `fail-${i + 10}`), `pull -q ${REF[n]}\nError response from daemon: received unexpected HTTP status: 503 Service Unavailable\n`);
    writeFileSync(path.join(h.fake, "calls"), "");
    r = h.up();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(pulls(h.calls()), [], "an image already here is never fetched again");
    assert.match(h.calls(), /^compose up -d$/m, "the site starts");
  } finally { h.done(); }
});

test("retry: after a failed pull, the same `up` fetches what is missing and starts", () => {
  const h = home("release");
  try {
    writeFileSync(path.join(h.fake, "fail-1"), `pull -q ${REF.backup}\nError response from daemon: received unexpected HTTP status: 503 Service Unavailable\n`);
    let r = h.up();
    assert.notEqual(r.status, 0);
    const first = pulls(h.calls());
    rmSync(path.join(h.fake, "fail-1"));
    r = h.up();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const all = pulls(h.calls());
    assert.deepEqual(all.slice(first.length), [REF.backup], "only what the first run could not fetch");
  } finally { h.done(); }
});

// The backup image is the release's like every other: a released box pulls it when the backup needs it first.
test("the backup's image: pulled by a released box, built by a checkout", () => {
  const bb = readFileSync(path.join(here, "blackbranch"), "utf8");
  const fn = bb.slice(bb.indexOf("\nbackup_image() {"), bb.indexOf("\n}\n", bb.indexOf("\nbackup_image() {")));
  assert.match(fn, /local ref; ref=\$\(app_image backup\)/);
  assert.match(fn, /if built_here backup; then say "Building the backup image \(once\)"; compose build backup; return; fi/);
  assert.match(fn, /say "Fetching the backup image \(once\): \$\(image_label "\$ref"\)"\n {2}# [^\n]*\n {2}if image_pull "\$ref"; then\n {4}local_name backup "\$\(release_tag\)" && return 0\n {4}echo "the backup image could not be given its local name \(said above\): free some disk space or restart Docker, then run the same command again" >&2; return 1\n {2}fi\n {2}echo "the backup image could not be fetched \(\$\(image_label "\$ref"\)\) — \$IMAGE_PULL_WHY" >&2; return 1$/);
  // A backup that cannot have its image records why (the update's backup step reads that record).
  assert.match(bb, /backup_image \|\| \{ backup_record false "" "the backup image is not on this server \(it could not be built or fetched\)"/);
  // The verifier runs in the INSTALLED release's stream-api image, whichever way it arrived.
  assert.match(bb, /--entrypoint node "\$\(app_image stream-api\)" \/bbu\/release\.mjs "\$@"/);
  assert.doesNotMatch(bb.replace(/^\s*#.*$/gm, ""), /"blackbranch\/(stream-api|stream-ingest|backup|ooye|web):\$\(release_tag\)"/, "no image of ours is named by a built tag alone");
  // Read to the end of the file.
  assert.match(bb, /\n {2}\*\) die "unknown command \\"\$cmd\\" \(blackbranch help\)" ;;\nesac\n$/);
});

// ── the publisher's side: tools/release.mjs image (a stand-in docker; nothing is built or pushed) ──
function imageTree(dir) {
  mkdirSync(dir, { recursive: true });
  cpSync(here, path.join(dir, "install"), { recursive: true, filter: (f) => !f.includes(`${path.sep}node_modules`) });
  cpSync(path.join(root, "config"), path.join(dir, "config"), { recursive: true });
  mkdirSync(path.join(dir, "migrations/baseline"), { recursive: true });
  writeFileSync(path.join(dir, "migrations/baseline/schema.sql"), "-- baseline: the schema up to v144\n");
  writeFileSync(path.join(dir, "migrations/baseline/seed.sql"), "\n");
  mkdirSync(path.join(dir, "stream-api"), { recursive: true });
  writeFileSync(path.join(dir, "stream-api/index.js"), "// app\n");
  return dir;
}
const IMAGE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/calls"
a="$*"; tag="\${@: -1}"
case "$a" in
  build*) for x in "$@"; do case "$prev" in -t) tag="$x" ;; esac; prev="$x"; done
    if [ -n "\${FAIL_BUILD:-}" ] && [[ "$tag" == *"$FAIL_BUILD"* ]]; then echo "build of $tag failed" >&2; exit 1; fi ;;
  "image inspect "*"{{.Id}}") echo "sha256:1d" ;;
  "image inspect "*"{{.Size}}") echo 123456789 ;;
  # FAKE_STORE=containerd: Docker's containerd image store; else the classic one.
  "info --format {{json .DriverStatus}}") if [ "\${FAKE_STORE:-}" = containerd ]; then echo '[["driver-type","io.containerd.snapshotter.v1"]]'; else echo '[["Backing Filesystem","extfs"]]'; fi ;;
  "image inspect "*"{{json .RepoDigests}}") t="\${a#image inspect }"; t="\${t%% *}"; echo "[\\"\${t%:*}@sha256:$(printf '%s' "$t" | sha256sum | cut -c1-64)\\"]" ;;
  push*) ;;
esac
exit 0
`;
test("release.mjs image: every image of ours, built before any is pushed; a failed build pushes nothing; --digests records each digest and size", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const w = mkdtempSync(path.join(tmpdir(), "bb-image-"));
  try {
    const tree = imageTree(path.join(w, "tree")), bin = path.join(w, "bin"), fake = path.join(w, "fake");
    mkdirSync(bin); mkdirSync(fake);
    writeFileSync(path.join(bin, "docker"), IMAGE_DOCKER, { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake };
    const tool = (args, extra = {}) => spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), "image", "--version", "1.3.0", "--tree", tree, "--web-image", "localhost:5000/blackbranch/web", ...args],
      { encoding: "utf8", env: { ...env, ...extra } });
    const calls = () => readFileSync(path.join(fake, "calls"), "utf8").split("\n").filter(Boolean);
    // A build that fails: nothing pushed.
    let r = tool(["--push"], { FAIL_BUILD: "stream-ingest" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /localhost:5000\/blackbranch\/stream-ingest:1\.3\.0 did not build \(docker says why above\) — nothing was pushed/);
    assert.deepEqual(calls().filter((c) => c.startsWith("push")), []);
    writeFileSync(path.join(fake, "calls"), "");
    // All built, then all pushed, and the table written.
    const table = path.join(w, "digests.json");
    writeFileSync(table, JSON.stringify({ "caddy:2": "sha256:" + "0".repeat(64) }));
    r = tool(["--push", "--digests", table], { FAKE_STORE: "containerd" });
    assert.equal(r.status, 0, r.stderr);
    const c = calls();
    const names = ["web", "stream-api", "stream-ingest", "backup", "ooye"];
    const built = names.map((n) => c.findIndex((x) => x.startsWith("build ") && x.includes(`-t localhost:5000/blackbranch/${n}:1.3.0 `)));
    const pushed = names.map((n) => c.indexOf(`push localhost:5000/blackbranch/${n}:1.3.0`));
    assert.ok(built.every((i) => i >= 0) && pushed.every((i) => i >= 0), c.join("\n"));
    assert.ok(Math.max(...built) < Math.min(...pushed), "every build before the first push");
    // Targets: install/Dockerfile's for four, the bridge's own folder for ooye; one architecture (no --platform).
    for (const n of ["web", "stream-api", "stream-ingest", "backup"]) assert.match(c[built[names.indexOf(n)]], new RegExp(`/install/Dockerfile --target ${n} -t `));
    assert.match(c[built[4]], /\/install\/ooye\/Dockerfile -t localhost:5000\/blackbranch\/ooye:1\.3\.0 \S+\/install\/ooye$/);
    assert.ok(c.every((x) => !x.includes("--platform")), "built for this machine's architecture alone");
    const t = JSON.parse(readFileSync(table, "utf8"));
    assert.equal(t["caddy:2"], "sha256:" + "0".repeat(64), "what the table held is kept");
    for (const n of names) {
      const e = t[`localhost:5000/blackbranch/${n}:1.3.0`];
      assert.match(e.digest, /^sha256:[0-9a-f]{64}$/); assert.equal(e.size, 123456789);
      assert.ok(r.stdout.includes(`pushed localhost:5000/blackbranch/${n}:1.3.0@${e.digest}`));
    }
    // On the classic store a size counts the unpacked image alone: raised by 1.4 (task-74 review S2).
    r = tool(["--push", "--digests", table]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(readFileSync(table, "utf8"))["localhost:5000/blackbranch/web:1.3.0"].size, Math.ceil(123456789 * 1.4));
    // The site's repository must end in "web": the others are named from it.
    r = tool([]);
    assert.equal(r.status, 0, r.stderr);
    const bad = spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), "image", "--version", "1.3.0", "--tree", tree, "--web-image", "localhost:5000/blackbranch/site"], { encoding: "utf8", env });
    assert.notEqual(bad.status, 0); assert.match(bad.stderr, /must end in the word web/);
  } finally { rmSync(w, { recursive: true, force: true }); }
});

// ── B1 (task-74 review): the names an earlier release's updater runs after it switches to this one ──
// v0.1.0-preview.5's own updater (git tag v0.1.0-preview.5, install/blackbranch release_node, verbatim)
// keeps running after the switch and, for its last feed check, runs this — with the NEW release's tag.
const PREVIEW5_RELEASE_NODE = `release_node() {
  if [ -n "\${BB_UPDATE_NODE:-}" ]; then "$BB_UPDATE_NODE" "$BB_HOME/release/install/update/release.mjs" "$@"; return; fi
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 0:0 \\
    -v "$BB_HOME/release/install/update:/bbu:ro" -v "$UPDATE_DIR:/bbu-work:ro" -v "$BB_HOME/releases:/bbu-releases:ro" \\
    --entrypoint node "blackbranch/stream-api:$(release_tag)" /bbu/release.mjs "$@"
}`;
test("🔴 after `up` on a released install, every image of ours also has the name an earlier release's updater runs: its last check fetches nothing by name", () => {
  const h = home("release");
  try {
    const r = h.up({ FAKE_TRACK_TAGS: "1" });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const tagged = readFileSync(path.join(h.fake, "tagged"), "utf8").split("\n").filter(Boolean).sort();
    assert.deepEqual(tagged, ["blackbranch/backup:local", "blackbranch/stream-api:local", "blackbranch/stream-ingest:local", "blackbranch/web:local"]);
    // The published preview.5 updater's release_node, as it runs after the switch (release_tag = this release).
    const old = spawnSyncBash(`set -u; BB_HOME="${h.home}"; UPDATE_DIR="${h.home}/state/update"; release_tag() { echo local; }\n${PREVIEW5_RELEASE_NODE}\nrelease_node check --feed x`, h);
    assert.ok(!existsSync(path.join(h.fake, "run-pulls")), `the old updater's check fetched by name: ${existsSync(path.join(h.fake, "run-pulls")) ? readFileSync(path.join(h.fake, "run-pulls"), "utf8") : ""}`);
    assert.match(readFileSync(path.join(h.fake, "run-ran"), "utf8"), /^ran blackbranch\/stream-api:local$/m, old.stderr);
    // A second `up` (images up to date) keeps the names.
    rmSync(path.join(h.fake, "tagged"));
    const again = h.up({ FAKE_TRACK_TAGS: "1" });
    assert.equal(again.status, 0, again.stderr);
    assert.match(readFileSync(path.join(h.fake, "tagged"), "utf8"), /^blackbranch\/stream-api:local$/m);
  } finally { h.done(); }
  const b = home("release", "COMPOSE_PROFILES=discord");
  try {
    assert.equal(b.up({ FAKE_TRACK_TAGS: "1" }).status, 0);
    assert.match(readFileSync(path.join(b.fake, "tagged"), "utf8"), /^blackbranch\/ooye:local$/m, "the bridge's too, where it runs");
  } finally { b.done(); }
});

// The second line, under the behavioural tests above (the strict stand-in Docker driving whole updates):
// a scan of every shell script the bundle runs and every compose file, for each shape a by-name fetch
// can take. A shape it lists by hand is one a person read: a new one fails until it is read too.
// Quoted text is read as text, except a $(…) inside it, which is code: so a message is never a
// command, and a command is never hidden inside a message or a string.
const codeOf = (line) => {
  let out = "", q = null;
  for (let k = 0; k < line.length; k++) {
    const c = line[k];
    if (q === "'") { if (c === "'") { q = null; out += "''"; } continue; }
    if (c === "\\") { if (q === null) out += c + (line[k + 1] ?? ""); k++; continue; }
    if (q === '"') {
      if (c === '"') { q = null; out += '""'; continue; }
      if (c === "$" && line[k + 1] === "(") { let d = 0, e = k + 1; for (; e < line.length; e++) { if (line[e] === "(") d++; else if (line[e] === ")" && --d === 0) break; } out += ` ${line.slice(k + 2, e)} `; k = e; }
      continue;
    }
    if (c === '"' || c === "'") { q = c; continue; }
    out += c;
  }
  return out;
};
test("🔴 no command of ours fetches one of our images by name: only digest-pinned images are pulled, and our own `docker run` never pulls", () => {
  const scripts = [path.join(here, "blackbranch")];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!["node_modules", "fixtures"].includes(e.name)) walk(p); } else if (e.name.endsWith(".sh")) scripts.push(p); } };
  walk(here);
  assert.ok(scripts.length >= 8, `the scan sees the bundle's scripts (${scripts.length})`);
  const lines = [];
  for (const f of scripts) {
    const text = readFileSync(f, "utf8").replace(/\\\n\s*/g, " ");
    for (const l of text.split("\n")) if (!/^\s*#/.test(l)) lines.push([path.relative(here, f), l.trim(), codeOf(l).trim()]);
  }
  // A docker command, its options and all, up to the end of that command (| ; & end it).
  const dockerCmd = (code, sub) => [...code.matchAll(new RegExp(String.raw`\bdocker\b([^|;&]*?)(?<=\s)(?:${sub})(?=\s|$)([^|;&]*)`, "g"))];
  // Every `docker … run` (`container run`, global options first, anything) ends its --pull with never,
  // unless it is one of these, each a third-party image a release pins by digest (or the rehearsal's
  // own registry image, pinned).
  const RUNS_READ = [
    ["install.sh", 'cf() { docker run --rm -v "$cfdir:/home/nonroot/.cloudflared" "$image" "$@"; }'], // cloudflared: image_of the release's compose
    ["install.sh", 'docker run --rm -it -v "$cfdir:/home/nonroot/.cloudflared" "$image" tunnel login'],
    ["matrix/render.sh", 'if docker run --rm "$image" config generate 2>"$err"  |'], // MAS: image_of the release's compose
    ["ci/release-candidate.sh", 'docker run -d --name bb-rc-registry -p "127.0.0.1:$REGISTRY_PORT:5000" "$REGISTRY_IMAGE" >/dev/null'], // registry:2 by digest
  ];
  let runs = 0;
  for (const [f, l, code] of lines) for (const m of dockerCmd(code, "run")) {
    runs++;
    const pulls = [...`${m[1]} ${m[2]}`.matchAll(/--pull(?:=|\s+)(\S+)/g)].map((x) => x[1]);
    if (pulls.at(-1) === "never") continue;
    assert.ok(RUNS_READ.some(([rf, rl]) => rf === f && l.startsWith(rl)), `${f}: a docker run whose last --pull is not never: ${l}`);
  }
  assert.ok(runs >= 5, "the scan sees the docker runs");
  // Every pull goes through the one guard that refuses a name without a digest; nothing builds; compose never pulls.
  const pulls = lines.filter(([, , code]) => dockerCmd(code, "pull").length).map(([f, l]) => `${f}: ${l}`);
  assert.deepEqual(pulls, ['blackbranch: docker pull -q "$1" >/dev/null', 'blackbranch: docker pull -q "$1" >/dev/null 2>"$errf" || rc=$?']);
  const bb = readFileSync(path.join(here, "blackbranch"), "utf8");
  assert.match(bb, /\npull_quiet\(\) \{\n {2}pinned_ref "\$1" \|\| \{/);
  assert.match(bb, /\n {2}if ! pinned_ref "\$1"; then IMAGE_PULL_WHY=/);
  assert.deepEqual(lines.filter(([, , code]) => dockerCmd(code, "build|buildx").length).map(([f, l]) => `${f}: ${l}`), [], "no script builds an image itself (compose builds a checkout's)");
  assert.deepEqual(lines.filter(([, , code]) => /\bcompose\b[^|;&]*\bpull\b/.test(code)).map(([f, l]) => `${f}: ${l}`), [], "no compose pull");
  // Docker reached any other way than its own name: a variable, `command`, `env`, `exec`, `sudo`, a path.
  assert.deepEqual(lines.filter(([, , code]) => /\$\{?DOCKER\b|\b(?:command|env|exec|sudo|nice|nohup|timeout\s+\S+)\s+(?:-(?!v\b)\S+\s+)*docker(?=\s|$)|(?:^|\s)\S*\/docker(?=\s|$)/.test(code)).map(([f, l]) => `${f}: ${l}`), [], "docker reached indirectly");
  // Every bare blackbranch/<name> (with or without a docker.io/ prefix; quoted, unquoted, after =,
  // anywhere in code), each one never fetched. A message — a line that only prints — is text.
  const isMessage = (code) => /^(?:info|say|echo|die|printf)\b/.test(code) && !/[;|&`]|\$\(/.test(code.replace(/^\S+\s*/, ""));
  const bare = lines.filter(([, l, code]) => !isMessage(code) && /(?:^|[^a-z0-9.:/-]|docker\.io\/)blackbranch\/(?:\$|[a-z])/.test(l)).map(([f, l]) => `${f}: ${l}`);
  assert.deepEqual(bare, [
    'blackbranch: [ -n "$ref" ] || ref="blackbranch/$1:\\${BB_RELEASE:-local}"', // app_image without a compose file: inspected, run --pull=never, refused by the pull guard
    'blackbranch: echo "the $s image of release $2 ($(image_label "$ref")) is not on this server, so it cannot be given its local name blackbranch/$s:$2" >&2; return 1', // words, then return 1
    'blackbranch: docker tag "$ref" "blackbranch/$s:$2" >/dev/null 2>&1 || true', // makes the local name
    'blackbranch: got=$(image_id "blackbranch/$s:$2")', // checks it
    `blackbranch: echo "could not give the $s image ($(image_label "$ref")) its local name blackbranch/$s:$2 (Docker did not make it, or made it for another image): without that name an earlier release's updater would fetch it from Docker Hub" >&2; return 1`, // words, then return 1
    'blackbranch: for i in "${APP_IMAGES[@]}"; do docker image rm "blackbranch/$i:$id" >/dev/null 2>&1 || true; done', // the prune drops one
  ]);
  // Compose: every service in every compose file that names a bare image of ours (quoted or not, with
  // a registry prefix or not) builds it here (a checkout); cut drops both lines for a release.
  for (const f of readdirSync(here).filter((n) => /^compose(\..+)?\.ya?ml$/.test(n))) {
    const compose = readFileSync(path.join(here, f), "utf8");
    for (const m of compose.matchAll(/\n {2}([a-z0-9-]+):\n((?: {4}[^\n]*\n|\s*#[^\n]*\n|\n)*)/g)) {
      if (/\n? {4}image:\s*["']?(?:[a-z0-9.-]+(?::\d+)?\/)?blackbranch\//.test(m[2]) && !/\n? {4}image:\s*["']?ghcr\.io\/|localhost/.test(m[2])
        && !["backup-verify", "backup-restore"].includes(m[1])) assert.match(m[2], /\n? {4}build:/, `${f}: ${m[1]} names a bare image of ours without a build line`);
    }
  }
  assert.match(bb, /\n {2}\*\) die "unknown command \\"\$cmd\\" \(blackbranch help\)" ;;\nesac\n$/, "read to the end");
});



// ── S3 (task-74 review): every published image carries the notices its contents need ──
test("every published image carries its notices: the NOTICE file, restic's and Node's licences in the backup image, labels on each", () => {
  const docker = readFileSync(path.join(here, "Dockerfile"), "utf8");
  const stages = Object.fromEntries([...docker.matchAll(/^FROM \S+ AS (\S+)\n([\s\S]*?)(?=^FROM |(?![\s\S]))/gm)].map((m) => [m[1], m[2]]));
  for (const t of ["backup", "stream-api", "stream-ingest", "web"]) {
    assert.ok(stages[t], `the Dockerfile has a ${t} target`);
    assert.match(stages[t], /^COPY install\/licences\/NOTICE\.md \/usr\/share\/licenses\/blackbranch\/NOTICE\.md$/m, `${t} carries the NOTICE`);
    assert.match(stages[t], /org\.opencontainers\.image\.licenses="AGPL-3\.0-only"/, `${t} is labelled`);
    assert.match(stages[t], /org\.opencontainers\.image\.source="https:\/\/github\.com\/Black-Branch\/blackbranch"/);
  }
  assert.match(stages.backup, /^COPY install\/licences\/restic-LICENSE \/usr\/share\/licenses\/blackbranch\/restic-LICENSE$/m, "restic's BSD-2-Clause notice travels with its binary");
  assert.match(stages.backup, /^COPY --from=base \/usr\/local\/LICENSE \/usr\/share\/licenses\/blackbranch\/node-LICENSE$/m, "and Node's with node");
  assert.match(readFileSync(path.join(here, "licences/restic-LICENSE"), "utf8"), /^BSD 2-Clause License\n\nCopyright \(c\) 2014, Alexander Neumann/);
  const ooye = readFileSync(path.join(here, "ooye/Dockerfile"), "utf8");
  assert.match(ooye, /^COPY entrypoint\.js .* NOTICE\.md \/opt\/blackbranch-ooye\/$/m, "the bridge carries its own notice");
  assert.match(ooye, /org\.opencontainers\.image\.licenses="AGPL-3\.0-or-later"/);
  // The public page names every published image and the notices' places in them.
  const page = readFileSync(path.join(root, "docs/public/licences.md"), "utf8");
  for (const s of ["## The site, stream-api and stream-ingest", "## The backup image", "## Out Of Your Element (the Discord bridge)", "restic-LICENSE", "/opt/ooye/COPYING", "/usr/share/licenses/blackbranch/NOTICE.md"]) assert.ok(page.includes(s), s);
  assert.match(ooye, /\nCMD \["node", "\/opt\/blackbranch-ooye\/entrypoint\.js"\]\n$/, "read to the end");
});

// The lab run of B1's fix (preview.5's own updater → this release) found one more: that updater runs
// the NEXT release's `render --check` with the next .env while the INSTALLED compose.yaml still names
// blackbranch/stream-api:${BB_RELEASE} beside a build line, and the readers' `compose run stream-api`
// asked Docker Hub for blackbranch/stream-api:<next> (refused there), then built it from the old source.
test("🔴 an earlier updater's `render --check` of this release names this release's pulled images first: its readers' compose run finds them here", () => {
  const h = home("checkout");
  try {
    assert.equal(h.up().status, 0);
    // The next release, unpacked beside it as an updater does, its images already pulled (step 4).
    const next = path.join(h.home, "releases/9.9.9");
    cpSync(path.join(h.home, "release/install"), path.join(next, "install"), { recursive: true, dereference: true, filter: (f) => !f.includes(`${path.sep}node_modules`) });
    symlinkSync(path.join(root, "config"), path.join(next, "config"));
    const ref = (n) => `ghcr.io/black-branch/blackbranch-${n}:9.9.9@${D("abcde"[APP_IMAGE_NAMES.indexOf(n)])}`;
    writeFileSync(path.join(next, "install/compose.yaml"), pinAppImages(readFileSync(path.join(here, "compose.yaml"), "utf8"), Object.fromEntries(APP_IMAGE_NAMES.map((n) => [n, ref(n)]))).text);
    writeFileSync(path.join(h.fake, "pulled"), `${APP_IMAGE_NAMES.map(ref).join("\n")}\n`);
    const envNext = path.join(h.home, "env.next");
    writeFileSync(envNext, h.env().replace(/^BB_RELEASE=.*$/m, "BB_RELEASE=9.9.9"), { mode: 0o600 });
    writeFileSync(path.join(h.fake, "calls"), "");
    const r = spawnSync("bash", [path.join(next, "install/blackbranch"), "render", "--check"], { encoding: "utf8",
      env: { ...process.env, BB_HOME: h.home, FAKE: h.fake, FAKE_TRACK_TAGS: "1", BB_DOTENV: envNext, PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin` } });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const calls = readFileSync(path.join(h.fake, "calls"), "utf8").split("\n");
    const tag = calls.indexOf(`tag ${ref("stream-api")} blackbranch/stream-api:9.9.9`);
    assert.ok(tag >= 0, calls.filter((c) => c.startsWith("tag")).join("\n"));
    const run = calls.findIndex((c) => / run /.test(` ${c} `) && c.startsWith("compose"));
    assert.ok(run === -1 || tag < run, "named before any compose run");
    for (const n of ["stream-ingest", "web", "backup"]) assert.ok(calls.includes(`tag ${ref(n)} blackbranch/${n}:9.9.9`), n);
  } finally { h.done(); }
});

// ── task-74 re-review: local naming fails CLOSED, and every caller stops on it ──
// Three ways a name is not made: `docker tag` fails, the pinned image is not here, or the name ends up
// on another image (checked by image ID). Each must stop the command before anything uses the name.
const NAMES_FAILED = /the images could not be given the local names an earlier release's updater runs \(said above\), so nothing more was done/;
const callsFrom = (calls, i) => calls.split("\n").slice(i);
test("🔴 `up` on a released install stops when a local name cannot be made — tag failing, or naming another image — and starts nothing", () => {
  for (const [what, prep, env] of [
    ["tag fails", (h) => writeFileSync(path.join(h.fake, "fail-1"), `tag ${REF["stream-api"]}\nError response from daemon: no space left on device\n`), {}],
    ["names another image", () => {}, { FAKE_TAG_WRONG_ID: "1" }],
  ]) {
    const h = home("release");
    try {
      prep(h);
      const r = h.up({ FAKE_TRACK_TAGS: "1", ...env });
      assert.notEqual(r.status, 0, what);
      assert.match(r.stderr, /could not give the (stream-api|stream-ingest|web|backup) image \(ghcr\.io\/black-branch\/blackbranch-[a-z-]+:9\.9\.9@sha256:[0-9a-f]{12}…\) its local name blackbranch\/[a-z-]+:local/, what);
      assert.match(r.stderr, NAMES_FAILED, what);
      assert.doesNotMatch(h.calls(), /^compose up/m, `${what}: nothing was started`);
    } finally { h.done(); }
  }
  // The images-up-to-date path (the one an earlier updater's `up` takes) stops too.
  const h = home("release");
  try {
    assert.equal(h.up({ FAKE_TRACK_TAGS: "1" }).status, 0);
    const n = h.calls().split("\n").length;
    // The names went (a hand-run `docker image rm`), and the tag now fails. (A name already on the
    // right image is fine: the check is of the name, not of the tag command.)
    for (const f of ["tagged", "tag-ids"]) rmSync(path.join(h.fake, f));
    writeFileSync(path.join(h.fake, "fail-1"), `tag ${REF.web}\nError response from daemon: no space left on device\n`);
    const r = h.up({ FAKE_TRACK_TAGS: "1" });
    assert.notEqual(r.status, 0); assert.match(r.stderr, NAMES_FAILED);
    assert.doesNotMatch(callsFrom(h.calls(), n).join("\n"), /^compose up/m, "nothing was started");
  } finally { h.done(); }
});

test("🔴 an earlier updater's `render --check` stops before any reader runs when a name cannot be made — tag failing, the image missing, another image named", () => {
  for (const [what, prep, env] of [
    ["tag fails", (h, ref) => writeFileSync(path.join(h.fake, "fail-1"), `tag ${ref("stream-api")}\nError response from daemon: no space left on device\n`), {}],
    ["the image is not here", (h, ref) => writeFileSync(path.join(h.fake, "pulled"), `${APP_IMAGE_NAMES.filter((n) => n !== "stream-api").map(ref).join("\n")}\n`), {}],
    ["names another image", () => {}, { FAKE_TAG_WRONG_ID: "1" }],
  ]) {
    const h = home("checkout");
    try {
      assert.equal(h.up().status, 0);
      const next = path.join(h.home, "releases/9.9.9");
      cpSync(path.join(h.home, "release/install"), path.join(next, "install"), { recursive: true, dereference: true, filter: (f) => !f.includes(`${path.sep}node_modules`) });
      symlinkSync(path.join(root, "config"), path.join(next, "config"));
      const ref = (n) => `ghcr.io/black-branch/blackbranch-${n}:9.9.9@${D("abcde"[APP_IMAGE_NAMES.indexOf(n)])}`;
      writeFileSync(path.join(next, "install/compose.yaml"), pinAppImages(readFileSync(path.join(here, "compose.yaml"), "utf8"), Object.fromEntries(APP_IMAGE_NAMES.map((n) => [n, ref(n)]))).text);
      writeFileSync(path.join(h.fake, "pulled"), `${APP_IMAGE_NAMES.map(ref).join("\n")}\n`);
      prep(h, ref);
      const envNext = path.join(h.home, "env.next");
      writeFileSync(envNext, h.env().replace(/^BB_RELEASE=.*$/m, "BB_RELEASE=9.9.9"), { mode: 0o600 });
      writeFileSync(path.join(h.fake, "calls"), "");
      const r = spawnSync("bash", [path.join(next, "install/blackbranch"), "render", "--check"], { encoding: "utf8",
        env: { ...process.env, BB_HOME: h.home, FAKE: h.fake, FAKE_TRACK_TAGS: "1", BB_DOTENV: envNext, PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin`, ...env } });
      assert.notEqual(r.status, 0, what);
      assert.match(r.stderr, NAMES_FAILED, what);
      if (what === "the image is not here") assert.match(r.stderr, /the stream-api image of release 9\.9\.9 \(ghcr\.io\/black-branch\/blackbranch-stream-api:9\.9\.9@sha256:b{12}…\) is not on this server/);
      assert.doesNotMatch(readFileSync(path.join(h.fake, "calls"), "utf8"), /^compose .*\brun\b/m, `${what}: no reader ran`);
    } finally { h.done(); }
  }
});

test("🔴 the backup image, fetched by a released box, stops the backup when its name cannot be made", () => {
  const h = home("release");
  try {
    assert.equal(h.up({ FAKE_TRACK_TAGS: "1" }).status, 0);
    // The backup image went with its name (docker image prune -a): the backup fetches it again, then cannot name it.
    writeFileSync(path.join(h.fake, "pulled"), readFileSync(path.join(h.fake, "pulled"), "utf8").split("\n").filter((l) => l !== REF.backup).join("\n"));
    for (const f of ["tagged", "tag-ids"]) writeFileSync(path.join(h.fake, f), readFileSync(path.join(h.fake, f), "utf8").split("\n").filter((l) => !l.startsWith("blackbranch/backup:")).join("\n"));
    writeFileSync(path.join(h.fake, "fail-1"), `tag ${REF.backup}\nError response from daemon: no space left on device\n`);
    const n = h.calls().split("\n").length;
    const t = path.join(h.fake, "target.env"); writeFileSync(t, "BK_TARGET=local\n");
    const r = h.runWith({ FAKE_TRACK_TAGS: "1", BB_BACKUP_TARGET_FILE: t, FAKE_RUN_STATUS: "0" }, "backup");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /the backup image could not be given its local name \(said above\)/);
    assert.match(r.stderr, /the backup image is not on this server: it could not be built or fetched/);
    assert.doesNotMatch(callsFrom(h.calls(), n).join("\n"), /^compose run --rm --no-deps -T -e BK_TARGET/m, "no backup ran");
  } finally { h.done(); }
});

// The one accepted change: the feed check runs `--pull=never`, so a released server whose stream-api
// image was removed while it was stopped cannot run it until the next `up`. It says so, and what to run.
test("the nightly feed check with the stream-api image gone says so in plain words, and what to run", async () => {
  const { server, port } = await emptyFeed();
  const h = home("release", `BB_UPDATE_FEED=http://127.0.0.1:${port}`);
  try {
    assert.equal(h.up().status, 0);
    writeFileSync(path.join(h.fake, "pulled"), readFileSync(path.join(h.fake, "pulled"), "utf8").split("\n").filter((l) => l !== REF["stream-api"]).join("\n"));
    const r = h.runWith({}, "update", "--check");
    assert.notEqual(r.status, 0);
    const want = "the release check could not run: this server's stream-api image is not here (it was removed while the site was stopped, for example by docker image prune -a). Run sudo blackbranch up, which fetches it again, then sudo blackbranch update --check";
    assert.equal(JSON.parse(readFileSync(path.join(h.home, "results/update-feed.json"), "utf8")).error, want);
    assert.ok(r.stderr.includes(want));
    assert.doesNotMatch(h.calls(), /^run /m, "nothing was run");
  } finally { server.kill(); h.done(); }
});

// A feed that answers {} to everything, served by another process (the host command runs synchronously
// here). Registered, so a test that fails before its own stop still ends; its port within a deadline.
async function emptyFeed() {
  const { spawn } = await import("node:child_process");
  const server = standIn(spawn(process.execPath, ["-e", "const s=require('http').createServer((q,r)=>{r.writeHead(200);r.end('{}')}).listen(0,'127.0.0.1',()=>console.log(s.address().port))"], { stdio: ["ignore", "pipe", "inherit"] }));
  const port = await deadline(new Promise((r, j) => { server.stdout.once("data", (d) => r(String(d).trim())); server.once("exit", () => j(new Error("the stand-in feed ended before it listened"))); }),
    15_000, "the stand-in feed's port", () => killTree(server));
  return { server, port };
}

// ── The whole path, behaviourally (task-74 re-review S-a) ────────────────────────────────────────
// A server on the PUBLISHED 0.1.0-preview.5 (install/fixtures/preview5: its own host command, verifier
// and pinned compose.yaml) updates to this tree's release with ITS OWN updater: the old update_build,
// this release's `render --check`, the switch, this release's `up`, the old prune and the old final
// feed check (a real `docker run` of the verifier, emulated). The stand-in Docker is strict: any fetch
// of a name without a digest — pull, run, or a compose command that would need one — is refused and
// recorded. The record must stay empty, the update must apply, and the last check must have run.
const P5 = path.join(here, "fixtures/preview5");
const NO_HAIRPIN_CURL = `#!/usr/bin/env bash
case "$*" in *example.test*) ;; *) exec /usr/bin/curl "$@" ;; esac
box=0; for a in "$@"; do case "$a" in *:443:127.0.0.1) box=1 ;; -k|--insecure|--cacert) box=0; break ;; esac; done
if [ "$box" = 1 ]; then printf 200; exit 0; fi
printf 000; exit 7
`;
const healthySite = (h) => {
  const site = path.join(h.fake, "site.json");
  writeFileSync(site, JSON.stringify({ v: 1, at: "2026-10-11T00:00:00Z", db: { reachable: true, version: DOCTOR.SCHEMA_VERSION, baseline: true, vector: "0.8.0" },
    matrix: { versions: 200, mas: 200, issuer: true, wellKnownClient: true, wellKnownServer: true, federation: { switch: false, reachable: false } },
    secrets: { missing: [], token: "none", stored: { total: 0, unreadable: 0 } }, modules: [], skipped: [], heldOn: [] }));
  return site;
};
async function preview5Box({ installed = "preview5", failCut = false } = {}) {
  const { generateKeyPairSync } = await import("node:crypto");
  const { publicKeyString } = await import("./update/release.mjs");
  const { spawn } = await import("node:child_process");
  const pem = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }), pub = publicKeyString(pem);
  const feed = (await import("node:fs")).mkdtempSync(path.join((await import("node:os")).tmpdir(), "bb-p5feed-"));
  // The feed, the site and the homeserver the health probes ask: a process of its own (the host command
  // runs synchronously here), stopped on every path — a setup that throws must not leave it running.
  const server = spawn(process.execPath, [path.join(here, "standin-server.cjs"), feed], { stdio: ["ignore", "pipe", "inherit"] });
  STANDINS.add(server);
  const stop = () => { server.kill(); STANDINS.delete(server); rmSync(feed, { recursive: true, force: true }); };
  try {
  const port = await new Promise((r, j) => { server.stdout.once("data", (d) => r(String(d).trim())); server.once("exit", () => j(new Error("the stand-in server did not start"))); });
  const from = installed === "preview5" ? "0.1.0-preview.5" : "0.1.0-preview.6", to = installed === "preview5" ? "0.1.0-preview.6" : "0.1.0-preview.7";
  const h = fakeHome(`BB_TLS_MODE=direct\nBB_RELEASE=${from}\nBB_RELEASE_KEY=${pub}\nBB_UPDATE_FEED=http://127.0.0.1:${port}\nBB_UPDATE_CHANNEL=stable`);
  for (const d of ["bin", "systemd", "releases"]) mkdirSync(path.join(h.home, d), { recursive: true });
  // Its services as a box from before runs them (task 97): uid 1000, its folders 1000's. A preview.5 .env
  // has no BB_APP_UID at all (it is at .env migration 7); this tree's own earlier release says 1000.
  const envNow = readFileSync(path.join(h.home, ".env"), "utf8");
  writeFileSync(path.join(h.home, ".env"), installed === "preview5"
    ? envNow.replace(/^BB_APP_UID=.*\n/m, "").replace(/^BB_BRIDGE_UID=.*\n/m, "").replace(/^CAPTIONS_INGEST_TOKEN=.*\n/m, "").replace(/^BB_ENV_VERSION=\d+$/m, "BB_ENV_VERSION=7")
    : envNow.replace(/^BB_APP_UID=.*$/m, "BB_APP_UID=1000"), { mode: 0o600 });
  for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests"]) mkdirSync(path.join(h.home, d), { recursive: true });
  // The installed release: the published preview.5 (this tree's install/ with its three files in
  // place), or this tree itself as an earlier release of the same shape (its pinned compose from a cut).
  const inst = path.join(h.home, `releases/${from}`);
  cpSync(here, path.join(inst, "install"), { recursive: true, filter: (f) => !f.includes(`${path.sep}node_modules`) && !f.includes(`${path.sep}fixtures${path.sep}preview5`) });
  cpSync(path.join(root, "config"), path.join(inst, "config"), { recursive: true });
  writeFileSync(path.join(inst, "RELEASE"), `${from}\n`);
  symlinkSync(`releases/${from}`, path.join(h.home, "release"));
  const pinnedOf = (c) => [...new Set([...c.matchAll(/^\s+image:\s*(\S+@sha256:[0-9a-f]{64})\s*$/gm)].map((m) => m[1]))];
  let instCompose;
  if (installed === "preview5") {
    cpSync(path.join(P5, "blackbranch"), path.join(inst, "install/blackbranch"));
    cpSync(path.join(P5, "release.mjs"), path.join(inst, "install/update/release.mjs"));
    instCompose = readFileSync(path.join(P5, "compose.yaml"), "utf8");
    // What a preview.5 server has: its pinned images pulled, its own three built.
    writeFileSync(path.join(h.fake, "built"), ["stream-api", "stream-ingest", "backup"].map((n) => `blackbranch/${n}:0.1.0-preview.5`).join("\n") + "\n");
  }
  // This tree, cut as the next release (its images "published": pulls by digest succeed).
  const tree = path.join(h.home, "tree-next");
  cpSync(here, path.join(tree, "install"), { recursive: true, filter: (f) => !f.includes(`${path.sep}node_modules`) });
  writeFileSync(path.join(tree, "install/release-key.pub"), `${pub}\n`);
  cpSync(path.join(root, "config"), path.join(tree, "config"), { recursive: true });
  mkdirSync(path.join(tree, "migrations/baseline"), { recursive: true });
  writeFileSync(path.join(tree, "migrations/baseline/schema.sql"), "-- baseline: the schema up to v144\n");
  writeFileSync(path.join(tree, "migrations/baseline/seed.sql"), "\n");
  mkdirSync(path.join(tree, "stream-api"), { recursive: true }); writeFileSync(path.join(tree, "stream-api/index.js"), "// app\n");
  const compose = readFileSync(path.join(here, "compose.yaml"), "utf8"), docker = readFileSync(path.join(here, "Dockerfile"), "utf8");
  const third = [...compose.matchAll(/^\s+image:\s*([^\s@$]+:[^\s@$]+)\s*$/gm)].map((m) => m[1])
    .concat([/^ARG NODE_IMAGE=([^\s@]+)$/m, /^# syntax=([^\s@]+)$/m].map((re) => re.exec(docker)[1]));
  const table = Object.fromEntries(third.map((r, i) => [r, D("0123456789"[i % 10])]));
  const t = path.join(h.home, "digests.json");
  const k = path.join(h.home, "k.pem"); writeFileSync(k, pem, { mode: 0o600 });
  const cutTo = (version, out) => {
    for (const [i, n] of APP_IMAGE_NAMES.entries()) table[`localhost:5000/blackbranch/${n}:${version}`] = { digest: D(version.endsWith("7") ? "98765"[i] : "fedcb"[i]), size: 1000 };
    writeFileSync(t, JSON.stringify(table));
    const c = spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), "cut", "--version", version, "--channel", "stable", "--key", failCut ? "/nonexistent" : k, "--out", out,
      "--tree", tree, "--digests", t, "--web-image", "localhost:5000/blackbranch/web", "--allow-missing-sizes", "--base-url", `http://127.0.0.1:${port}`], { encoding: "utf8", timeout: 120_000 });
    assert.equal(c.status, 0, c.stderr);
  };
  if (installed !== "preview5") {
    // This tree as the release in use: cut, its pinned compose in place, its images pulled and named.
    const earlier = path.join(h.home, "cut-earlier"); cutTo(from, earlier);
    instCompose = spawnSync("tar", ["-xzOf", path.join(earlier, `blackbranch-${from}.tar.gz`), `blackbranch-${from}/install/compose.yaml`], { encoding: "utf8" }).stdout;
    const tagged = [], ids = [];
    for (const n of ["stream-api", "stream-ingest", "web", "backup"]) {
      const m = new RegExp(`^ {4}image: \\S+/${n}:${from.replace(/\./g, "\\.")}@sha256:([0-9a-f]{64})$`, "m").exec(instCompose);
      tagged.push(`blackbranch/${n}:${from}`); ids.push(`blackbranch/${n}:${from} sha256:${m[1]}`);
    }
    writeFileSync(path.join(h.fake, "tagged"), `${tagged.join("\n")}\n`); writeFileSync(path.join(h.fake, "tag-ids"), `${ids.join("\n")}\n`);
  }
  writeFileSync(path.join(inst, "install/compose.yaml"), instCompose);
  for (const f of ["compose.yaml", "compose.public.yaml", "compose.lab.yaml"]) cpSync(path.join(inst, "install", f), path.join(h.home, f));
  writeFileSync(path.join(h.home, "bin/blackbranch"), readFileSync(path.join(inst, "install/blackbranch")), { mode: 0o755 });
  writeFileSync(path.join(h.fake, "pulled"), `${pinnedOf(instCompose).join("\n")}\n`);
  cutTo(to, feed);
  const target = path.join(h.fake, "target.env"); writeFileSync(target, "BK_TARGET=local\n");
  writeFileSync(path.join(h.fake, "run-out-backup"), 'BBRESULT {"ok":true,"snapshot":"5eed5eed5eed5eed","message":"kept 7 daily"}\n');
  const env = { BB_HOME: h.home, FAKE: h.fake, FAKE_STRICT: "1", FAKE_TRACK_TAGS: "1", FAKE_NODE: process.execPath, PATH: `${path.join(h.fake, "bin")}:/usr/bin:/bin`,
    BB_BIN_DIR: path.join(h.home, "bin"), BB_SYSTEMD_DIR: path.join(h.home, "systemd"), BB_BACKUP_TARGET_FILE: target, BB_UPDATE_MIN_FREE_GB: "0",
    BB_HEALTH_WAIT: "1", FAKE_RUN_STATUS: "0", BB_LIVE_POLL: "1",
    // The update's REAL health check: the release's own doctor (its node here, the site's facts from a
    // file) and its probes against the stand-in server, as update.test.cases.mjs drives it.
    BB_DOCTOR_NODE: process.execPath, BB_DOCTOR_SITE_FACTS: healthySite(h), BB_PROBE_NODE: process.execPath, BB_PROBE_WAIT_MS: "1500",
    BB_PROBE_WS: `ws://127.0.0.1:${port}/`, BB_PROBE_SITE: `http://127.0.0.1:${port}`, MATRIX_OAUTH_ISSUER: `http://127.0.0.1:${port}/auth/`, MATRIX_HOMESERVER_URL: `http://127.0.0.1:${port}` };
  // The doctor and the probe the test hooks run sit beside the command; here it is a copy in bin/, so
  // they are reached through the release in use (release/ moves at the switch).
  symlinkSync(path.join(h.home, "release/install/doctor.mjs"), path.join(h.home, "bin/doctor.mjs"));
  symlinkSync(path.join(h.home, "release/install/update"), path.join(h.home, "bin/update"));
  // Direct mode, no NAT hairpin (update.test.cases.mjs's R1.1 stand-ins): this box's router answers by name.
  writeFileSync(path.join(h.fake, "bin/curl"), NO_HAIRPIN_CURL, { mode: 0o755 });
  // No certificate to read here (the doctor's row, not the update's); everything else is the real openssl.
  writeFileSync(path.join(h.fake, "bin/openssl"), "#!/bin/sh\ncase \"$1\" in s_client|x509) exit 1 ;; esac\nexec /usr/bin/openssl \"$@\"\n", { mode: 0o755 });
  writeFileSync(path.join(h.fake, "bin/getent"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  const run = (...args) => spawnSync("bash", [path.join(h.home, "bin/blackbranch"), ...args], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 300_000 });
  const done = () => { stop(); rmSync(h.home, { recursive: true, force: true }); };
  return { h, run, done, from, to };
  } catch (e) { stop(); throw e; }
}
// Every stand-in server this file starts, stopped when the file ends whatever happened.
const STANDINS = new Set();
after(() => { for (const s of STANDINS) s.kill(); });
const record = (h, f) => (existsSync(path.join(h.fake, f)) ? readFileSync(path.join(h.fake, f), "utf8").trim() : "");
// A setup that fails (here: its cut) stops its stand-in server and goes red, never hangs the file.
test("the whole-update setup stops its stand-in server when it fails, and goes red at once", { timeout: 120_000 }, async () => {
  await assert.rejects(preview5Box({ failCut: true }), /no such file or directory|ENOENT|nonexistent/);
  assert.equal(STANDINS.size, 0, "no stand-in server left running");
});

test("🔴 the published 0.1.0-preview.5's own updater takes this release without a single fetch by name, and its last feed check runs", { timeout: 300_000 }, async () => {
  const b = await preview5Box();
  try {
    let r = b.run("update", "--check");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    r = b.run("update", "--apply", b.to);
    const last = JSON.parse(readFileSync(path.join(b.h.home, "results/update-last.json"), "utf8"));
    assert.equal(record(b.h, "refused"), "", `fetched by name:\n${record(b.h, "refused")}\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-2000)}`);
    assert.equal(last.result, "updated", `${last.message}\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-2000)}`);
    // The release's REAL health check ran (its doctor and probes) and passed, under the strict stand-in too.
    assert.equal(last.health?.ok, true, JSON.stringify(last.health));
    assert.equal(last.health.probes?.ws?.ok, true, JSON.stringify(last.health));
    assert.equal(r.status, 0);
    assert.doesNotMatch(record(b.h, "built"), /:0\.1\.0-preview\.6$/m, "nothing of the new release was built");
    // Task 97: preview.5's way back would start preview.5 on whatever its folders are, with no step of
    // ours between — so this release's up, started by it, moves nothing: the services stay 1000, their
    // folders 1000's (only their tops looked at), and .env says 1000 (migration 008).
    assert.match(readFileSync(path.join(b.h.home, ".env"), "utf8"), /^BB_APP_UID="?1000"?$/m);
    const shots = record(b.h, "calls").split("\n").filter((l) => /--user 0:0 --entrypoint sh /.test(l));
    assert.equal(shots.length, 2, "vacuity: this release's up looked at the folders");
    for (const l of shots) assert.match(l, / sh 1000 0 /, l);
    assert.doesNotMatch(record(b.h, "calls"), / sh 60790 /);
    // The old updater's last step: its own release_node, `docker run … blackbranch/stream-api:0.1.0-preview.6`, ran — on the local name.
    assert.match(record(b.h, "run-ran"), /^ran blackbranch\/stream-api:0\.1\.0-preview\.6$/m);
    const feed = JSON.parse(readFileSync(path.join(b.h.home, "results/update-feed.json"), "utf8"));
    assert.equal(feed.ok, true, feed.error); assert.equal(feed.current, "0.1.0-preview.6");
  } finally { b.done(); }
});

test("🔴 this release's own updater takes the next one the same way: not one fetch by name, nothing built, its feed check run from the pinned image", { timeout: 300_000 }, async () => {
  const b = await preview5Box({ installed: "this" });
  try {
    let r = b.run("update", "--check");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    r = b.run("update", "--apply", b.to);
    const last = JSON.parse(readFileSync(path.join(b.h.home, "results/update-last.json"), "utf8"));
    assert.equal(record(b.h, "refused"), "", `fetched by name:\n${record(b.h, "refused")}\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-2000)}`);
    assert.equal(last.result, "updated", `${last.message}\n${r.stdout.slice(-3000)}\n${r.stderr.slice(-2000)}`);
    // The release's REAL health check ran (its doctor and probes) and passed, under the strict stand-in too.
    assert.equal(last.health?.ok, true, JSON.stringify(last.health));
    assert.equal(last.health.probes?.ws?.ok, true, JSON.stringify(last.health));
    assert.equal(record(b.h, "builds"), "", "nothing was built");
    // Task 113c: the step line says what happened, and nothing it prints claims a build.
    assert.match(r.stdout + r.stderr, / \[4\/8\] fetching 0\.1\.0-preview\.7's images by digest$/m);
    assert.doesNotMatch(r.stdout + r.stderr, /\[\d\/8\][^\n]*\bbuil(?:d|ding|t)\b/i);
    // Task 97: this release's updater can give the folders back on its way back, so the next release's up
    // moves the box from before to the services' own account, whole, before they start.
    assert.match(readFileSync(path.join(b.h.home, ".env"), "utf8"), /^BB_APP_UID="?60790"?$/m);
    const shots = record(b.h, "calls").split("\n").filter((l) => /--user 0:0 --entrypoint sh /.test(l));
    assert.ok(shots.length >= 2 && shots.every((l) => / sh 60790 1 /.test(l)), shots.join("\n"));
    // Its checks ran in the pinned stream-api image, never by a name.
    assert.match(record(b.h, "run-ran"), /^ran localhost:5000\/blackbranch\/stream-api:0\.1\.0-preview\.7@sha256:/m);
    assert.doesNotMatch(record(b.h, "run-ran"), /^ran blackbranch\//m);
    const feed = JSON.parse(readFileSync(path.join(b.h.home, "results/update-feed.json"), "utf8"));
    assert.equal(feed.ok, true, feed.error); assert.equal(feed.current, "0.1.0-preview.7");
  } finally { b.done(); }
});

// No switch in the host command answers for a check it did not make (third review): the one test
// name left is task 72's hold, which only pauses an update at a named point and decides nothing.
test("the host command carries no test switch that decides anything: no BB_TEST_ name but the update's pause", () => {
  const bb = readFileSync(path.join(here, "blackbranch"), "utf8");
  const names = [...new Set([...bb.matchAll(/\bBB_TEST_[A-Z_]+/g)].map((m) => m[0]))].sort();
  assert.deepEqual(names, ["BB_TEST_PAUSE_AT", "BB_TEST_PAUSE_FILE"]);
  assert.doesNotMatch(bb, /BBHEALTH \{"ok":true/, "nothing prints a healthy verdict it did not reach");
  assert.match(bb, /\n {2}\*\) die "unknown command \\"\$cmd\\" \(blackbranch help\)" ;;\nesac\n$/, "read to the end");
});

// ── third review 5: the backup names only its own image; the feed check says what really stopped it ──
test("the backup fetches and names its own image only: another image of ours being absent is not its business", () => {
  const h = home("release");
  try {
    assert.equal(h.up({ FAKE_TRACK_TAGS: "1" }).status, 0);
    // The backup image and stream-ingest's both went (docker image prune -a with the site stopped).
    const gone = [REF.backup, REF["stream-ingest"]];
    writeFileSync(path.join(h.fake, "pulled"), readFileSync(path.join(h.fake, "pulled"), "utf8").split("\n").filter((l) => !gone.includes(l)).join("\n"));
    for (const f of ["tagged", "tag-ids"]) writeFileSync(path.join(h.fake, f), readFileSync(path.join(h.fake, f), "utf8").split("\n").filter((l) => !/^blackbranch\/(backup|stream-ingest):/.test(l)).join("\n"));
    const n = h.calls().split("\n").length;
    const t = path.join(h.fake, "target.env"); writeFileSync(t, "BK_TARGET=local\n");
    writeFileSync(path.join(h.fake, "run-out-backup"), 'BBRESULT {"ok":true,"snapshot":"abcd1234","added":1,"files":1,"media":0,"pruned":true}\n');
    const r = h.runWith({ FAKE_TRACK_TAGS: "1", BB_BACKUP_TARGET_FILE: t, FAKE_RUN_STATUS: "0" }, "backup");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const later = callsFrom(h.calls(), n).join("\n");
    assert.match(later, new RegExp(`^tag ${REF.backup.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} blackbranch/backup:local$`, "m"), "its own name made");
    assert.doesNotMatch(later, /^tag \S+ blackbranch\/(?!backup:)/m, "no other image named");
    assert.match(later, /^compose run --rm --no-deps -T -e BK_TARGET/m, "the backup ran");
  } finally { h.done(); }
});

test("the feed check says Docker is not answering when it is not — not that an image was removed", async () => {
  const { server, port } = await emptyFeed();
  const h = home("release", `BB_UPDATE_FEED=http://127.0.0.1:${port}`);
  try {
    assert.equal(h.up().status, 0);
    for (const [i, c] of ["info", "image inspect"].entries()) writeFileSync(path.join(h.fake, `fail-${i + 1}`), `${c}\nCannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n`);
    const r = h.runWith({}, "update", "--check");
    assert.notEqual(r.status, 0);
    const want = "the release check could not run: Docker is not answering on this server. Start it (sudo systemctl start docker), then run sudo blackbranch update --check";
    assert.equal(JSON.parse(readFileSync(path.join(h.home, "results/update-feed.json"), "utf8")).error, want);
    assert.doesNotMatch(r.stderr, /removed while the site was stopped/);
  } finally { server.kill(); h.done(); }
});

test("an update that cannot run its check says so as it is — not that the feed could not be read", async () => {
  const { server, port } = await emptyFeed();
  const h = home("release", `BB_UPDATE_FEED=http://127.0.0.1:${port}\nBB_RELEASE=1.0.0`);
  try {
    assert.equal(h.up().status, 0);
    writeFileSync(path.join(h.fake, "pulled"), readFileSync(path.join(h.fake, "pulled"), "utf8").split("\n").filter((l) => l !== REF["stream-api"]).join("\n"));
    const r = h.runWith({ BB_UPDATE_MIN_FREE_GB: "0" }, "update", "--apply", "9.9.9");
    assert.notEqual(r.status, 0);
    const last = JSON.parse(readFileSync(path.join(h.home, "results/update-last.json"), "utf8"));
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /^the release check could not run: this server's stream-api image is not here/);
    assert.doesNotMatch(last.message, /the update feed could not be read/);
  } finally { server.kill(); h.done(); }
});
