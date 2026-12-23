// The release-candidate rehearsal (install/ci/release-candidate.sh, run by
// .github/workflows/release-candidate.yml). Run: node --test install/
//
// The rehearsal itself needs a fresh machine (it installs into /opt/blackbranch as root), so it runs
// only in that workflow or by hand on a throwaway VM. What is held here, with stand-ins for the box:
// the versions it cuts; that release C is broken exactly where the update's health check looks (the
// real stream-api source — a moved line fails here, not on the runner after half an hour); that the
// verdicts cannot go green on a box that did not do what it said (an update to a broken release that
// exits 0, a "rolled back" box still on C, a health check that never signed anyone in, a release in use
// without B's file); the release tool's digest table; the script's lint; and the two workflows' shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const SCRIPT = path.join(here, "release-candidate.sh");
const CI = process.env.CI === "true";
const has = (cmd) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;

const rc = (args, env = {}) => spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const tmp = (name) => mkdtempSync(path.join(tmpdir(), `bb-rc-${name}-`));

test("versions: a tag's pre-releases, never the tag's own version; a run without a tag rehearses 0.0.0", () => {
  const v = (tag) => rc(["versions"], { RC_TAG: tag }).stdout.trim();
  assert.equal(v(""), "0.0.0-ci.1 0.0.0-ci.2 0.0.0-ci.3");
  assert.equal(v("v1.4.2"), "1.4.2-ci.1 1.4.2-ci.2 1.4.2-ci.3");
  assert.equal(v("v1.4.2-beta.1"), "1.4.2-beta.1.ci.1 1.4.2-beta.1.ci.2 1.4.2-beta.1.ci.3");
  assert.equal(v("main"), "0.0.0-ci.1 0.0.0-ci.2 0.0.0-ci.3", "a branch name is not a version");
  assert.equal(v("v1.4"), "0.0.0-ci.1 0.0.0-ci.2 0.0.0-ci.3");
});

test("🔴 release C is broken where the update's health check looks: the REAL stream-api socket server", () => {
  const w = tmp("trees");
  try {
    mkdirSync(path.join(w, "tree-A", "stream-api"), { recursive: true });
    mkdirSync(path.join(w, "tree-A", "install", "ci"), { recursive: true });
    cpSync(path.join(root, "stream-api", "ws-hub.js"), path.join(w, "tree-A", "stream-api", "ws-hub.js"));
    let r = rc(["tree", "C"], { RC_WORK: w });
    assert.equal(r.status, 0, r.stderr);
    const a = readFileSync(path.join(w, "tree-A", "stream-api", "ws-hub.js"), "utf8").split("\n");
    const c = readFileSync(path.join(w, "tree-C", "stream-api", "ws-hub.js"), "utf8").split("\n");
    const at = c.indexOf("    ws.internal = Boolean(req && req.headers && isInternalUpgrade(req.headers));");
    assert.ok(at > 0, "the anchor is in the real file");
    // A viewer's socket (the health probe's) closes before a frame; an internal one (stream-ingest's)
    // stays: closing that too stopped stream-ingest, and C then failed somewhere else.
    assert.match(c[at + 1], /^ {4}if \(!ws\.internal\) \{ ws\.close\(1011, .*\); return; \}$/);
    assert.deepEqual([...c.slice(0, at + 1), ...c.slice(at + 2)], a, "nothing else in the file changed");
    // B: A plus one changed file; C is made from B, so it holds B's file too.
    assert.match(readFileSync(path.join(w, "tree-B", "install", "ci", "RC-MARKER"), "utf8"), /tree B \(0\.0\.0-ci\.2\)/);
    assert.ok(existsSync(path.join(w, "tree-C", "install", "ci", "RC-MARKER")));
    assert.deepEqual(readFileSync(path.join(w, "tree-B", "stream-api", "ws-hub.js"), "utf8").split("\n"), a, "B's stream-api is A's");
    // The line moved (renamed, reindented): the cut stops and says what to update — never a C that still works.
    writeFileSync(path.join(w, "tree-A", "stream-api", "ws-hub.js"), a.join("\n").replace("    ws.internal = Boolean(", "    ws.isInternal = Boolean("));
    rmSync(path.join(w, "tree-B"), { recursive: true }); rmSync(path.join(w, "tree-C"), { recursive: true });
    r = rc(["tree", "C"], { RC_WORK: w });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /release C cannot be broken where the health check looks/);
  } finally { rmSync(w, { recursive: true, force: true }); }
});

// A stand-in box: an install folder (.env, the release pointer, results/) and a `blackbranch` and a
// `docker` that answer from it. SCENARIO picks what the stand-in update does.
function standIn(w, versions = ["0.0.0-ci.1", "0.0.0-ci.2", "0.0.0-ci.3"]) {
  const box = path.join(w, "box"), bin = path.join(w, "bin");
  for (const v of versions) {
    mkdirSync(path.join(box, "releases", v, "install", "ci"), { recursive: true });
    writeFileSync(path.join(box, "releases", v, "RELEASE"), `${v}\n`);
  }
  mkdirSync(path.join(box, "results"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(path.join(w, "work", "tree-B", "install", "ci"), { recursive: true });
  writeFileSync(path.join(w, "work", "tree-B", "install", "ci", "RC-MARKER"), "release candidate rehearsal: tree B (0.0.0-ci.2)\n");
  const on = (v) => {
    rmSync(path.join(box, "release"), { force: true });
    symlinkSync(`releases/${v}`, path.join(box, "release"));
    writeFileSync(path.join(box, ".env"), `BB_DOMAIN="bb.test"\nBB_RELEASE="${v}"\n`);
  };
  writeFileSync(path.join(bin, "blackbranch"), `#!/usr/bin/env bash
set -u
B="$RC_BOX"
on() { ln -sfn "releases/$1" "$B/release"; sed -i "s/^BB_RELEASE=.*/BB_RELEASE=\\"$1\\"/" "$B/.env"; }
last() { printf '{"v":1,"from":"%s","to":"%s","result":"%s","message":"stand-in"}\\n' "$1" "$2" "$3" > "$B/results/update-last.json"; }
case "$1 \${2:-}" in
  "update --check") echo "newer: \${3:-?}" ;;
  "update --apply")
    v="$3"; cur=$(head -1 "$B/release/RELEASE")
    case "$SCENARIO" in
      good|no-signin|built-image) on "$v"; cp "$RC_WORK/tree-B/install/ci/RC-MARKER" "$B/release/install/ci/RC-MARKER"; last "$cur" "$v" updated; echo "Updated: $cur → $v" ;;
      good-without-file) on "$v"; last "$cur" "$v" updated; echo "Updated: $cur → $v" ;;
      rollback|rollback-exit0|rollback-still-on-c|rollback-built-image)
        echo "   [FAIL] ws — the socket closed before a frame"
        [ "$SCENARIO" = rollback-still-on-c ] && on "$v"
        last "$cur" "$v" rolled-back; echo "ROLLED BACK: $v failed its health check; back on $cur"
        [ "$SCENARIO" = rollback-exit0 ] && exit 0; exit 1 ;;
    esac ;;
  "status "*) printf '  release      %s (channel stable)\\n  setup        in progress (first admin: @rcadmin:bb.test) — continue at https://bb.test/setup\\n' "$(head -1 "$B/release/RELEASE")" ;;
  "health "*)
    if [ "$SCENARIO" = no-signin ]; then w='{"ok":null,"detail":"no account"}'; else w='{"ok":true,"detail":"works"}'; fi
    echo "BBHEALTH {\\"ok\\":true,\\"services\\":true,\\"failed\\":[],\\"probes\\":{\\"ws\\":{\\"ok\\":true,\\"detail\\":\\"x\\"},\\"whoami\\":$w}}" ;;
  *) echo "stand-in blackbranch: $*" >&2; exit 9 ;;
esac
`);
  // The digests table the rehearsal's own image step writes: every release's images of ours, pushed.
  const table = {};
  versions.forEach((v, i) => { for (const a of ["web", "stream-api", "stream-ingest", "backup", "ooye"]) table[`localhost:5000/blackbranch/${a}:${v}`] = { digest: `sha256:${String(i).repeat(64)}`, size: 1000 }; });
  writeFileSync(path.join(w, "work", "digests.json"), JSON.stringify(table));
  // A container runs the release's pulled image (localhost:5000/blackbranch/<service>:<version>@<its digest>);
  // SCENARIO=built-image: the shape a box that BUILT it gives (blackbranch/<service>:<version>).
  writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash
a="$*"
case "$a" in
  *" ps -q stream-api"|*" ps -q stream-ingest") echo "cid-\${a##* }" ;;
  "inspect -f {{.Config.Image}} cid-"*) svc="\${a##* cid-}"; v=$(head -1 "$RC_BOX/release/RELEASE")
    if [ "$SCENARIO" = built-image ] || [ "$SCENARIO" = rollback-built-image ]; then echo "blackbranch/$svc:$v"; exit 0; fi
    d=$(node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]]; process.stdout.write(t.digest)' "$RC_WORK/digests.json" "localhost:5000/blackbranch/$svc:$v")
    echo "localhost:5000/blackbranch/$svc:$v@$d" ;;
  *" exec -T mas mas-cli manage issue-compatibility-token rcadmin "*) echo "token: mct_standin" ;;
  *) echo "stand-in docker: $*" >&2; exit 9 ;;
esac
`);
  chmodSync(path.join(bin, "blackbranch"), 0o755); chmodSync(path.join(bin, "docker"), 0o755);
  return { box, bin, on };
}
const runStep = (w, s, step, scenario) => rc([step], {
  RC_WORK: path.join(w, "work"), RC_BOX: s.box, RC_SUDO: "", RC_TAG: "", SCENARIO: scenario, PATH: `${s.bin}:${process.env.PATH}`,
});

test("🔴 the rollback verdict: green only when the box says it rolled back AND runs B, healthy, with an account signed in", () => {
  const w = tmp("verdict");
  try {
    const s = standIn(w);
    s.on("0.0.0-ci.2");
    let r = runStep(w, s, "update-bad", "rollback");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /the update recorded: rolled-back, 0\.0\.0-ci\.2 → 0\.0\.0-ci\.3/);
    assert.match(r.stdout, /the box runs 0\.0\.0-ci\.2/);
    const fails = {
      "rollback-exit0": /must not report success/,
      "rollback-still-on-c": /BB_RELEASE is "0\.0\.0-ci\.3", expected 0\.0\.0-ci\.2/,
      // Back on B, but not on B's pulled images.
      "rollback-built-image": /stream-api runs blackbranch\/stream-api:0\.0\.0-ci\.2, not release B's pinned image/,
    };
    for (const [scenario, why] of Object.entries(fails)) {
      s.on("0.0.0-ci.2");
      r = runStep(w, s, "update-bad", scenario);
      assert.notEqual(r.status, 0, `${scenario} went green`);
      assert.match(r.stderr, why, scenario);
    }
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("🔴 the update verdict: the box runs B with B's changed file, its record says so, and the first admin signs in", () => {
  const w = tmp("update");
  try {
    const s = standIn(w);
    s.on("0.0.0-ci.1");
    let r = runStep(w, s, "update-good", "good");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /the update recorded: updated, 0\.0\.0-ci\.1 → 0\.0\.0-ci\.2/);
    assert.match(r.stdout, /B's changed file is in the release in use/);
    s.on("0.0.0-ci.1");
    rmSync(path.join(s.box, "releases", "0.0.0-ci.2", "install", "ci", "RC-MARKER"));
    r = runStep(w, s, "update-good", "good-without-file");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /does not hold B's changed file/);
    // A health check that passed without signing anyone in ("not checked") is a hole, not a pass.
    s.on("0.0.0-ci.1");
    r = runStep(w, s, "update-good", "no-signin");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /did not sign the first admin in/);
    // A box that BUILT B's images (the shape before task 74) is not the box a release makes: red.
    s.on("0.0.0-ci.1");
    r = runStep(w, s, "update-good", "built-image");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /stream-api runs blackbranch\/stream-api:0\.0\.0-ci\.2, not release B's pinned image \(localhost:5000\/blackbranch\/stream-api:0\.0\.0-ci\.2@sha256:1{64}\)/);
  } finally { rmSync(w, { recursive: true, force: true }); }
});

// The public runner (Docker 28, the classic image store): B's unchanged images build to A's digests, and
// removing B's tag there also dropped the name the installed A runs by — its updater then found "this
// server's stream-api image is not here". The clean-up keeps any digest a release on the box names.
test("🔴 the clean-up after a push never removes an image a release installed here runs", () => {
  const w = tmp("forget");
  try {
    const box = path.join(w, "box"), bin = path.join(w, "bin"), log = path.join(w, "docker.log");
    mkdirSync(path.join(box, "releases", "0.0.0-ci.1", "install"), { recursive: true }); mkdirSync(bin);
    const R = "localhost:5000/blackbranch/stream-api", X = `sha256:${"a".repeat(64)}`, Y = `sha256:${"b".repeat(64)}`;
    writeFileSync(path.join(box, "releases", "0.0.0-ci.1", "install", "compose.yaml"), `services:\n  stream-api:\n    image: ${R}:0.0.0-ci.1@${X}\n`);
    writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash\necho "$*" >> "${log}"\n`, { mode: 0o755 });
    const forget = (d) => {
      rmSync(log, { force: true });
      const r = spawnSync("bash", ["-c", 'source "$0" "" >/dev/null; forget_image "$@"', SCRIPT, R, "0.0.0-ci.2", d],
        { encoding: "utf8", env: { ...process.env, RC_BOX: box, RC_SUDO: "", PATH: `${bin}:${process.env.PATH}` } });
      assert.equal(r.status, 0, r.stderr);
      return { out: r.stdout, docker: existsSync(log) ? readFileSync(log, "utf8") : "" };
    };
    // The installed release runs X: nothing is removed.
    let f = forget(X);
    assert.match(f.out, /stream-api: the same image as a release installed here runs/);
    assert.equal(f.docker, "", "docker was asked to remove something");
    // The box's own compose.yaml names it (the release in use): kept too.
    rmSync(path.join(box, "releases"), { recursive: true });
    writeFileSync(path.join(box, "compose.yaml"), `  stream-api:\n    image: ${R}:0.0.0-ci.1@${X}\n`);
    assert.equal(forget(X).docker, "");
    // A digest no release here names: removed by tag and by digest, so the box must pull it.
    f = forget(Y);
    assert.match(f.docker, new RegExp(`^image rm ${R}:0\\.0\\.0-ci\\.2\\nimage inspect ${R}@${Y}\\nimage rm ${R}@${Y}\\n$`));
    // Nothing installed yet (cut A, cut D): removed.
    rmSync(path.join(box, "compose.yaml"));
    assert.match(forget(X).docker, /^image rm /);
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("release.mjs digests: every third-party image the tree names by tag, looked up once, as the table cut reads", () => {
  const w = tmp("digests");
  try {
    // A stand-in docker whose registry answers sha256(<ref>) for each reference.
    const bin = path.join(w, "bin"); mkdirSync(bin);
    writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash
[ "$1 $2 $3" = "buildx imagetools inspect" ] || exit 1
printf '{"digest":"sha256:%s"}\\n' "$(printf '%s' "$4" | sha256sum | cut -d' ' -f1)"
`, { mode: 0o755 });
    const out = path.join(w, "d.json");
    const r = spawnSync(process.execPath, [path.join(root, "tools", "release.mjs"), "digests", "--tree", root, "--out", out],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const table = JSON.parse(readFileSync(out, "utf8"));
    const compose = readFileSync(path.join(root, "install", "compose.yaml"), "utf8");
    const docker = readFileSync(path.join(root, "install", "Dockerfile"), "utf8");
    assert.equal(Object.keys(table).length, 8, Object.keys(table).join(" "));
    for (const [ref, d] of Object.entries(table)) {
      assert.ok(compose.includes(`image: ${ref}`) || docker.includes(ref), `${ref} is not how the repo writes it`);
      // A ref the repo already pins by digest (the database) keeps it; the others are the registry's answer.
      assert.equal(d, ref.split("@")[1] ?? `sha256:${createHash("sha256").update(ref).digest("hex")}`);
    }
    assert.ok(Object.keys(table).some((ref) => /^pgvector\/pgvector:pg18@sha256:[0-9a-f]{64}$/.test(ref)), "the database's pinned ref is in the table as the repo writes it");
    // A registry that does not answer is a refusal, never a table with a hole in it.
    writeFileSync(path.join(bin, "docker"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
    const bad = spawnSync(process.execPath, [path.join(root, "tools", "release.mjs"), "digests", "--tree", root, "--out", path.join(w, "bad.json")],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.notEqual(bad.status, 0);
    assert.ok(!existsSync(path.join(w, "bad.json")));
  } finally { rmSync(w, { recursive: true, force: true }); }
});

// ── the fourth stage: from the last PUBLISHED release ───────────────────────────────────────
const rcAsync = (args, env = {}) => new Promise((resolve) => execFile("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, ...env } },
  (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })));

test("D, the candidate as a published install receives it: above the published release, from the tag when that is above it", () => {
  const w = tmp("version-d");
  try {
    const d = (pub, tag) => { mkdirSync(path.join(w, "published"), { recursive: true }); writeFileSync(path.join(w, "published", "version"), `${pub}\n`); return rc(["version", "D"], { RC_WORK: w, RC_TAG: tag }); };
    assert.equal(d("0.1.0-preview.5", "v0.1.0-preview.6").stdout.trim(), "0.1.0-preview.6.ci.4");
    assert.equal(d("0.1.0-preview.5", "").stdout.trim(), "0.1.0-preview.5.ci.4", "a run by hand (0.0.0) is not above it");
    assert.equal(d("0.1.0-preview.5", "v0.1.0-preview.4").stdout.trim(), "0.1.0-preview.5.ci.4", "nor is an older tag");
    assert.equal(d("1.2.3", "").stdout.trim(), "1.2.4-ci.4", "a final release: the next patch's pre-release");
    assert.equal(d("1.2.3", "v1.3.0").stdout.trim(), "1.3.0-ci.4");
    for (const [pub, v] of [["0.1.0-preview.5", "0.1.0-preview.5.ci.4"], ["1.2.3", "1.2.4-ci.4"]]) {
      assert.equal(spawnSync(process.execPath, [path.join(root, "install", "update", "release.mjs"), "compare", v, pub], { encoding: "utf8" }).stdout.trim(), "1", `${v} > ${pub}`);
    }
    rmSync(path.join(w, "published"), { recursive: true });
    const r = rc(["version", "D"], { RC_WORK: w });
    assert.notEqual(r.status, 0); assert.match(r.stderr, /run the published step first/);
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("🔴 published: the newest live release, checked with the tree's own key, not expired, and an installer stamped with exactly that release", async () => {
  const w = tmp("published");
  const { generateKeyPairSync } = await import("node:crypto");
  const { publicKeyString, signFeed } = await import("../update/release.mjs");
  const { sha256Line, signInstaller } = await import("../update/sshsig.mjs");
  const pair = () => { const pem = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }); return { pem, pub: publicKeyString(pem) }; };
  const KEY = pair(), OTHER = pair();
  // A tree as the public cut is: the release tool, the box's verifier, and the project's key (here KEY).
  const tree = path.join(w, "tree");
  for (const d of ["tools", "install/update"]) mkdirSync(path.join(tree, d), { recursive: true });
  for (const f of ["release.mjs", "release-check-lib.mjs"]) cpSync(path.join(root, "tools", f), path.join(tree, "tools", f));
  cpSync(path.join(root, "install", "update"), path.join(tree, "install", "update"), { recursive: true });
  writeFileSync(path.join(tree, "install", "release-key.pub"), `${KEY.pub}\n`);
  const D = (c) => `sha256:${c.repeat(64)}`;
  const images = { postgres: `pgvector/pgvector:pg18@${D("1")}`, synapse: `ghcr.io/element-hq/synapse:v1@${D("2")}`, mas: `ghcr.io/element-hq/matrix-authentication-service:1@${D("3")}`,
    caddy: `caddy:2@${D("4")}`, cloudflared: `cloudflare/cloudflared:1@${D("5")}`, restic: `restic/restic:1@${D("6")}`, node: `node:26@${D("7")}`, dockerfile: `docker/dockerfile:1@${D("8")}`, web: `ghcr.io/black-branch/blackbranch-web:1@${D("9")}` };
  const iso = (ms) => new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  const man = (version, channel, over = {}) => ({ schema: 1, product: "blackbranch", version, channel, published: iso(-86_400_000), expires: iso(20 * 86_400_000),
    security: false, notes: "", postgresMajor: 18, source: { url: `blackbranch-${version}.tar.gz`, sha256: "c".repeat(64), size: 4242 }, images, ...over });
  const files = {};
  const server = createServer((req, res) => { const f = files[req.url]; if (f === undefined) { res.writeHead(404); res.end(); return; } res.writeHead(200); res.end(f); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/releases`;
  const installer = (m, over = {}) => {
    const v = { VERSION: m.version, SHA256: m.source.sha256, SIZE: String(m.source.size), BASE: base, CHANNEL: m.channel, ...over };
    return `#!/usr/bin/env bash\n${Object.entries(v).map(([k, x]) => `BOOTSTRAP_${k}="${x}"`).join("\n")}\necho installing\n`;
  };
  const publish = (m, key = KEY, inst = installer(m)) => {
    files[`/releases/${m.channel}.json`] = JSON.stringify(signFeed(m, key.pem));
    files[`/releases/${m.channel === "stable" ? "install.sh" : `install-${m.channel}.sh`}`] = inst;
  };
  const run = () => rcAsync(["published", tree], { RC_WORK: path.join(w, "work"), RC_PUBLISHED_BASE: base });
  try {
    publish(man("0.1.0-preview.5", "beta"));
    let r = await run();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /stable: no feed/);
    assert.match(r.stdout, /the last published release: 0\.1\.0-preview\.5 \(beta\); the candidate updates it as 0\.1\.0-preview\.5\.ci\.4/);
    assert.match(r.stdout, /has no signature beside it/);
    const P = path.join(w, "work", "published");
    assert.equal(readFileSync(path.join(P, "version"), "utf8"), "0.1.0-preview.5\n");
    assert.equal(readFileSync(path.join(P, "installer.sh"), "utf8"), files["/releases/install-beta.sh"], "the installer exactly as served");
    // Both channels published: the newer release is the one installs run.
    publish(man("0.1.0", "stable"));
    r = await run();
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /the last published release: 0\.1\.0 \(stable\); the candidate updates it as 0\.1\.1-ci\.4/);
    delete files["/releases/stable.json"];
    // Its signature, when served, must be the project key's.
    const inst = files["/releases/install-beta.sh"];
    files["/releases/install-beta.sh.sha256"] = sha256Line(Buffer.from(inst), "install-beta.sh");
    files["/releases/install-beta.sh.sig"] = signInstaller(Buffer.from(inst), KEY.pem);
    r = await run();
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /ok: installer\.sh matches its sha256 and is signed by the release key/);
    files["/releases/install-beta.sh.sig"] = signInstaller(Buffer.from(inst), OTHER.pem);
    r = await run();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /signature does not verify with the project's key/);
    delete files["/releases/install-beta.sh.sig"]; delete files["/releases/install-beta.sh.sha256"];
    // Refused: an installer stamped with anything but the signed release, a feed by another key, an expired feed, no feed.
    const m = man("0.1.0-preview.5", "beta");
    for (const over of [{ SHA256: "d".repeat(64) }, { VERSION: "0.1.0-preview.4" }, { SIZE: "4243" }, { BASE: "https://elsewhere.example/releases" }, { CHANNEL: "stable" }]) {
      publish(m, KEY, installer(m, over));
      r = await run();
      assert.notEqual(r.status, 0, JSON.stringify(over)); assert.match(r.stderr, /is not stamped with the signed release 0\.1\.0-preview\.5/, JSON.stringify(over));
    }
    publish(m, OTHER);
    r = await run();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /the live beta feed does not verify with the project's key: release: the feed is signed by a key this box does not trust/);
    publish(man("0.1.0-preview.5", "beta", { published: "2026-01-01T00:00:00Z", expires: "2026-01-31T00:00:00Z" }));
    r = await run();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /the live feed expired 2026-01-31T00:00:00Z/);
    delete files["/releases/beta.json"];
    r = await run();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /no live feed names a release/);
    // Run after prepare (the tree would trust the throwaway key): refused.
    mkdirSync(path.join(w, "work", "key"), { recursive: true });
    r = await run();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /run published before prepare/);
  } finally { server.close(); rmSync(w, { recursive: true, force: true }); }
});

test("🔴 the update-from-published verdict: green only when the published release's own update says it updated to D, and the box runs D, healthy, its admin signed in", () => {
  const w = tmp("from-published");
  try {
    const s = standIn(w, ["0.1.0-preview.5", "0.1.0-preview.5.ci.4"]);
    mkdirSync(path.join(w, "work", "published"), { recursive: true });
    writeFileSync(path.join(w, "work", "published", "version"), "0.1.0-preview.5\n");
    // The homeserver, as curl sees it: a room, a message kept in a file and read back (LOSES: it is not).
    writeFileSync(path.join(s.bin, "curl"), `#!/usr/bin/env bash
cat >/dev/null
case "$*" in
  */createRoom) echo '{"room_id":"!r:bb.test"}' ;;
  */send/m.room.message/*) [ -n "\${LOSES:-}" ] || printf '%s\\n' "$*" > "$RC_WORK/said"; echo '{"event_id":"$e"}' ;;
  */messages*) cat "$RC_WORK/said" 2>/dev/null || echo '{"chunk":[]}' ;;
  *) exit 9 ;;
esac
`);
    chmodSync(path.join(s.bin, "curl"), 0o755);
    s.on("0.1.0-preview.5");
    process.env.LOSES = "1";
    let r = runStep(w, s, "update-from-published", "good");
    delete process.env.LOSES;
    assert.notEqual(r.status, 0, "a homeserver that loses the message went green"); assert.match(r.stderr, /does not read back/);
    s.on("0.1.0-preview.5");
    r = runStep(w, s, "update-from-published", "good");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /the update recorded: updated, 0\.1\.0-preview\.5 → 0\.1\.0-preview\.5\.ci\.4/);
    assert.match(r.stdout, /the box runs 0\.1\.0-preview\.5\.ci\.4/);
    assert.match(r.stdout, /a message sent to the homeserver reads back/);
    assert.doesNotMatch(r.stdout + r.stderr, /mct_/, "the token is never printed");
    for (const [scenario, why] of Object.entries({ rollback: /the update from the published 0\.1\.0-preview\.5 to 0\.1\.0-preview\.5\.ci\.4 failed/, "no-signin": /did not sign the first admin in/ })) {
      s.on("0.1.0-preview.5");
      r = runStep(w, s, "update-from-published", scenario);
      assert.notEqual(r.status, 0, `${scenario} went green`); assert.match(r.stderr, why, scenario);
    }
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("E, the broken release offered to the published install: above the published release and below D; its tree is A's with C's break", () => {
  const w = tmp("version-e");
  try {
    const v = (which, pub, tag) => { mkdirSync(path.join(w, "published"), { recursive: true }); writeFileSync(path.join(w, "published", "version"), `${pub}\n`); return rc(["version", which], { RC_WORK: w, RC_TAG: tag }).stdout.trim(); };
    for (const [pub, tag] of [["0.1.0-preview.5", "v0.1.0-preview.6"], ["0.1.0-preview.5", ""], ["1.2.3", ""], ["1.2.3", "v1.3.0"]]) {
      const e = v("E", pub, tag), d = v("D", pub, tag);
      const cmp = (a, b) => spawnSync(process.execPath, [path.join(root, "install", "update", "release.mjs"), "compare", a, b], { encoding: "utf8" }).stdout.trim();
      assert.equal(cmp(e, pub), "1", `${e} > ${pub}`); assert.equal(cmp(d, e), "1", `${d} > ${e}`);
    }
    assert.equal(v("E", "0.1.0-preview.5", ""), "0.1.0-preview.5.ci.3");
    // The tree: A's, with the same break as C (and not B's changed file).
    mkdirSync(path.join(w, "tree-A", "stream-api"), { recursive: true });
    cpSync(path.join(root, "stream-api", "ws-hub.js"), path.join(w, "tree-A", "stream-api", "ws-hub.js"));
    const r = rc(["tree", "E"], { RC_WORK: w });
    assert.equal(r.status, 0, r.stderr);
    const a = readFileSync(path.join(w, "tree-A", "stream-api", "ws-hub.js"), "utf8").split("\n");
    const e = readFileSync(path.join(w, "tree-E", "stream-api", "ws-hub.js"), "utf8").split("\n");
    const at = e.indexOf("    ws.internal = Boolean(req && req.headers && isInternalUpgrade(req.headers));");
    assert.ok(at > 0);
    assert.match(e[at + 1], /^ {4}if \(!ws\.internal\) \{ ws\.close\(1011, .*\); return; \}$/);
    assert.deepEqual([...e.slice(0, at + 1), ...e.slice(at + 2)], a, "nothing else in the file changed");
    assert.ok(!existsSync(path.join(w, "tree-E", "install", "ci", "RC-MARKER")));
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("🔴 the rollback-to-published verdict: green only when the published updater says it went back, and the box runs the published release's images, its homeserver schema, its admin, its sign-in pages", () => {
  const w = tmp("rollback-published");
  try {
    const PUB = "0.1.0-preview.5", E = "0.1.0-preview.5.ci.3";
    const s = standIn(w, [PUB, E, "0.1.0-preview.5.ci.4"]);
    const P = path.join(w, "work", "published");
    mkdirSync(P, { recursive: true });
    writeFileSync(path.join(P, "version"), `${PUB}\n`); writeFileSync(path.join(P, "synapse-schema"), "94\n");
    // The published compose names its images by its release; LEFT: a container still runs E's caddy.
    writeFileSync(path.join(s.bin, "docker"), `#!/usr/bin/env bash
a="$*"; v=$(head -1 "$RC_BOX/release/RELEASE")
case "$a" in
  *" config --images") printf 'blackbranch/stream-api:%s\\ncaddy:2.10@sha256:%s\\n' "$v" "$(printf 'c%.0s' {1..64})" ;;
  "ps -q --filter label=com.docker.compose.project=box") echo cid-stream-api; echo cid-caddy; [ "$LEFT" = janitor ] && echo cid-janitor ;;
  "inspect -f {{.Config.Image}} cid-janitor") echo "localhost:5000/blackbranch/web:${E}@sha256:$(printf 'e%.0s' {1..64})" ;;
  "inspect -f {{.Config.Image}} cid-stream-api") echo "blackbranch/stream-api:$v" ;;
  "inspect -f {{.Config.Image}} cid-caddy") if [ "$LEFT" = caddy ]; then echo "caddy:2.11@sha256:$(printf 'e%.0s' {1..64})"; else echo "caddy:2.10@sha256:$(printf 'c%.0s' {1..64})"; fi ;;
  *"psql -U postgres -d synapse"*) echo "\${SCHEMA:-94}" ;;
  *) echo "stand-in docker: $*" >&2; exit 9 ;;
esac
`, { mode: 0o755 });
    writeFileSync(path.join(s.bin, "curl"), `#!/usr/bin/env bash
case "$*" in
  *versions*) echo '{"versions":["v1.11"]}' ;;
  *auth_metadata*) echo '{"issuer":"https://matrix.bb.test/auth/"}' ;;
  *auth/login*) [ "$LOGIN" = down ] && exit 22; exit 0 ;;
  *) exit 7 ;;
esac
`, { mode: 0o755 });
    const run = (scenario, env = {}) => rc(["rollback-to-published"], {
      RC_WORK: path.join(w, "work"), RC_BOX: s.box, RC_SUDO: "", RC_TAG: "", SCENARIO: scenario, PATH: `${s.bin}:${process.env.PATH}`, LEFT: "", SCHEMA: "", LOGIN: "", ...env,
    });
    s.on(PUB);
    let r = run("rollback");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /the update recorded: rolled-back, 0\.1\.0-preview\.5 → 0\.1\.0-preview\.5\.ci\.3/);
    assert.match(r.stdout, /the box runs 0\.1\.0-preview\.5 /);
    assert.match(r.stdout, /all 2 running containers run images the release in use names; none is 0\.1\.0-preview\.5\.ci\.3's/);
    assert.match(r.stdout, /the homeserver's database is back at schema 94/);
    const fails = [
      ["rollback-exit0", {}, /must not report success/],
      ["rollback-still-on-c", {}, /BB_RELEASE is "0\.1\.0-preview\.5\.ci\.3", expected 0\.1\.0-preview\.5/],
      ["rollback", { LEFT: "caddy" }, /a container runs caddy:2\.11@sha256:e{64}, which this install's compose\.yaml does not name/],
      // A service only E has (an orphan to the published compose.yaml), still running.
      ["rollback", { LEFT: "janitor" }, /a container runs localhost:5000\/blackbranch\/web:0\.1\.0-preview\.5\.ci\.3@sha256:e{64}, which this install's compose\.yaml does not name/],
      ["rollback", { SCHEMA: "95" }, /at schema 95 after the rollback, not 94 as before the update/],
      ["rollback", { LOGIN: "down" }, /the sign-in page .* does not answer/],
      ["good", {}, /exited 0/],
    ];
    for (const [scenario, env, why] of fails) {
      s.on(PUB);
      r = run(scenario, env);
      assert.notEqual(r.status, 0, `${scenario} ${JSON.stringify(env)} went green`);
      assert.match(r.stderr, why, `${scenario} ${JSON.stringify(env)}`);
    }
    // check-published has not recorded the schema: the step refuses before it updates anything.
    rmSync(path.join(P, "synapse-schema")); s.on(PUB);
    r = run("rollback");
    assert.notEqual(r.status, 0); assert.match(r.stderr, /run check-published first/);
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("the script passes bash -n, and shellcheck with no finding", (t) => {
  assert.equal(spawnSync("bash", ["-n", SCRIPT]).status, 0);
  if (!has("shellcheck")) { if (CI) assert.fail("shellcheck is required in CI"); return t.skip("shellcheck not installed"); }
  const r = spawnSync("shellcheck", ["-x", SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
});

// The private repo runs it on its public cut; the public repo (public-root/ becomes its root) on its own
// checkout. Both: by hand or on a v* tag only (paid minutes), actions pinned by commit, read-only token,
// and the same steps of the script in the same order.
test("the release-candidate workflows: not on every push, pinned, and the same steps in both repos", () => {
  const files = [path.join(root, ".github", "workflows", "release-candidate.yml"), path.join(root, "public-root", ".github", "workflows", "release-candidate.yml")]
    .filter((f, i) => i === 0 || existsSync(path.join(root, "public-root")));
  const steps = [];
  for (const f of files) {
    const y = readFileSync(f, "utf8");
    assert.match(y, /^on:\n {2}workflow_dispatch:\n {2}push:\n {4}tags: \["v\*"\]\n/m, `${f}: by hand and on v* tags only`);
    assert.doesNotMatch(y, /^ {2}(pull_request|schedule):/m, f);
    assert.match(y, /^permissions:\n {2}contents: read\n/m, f);
    for (const u of y.match(/uses: \S+/g) ?? []) assert.match(u, /@[0-9a-f]{40}$/, `${f}: ${u} is not pinned by commit`);
    assert.match(y, /timeout-minutes: \d+/);
    assert.doesNotMatch(y, /ops\//, `${f} reaches into ops/`);
    // prepare's argument is the one difference: the private repo's public cut, the public repo's checkout.
    steps.push((y.match(/release-candidate\.sh [^\n]+/g) ?? []).map((l) => l.replace(/ (prepare|published) .*/, " $1")).join(" | "));
  }
  assert.match(steps[0], /prepare .*cut A.*install.*check-install.*cut B.*update-good.*cut C.*update-bad.*usage report.*logs/);
  // The fourth stage, its own job: the published release first (before prepare swaps the key), then D.
  // E (broken) is offered and rolled back by the published updater before D is cut and applied.
  assert.match(steps[0], /logs \| [^|]*published \| [^|]*prepare \| [^|]*cut E \| [^|]*install-published \| [^|]*check-published \| [^|]*rollback-to-published \| [^|]*cut D \| [^|]*update-from-published \| [^|]*usage report \| [^|]*logs$/);
  for (const s of steps) assert.equal(s, steps[0], "the two workflows run different steps");
  assert.match(readFileSync(files[0], "utf8"), existsSync(path.join(root, "public-root")) ? /CHECKS=0 tools\/public-export\.sh/ : /prepare \./);
});

test("ports: beside another loopback address's 443, Docker publishes on 127.0.0.1 and keeps its other settings; on a free machine nothing changes", () => {
  const w = tmp("ports");
  try {
    const conf = path.join(w, "daemon.json"), bin = path.join(w, "bin"), calls = path.join(w, "calls");
    const before = '{"exec-opts":["native.cgroupdriver=systemd"]}';
    mkdirSync(bin);
    writeFileSync(path.join(bin, "ss"), '#!/bin/sh\n[ -z "$HELD" ] || printf "LISTEN 0 4096 %s 0.0.0.0:*\\n" "$HELD"\n');
    writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\necho "$*" >> "${calls}"\n`);
    for (const f of ["ss", "systemctl"]) chmodSync(path.join(bin, f), 0o755);
    const run = (held) => rc(["ports"], { RC_WORK: w, RC_SUDO: "", RC_DOCKER_CONF: conf, HELD: held, PATH: `${bin}:${process.env.PATH}` });
    for (const held of ["", "0.0.0.0:443", "127.0.0.1:443"]) {
      writeFileSync(conf, before);
      const r = run(held);
      assert.equal(r.status, 0, r.stderr); assert.equal(readFileSync(conf, "utf8"), before, held); assert.equal(existsSync(calls), false);
    }
    const opts = { bridge: { "com.docker.network.bridge.host_binding_ipv4": "127.0.0.1" } };
    let r = run("127.0.0.2:443");
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(conf, "utf8")), { ...JSON.parse(before), "default-network-opts": opts });
    assert.equal(readFileSync(calls, "utf8"), "restart docker\n");
    rmSync(conf); // a machine with no settings file
    r = run("127.0.0.2:443");
    assert.equal(r.status, 0, r.stderr); assert.deepEqual(JSON.parse(readFileSync(conf, "utf8")), { "default-network-opts": opts });
  } finally { rmSync(w, { recursive: true, force: true }); }
});

test("vacuity anchor: the script ends where it should", () => {
  assert.match(readFileSync(SCRIPT, "utf8"), /\n {2}\*\) awk .*\n esac\n$|\nesac\n$/);
});
