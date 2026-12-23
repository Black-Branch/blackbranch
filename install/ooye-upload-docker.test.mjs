// The Discord bridge's first upload after a start (OOYE v3.8.3). Run: node --test install/
//
// OOYE streams a file it copies from Discord to synapse:8008 with no Content-Length, and Synapse's
// upload refuses that ("Request must specify a Content-Length", 400). With content_length_workaround
// false OOYE then switches the setting on, uploads again, and SAVES the setting into its registration
// (src/matrix/file.js): on the install's read-only /config mount the save throws EROFS, and the request
// that wanted the file fails (an Admin Panel link of a server with an icon, a privacy change, the first
// message with an attachment). In memory the switch stays on, so the next new file works; the failed
// one keeps failing until the next start (OOYE keeps the failed promise), and the next start fails
// again. The renderer writes the setting true, so the bridge never switches and never writes.
//
// Real execution, as the install runs it: Synapse v1.167.1 (compose.yaml's) with the homeserver.yaml
// and the bridge's registration rendered by install/matrix/render.sh, on Postgres; the bridge's own
// image (install/ooye/Dockerfile, whole) started through its entrypoint as compose.yaml's `ooye` service
// says (its user, init, the bridge-data volume, /config read-only), init.js included. Discord is a fake
// in the container (fixtures/ooye-upload/fake-discord.js); start.js is replaced by a stand-in that sets
// up as start.js does and runs OOYE's own upload three times (fixtures/ooye-upload/start.js), two starts
// each. The control run, with the setting false, must fail the first upload of every start: the test
// can tell the two apart. Skipped without Docker (required in CI, like the other Docker suites).
// Everything it makes carries this run's labels and is removed (docker-scope.mjs), the folder of
// rendered throwaway secrets too, on an interrupt as well.
//
// The image is built with its first source refusing: the fallback alone makes a working bridge, and no
// run waits on the first one's host. Two more builds, from the same cache, hold the refusals: the
// fallback's tag naming another commit, and neither source answering.
//
// Where it runs. On a developer's machine, with every `node --test install/` (the image builds once,
// then from Docker's cache). The whole bridge image is a clone of upstream and a compile, so the ordinary CI job does not build it on every push: ci.yml sets
// BB_BRIDGE_UPLOAD_TEST=off, and the pre-release check runs this file against the candidate's own
// bridge image instead (BB_OOYE_IMAGE=<image>: used as it is, never built, never removed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dockerScope } from "./docker-scope.mjs";

const here = import.meta.dirname;
const CI = process.env.CI === "true";
const docker = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const OFF = process.env.BB_BRIDGE_UPLOAD_TEST === "off";
const skip = OFF ? "switched off here (BB_BRIDGE_UPLOAD_TEST=off): the pre-release check runs it against the candidate's bridge image"
  : docker ? false : CI ? assert.fail("docker compose is required in CI") : "docker compose not installed";
// The names' prefix: a builder's run may be told to use its own.
const ID = `${/^[a-z0-9-]{1,20}$/.test(process.env.BB_UP_PREFIX ?? "") ? process.env.BB_UP_PREFIX : "bb-up"}-${process.pid}`;
// A bridge image that already exists (the release candidate's), or this tree's, built under this run's own tag.
const GIVEN = process.env.BB_OOYE_IMAGE ?? "";
if (GIVEN && !/^[a-z0-9][a-z0-9._/:@-]{0,254}$/i.test(GIVEN)) throw new Error("BB_OOYE_IMAGE is not an image name");
const IMAGE = GIVEN || `${ID}:test`;
const run = (args, opts = {}) => spawnSync("docker", args, { encoding: "utf8", ...opts });
const must = (args, opts) => { const r = run(args, opts); assert.equal(r.status, 0, `docker ${args.slice(0, 3).join(" ")}\n${r.stdout}${r.stderr}`); return r.stdout; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const compose = readFileSync(path.join(here, "compose.yaml"), "utf8");
const SYNAPSE = compose.match(/\n {4}image: (ghcr\.io\/element-hq\/synapse:v[0-9.]+)\n/)?.[1];

// An address inside the build's own container, where nothing listens: refused at once.
const REFUSES = "https://127.0.0.1:1/refuses.git";
/** This tree's bridge image, built with the first source refusing; → docker's result, the build's log in stderr. */
const build = (scope, tag, args = []) => run(["build", "--progress=plain", ...scope.imageLabels, "-t", tag,
  ...[`OOYE_REPO=${REFUSES}`, ...args].flatMap((a) => ["--build-arg", a]), path.join(here, "ooye")], { timeout: 1_200_000, maxBuffer: 64 << 20 });

/** The bridge's service as Compose reads it. */
function bridgeService() {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-up-compose-"));
  try {
    const cfg = JSON.parse(execFileSync("docker", ["compose", "-f", path.join(here, "compose.yaml"), "--project-directory", dir,
      "--env-file", path.join(here, ".env.example"), "--profile", "discord", "config", "--format", "json"],
    { encoding: "utf8", env: { ...process.env, COMPOSE_PROFILES: "", COMPOSE_FILE: "" } }));
    return cfg.services.ooye;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** homeserver.yaml, log.config, Synapse's copy of the registration and the bridge's, from render.sh. */
function render(dir) {
  const hex = () => execFileSync("openssl", ["rand", "-hex", "32"], { encoding: "utf8" }).trim();
  const env = {
    PATH: process.env.PATH, MX_SERVER_NAME: "example.test", MX_PUBLIC_BASEURL: "https://example.test/", MX_CONFIG_DIR: "/config",
    MX_DATA_DIR: "/data", MX_DB_HOST: "postgres", MX_DB_NAME: "postgres", MX_DB_USER: "postgres", MX_DB_PASSWORD: "pw",
    MX_REGISTRATION_SECRET: hex(), MX_MACAROON_SECRET: hex(), MX_FORM_SECRET: hex(), MX_MAS_ENDPOINT: "http://mas:8080/", MX_MAS_SECRET: hex(),
    MX_RETENTION_CAP_DAYS: "0", MX_OOYE_REGISTRATION: "/config/appservice-ooye.yaml", MX_OOYE_AS_TOKEN: hex(), MX_OOYE_HS_TOKEN: hex(),
    MX_OOYE_BRIDGE_ORIGIN: "https://example.test/bridge", MX_OOYE_DISCORD_TOKEN: "test-bot-token-0123456789.abc.def", D: dir,
  };
  execFileSync("bash", ["-c", `set -e; . "$1"; mkdir -p "$D/synapse" "$D/ooye"
    mx_render_homeserver > "$D/synapse/homeserver.yaml"; mx_render_log_config > "$D/synapse/log.config"
    mx_render_appservice_ooye synapse > "$D/synapse/appservice-ooye.yaml"; mx_render_appservice_ooye > "$D/ooye/registration.yaml"`,
  "render", path.join(here, "matrix", "render.sh")], { env });
  return readFileSync(path.join(dir, "ooye", "registration.yaml"), "utf8");
}

test("vacuity anchors: the renderer's bridge registration, the entrypoint's start override and the fixtures are there", () => {
  assert.match(readFileSync(path.join(here, "matrix", "render.sh"), "utf8"), /"content_length_workaround":true,/);
  assert.match(readFileSync(path.join(here, "ooye", "entrypoint.js"), "utf8"), /\nconst START = process\.env\.BB_OOYE_START \|\| "\/opt\/ooye\/start\.js"\n/);
  assert.match(readFileSync(path.join(here, "fixtures", "ooye-upload", "start.js"), "utf8"), /\n {2}process\.exit\(0\)\n\}\)\(\)\n$/);
  assert.ok(SYNAPSE, "compose.yaml names Synapse's image");
});

test("the bridge's first upload after every start succeeds, with the registration as the install renders it (and fails with the setting false)", { skip, timeout: 1_500_000 }, async (t) => {
  const bridge = bridgeService();
  assert.ok(bridge.volumes.some((v) => v.target === "/config" && v.read_only === true), "the bridge's settings are mounted read-only");
  assert.ok(bridge.init, "the bridge runs under an init");
  const scope = dockerScope(t);
  const dir = scope.tmp("bb-up-");
  const reg = render(dir);
  assert.match(reg, /"content_length_workaround":true,/);
  // The control: the same registration with the setting false (what the renderer wrote before).
  mkdirSync(path.join(dir, "ooye-false"));
  writeFileSync(path.join(dir, "ooye-false", "registration.yaml"), reg.replace('"content_length_workaround":true,', '"content_length_workaround":false,'));
  // Readable inside the containers by Synapse's and the bridge's users (throwaway secrets).
  for (const d of ["", "synapse", "ooye", "ooye-false"]) chmodSync(path.join(dir, d), 0o755);
  for (const f of ["synapse/homeserver.yaml", "synapse/log.config", "synapse/appservice-ooye.yaml", "ooye/registration.yaml", "ooye-false/registration.yaml"]) chmodSync(path.join(dir, f), 0o644);

  if (!GIVEN) { const b = build(scope, IMAGE); assert.equal(b.status, 0, `the image builds from the fallback source\n${b.stderr}`); }
  const net = `${ID}-net`;
  must(["network", "create", "--internal", ...scope.labels, net]);
  for (const v of ["syn", "bridge"]) must(["volume", "create", ...scope.labels, `${ID}-${v}`]);
  must(["run", "-d", ...scope.labels, "--name", `${ID}-pg`, "--network", net, "--network-alias", "postgres", "-e", "POSTGRES_PASSWORD=pw",
    "-e", "POSTGRES_INITDB_ARGS=--locale=C --encoding=UTF8", "postgres:18-alpine"]);
  const syn = ["-v", `${path.join(dir, "synapse")}:/config:ro`, "-v", `${ID}-syn:/data`];
  must(["run", "--rm", ...scope.labels, ...syn, "--user", "0", "--entrypoint", "sh", SYNAPSE, "-c", "mkdir -p /data/media_store && chown 991:991 /data /data/media_store"]);
  for (let i = 0; i < 60 && run(["exec", `${ID}-pg`, "pg_isready", "-U", "postgres", "-h", "127.0.0.1"]).status !== 0; i++) await sleep(1000);
  must(["run", "--rm", ...scope.labels, "--network", net, ...syn, "--user", "991:991", "--entrypoint", "python", SYNAPSE,
    "-m", "synapse.app.homeserver", "-c", "/config/homeserver.yaml", "--generate-keys"]);
  must(["run", "-d", ...scope.labels, "--name", `${ID}-synapse`, "--network", net, "--network-alias", "synapse",
    "-e", "SYNAPSE_CONFIG_PATH=/config/homeserver.yaml", "-e", "UID=991", "-e", "GID=991", ...syn, SYNAPSE]);
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { up = run(["exec", `${ID}-synapse`, "curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8008/health"]).status === 0; if (!up) await sleep(1500); }
  assert.ok(up, `Synapse answers\n${run(["logs", "--tail", "40", `${ID}-synapse`]).stderr}`);

  /** The bridge as compose runs it, two starts of the stand-in; → its log. */
  async function bridgeRun(cfg) {
    const name = `${ID}-ooye-${cfg}`;
    must(["run", "-d", ...scope.labels, "--name", name, "--network", net, "--network-alias", "ooye", "--init", "--user", bridge.user,
      "-e", "BB_OOYE_START=/fixture/start.js", "-e", "BB_OOYE_FIRST_DELAY_MS=500", "-e", "NODE_OPTIONS=--require=/fixture/fake-discord.js",
      "-v", `${ID}-bridge:/data`, "-v", `${path.join(dir, cfg)}:/config:ro`, "-v", `${path.join(here, "fixtures", "ooye-upload")}:/fixture:ro`, IMAGE]);
    let logs = "";
    for (let i = 0; i < 240 && (logs.match(/^UPLOADS DONE$/gm) ?? []).length < 2; i++) { await sleep(500); const r = run(["logs", name]); logs = r.stdout + r.stderr; }
    run(["rm", "-fv", name]);
    return logs;
  }
  const starts = (logs) => logs.split(/^UPLOADS DONE$/m).slice(0, 2).map((s) => s.match(/^UPLOAD \d .*$/gm) ?? []);

  const control = await bridgeRun("ooye-false");
  const controlStarts = starts(control);
  assert.equal(controlStarts.length, 2, `the control ran twice\n${control.replace(/[0-9a-f]{64}/g, "<hex>")}`);
  for (const s of controlStarts) assert.deepEqual(s, ["UPLOAD 1 failed EROFS", "UPLOAD 2 ok", "UPLOAD 1 failed EROFS"], "with the setting false the first file fails on every start, and again when asked again");

  const fixed = await bridgeRun("ooye");
  const fixedStarts = starts(fixed);
  assert.equal(fixedStarts.length, 2, `the bridge ran twice\n${fixed.replace(/[0-9a-f]{64}/g, "<hex>")}`);
  for (const s of fixedStarts) assert.deepEqual(s, ["UPLOAD 1 ok", "UPLOAD 2 ok", "UPLOAD 1 ok"], "every upload succeeds, the first after a start included");
  assert.doesNotMatch(fixed, /cannot stream uploads|EROFS/, "the bridge never switched the setting or tried to save it");
});

// Registered only where this file builds the image: against a given one there is nothing to refuse, and
// the pre-release check takes a skipped test for a failure.
if (!GIVEN) test("the bridge's image is refused when the fallback's tag is another commit, and when neither source answers", { skip, timeout: 900_000 }, (t) => {
  const scope = dockerScope(t);
  const other = "0123456789abcdef0123456789abcdef01234567";
  const moved = build(scope, `${ID}:moved`, [`OOYE_COMMIT=${other}`]);
  assert.notEqual(moved.status, 0, "another commit is not built");
  assert.match(moved.stderr, new RegExp(`^#\\d+ [\\d.]+ OOYE v\\S+ is commit [0-9a-f]{40}, not ${other}: refusing to build$`, "m"));
  const none = build(scope, `${ID}:none`, ["OOYE_REPO_FALLBACK=https://127.0.0.1:1/refuses-too.git"]);
  assert.notEqual(none.status, 0, "no source, no image");
  assert.match(none.stderr, /^#\d+ [\d.]+ OOYE v\S+: no clone from https:\/\/127\.0\.0\.1:1\/refuses\.git or https:\/\/127\.0\.0\.1:1\/refuses-too\.git: nothing to build$/m, "the failure names both sources");
});
