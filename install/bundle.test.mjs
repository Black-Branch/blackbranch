// The install bundle's own checks. Run: node --test install/
// CI runs them in the `install` job, where Docker and shellcheck exist; there a missing tool is a
// FAILURE, never a skip (CI=true). Locally a missing tool is a visible skip.
//
// What they hold: the Compose file renders in every profile; every service is pinned (a tagged
// image, or built here under a local name); nothing but caddy publishes a port, and only through
// compose.public.yaml; the profiles are the expected ones; the box never builds the site at
// run time (no web-build, one web image) and web gets exactly the schema's install keys;
// `blackbranch set` can change only display values, and restarts rather than rebuilds; .env.example, install.sh's .env and the Compose file agree on every key; the
// router renders for each TLS mode; the scripts pass bash -n and shellcheck; the throwaway
// install uses the same migration runner; the setup link is printed, hashed for the site,
// kept root-only and retired once an admin exists; the setup pages' values reach .env only after
// the host checks them again; in direct and lab mode every container reaches the site's names at
// caddy, and in lab mode the apps trust caddy's root certificate (never its key).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, mkdirSync, readdirSync, symlinkSync, chmodSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INSTANCE_KEYS } from "../config/instance-schema.mjs";
import { renderHome, runRender, fakeHome, ended } from "./scratch-home.mjs";
import { dockerScope } from "./docker-scope.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const read = (rel) => readFileSync(path.join(here, rel), "utf8");
const CI = process.env.CI === "true";

const has = (cmd, args = ["--version"]) => spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
const dockerCompose = has("docker", ["compose", "version"]);
const shellcheck = has("shellcheck");
const needs = (ok, what) => (ok ? false : CI ? assert.fail(`${what} is required in CI`) : `${what} not installed`);

const SCRIPTS = ["install.sh", "blackbranch", "migrate.sh", "postgres/init-databases.sh", "matrix/render.sh", "backup/run.sh",
  "release-copy.sh", "migrations/lib.sh", ...readdirSync(path.join(here, "migrations")).filter((f) => /^\d{3}-.*\.sh$/.test(f)).map((f) => `migrations/${f}`)];
// Each scanned file's LAST meaningful line: a truncated or emptied file must fail, not pass.
const ENDS = {
  "compose.yaml": /\n {2}bridge-data:\n$/,
  "compose.public.yaml": /\n {10}- matrix\.\$\{BB_DOMAIN:\?\}\n$/,
  "compose.lab.yaml": /\n {6}- \.\/lab-ca:\/lab-ca:ro\n$/,
  "install.sh": /\nexit 0\n\} # end of the group opened at the top\n$/,
  "blackbranch": /\n {2}\*\) die "unknown command[^\n]*\nesac\n$/,
  "migrate.sh": /now at v\$head"; fi\n$/,
  ".env.example": /\nSIGNIN_OIDC_CLIENT_SECRET=\nSIGNIN_OIDC_NAME=\n$/,
  "Dockerfile": /\nUSER 60790:60790\nEXPOSE 3000\nCMD \["node", "server.js"\]\n$/,
  "matrix/render.sh": /\n\thandle \{\n\t\trespond 404\n\t\}\nEOF\n\}\n$/,
  "matrix/bootstrap.mjs": /process\.stdout\.write\(`\$\{JSON\.stringify\(\{ hub, general, forum, created \}\)\}\\n`\);\n$/,
};

test("vacuity anchors: every scanned file ends where it should", () => {
  for (const [f, end] of Object.entries(ENDS)) assert.match(read(f), end, `${f} does not end as expected`);
});

function composeConfig(envFile, profiles = [], withPublic = true) {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-compose-"));
  try {
    const files = [path.join(here, "compose.yaml"), ...(withPublic ? [path.join(here, "compose.public.yaml")] : [])];
    const args = ["compose", ...files.flatMap((f) => ["-f", f]),
      "--project-directory", dir, "--env-file", envFile, ...profiles.flatMap((p) => ["--profile", p]), "config", "--format", "json"];
    return JSON.parse(execFileSync("docker", args, { encoding: "utf8", env: { ...process.env, COMPOSE_PROFILES: "", COMPOSE_FILE: "" } }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the Compose file renders with every profile, and every service is pinned", (t) => {
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const cfg = composeConfig(path.join(here, ".env.example"), ["tunnel", "matrix", "discord"]);
  const names = Object.keys(cfg.services).sort();
  assert.deepEqual(names, ["caddy", "cloudflared", "mas", "migrate", "ooye", "ooye-janitor", "postgres", "stream-api", "stream-ingest", "synapse", "web"]);
  for (const [name, s] of Object.entries(cfg.services)) {
    assert.ok(s.image, `${name}: no image`);
    if (s.build) {
      assert.match(s.image, /^blackbranch\/[a-z-]+:local$/, `${name}: a built image carries the local name`);
      // The Discord bridge is built from its own folder (install/ooye/, upstream's source pinned there);
      // its media janitor is the same image (task 78), so it is built from the same folder.
      if (name === "ooye" || name === "ooye-janitor") assert.match(s.build.context, /\/install\/ooye$/, name);
      else assert.equal(s.build.dockerfile, "install/Dockerfile", name);
    } else {
      // A tag, and for the database also the digest the repo holds it at.
      assert.match(s.image, /^[a-z0-9./-]+:[A-Za-z0-9._-]+(@sha256:[0-9a-f]{64})?$/, `${name}: image must name a tag`);
      assert.doesNotMatch(s.image, /:(latest|stable|main)$/, `${name}: a moving tag is not a pin`);
    }
    assert.equal(s.env_file, undefined, `${name}: no env_file — each service names its own variables`);
  }
});

test("only caddy publishes ports, only via compose.public.yaml; tunnel mode publishes nothing", (t) => {
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const cfg = composeConfig(path.join(here, ".env.example"), ["tunnel", "matrix", "discord"]);
  for (const [name, s] of Object.entries(cfg.services)) {
    if (name === "caddy") assert.deepEqual(s.ports.map((p) => `${p.published}/${p.protocol}`).sort(), ["443/tcp", "443/udp", "80/tcp"]);
    else assert.equal(s.ports, undefined, `${name} publishes a port`);
  }
  assert.doesNotMatch(read("compose.yaml"), /^\s*ports:/m, "compose.yaml itself publishes nothing");
});

test("the box never builds the site at run time — no web-build, no build volume; the install's own files are mounted", (t) => {
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const src = read("compose.yaml");
  assert.doesNotMatch(src, /web-build|web-builder|BB_BUILD_ID|\/build\/current/, "nothing of the box's own web build is left");
  const cfg = composeConfig(path.join(here, ".env.example"), ["tunnel", "matrix", "discord", "backup"]);
  assert.equal(cfg.services["web-build"], undefined);
  assert.equal(cfg.volumes["web-build"], undefined);
  const vols = cfg.services.web.volumes.map((v) => `${v.source?.replace(/^.*\//, "./")}:${v.target}${v.read_only ? ":ro" : ""}`);
  assert.ok(vols.includes("./site-files:/app/public/site-files:ro"), `web mounts the install's own files read-only (${vols.join(", ")})`);
  assert.ok(vols.includes("web-cache:/app/.next/cache"), "the server's cache is its own volume");
  assert.ok(!vols.some((v) => /:\/build\b/.test(v)), "no build volume");
  // A checkout builds the image here (the same Dockerfile target a release's image is made from).
  assert.equal(cfg.services.web.build.target, "web");
  const docker = read("Dockerfile");
  assert.doesNotMatch(docker, /web-builder|web-build\.sh|\/build\/current/);
  assert.match(docker, /\nFROM base AS web-build\n[\s\S]*RUN npx --no-install next build[\s\S]*\nFROM runtime AS web\n/, "the image is built once, with nothing install-specific");
});

test("profiles: tunnel and discord are the only optional parts — the homeserver is core", () => {
  const src = read("compose.yaml");
  const block = (svc) => src.match(new RegExp(`\\n  ${svc}:\\n([\\s\\S]*?)(?=\\n  [a-z-]+:\\n|\\nnetworks:)`))?.[1] ?? "";
  const want = { cloudflared: "tunnel", ooye: "discord" };
  for (const svc of ["postgres", "migrate", "stream-api", "stream-ingest", "web", "caddy", "synapse", "mas", ...Object.keys(want)]) {
    const b = block(svc);
    assert.ok(b, `no service block for ${svc}`);
    const p = b.match(/profiles: \["([a-z]+)"\]/)?.[1];
    assert.equal(p, want[svc], `${svc}: profile ${p ?? "(none)"}`);
  }
});

const installBlock = () => {
  const m = read("compose.yaml").match(/x-install-values: &install-values\n((?: {2}[A-Z_]+: .*\n)+)/);
  assert.ok(m, "x-install-values block");
  return m[1].split("\n").filter(Boolean).map((l) => l.trim().split(":")[0]);
};
// Install keys web reads that the bundle deliberately does not pass: the legacy namespace and the legacy
// site id are never set on a fresh install; the federation address is derived from the homeserver
// address (matrix.<domain>:443, where the bundle's router takes federation when it is on); the
// Discord bridge is 1.0.
const NOT_PASSED = { "matrix.legacyNamespace": "never on a fresh install", "site.legacyId": "never on a fresh install",
  "matrix.federationServer": "derived: matrix.<domain>:443",
  "discordBridge.usernameTemplate": "1.0 (bridge)", "discordBridge.displaynameTemplate": "1.0 (bridge)" };

test("web gets exactly the schema's install keys it reads, at start", () => {
  const schema = INSTANCE_KEYS.filter((k) => k.tier === "install" && k.packages.includes("web") && !(k.key in NOT_PASSED)).map((k) => k.env[0]);
  assert.equal(schema.length, 26);
  assert.ok(INSTANCE_KEYS.filter((k) => k.tier === "install").every((k) => k.reload === "restart"), "an install key applies at restart — nothing is built in");
  assert.deepEqual([...installBlock()].sort(), [...schema].sort());
  const src = read("compose.yaml");
  assert.equal((src.match(/<<: \*install-values/g) ?? []).length, 1, "web merges the block");
  assert.doesNotMatch(read("compose.yaml") + read("install.sh") + read(".env.example") + read("blackbranch"), /MATRIX_LEGACY_NAMESPACE|SITE_LEGACY_ID/);
  assert.match(src, /STREAM_API_ENFORCE: "1"/);
});

const arr = (name) => {
  const m = read("blackbranch").match(new RegExp(`\\n${name}=\\(\\n?([\\s\\S]*?)\\n?\\)`));
  assert.ok(m, name);
  return m[1].split(/\s+/).filter(Boolean);
};

test("`set` reaches the site's display values only — its install values minus the permanent identity", () => {
  // The community service account's name too (the rooms it made are its for good), and the switch
  // for keeping its rooms, which is the host's own setting, not a display value.
  const identity = ["SITE_ORIGIN", "SITE_API_ORIGIN", "SITE_API_WS_ORIGIN", "MATRIX_SERVER_NAME", "MATRIX_HOMESERVER_URL", "MATRIX_OAUTH_ISSUER", "MATRIX_OAUTH_CLIENT_ID",
    "COMMUNITY_LOCALPART", "COMMUNITY_RECONCILER"];
  assert.deepEqual([...arr("SETTABLE_KEYS")].sort(), installBlock().filter((k) => !identity.includes(k)).sort());
  assert.deepEqual(arr("REQUEST_RESTARTABLE"), ["stream-api", "stream-ingest", "web"]);
});

const envKeys = (src) => [...src.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);

test(".env.example, the .env install.sh writes and the Compose file agree on every key", () => {
  const example = envKeys(read(".env.example"));
  const heredoc = read("install.sh").match(/cat > "\$tmp" <<EOF\n([\s\S]*?)\nEOF/)?.[1] ?? "";
  assert.deepEqual(envKeys(heredoc), example, "install.sh writes the keys .env.example shows, in the same order");
  const used = new Set([...read("compose.yaml").matchAll(/\$\{([A-Z_]+)[:}-]/g)].map((m) => m[1]));
  // BB_RELEASE_DIR is passed by blackbranch per run (the next release's source during an update).
  for (const k of used) if (k !== "BB_RELEASE_DIR") assert.ok(example.includes(k), `compose reads ${k}, which .env never holds`);
  // The homeserver's secrets are read by `blackbranch render`, not by Compose.
  const rendered = new Set([...read("blackbranch").matchAll(/env_get ([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]));
  for (const k of ["SYNAPSE_DB_PASSWORD", "MAS_DB_PASSWORD", "SYNAPSE_REGISTRATION_SECRET", "SYNAPSE_MACAROON_SECRET", "SYNAPSE_FORM_SECRET",
    "MAS_SYNAPSE_SECRET", "MAS_ENCRYPTION_SECRET", "MATRIX_OAUTH_CLIENT_SECRET", "MATRIX_HOMESERVER_URL", "MATRIX_OAUTH_ISSUER"]) {
    assert.ok(rendered.has(k), `blackbranch render does not read ${k}`);
  }
  for (const k of example) {
    if (/^(COMPOSE_|BB_|CLOUDFLARE_)/.test(k) || k === "BACKUP_PASSPHRASE") continue; // bundle-side, or read by the backup tooling
    assert.ok(used.has(k) || rendered.has(k), `.env holds ${k}, which neither a service nor render reads`);
  }
});

// A real install on the same machine (a lab box, a rehearsal) runs as Compose project `blackbranch`
// from /opt/blackbranch: a scratch home that kept the example's names found ITS caddy and reloaded it
// (2026-11-11, 31 failures in another task's run). Each scratch home is its own project, and the
// render's own docker calls run in that home, under that name.
test("scratch homes run under their own Compose project, never a real install's", () => {
  const a = renderHome(), b = renderHome();
  try {
    const name = (h) => readFileSync(path.join(h, ".env"), "utf8").match(/^COMPOSE_PROJECT_NAME=(.*)$/m)?.[1];
    const file = (h) => readFileSync(path.join(h, ".env"), "utf8").match(/^COMPOSE_FILE=(.*)$/m)?.[1];
    assert.match(name(a), /^bbtest-[a-z0-9]+$/); assert.notEqual(name(a), name(b), "one project per home");
    assert.equal(file(a), path.join(a, "compose.yaml"));
    // The render's docker calls, seen by a stand-in on PATH: each runs in the home, whose .env names its own project.
    const bin = path.join(a, "shim"); mkdirSync(bin);
    writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash\necho "$PWD|$*" >> "${path.join(a, "docker.log")}"\n`, { mode: 0o755 });
    const r = spawnSync("bash", [path.join(here, "blackbranch"), "render"], { encoding: "utf8", env: { ...process.env, BB_HOME: a, PATH: `${bin}:/usr/bin:/bin` } });
    assert.equal(r.status, 0, r.stderr);
    const calls = readFileSync(path.join(a, "docker.log"), "utf8").trim().split("\n");
    assert.ok(calls.some((c) => c.endsWith("|compose ps -q caddy")), "vacuity: render asked compose whether caddy runs");
    for (const c of calls.filter((x) => x.includes("|compose "))) assert.equal(c.split("|")[0], a, `run outside the home: ${c}`);
  } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
});

// The rendered door through a REAL caddy (task 72): open, everything reaches the apps; closed, every
// name answers 503 + Retry-After; the update's key passes and a wrong or stale one does not; read-only
// discovery passes; and no app behind the door — the site, the API, Synapse, MAS, the bridge page — ever
// sees the key's header, nor does caddy's own log hold it. The apps are one stand-in caddy answering
// with the header it was sent, under every upstream name.
test("the front door, run: a real caddy closes and opens on the file alone, passes the update's key, and no app nor log ever sees the key", async (t) => {
  const skip = needs(dockerCompose, "docker"); if (skip) return t.skip(skip);
  const home = renderHome(`COMPOSE_PROFILES=tunnel,discord\nBB_TLS_MODE=tunnel\nDISCORD_BOT_TOKEN=MTAwMDAwMDAwMDAwMDAwMDAw.Gabcde.bot-token-for-the-test_0123\nDISCORD_CLIENT_SECRET=client-secret-for-the-test_0123\n`);
  const tag = `bbdoor${path.basename(home).replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
  const dk = (...a) => spawnSync("docker", a, { encoding: "utf8" });
  const scope = dockerScope(t);
  try {
    mkdirSync(path.join(home, "results"), { mode: 0o755 });
    const r = runRender(home); assert.equal(r.status, 0, r.stderr);
    mkdirSync(path.join(home, "apps"));
    writeFileSync(path.join(home, "apps/Caddyfile"), [":3000, :3001, :8008, :8080, :6693 {", '\trespond "app {http.request.port} saw door=[{header.X-Blackbranch-Door}] {path}" 200', "}", ""].join("\n"));
    assert.equal(dk("network", "create", ...scope.labels, tag).status, 0);
    assert.equal(dk("run", "-d", ...scope.labels, "--name", `${tag}-apps`, "--network", tag, ...["web", "stream-api", "synapse", "mas", "ooye"].flatMap((a) => ["--network-alias", a]),
      "-v", `${path.join(home, "apps")}:/etc/caddy:ro`, "caddy:2.11.9-alpine").status, 0);
    assert.equal(dk("run", "-d", ...scope.labels, "--name", `${tag}-door`, "--network", tag, "-p", "127.0.0.1::80",
      "-v", `${path.join(home, "rendered/caddy")}:/etc/caddy:ro`, "-v", `${path.join(home, "door")}:/door:ro`, "caddy:2.11.9-alpine").status, 0);
    const port = dk("port", `${tag}-door`, "80/tcp").stdout.trim().split(":").pop();
    const ask = (host, p, headers = {}, method = "GET") => {
      const out = spawnSync("curl", ["-s", "-D", "-", "-X", method, "-H", `Host: ${host}`, ...Object.entries(headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`]), `http://127.0.0.1:${port}${p}`], { encoding: "utf8" }).stdout;
      return { status: Number(out.split(" ")[1]) || 0, retry: /\r\nretry-after: 120\r\n/i.test(out), head: out.split("\r\n\r\n")[0], body: out.split("\r\n\r\n").slice(1).join("\r\n\r\n") };
    };
    for (let i = 0; i < 100 && ask("example.test", "/").status !== 200; i++) await new Promise((s) => setTimeout(s, 100));
    const paths = [["example.test", "/"], ["example.test", "/bridge/"], ["api.example.test", "/webhook/kofi"], ["matrix.example.test", "/_matrix/client/v3/sync"], ["matrix.example.test", "/auth/register"]];
    const key = "5e".repeat(32);
    for (const [h, p] of paths) {
      const a = ask(h, p, { "X-Blackbranch-Door": key });
      assert.equal(a.status, 200, `open: ${h}${p} reaches its app`); assert.match(a.body, /saw door=\[\] /, `open: ${h}${p}: the app never sees the header`);
    }
    writeFileSync(path.join(home, "door/key"), key, { mode: 0o600 }); writeFileSync(path.join(home, "door/closed"), "since=x\n");
    for (const [h, p] of paths) {
      const c = ask(h, p); // no key at all: a real caddy refuses it
      assert.equal(c.status, 503, `closed, a request without the key is refused by the real caddy: ${h}${p}`); assert.ok(c.retry, `closed: ${h}${p} says when to come back`);
      assert.equal(ask(h, p, { "X-Blackbranch-Door": "0".repeat(64) }).status, 503, `a wrong key: ${h}${p}`);
      const k = ask(h, p, { "X-Blackbranch-Door": key });
      assert.equal(k.status, 200, `the update's key passes: ${h}${p}`); assert.match(k.body, /saw door=\[\] /, `${h}${p}: the app behind the door never sees the key`);
    }
    assert.equal(ask("matrix.example.test", "/_matrix/client/versions").status, 200, "read-only discovery passes the closed door");
    assert.equal(ask("matrix.example.test", "/_matrix/client/versions", {}).status, 200);
    // The next update's key: the old one no longer passes; no reload anywhere.
    writeFileSync(path.join(home, "door/key"), "7a".repeat(32), { mode: 0o600 });
    assert.equal(ask("example.test", "/", { "X-Blackbranch-Door": key }).status, 503, "a key from an earlier update is dead");
    // Closed with no key file (an update cut off between the two writes): nobody passes.
    rmSync(path.join(home, "door/key"));
    assert.equal(ask("example.test", "/", { "X-Blackbranch-Door": "" }).status, 503, "no key file: an empty header does not pass");
    rmSync(path.join(home, "door/closed"));
    assert.equal(ask("example.test", "/").status, 200, "open again");
    // An OBS overlay reloaded while the door is closed (task 116): its page shows nothing on stream and
    // loads itself again every 3 s, so the source is back by itself when the door opens. A person's page
    // is the Updating page as before; the overlay's socket is kept out like every other request.
    writeFileSync(path.join(home, "door/closed"), "since=x\n");
    const overlays = [["api.example.test", "/overlay/alert"], ["api.example.test", "/overlay/poll"], ["example.test", "/overlay/chat"], ["example.test", "/overlay/rig"]];
    for (const [h, p] of overlays) {
      const o = ask(h, p);
      assert.equal(o.status, 503, `closed: ${h}${p} is refused`); assert.ok(o.retry);
      assert.match(o.head, /\r\ncontent-type: text\/html; charset=utf-8/i, `${h}${p}: a page, never JSON text on stream`);
      assert.match(o.body, /<meta http-equiv="refresh" content="3">/, `${h}${p}: it loads itself again`);
      assert.equal(o.body.replace(/<[^>]*>/g, "").trim(), "", `${h}${p}: nothing to read on stream`);
      assert.equal(ask(h, p, { "X-Blackbranch-Door": key }).status, 503, `${h}${p}: no key file now, so the key does not pass`);
    }
    writeFileSync(path.join(home, "door/key"), key, { mode: 0o600 });
    assert.equal(ask("api.example.test", "/overlay/alert", { "X-Blackbranch-Door": key }).status, 200, "the update's key passes the overlay door too");
    rmSync(path.join(home, "door/key"));
    assert.match(ask("example.test", "/").body, /Updating — back in a moment/, "a person's page is unchanged");
    assert.match(ask("api.example.test", "/alert").body, /"error":"updating"/, "the API's other routes are unchanged");
    assert.match(ask("example.test", "/overlayx").body, /Updating — back in a moment/, "only /overlay/* is an overlay's page");
    assert.match(ask("api.example.test", "/overlay/alert", {}, "POST").body, /"error":"updating"/, "only a GET");
    const upgrade = ask("api.example.test", "/?overlay=alert", { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": Buffer.from("sixteen byte key").toString("base64") });
    assert.equal(upgrade.status, 503, "the overlay's socket is kept out while closed");
    rmSync(path.join(home, "door/closed"));
    for (const [h, p] of overlays) assert.equal(ask(h, p).status, 200, `open: ${h}${p} reaches its app`);
    // The money journal (task 79): closed, with the money pass the updater writes while the services
    // are up and keeping (door/money-pass), a POST to the four signed money webhooks reaches its app —
    // on its own name only — and nothing else does.
    const post = (host, p) => ask(host, p, { "X-HTTP-Method-Override": "x" }, "POST");
    writeFileSync(path.join(home, "door/closed"), "since=x\n");
    for (const [h, p] of [["api.example.test", "/webhook/kofi"], ["example.test", "/api/billing/webhook"]]) {
      assert.equal(post(h, p).status, 503, `closed, no money pass (an updater that cannot replay, or the services are stopped): ${h}${p} is refused as before`);
    }
    writeFileSync(path.join(home, "door/journal"), "reads=1\n");
    assert.equal(post("api.example.test", "/webhook/kofi").status, 503, "the journal's marker alone does not pass: the services may be stopped");
    writeFileSync(path.join(home, "door/money-pass"), "");
    for (const [h, p] of [["api.example.test", "/webhook/kofi"], ["api.example.test", "/webhook/patreon"], ["example.test", "/api/billing/webhook"], ["example.test", "/api/billing/paypal/webhook"]]) {
      const m = post(h, p);
      assert.equal(m.status, 200, `closed with the marker: a POST to ${h}${p} reaches its app`); assert.match(m.body, /saw door=\[\] /);
    }
    for (const [h, p, why] of [
      ["api.example.test", "/webhook/kofi", "a GET of a money webhook"], ["example.test", "/", "the site"], ["api.example.test", "/alert", "any other API route"],
      ["example.test", "/webhook/kofi", "the API's webhook path on the site's name"], ["api.example.test", "/api/billing/webhook", "the site's webhook path on the API's name"],
      ["matrix.example.test", "/webhook/kofi", "the homeserver's name"], ["matrix.example.test", "/api/billing/webhook", "the homeserver's name"],
      ["api.example.test", "/webhook/kofi/x", "a path under a webhook"], ["example.test", "/api/billing/webhookx", "a longer path"],
    ]) {
      const r = why.startsWith("a GET") ? ask(h, p) : post(h, p);
      assert.equal(r.status, 503, `closed with the marker, still refused: ${why} (${h}${p})`); assert.ok(r.retry);
    }
    rmSync(path.join(home, "door/closed"));
    assert.equal(post("api.example.test", "/alert").status, 200, "the door open: everything passes, the pass changes nothing");
    rmSync(path.join(home, "door/journal"));
    rmSync(path.join(home, "door/money-pass"));
    // caddy's own log: a request with the key whose app is gone writes an error line with the request's headers.
    dk("stop", `${tag}-apps`);
    writeFileSync(path.join(home, "door/key"), key, { mode: 0o600 }); writeFileSync(path.join(home, "door/closed"), "since=x\n");
    assert.equal(ask("api.example.test", "/x", { "X-Blackbranch-Door": key }).status, 502, "vacuity: an error line was written");
    const logs = dk("logs", `${tag}-door`); const all = `${logs.stdout}${logs.stderr}`;
    assert.match(all, /"logger":"http\.log\.error"/, "vacuity: the log holds the error line");
    assert.ok(!all.includes(key), "caddy's log never holds the key");
  } finally {
    // caddy's image declares /data and /config: -v takes the containers' anonymous volumes with them.
    dk("rm", "-fv", `${tag}-door`, `${tag}-apps`); dk("network", "rm", tag); scope.clean();
    spawnSync("docker", ["run", "--rm", ...scope.labels, "-v", `${home}:/h`, "--entrypoint", "sh", "caddy:2.11.9-alpine", "-c", "rm -rf /h/door /h/apps"]);
    rmSync(home, { recursive: true, force: true });
  }
});

function render(mode, extra = "") {
  const home = renderHome(`BB_TLS_MODE=${mode}\n${extra}`);
  try {
    const r = runRender(home);
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(path.join(home, "rendered/caddy/Caddyfile"), "utf8");
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test("the router renders one routing table for each TLS mode", () => {
  const tunnel = render("tunnel"), direct = render("direct", "BB_ACME_EMAIL=ops@example.test\n"), lab = render("internal");
  for (const [name, c] of Object.entries({ tunnel, direct, lab })) {
    const scheme = name === "tunnel" ? "http://" : "";
    for (const [host, up, money] of [["example.test", "web:3000", "/api/billing/webhook /api/billing/paypal/webhook"], ["api.example.test", "stream-api:3001", "/webhook/kofi /webhook/patreon"]]) {
      // The front door first (task 72) — with its one way through for the name's signed money webhooks
      // (task 79) — then the name's routes in one catch-all handle that strips the door's header.
      assert.match(c, new RegExp(`\\n${scheme.replace("/", "\\/")}${host.replace(/\./g, "\\.")} \\{\\n\\timport door_overlay\\n\\timport door_money (text/html|application/json) \`[^\`\\n]+\` ${money}\\n\\thandle \\{\\n\\t\\trequest_header -X-Blackbranch-Door\\n\\t\\timport upstream ${up}\\n\\t\\}\\n\\}`), `${name}: ${host}`);
    }
    // The homeserver's name passes no money webhook.
    assert.match(c, new RegExp(`\\n${scheme.replace("/", "\\/")}matrix\\.example\\.test \\{\\n\\timport door application/json \`[^\`\\n]+\`\\n\\thandle \\{`), `${name}: matrix`);
    // door_money is door with exactly one more way through: a POST to the import's paths while door/money-pass is there.
    assert.doesNotMatch(c, /handle_errors/, `${name}: an error handler would take caddy's own error lines away (the doctor sends people to them)`);
    const snip = (n) => (c.match(new RegExp(`\\n\\(${n}\\) \\{\\n[\\s\\S]*?\\n\\}\\n`)) ?? [""])[0];
    assert.equal(snip("door_money").replace(`\n\t\tnot {\n\t\t\tfile {\n\t\t\t\troot /door\n\t\t\t\ttry_files /money-pass\n\t\t\t}\n\t\t\tmethod POST\n\t\t\tpath {args[2:]}\n\t\t}`, "").replace("(door_money)", "(door)"), snip("door"), `${name}: door_money differs from door by more than its one pass`);
    assert.ok(snip("door").length > 300, `${name}: vacuity: the door snippet was read`);
    assert.match(c, /import upstream synapse:8008/); assert.match(c, /import upstream mas:8080/);
    // Every upstream is reached through the one snippet, which overwrites the client address.
    assert.match(c, /\(upstream\) \{\n\treverse_proxy \{args\[0\]\} \{\n\t\theader_up CF-Connecting-IP \{client_ip\}\n\t\theader_up X-Forwarded-For \{client_ip\}\n\t\}\n\}/, name);
    assert.equal((c.match(/reverse_proxy /g) ?? []).length, 1, `${name}: a reverse_proxy outside the snippet`);
    // The front door (task 72): closed while door/closed exists, unless the request carries root's key
    // or is a read-only GET of a discovery document; then 503 + Retry-After. Imported first on every name.
    assert.match(c, /\n\(door\) \{\n\t@bb_door_closed \{\n\t\tfile \{\n\t\t\troot \/door\n\t\t\ttry_files \/closed\n\t\t\}\n\t\tnot \{\n\t\t\tfile \{\n\t\t\t\troot \/door\n\t\t\t\ttry_files \/key\n\t\t\t\}\n\t\t\theader X-Blackbranch-Door \{file\.\/door\/key\}\n\t\t\}\n\t\tnot \{\n\t\t\tmethod GET HEAD\n\t\t\tpath \/_matrix\/client\/versions \/_matrix\/client\/\*\/auth_metadata \/\.well-known\/matrix\/\* \/auth\/\.well-known\/\*\n\t\t\}\n\t\}\n\thandle @bb_door_closed \{\n\t\theader Retry-After "120"\n\t\theader Cache-Control "no-store"\n\t\theader Content-Type "\{args\[0\]\}; charset=utf-8"\n\t\trespond "\{args\[1\]\}" 503\n\t\}\n\}\n/, name);
    assert.equal((c.match(/\n\timport door(_money)? /g) ?? []).length, 3, `${name}: every name imports the door first`);
    // An OBS overlay's page behind the closed door (task 116): the door of `door` for a GET of /overlay/*
    // on the two names that serve overlays, answered with a page that shows nothing and loads itself again.
    assert.equal((c.match(/\n\timport door_overlay\n\timport door_money /g) ?? []).length, 2, `${name}: the site and the API take the overlay door first`);
    const overlayDoor = snip("door_overlay");
    assert.match(overlayDoor, /^\n\(door_overlay\) \{\n\t@bb_door_overlay \{\n\t\tfile \{\n\t\t\troot \/door\n\t\t\ttry_files \/closed\n\t\t\}\n\t\tnot \{\n\t\t\tfile \{\n\t\t\t\troot \/door\n\t\t\t\ttry_files \/key\n\t\t\t\}\n\t\t\theader X-Blackbranch-Door \{file\.\/door\/key\}\n\t\t\}\n\t\tmethod GET HEAD\n\t\tpath \/overlay\/\*\n\t\}\n\thandle @bb_door_overlay \{\n\t\theader Retry-After "120"\n\t\theader Cache-Control "no-store"\n\t\theader Content-Type "text\/html; charset=utf-8"\n\t\trespond `[^`\n{}]+` 503\n\t\}\n\}\n$/, `${name}: the overlay door is the door (the file, the key) for a GET of /overlay/* only`);
    assert.match(overlayDoor, /respond `<!doctype html>[^`]*<meta http-equiv="refresh" content="3">[^`]*<body style="margin:0;background:transparent"><\/body><\/html>` 503/, `${name}: a page with nothing on it, loaded again every 3 s`);
    assert.equal((c.match(/\n\thandle \{\n\t\trequest_header -X-Blackbranch-Door\n/g) ?? []).length, 3, `${name}: every name strips the door's header before its routes`);
    assert.match(c, /\n\tlog \{\n\t\tformat filter \{\n\t\t\twrap json\n\t\t\tfields \{\n\t\t\t\trequest>headers>X-Blackbranch-Door delete\n\t\t\t\}\n\t\t\}\n\t\}\n\}\n/, `${name}: caddy's own log drops the door's header`);
    assert.doesNotMatch(c, /[0-9a-f]{64}/, `${name}: no key is rendered into the Caddyfile (it is made per update, in door/key)`);
    assert.match(c, /Updating — back in a moment[\s\S]*sudo blackbranch update --reconcile/, `${name}: the page names the one command`);
  }
  assert.match(tunnel, /auto_https off/);
  assert.doesNotMatch(direct + lab, /trusted_proxies|client_ip_headers/, "direct and lab modes trust no proxy");
  assert.doesNotMatch(direct, /auto_https|local_certs/); assert.match(direct, /email ops@example\.test/);
  assert.match(lab, /local_certs/); assert.match(lab, /LAB MODE — NOT FOR PRODUCTION/);
  assert.doesNotMatch(direct + lab, /http:\/\//);
  // Lab mode only: caddy's storage cleaner is off (its first-start race, below); the other modes keep it.
  assert.match(lab, /\n\tstorage_clean_interval off\n/);
  assert.doesNotMatch(direct + tunnel, /storage_clean_interval/);
});

// Lab mode's first start through a REAL caddy (task 94). CI run 44139103463: at caddy's first start its
// storage cleaner (certmagic's CleanStorage, run once at start and then daily) listed the main name's
// certificate folder in the instant between the obtain making it and saving into it, deleted it as
// empty, and the save failed ("failed to create temp file") — the site answered a TLS error for 60 s,
// caddy's retry. The local authority obtains in milliseconds, at the same moment the cleaner runs; a
// public authority takes seconds, by which time the cleaner is done. So lab mode turns the cleaner off.
// On fresh storage: the cleaner never runs, and every name has its certificate at once.
test("lab mode, run: a real caddy's first start obtains all three names with its storage cleaner off", async (t) => {
  const skip = needs(dockerCompose, "docker"); if (skip) return t.skip(skip);
  const home = renderHome("BB_TLS_MODE=internal\n");
  const name = `bblab${path.basename(home).replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
  const dk = (...a) => spawnSync("docker", a, { encoding: "utf8", timeout: 60_000 });
  const scope = dockerScope(t);
  try {
    const r = runRender(home); assert.equal(r.status, 0, r.stderr);
    const v = dk("run", "--rm", ...scope.labels, "-v", `${path.join(home, "rendered/caddy")}:/etc/caddy:ro`, "caddy:2.11.9-alpine", "caddy", "validate", "--config", "/etc/caddy/Caddyfile");
    assert.equal(v.status, 0, `caddy accepts the lab Caddyfile: ${v.stderr}`);
    assert.equal(dk("run", "-d", ...scope.labels, "--name", name, "-v", `${path.join(home, "rendered/caddy")}:/etc/caddy:ro`, "caddy:2.11.9-alpine").status, 0);
    let logs = "";
    const end = Date.now() + 30_000;
    // Both, in either order: the local authority can hand out all three before caddy logs that it is serving
    // (CI run 47123920571 read the log in that instant and failed the vacuity check below).
    while ((logs.match(/"certificate obtained successfully"/g) ?? []).length < 3 || !/"serving initial configuration"/.test(logs)) {
      assert.ok(Date.now() < end, `caddy did not start and obtain the three lab certificates in 30 s:\n${logs}`);
      assert.doesNotMatch(logs, /"will retry"/, `an obtain failed at first start:\n${logs}`);
      await new Promise((s) => setTimeout(s, 100));
      const l = dk("logs", name); logs = `${l.stdout}${l.stderr}`;
    }
    assert.match(logs, /"serving initial configuration"/, "vacuity: the log is caddy's start");
    for (const n of ["example.test", "api.example.test", "matrix.example.test"]) assert.match(logs, new RegExp(`"certificate obtained successfully","identifier":"${n.replace(/\./g, "\\.")}"`), n);
    assert.doesNotMatch(logs, /"cleaning storage unit"|deleting site folder|failed to create temp file|"will retry"/, "the cleaner never ran at first start");
  } finally {
    dk("rm", "-fv", name); scope.clean();
    rmSync(home, { recursive: true, force: true });
  }
});

test("stream-api counts WebSocket viewers by the address caddy names: caddy has a fixed address, and stream-api trusts that one", (t) => {
  // stream-api caps sockets per client address (MAX_WS_PER_ADDRESS) and believes CF-Connecting-IP only
  // from WS_TRUSTED_PROXIES. Every viewer reaches it through caddy: trusting nobody would count the
  // whole audience as caddy's one address — an install capped at one address's sockets in total.
  for (const [mode, c] of [["tunnel", render("tunnel")], ["direct", render("direct")], ["internal", render("internal")]]) {
    // caddy SETS the header on every request: the connecting address (direct, lab), or Cloudflare's
    // own header, believed from cloudflared's fixed address alone (tunnel). A client's own is overwritten.
    assert.match(c, /\n\t\theader_up CF-Connecting-IP \{client_ip\}\n/, mode);
    if (mode === "tunnel") assert.match(c, /client_ip_headers Cf-Connecting-Ip/);
    else assert.doesNotMatch(c, /trusted_proxies|client_ip_headers/, `${mode}: {client_ip} is the connecting address`);
  }
  const src = read("compose.yaml");
  const block = (svc) => src.match(new RegExp(`\\n {2}${svc}:\\n([\\s\\S]*?)(?=\\n {2}[a-z-]+:\\n)`))?.[1] ?? "";
  assert.match(block("caddy"), /\n {4}networks:\n {6}default:\n {8}ipv4_address: \$\{BB_CADDY_IP:-172\.29\.83\.249\}\n/);
  assert.match(block("stream-api"), /\n {6}WS_TRUSTED_PROXIES: \$\{BB_CADDY_IP:-172\.29\.83\.249\}\n/);
  const ex = read(".env.example");
  assert.equal(ex.match(/^BB_CADDY_IP=(.*)$/m)?.[1], "172.29.83.249");
  assert.match(read("install.sh"), /\nBB_CADDY_IP=172\.29\.83\.249\n/, "a new install's .env holds it");
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  for (const profiles of [["tunnel"], []]) {
    const cfg = composeConfig(path.join(here, ".env.example"), profiles);
    assert.equal(cfg.services.caddy.networks.default.ipv4_address, "172.29.83.249");
    assert.equal(cfg.services["stream-api"].environment.WS_TRUSTED_PROXIES, "172.29.83.249", "stream-api trusts caddy's address");
  }
});

test("the site keys its per-address limits by the address caddy names: web trusts caddy's fixed address, and only it", (t) => {
  // web believes CF-Connecting-IP only from WEB_TRUSTED_PROXIES (app/lib/rateLimit.ts ipKey), else
  // it keys on the socket's peer. On a bundle every request reaches web from caddy: trusting nobody
  // would put every signed-out visitor in caddy's one bucket. caddy overwrites the header on every
  // request (the test above), so believing it from caddy is believing caddy.
  const src = read("compose.yaml");
  const block = (svc) => src.match(new RegExp(`\\n {2}${svc}:\\n([\\s\\S]*?)(?=\\n {2}[a-z-]+:\\n)`))?.[1] ?? "";
  assert.match(block("web"), /\n {6}WEB_TRUSTED_PROXIES: \$\{BB_CADDY_IP:-172\.29\.83\.249\}\n/);
  for (const svc of ["stream-ingest", "synapse", "mas", "caddy", "cloudflared"]) assert.doesNotMatch(block(svc), /WEB_TRUSTED_PROXIES/, svc);
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  for (const profiles of [["tunnel"], []]) {
    const cfg = composeConfig(path.join(here, ".env.example"), profiles);
    assert.equal(cfg.services.web.environment.WEB_TRUSTED_PROXIES, cfg.services.caddy.networks.default.ipv4_address, "web trusts caddy's address");
  }
});

test("tunnel mode trusts exactly cloudflared's fixed address — never a whole private range", (t) => {
  const tunnel = render("tunnel");
  assert.match(tunnel, /\n\t\ttrusted_proxies static 172\.29\.83\.250\/32\n\t\tclient_ip_headers Cf-Connecting-Ip\n/);
  assert.doesNotMatch(tunnel, /private_ranges/);
  assert.match(render("tunnel", "BB_CLOUDFLARED_IP=10.0.0.8\n"), /trusted_proxies static 10\.0\.0\.8\/32\n/, "follows .env");
  const home = mkdtempSync(path.join(tmpdir(), "bb-home-"));
  try {
    writeFileSync(path.join(home, ".env"), "BB_DOMAIN=example.test\nBB_TLS_MODE=tunnel\nBB_CLOUDFLARED_IP=0.0.0.0/0\n");
    const r = spawnSync("bash", [path.join(here, "blackbranch"), "render"], { encoding: "utf8", env: { ...process.env, BB_HOME: home } });
    assert.notEqual(r.status, 0, "a range in BB_CLOUDFLARED_IP is refused");
  } finally { rmSync(home, { recursive: true, force: true }); }
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const cfg = composeConfig(path.join(here, ".env.example"), ["tunnel"]);
  assert.equal(cfg.services.cloudflared.networks.default.ipv4_address, "172.29.83.250");
  assert.equal(cfg.networks.default.ipam.config[0].subnet, "172.29.83.0/24");
  const tunnelOnly = composeConfig(path.join(here, ".env.example"), ["tunnel"], false);
  for (const [name, s] of Object.entries(tunnelOnly.services)) assert.equal(s.ports, undefined, `tunnel mode: ${name} publishes a port`);
});

test("requests: results live outside the site's drop box, and a link there is refused before anything is written", () => {
  const home = mkdtempSync(path.join(tmpdir(), "bb-home-"));
  const elsewhere = mkdtempSync(path.join(tmpdir(), "bb-target-"));
  try {
    writeFileSync(path.join(home, ".env"), "BB_DOMAIN=example.test\nBB_TLS_MODE=internal\n");
    mkdirSync(path.join(home, "requests")); mkdirSync(path.join(home, "results"), { mode: 0o755 });
    const run = () => spawnSync("bash", [path.join(here, "blackbranch"), "process-requests"], { encoding: "utf8", env: { ...process.env, BB_HOME: home } });
    // A normal pass: a refused verb and an update without a release each get a result; the requests are gone.
    writeFileSync(path.join(home, "requests/update.req"), "ignored");
    writeFileSync(path.join(home, "requests/bogus.req"), "");
    // (named as no verb, so only the link handling runs — a real verb would start its work)
    symlinkSync(path.join(elsewhere, "planted"), path.join(home, "requests/planted.req"));
    let r = run(); assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(path.join(home, "requests")), []);
    // An unknown name gets no answer: a result named after it could overwrite one of root's records.
    assert.deepEqual(readdirSync(path.join(home, "results")).sort(), ["update.json"]);
    assert.match(r.stderr, /refused an unknown request \(bogus\)/);
    assert.match(readFileSync(path.join(home, "results/update.json"), "utf8"), /"ok":false,.*"message":"name the release: the request is update-v<version>"/);
    assert.deepEqual(readdirSync(elsewhere), [], "a link planted as a request was removed, not followed");
    // The attack: results/ replaced by a link to somewhere else.
    rmSync(path.join(home, "results"), { recursive: true });
    symlinkSync(elsewhere, path.join(home, "results"));
    writeFileSync(path.join(home, "requests/update.req"), "");
    r = run();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /refusing to run requests/);
    assert.deepEqual(readdirSync(elsewhere), [], "nothing written through the link");
    // A results directory others can write is refused too.
    rmSync(path.join(home, "results")); mkdirSync(path.join(home, "results")); chmodSync(path.join(home, "results"), 0o777);
    r = run(); assert.notEqual(r.status, 0);
    assert.deepEqual(readdirSync(path.join(home, "results")), []);
    assert.match(read("compose.yaml"), /- \.\/results:\/request-results:ro/, "the site mounts results read-only");
    assert.match(read("install.sh"), /chown root:root "\$BB_HOME\/results"; chmod 755 "\$BB_HOME\/results"/);
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true }); }
});

test("no command silently does nothing: an unknown one fails, and none is a placeholder (user-admin.test.mjs runs `user`)", () => {
  const r = spawnSync("bash", [path.join(here, "blackbranch"), "frobnicate"], { encoding: "utf8", env: { ...process.env, BB_HOME: "/nonexistent" } });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /unknown command/);
  assert.doesNotMatch(readFileSync(path.join(here, "blackbranch"), "utf8"), /\bnot_yet\b/, "no command is a placeholder any more");
});

test("set refuses identity keys, and values .env cannot hold", () => {
  const home = mkdtempSync(path.join(tmpdir(), "bb-home-"));
  try {
    copyFileSync(path.join(here, ".env.example"), path.join(home, ".env"));
    const run = (...a) => spawnSync("bash", [path.join(here, "blackbranch"), "set", ...a], { encoding: "utf8", env: { ...process.env, BB_HOME: home } });
    let r = run("SITE_ORIGIN", "https://elsewhere.test"); assert.notEqual(r.status, 0); assert.match(r.stderr, /permanent/);
    for (const bad of ["a $HOME b", "say \"hi\"", "back\\slash"]) { r = run("SITE_NAME", bad); assert.notEqual(r.status, 0, bad); assert.match(r.stderr, /may not contain/); }
    assert.equal(readFileSync(path.join(home, ".env"), "utf8"), read(".env.example"), ".env untouched by a refused set");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("set applies a display value by recreating what reads it — nothing is built; a site that does not come back gets the old value", () => {
  const h = fakeHome();
  try {
    const original = h.env();
    let r = h.run("set", "CURRENCY_NAME", "coin");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /CURRENCY_NAME applied/);
    assert.match(h.env(), /^CURRENCY_NAME="coin"$/m);
    assert.match(h.calls(), /compose up -d\n/);
    assert.doesNotMatch(h.calls(), /compose run|build/, "no build: the site reads the value when it starts");
    writeFileSync(path.join(h.home, ".env"), original, { mode: 0o600 });
    r = h.runWith({ FAKE_UNHEALTHY: "web", BB_HEALTH_WAIT: "1" }, "set", "CURRENCY_NAME", "coin");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /CURRENCY_NAME put back to its previous value/);
    assert.equal(envValue(h.env(), "CURRENCY_NAME"), envValue(original, "CURRENCY_NAME"));
  } finally { rmSync(h.home, { recursive: true, force: true }); }
  const bb = read("blackbranch");
  assert.doesNotMatch(bb, /cmd_rebuild|\brebuild\)|web-build|in_build_volume/, "the rebuild command and its request are gone");
  assert.doesNotMatch(bb.split("\n").slice(0, 45).join("\n"), /rebuild/, "the help text names no rebuild");
});

// R1.4: the three places a first install meets Docker's own failures — fetching/building the images,
// the database's start (the network is made then), and the final start (caddy takes 80/443) — end
// in a plain reason and the next step, not Docker's raw text alone; install.sh adds its `install:` line.
test("docker's own failures at build, database and start become a reason and the next step", () => {
  const cases = [
    ["compose --profile backup build", "failed to resolve source metadata for docker.io/library/node: toomanyrequests: You have reached your pull rate limit.",
      /the images of release local did not build — the image registry's download limit .* Wait an hour, or sign in with docker login, then run the same command again/],
    ["compose up -d postgres", "Error response from daemon: invalid pool request: Pool overlaps with other one on this address space",
      /the database did not start — the bundle's private network 172\.29\.83\.0\/24 clashes with a network this server already has .* BB_SUBNET with BB_CADDY_IP and BB_CLOUDFLARED_IP/],
    ["compose up -d$", "Error response from daemon: driver failed programming external connectivity on endpoint blackbranch-caddy-1: Bind for 0.0.0.0:443 failed: port is already allocated",
      /the services did not start — port 80 or 443 is already used on this server by another program .* or install in tunnel mode, which needs neither port; then run the same command again/],
    ["compose up -d$", "something nobody has seen before",
      /blackbranch: the services did not start\u001b\[0m\n$/],
  ];
  for (const [call, text, says] of cases) {
    const h = fakeHome("BB_TLS_MODE=direct");
    try {
      mkdirSync(path.join(h.home, "release")); mkdirSync(path.join(h.home, "bin")); mkdirSync(path.join(h.home, "systemd"));
      symlinkSync(here, path.join(h.home, "release/install"));
      symlinkSync(path.join(root, "config"), path.join(h.home, "release/config"));
      writeFileSync(path.join(h.fake, "fail-1"), `${call}\n${text}\n`);
      const r = h.runWith({ BB_BIN_DIR: path.join(h.home, "bin"), BB_SYSTEMD_DIR: path.join(h.home, "systemd"), BB_HEALTH_WAIT: "1", FAKE_RUN_STATUS: "0" }, "up");
      assert.notEqual(r.status, 0, call);
      assert.ok(r.stderr.includes(text), `${call}: Docker's own text is still shown`);
      assert.match(r.stderr, says, `${call}\n${r.stderr}`);
    } finally { rmSync(h.home, { recursive: true, force: true }); }
  }
  // The installer's own line after it, so the guide's promise ("a red line that starts with install:") holds.
  assert.match(read("install.sh"), /\/usr\/local\/bin\/blackbranch up \\\n {2}\|\| die "the services did not all start — the line above says why and what to do\./);
});

// W2: the setup pages' icon upload. The site drops five PNGs into requests/site-icons/; the host
// checks the COPY it makes of each (a PNG of the size its name says) and installs all five or none.
const png = (w, h) => {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};
const ICONS = { "icon.png": 512, "icon-192.png": 192, "icon-512.png": 512, "icon-maskable-512.png": 512, "apple-touch-icon.png": 180 };
test("site-icons: the five PNGs are checked on the host's own copy and installed all or none; the drop folder always goes", () => {
  const h = renderHome();
  const run = () => spawnSync("bash", [path.join(here, "blackbranch"), "process-requests"], { encoding: "utf8", env: { ...process.env, BB_HOME: h, PATH: "/usr/bin:/bin" } });
  const answer = () => JSON.parse(readFileSync(path.join(h, "results/site-icons.json"), "utf8"));
  const drop = path.join(h, "requests/site-icons"), files = path.join(h, "site-files");
  const ask = (icons, extra = {}) => {
    rmSync(drop, { recursive: true, force: true }); mkdirSync(drop, { recursive: true });
    for (const [name, n] of Object.entries(icons)) writeFileSync(path.join(drop, name), png(n, n));
    for (const [name, body] of Object.entries(extra)) writeFileSync(path.join(drop, name), body);
    writeFileSync(path.join(h, "requests/site-icons.req"), "");
    const r = run(); assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(drop), "the drop folder is removed");
    return answer();
  };
  try {
    mkdirSync(path.join(h, "results"), { mode: 0o755 }); mkdirSync(files);
    let a = ask(ICONS);
    assert.equal(a.ok, true, a.message); assert.equal(a.verb, "site icons");
    assert.deepEqual(readdirSync(files).sort(), Object.keys(ICONS).sort());
    assert.ok(readFileSync(path.join(files, "apple-touch-icon.png")).equals(png(180, 180)));
    assert.equal(statSync(path.join(files, "icon.png")).mode & 0o777, 0o644, "readable by the site");
    const before = readFileSync(path.join(files, "icon-192.png"));
    // Each refusal names the file and changes no icon.
    for (const [icons, extra, says] of [
      [{ ...ICONS, "icon-192.png": 200 }, {}, /icon-192\.png is 200×200 pixels; it must be 192×192 — no icon was changed/],
      [{ ...ICONS, "icon-192.png": 192 }, { "evil.sh": "x" }, /unexpected file in the drop folder: evil\.sh/],
      [Object.fromEntries(Object.entries(ICONS).filter(([k]) => k !== "icon.png")), {}, /icon\.png is missing/],
    ]) {
      a = ask(icons, extra);
      assert.equal(a.ok, false); assert.match(a.message, says);
      assert.ok(readFileSync(path.join(files, "icon-192.png")).equals(before), "an icon changed on a refusal");
    }
    a = ask(Object.fromEntries(Object.entries(ICONS).filter(([k]) => k !== "icon-512.png")), { "icon-512.png": "GIF89a not a png at all, long enough to read" });
    assert.equal(a.ok, false); assert.match(a.message, /icon-512\.png is not a PNG/);
    // The drop folder as a link: refused, and only the link is removed.
    mkdirSync(path.join(h, "elsewhere"));
    writeFileSync(path.join(h, "elsewhere/keep"), "x");
    symlinkSync(path.join(h, "elsewhere"), drop);
    writeFileSync(path.join(h, "requests/site-icons.req"), "");
    run();
    assert.equal(answer().ok, false); assert.match(answer().message, /is not a folder/);
    assert.ok(existsSync(path.join(h, "elsewhere/keep")), "the link's target is untouched");
    assert.deepEqual(readdirSync(files).filter((f) => f.startsWith(".")), [], "no staging folder left behind");
  } finally { rmSync(h, { recursive: true, force: true }); }
  // Answered while an update runs: it restarts nothing.
  assert.match(read("blackbranch"), /\n {8}update-check\|doctor\|backup-key\|recovery-sheet\|site-icons\|discord-links\|discord-bot\|discord-read-\*\) ;;\n/);
});

// W12: the community step's answer ends with what exists and what was made — the bootstrap's JSON
// line, whole (quotes escaped, not flattened), so the setup page can say it.
test("matrix-bootstrap's answer ends with the rooms' JSON line: hub, general, forum and what this run made", () => {
  const h = fakeHome();
  try {
    mkdirSync(path.join(h.home, "results"), { mode: 0o755 }); mkdirSync(path.join(h.home, "requests"));
    writeFileSync(path.join(h.fake, "cfg/streamer.matrixId"), "@casey:example.test\n");
    writeFileSync(path.join(h.fake, "mas-users"), "1\n");
    writeFileSync(path.join(h.fake, "mas-token"), "Issued token mct_abc123\n");
    writeFileSync(path.join(h.fake, "run-out"), '{"hub":"!h1:example.test","general":"!g1:example.test","forum":"!f1:example.test","created":["community space","#general","#forum","listed #forum"]}\n');
    writeFileSync(path.join(h.home, "requests/matrix-bootstrap.req"), "");
    const r = h.runWith({ FAKE_RUN_STATUS: "0", BB_HEALTH_WAIT: "1" }, "process-requests");
    assert.equal(r.status, 0, r.stderr);
    const a = JSON.parse(readFileSync(path.join(h.home, "results/matrix-bootstrap.json"), "utf8"));
    assert.equal(a.ok, true, a.message);
    const line = a.message.slice(a.message.lastIndexOf("{\"hub\""));
    assert.deepEqual(JSON.parse(line), { hub: "!h1:example.test", general: "!g1:example.test", forum: "!f1:example.test", created: ["community space", "#general", "#forum", "listed #forum"] });
    assert.match(a.message, /community space !h1:example\.test · #general !g1:example\.test · #forum !f1:example\.test/);
    // A bootstrap that returns no forum room is a failure, as a missing #general is.
    writeFileSync(path.join(h.fake, "run-out"), '{"hub":"!h1:example.test","general":"!g1:example.test","created":[]}\n');
    writeFileSync(path.join(h.home, "requests/matrix-bootstrap.req"), "");
    h.runWith({ FAKE_RUN_STATUS: "0", BB_HEALTH_WAIT: "1" }, "process-requests");
    const b = JSON.parse(readFileSync(path.join(h.home, "results/matrix-bootstrap.json"), "utf8"));
    assert.equal(b.ok, false); assert.match(b.message, /the bootstrap returned no room ids/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

// W18b: the host reads the setup flow's "visited" stamp for the doctor — only well-formed page ids.
test("host facts: setup.state.visited is read as page ids only; no list is null; setup finished is said", () => {
  const h = fakeHome("BB_TLS_MODE=internal"); // the front door asked at this box: no public name to wait on
  try {
    mkdirSync(path.join(h.home, "results"), { mode: 0o755 }); mkdirSync(path.join(h.home, "requests"));
    const facts = () => {
      writeFileSync(path.join(h.home, "requests/doctor.req"), "");
      const r = h.run("process-requests"); assert.equal(r.status, 0, r.stderr);
      return JSON.parse(readFileSync(path.join(h.home, "results/doctor-host.json"), "utf8")).setup;
    };
    writeFileSync(path.join(h.fake, "cfg/setup.state"), '{"step": "x", "visited": ["module:stripe", "core:kick", "x\\"><script>", "module:obs"], "skipped": []}\n');
    assert.deepEqual(facts(), { visited: ["module:stripe", "core:kick", "module:obs"], completed: false });
    writeFileSync(path.join(h.fake, "cfg/setup.state"), '{"step": "x"}\n');
    writeFileSync(path.join(h.fake, "cfg/setup.completedAt"), "2026-10-01T00:00:00Z\n");
    assert.deepEqual(facts(), { visited: null, completed: true });
    // The ingest and read-aloud facts are there too, as "did not answer" where nothing answers.
    const all = JSON.parse(readFileSync(path.join(h.home, "results/doctor-host.json"), "utf8"));
    assert.deepEqual(all.ingest, { answered: false }); assert.deepEqual(all.tts, { answered: false });
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

// Task 107 item 9: the one-line form ended "curl: (23) Failure writing output to destination, passed 16384 returned
// 4096" after a finished install. bash reads a piped script as it runs it, and the bootstrap execs the release's
// own installer at line ~220: the rest of this file stayed in curl, and on a pipe smaller than the file (one page
// here, as on a box over its pipe-buffer limit) curl's write failed once the pipe's last reader went. The file is
// one brace group: bash reads it whole before it runs any of it, so curl always delivers all of it.
test("the one-line form: bash reads the whole installer before it runs any of it, through a pipe of one page", () => {
  const py = [
    "import fcntl, os, subprocess, sys",
    "r, w = os.pipe()",
    "fcntl.fcntl(w, 1031, 4096)  # F_SETPIPE_SZ: one page",
    "p = subprocess.Popen(['bash', '-s', '--', '--domain', 'example.test'], stdin=r, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)",
    "os.close(r)",
    "data = open(sys.argv[1], 'rb').read(); sent = 0",
    "try:",
    "    while sent < len(data): sent += os.write(w, data[sent:])",
    "except BrokenPipeError: pass",
    "os.close(w); err = p.communicate()[1].decode()",
    "print(sent, len(data), p.returncode); print(err.strip().splitlines()[-1] if err.strip() else '')",
  ].join("\n");
  const home = mkdtempSync(path.join(tmpdir(), "bb-pipe-"));
  let r;
  try { r = spawnSync("python3", ["-c", py, path.join(here, "install.sh")], { encoding: "utf8", timeout: 60_000, env: { ...process.env, BB_HOME: home } }); }
  finally { rmSync(home, { recursive: true, force: true }); }
  assert.equal(r.status, 0, r.stderr);
  const [counts, last] = r.stdout.trim().split("\n");
  const [sent, size, rc] = counts.split(" ").map(Number);
  assert.ok(size > 16_384, `vacuity: the installer is larger than the pipe (${size} bytes)`);
  assert.equal(sent, size, `the writer (curl's place) could deliver only ${sent} of ${size} bytes: bash stopped reading before the end`);
  assert.equal(rc, 1, "piped by a non-root account it still stops at its first check");
  assert.match(last ?? "", /run as root/);
  const src = read("install.sh");
  assert.match(src, /\n\{ # the whole installer is one group: bash reads all of it before it runs any \(the one-line form\)\n/);
  assert.match(src, /\nexit 0\n\} # end of the group opened at the top\n$/, "the group closes at the file's last line");
});

// Task 107 item 7: a userns-remap or rootless Docker (docker info's SecurityOptions) is refused by the installer
// before anything is installed, by `up` before anything starts, and is a fact the doctor reads.
test("a userns-remap or rootless Docker: the installer and up say so first, and the doctor's facts carry it", async () => {
  const inst = read("install.sh");
  const fnSrc = /\ndocker_mode_problem\(\) \{\n[\s\S]*?\n\}\n/.exec(inst)?.[0];
  assert.ok(fnSrc, "the installer's check is where this test reads it");
  const bin = mkdtempSync(path.join(tmpdir(), "bb-dmode-"));
  try {
    const ask = async (opts) => {
      writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash\n[ "$*" = "info -f {{json .SecurityOptions}}" ] || exit 9\n${opts === null ? "exit 1" : `echo '${opts}'`}\n`, { mode: 0o755 });
      const r = spawnSync("bash", ["-c", `${fnSrc}docker_mode_problem`], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      return r.stdout.trim();
    };
    assert.equal(await ask('["name=seccomp,profile=builtin","name=cgroupns"]'), "", "the usual root daemon");
    assert.match(await ask('["name=seccomp,profile=builtin","name=userns"]'), /^Docker on this server remaps user namespaces \(userns-remap in \/etc\/docker\/daemon\.json\)\. Black Branch does not support that yet: .* nothing was installed$/);
    assert.match(await ask('["name=seccomp,profile=builtin","name=rootless","name=cgroupns"]'), /^Docker on this server runs rootless\. Black Branch does not support that yet: .* nothing was installed$/);
    assert.equal(await ask(null), "", "a docker info that fails is left to the steps after it");
  } finally { rmSync(bin, { recursive: true, force: true }); }
  assert.match(inst, /\ndocker_problem=\$\(docker_mode_problem\)\n\[ -z "\$docker_problem" \] \|\| die "\$docker_problem"\n/, "called, and it stops the install");
  assert.ok(inst.indexOf("docker_problem=$(docker_mode_problem)") < inst.indexOf("say \"Writing"), "before .env is written");

  const h = fakeHome("BB_TLS_MODE=internal");
  try {
    mkdirSync(path.join(h.home, "results"), { mode: 0o755 }); mkdirSync(path.join(h.home, "requests"));
    writeFileSync(path.join(h.fake, "security-options"), '["name=seccomp,profile=builtin","name=userns"]\n');
    const up = h.runWith({ BB_BIN_DIR: path.join(h.home, "bin"), BB_SYSTEMD_DIR: path.join(h.home, "systemd"), BB_HEALTH_WAIT: "1" }, "up");
    assert.notEqual(up.status, 0);
    assert.match(up.stderr, /Docker on this server remaps user namespaces .* then run this again — nothing was started/);
    assert.doesNotMatch(readFileSync(path.join(h.fake, "calls"), "utf8"), /^compose /m, "nothing was started or built");
    const facts = () => { writeFileSync(path.join(h.home, "requests/doctor.req"), ""); h.run("process-requests"); return JSON.parse(readFileSync(path.join(h.home, "results/doctor-host.json"), "utf8")).dockerMode; };
    assert.equal(facts(), "userns");
    writeFileSync(path.join(h.fake, "security-options"), '["name=rootless"]\n');
    assert.equal(facts(), "rootless");
    writeFileSync(path.join(h.fake, "security-options"), '["name=seccomp,profile=builtin"]\n');
    assert.equal(facts(), "root");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

// Task 107 review L2: the boot unit restarts itself (Restart= on a oneshot unit), which systemd before 244 refuses
// to load; the installer's own gate admits any Debian or Ubuntu, so it checks the version.
test("the installer refuses a systemd older than 244; an unreadable version is left alone", () => {
  const inst = read("install.sh");
  const fnSrc = /\nsystemd_too_old\(\) \{\n[\s\S]*?\n\}\n/.exec(inst)?.[0];
  assert.ok(fnSrc, "the check is where this test reads it");
  const bin = mkdtempSync(path.join(tmpdir(), "bb-sd-"));
  try {
    const old = (out) => {
      writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\n[ "$1" = --version ] || exit 9\n${out === null ? "exit 1" : `printf '%s\\n' '${out}' '+PAM +AUDIT'`}\n`, { mode: 0o755 });
      return spawnSync("bash", ["-c", `${fnSrc}systemd_too_old`], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }).status === 0;
    };
    assert.equal(old("systemd 237 (237)"), true, "Ubuntu 18.04");
    assert.equal(old("systemd 243"), true);
    assert.equal(old("systemd 244 (244.3-1)"), false);
    assert.equal(old("systemd 252 (252.39-1~deb12u1)"), false, "Debian 12");
    assert.equal(old(null), false, "no answer: not refused here");
    assert.equal(old("garbage"), false);
  } finally { rmSync(bin, { recursive: true, force: true }); }
  assert.match(inst, /\n! systemd_too_old \|\| die "systemd 244 or newer is needed .* nothing was installed"\n/);
});

// R1.7: two things the installer used to accept and then fail on later, each refused up front.
test("the installer refuses Compose older than 2.20 and a server that cannot reach the image registry", async () => {
  const inst = read("install.sh");
  const fn = (name) => { const m = new RegExp(`\\n${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`).exec(inst); assert.ok(m, name); return m[0]; };
  const sh = (body, env = {}) => ended(spawn("bash", ["-c", body], { env: { ...process.env, ...env } }), "an installer function", 60_000);
  for (const [v, ok] of [["2.20.0", true], ["v2.29.1", true], ["5.6.0", true], ["3.0.0", true], ["2.19.9", false], ["v2.17.2", false], ["1.29.2", false], ["", false], ["garbage", false]]) {
    assert.equal(await sh(`${fn("compose_version_ok")}compose_version_ok "${v}"`) === 0, ok, `compose ${v || "(none)"}`);
  }
  // Any HTTP answer from the registry counts (its /v2/ answers 401); no answer at all does not.
  const { createServer } = await import("node:http");
  const srv = createServer((req, res) => { res.writeHead(401); res.end(); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    assert.equal(await sh(`${fn("ipv4_out_ok")}ipv4_out_ok`, { BB_REGISTRY_PROBE: `http://127.0.0.1:${srv.address().port}/v2/` }), 0);
  } finally { srv.close(); }
  assert.notEqual(await sh(`${fn("ipv4_out_ok")}ipv4_out_ok`, { BB_REGISTRY_PROBE: "http://127.0.0.1:9/v2/" }), 0);
  // Both are called, each before anything is installed, with what to do.
  assert.match(inst, /\nipv4_out_ok \|\| die "this server cannot reach the image registry .* nothing was installed"\n/);
  assert.match(inst, /\ncompose_version_ok "\$compose_v" \\\n {2}\|\| die "Docker Compose \$\{compose_v:-of unknown version\} is too old: Black Branch needs 2\.20 or newer/);
});

// 2026-11-11: Ubuntu's mirror stopped resolving for ~3 h, and the installer's first package step failed
// at once ("Temporary failure resolving 'security.ubuntu.com'"); an operator's install on that box would
// have failed the same way. apt-get, dpkg and sleep are shims here: nothing real is reached, nothing waits.
test("the package step retries an unreachable mirror with backoff, then names the mirror — apt shimmed", (t) => {
  const inst = read("install.sh");
  const fn = /\napt_install\(\) \{[^\n]*\n[\s\S]*?\n\}\n/.exec(inst)?.[0];
  assert.ok(fn, "apt_install is defined in install.sh");
  const dir = mkdtempSync(path.join(tmpdir(), "bb-apt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin"), calls = path.join(dir, "calls"), failsLeft = path.join(dir, "fails-left");
  mkdirSync(bin);
  const shim = (name, body) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  shim("apt-get", `echo "apt-get $*" >> "${calls}"
n=$(cat "${failsLeft}")
if [ "$n" != 0 ]; then
  if [ "$1" = install ]; then echo $((n - 1)) > "${failsLeft}"; echo "E: Failed to fetch http://mirror.invalid/zsh.deb  Temporary failure resolving 'mirror.invalid'" >&2; exit 100; fi
  echo "W: Failed to fetch http://mirror.invalid/InRelease  Temporary failure resolving 'mirror.invalid'" >&2
fi
exit 0`);
  shim("dpkg", `echo "dpkg $*" >> "${calls}"; [ "\${INSTALLED:-}" = all ]`);
  shim("sleep", `echo "sleep $*" >> "${calls}"`);
  const run = (fails, env = {}) => {
    writeFileSync(failsLeft, `${fails}\n`); writeFileSync(calls, "");
    const r = spawnSync("bash", ["-c", `set -euo pipefail
info() { printf '   %s\\n' "$*"; }
die() { printf 'install: %s\\n' "$*" >&2; exit 1; }
${fn}apt_install curl rsync
echo "after the package step"`], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, ...env } });
    return { ...r, calls: readFileSync(calls, "utf8").split("\n").filter((l) => !l.startsWith("dpkg ") && l) };
  };
  // Answers at once: one update, one install, no wait.
  const ok = run(0);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(ok.calls, ["apt-get update -qq", "apt-get install -y -qq curl rsync"]);
  // Two failures, then it answers: the wait doubles between tries, and the run carries on.
  const retry = run(2);
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(retry.calls, ["apt-get update -qq", "apt-get install -y -qq curl rsync", "sleep 15",
    "apt-get update -qq", "apt-get install -y -qq curl rsync", "sleep 30", "apt-get update -qq", "apt-get install -y -qq curl rsync"]);
  assert.match(retry.stdout, /the package mirror did not answer \(try 1 of 4\); trying again in 15 s\n[\s\S]*\(try 2 of 4\); trying again in 30 s\n[\s\S]*after the package step\n$/);
  assert.match(retry.stderr, /Temporary failure resolving/, "apt's own error stays on screen");
  // Never answers: four tries over 15 + 30 + 60 s, then one sentence that names the mirror and the next step.
  const down = run(99);
  assert.equal(down.status, 1);
  assert.deepEqual(down.calls.filter((c) => c.startsWith("sleep")), ["sleep 15", "sleep 30", "sleep 60"]);
  assert.equal(down.calls.filter((c) => c.startsWith("apt-get install")).length, 4);
  assert.match(down.stderr, /\ninstall: could not install curl rsync: this box's package mirror did not answer after 4 tries over about 2 minutes \(apt's errors are above\)\. Check that the server can resolve and reach its apt sources — a mirror or DNS outage passes on its own — then run this again; nothing was installed\n$/);
  assert.doesNotMatch(down.stdout, /after the package step/);
  // Restart: the next run after that failure starts over and goes through once the mirror answers.
  const again = run(0);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /after the package step\n$/);
  // Nothing missing: no apt at all.
  assert.deepEqual(run(99, { INSTALLED: "all" }).calls, []);
  // The step the installer runs first is this one.
  assert.match(inst, /\n\}\napt_install ca-certificates curl rsync openssl unattended-upgrades\n/);
});

// R1.5: the install's home is root's (750) and .env 600; a forgotten sudo used to read "no install".
test("a forgotten sudo is told to use sudo, not that there is no install", { skip: process.getuid?.() === 0 && "run as root: every folder is readable" }, () => {
  const h = renderHome();
  try {
    for (const verb of ["status", "logs"]) {
      chmodSync(h, 0o000);
      try {
        const r = spawnSync("bash", [path.join(here, "blackbranch"), verb, "web"], { encoding: "utf8", env: { ...process.env, BB_HOME: h, PATH: "/usr/bin:/bin" } });
        assert.notEqual(r.status, 0);
        assert.match(r.stderr, new RegExp(`the install at ${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is root's: run it with sudo — sudo blackbranch ${verb}`));
        assert.doesNotMatch(r.stderr, /no install at/);
      } finally { chmodSync(h, 0o755); }
    }
    // The folder open, .env still the root's own (600): the same answer.
    chmodSync(path.join(h, ".env"), 0o000);
    const r = spawnSync("bash", [path.join(here, "blackbranch"), "status"], { encoding: "utf8", env: { ...process.env, BB_HOME: h, PATH: "/usr/bin:/bin" } });
    assert.match(r.stderr, /is root's: run it with sudo — sudo blackbranch status/);
    chmodSync(path.join(h, ".env"), 0o600);
    // Truly no install: still said so.
    const none = spawnSync("bash", [path.join(here, "blackbranch"), "status"], { encoding: "utf8", env: { ...process.env, BB_HOME: path.join(h, "nothing-here"), PATH: "/usr/bin:/bin" } });
    assert.match(none.stderr, /no install at .*nothing-here \(no \.env\) — run install\.sh first/);
    // The install's summary names sudo too.
    assert.match(read("install.sh"), /operate {5}sudo blackbranch status · sudo blackbranch logs <service> · sudo blackbranch backup/);
  } finally { chmodSync(h, 0o755); rmSync(h, { recursive: true, force: true }); }
});

// Round 1 contract 5: Docker's default stop is 10 s, shorter than stream-api's 30 s drain, so its
// "drain exceeded" line could never print and web was killed mid-request.
test("shutdown: stream-api, stream-ingest and web each get 40 s to stop before Docker kills them", (t) => {
  const src = read("compose.yaml");
  for (const svc of ["stream-api", "stream-ingest", "web"]) {
    const block = src.split(`\n  ${svc}:\n`)[1].split(/\n {2}[a-z]/)[0];
    assert.match(block, /\n {4}stop_grace_period: 40s\n/, `${svc} has no 40 s stop grace`);
  }
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const cfg = composeConfig(path.join(here, ".env.example"), ["tunnel"]);
  for (const svc of ["stream-api", "stream-ingest", "web"]) assert.equal(cfg.services[svc].stop_grace_period, "40s", `${svc} as Compose reads it`);
  assert.equal(cfg.services.caddy.stop_grace_period, undefined, "only the three app services drain");
});

// Round 1 contract 1: stream-ingest reports its readers at GET :3010/health; the image carries the
// browser the YouTube reader is (and Kick's lookup falls back to).
test("ingest health: the readers' state on the bundle network, a node health check on it, and the site told where it is", (t) => {
  const src = read("compose.yaml");
  const ingest = src.split("\n  stream-ingest:\n")[1].split(/\n {2}[a-z]/)[0];
  assert.ok(ingest.includes(`test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3010/health').then(r=>r.json()).then(j=>process.exit(j.ok?0:1),()=>process.exit(1))"]`),
    "the contract's health command, verbatim (the image has no curl)");
  // stream-ingest binds its health port to 127.0.0.1 by default (lib/health.js); the site reads it
  // across the bundle's private network, so the bundle sets 0.0.0.0. The port is the default 3010.
  assert.match(ingest, /\n {6}INGEST_HEALTH_BIND: 0\.0\.0\.0\n/);
  assert.doesNotMatch(ingest, /INGEST_HEALTH_PORT/);
  // A reader that is merely starting has two minutes before it counts against the service.
  assert.match(ingest, /\n {6}start_period: 150s\n/);
  const web = src.split("\n  web:\n")[1].split(/\n {2}[a-z]/)[0];
  assert.match(web, /\n {6}STREAM_INGEST_URL: http:\/\/stream-ingest:3010\n/);
  assert.doesNotMatch(src.split("\n  stream-ingest:\n")[1].split(/\n {2}[a-z]/)[0], /\n {4}ports:/, "the health port is never published");
  // The site never waits for the readers: a platform outside the box must not keep the site down.
  assert.doesNotMatch(web, /stream-ingest: \{ condition/);
  const docker = read("Dockerfile");
  const stage = docker.split("\nFROM runtime AS stream-ingest")[1].split(/\nFROM /)[0];
  assert.match(stage, /\nENV PLAYWRIGHT_BROWSERS_PATH=\/ms-playwright\n/, "the browser where the services' account can read it — not root's home");
  assert.match(stage, /\nRUN node_modules\/\.bin\/playwright install --with-deps --only-shell chromium/, "the lockfile's Playwright installs its own browser revision, with its libraries");
  assert.ok(stage.indexOf("playwright install") < stage.indexOf("USER 60790:60790"), "installed as root, run as the services' own account");
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const cfg = composeConfig(path.join(here, ".env.example"), ["tunnel"]);
  assert.equal(cfg.services["stream-ingest"].environment.INGEST_HEALTH_PORT, undefined);
  assert.equal(cfg.services["stream-ingest"].environment.INGEST_HEALTH_BIND, "0.0.0.0");
  assert.equal(cfg.services.web.environment.STREAM_INGEST_URL, "http://stream-ingest:3010");
  assert.deepEqual(cfg.services["stream-ingest"].healthcheck.test.slice(0, 3), ["CMD", "node", "-e"]);
});

test("a chat reader that did not start never holds up the box: the wait passes, and says so; status names it", () => {
  const h = fakeHome("BB_TLS_MODE=tunnel");
  try {
    let r = h.runWith({ FAKE_UNHEALTHY: "stream-ingest", BB_HEALTH_WAIT: "1" }, "set", "CURRENCY_NAME", "coin");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /stream-ingest runs, but a chat reader did not start — blackbranch doctor names it/);
    assert.equal(envValue(h.env(), "CURRENCY_NAME"), "coin", "kept: nothing else was wrong");
    r = h.runWith({ FAKE_UNHEALTHY: "stream-ingest" }, "status");
    assert.notEqual(r.status, 0, "status is still honest: not everything is healthy");
    assert.match(r.stdout, /stream-ingest {3}running, but a chat reader did not start — blackbranch doctor names it/);
    // Any other service unhealthy still fails the wait, as before.
    r = h.runWith({ FAKE_UNHEALTHY: "web", BB_HEALTH_WAIT: "1" }, "set", "CURRENCY_NAME", "coins");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not healthy: web:unhealthy/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("install verification pass: a service that will plainly never be healthy stops the wait at once — named, with its cause", () => {
  const h = fakeHome("BB_TLS_MODE=tunnel");
  try {
    const original = h.env();
    const timed = (env) => { const t0 = Date.now(); const r = h.runWith(env, "set", "CURRENCY_NAME", "coin"); return { ...r, ms: Date.now() - t0 }; };
    // A tunnel token that is not one: cloudflared says so in its log and exits, again and again.
    // Before: the wait ran its full 240 s and said only "not every service became healthy".
    writeFileSync(path.join(h.fake, "logs-cloudflared"), "Provided Tunnel token is not valid.\nSee 'cloudflared tunnel run --help'.\n");
    let r = timed({ FAKE_UNHEALTHY: "cloudflared" });
    assert.notEqual(r.status, 0);
    assert.ok(r.ms < 20_000, `stopped at once, not after the full wait (${r.ms} ms)`);
    assert.match(r.stderr, /cloudflared: the tunnel token is not valid \(cloudflared: "Provided Tunnel token is not valid\."\).*--tunnel-token/s);
    assert.equal(envValue(h.env(), "CURRENCY_NAME"), envValue(original, "CURRENCY_NAME"), "the value put back");
    // A token Cloudflare does not know (a deleted tunnel, another account's).
    writeFileSync(path.join(h.fake, "logs-cloudflared"), '2026-10-18T18:56:01Z ERR Register tunnel error from server side error="Failed to get tunnel"\n');
    r = timed({ FAKE_UNHEALTHY: "cloudflared" });
    assert.ok(r.ms < 20_000, `${r.ms} ms`);
    assert.match(r.stderr, /cloudflared: Cloudflare does not know this tunnel \(cloudflared: "Failed to get tunnel"\)/);
    // Any service that keeps restarting: named, with its last log line.
    writeFileSync(path.join(h.fake, "logs-web"), "starting\nError: listen EADDRINUSE: address already in use :::3000\n");
    writeFileSync(path.join(h.fake, "restarts-web"), "0");
    r = timed({ FAKE_UNHEALTHY: "web" });
    assert.ok(r.ms < 30_000, `${r.ms} ms`);
    assert.match(r.stderr, /web: it keeps stopping \(restarted 5 times while waiting\); its last words: Error: listen EADDRINUSE/);
    // Merely slow (no cause in sight): the wait runs to its end, and still names who was not healthy.
    rmSync(path.join(h.fake, "restarts-web"));
    r = timed({ FAKE_UNHEALTHY: "web", BB_HEALTH_WAIT: "1" });
    assert.match(r.stderr, /not healthy: web:unhealthy/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("every script passes bash -n, and shellcheck with no finding", (t) => {
  for (const f of SCRIPTS) {
    const r = spawnSync("bash", ["-n", path.join(here, f)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
  const skip = needs(shellcheck, "shellcheck"); if (skip) return t.skip(skip);
  const r = spawnSync("shellcheck", ["-x", ...SCRIPTS.map((f) => path.join(here, f))], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
});

// ── First boot ──────────────────────────────────────────────────────────────────────────────
test("direct and lab mode: caddy answers to the site's three names inside the network; tunnel mode adds no alias", (t) => {
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const pub = composeConfig(path.join(here, ".env.example"));
  assert.deepEqual(pub.services.caddy.networks.default.aliases, ["example.com", "api.example.com", "matrix.example.com"]);
  const tunnel = composeConfig(path.join(here, ".env.example"), ["tunnel"], false);
  assert.equal(tunnel.services.caddy.networks?.default?.aliases, undefined, "tunnel mode: no certificates inside the box to answer with");
});

test("lab mode: web and stream-api trust caddy's root from a file blackbranch copies — the certificate, never a key", (t) => {
  assert.match(read("install.sh"), /internal\) profiles=""; files="\$BB_HOME\/compose\.yaml:\$BB_HOME\/compose\.public\.yaml:\$BB_HOME\/compose\.lab\.yaml" ;;/);
  assert.match(read("blackbranch"), /\nBUNDLE_HOME_FILES=\(compose\.yaml compose\.public\.yaml compose\.lab\.yaml\)\n/, "install-files puts the lab file in place");
  const bb = read("blackbranch");
  const exp = bb.slice(bb.indexOf("export_lab_ca() {"), bb.indexOf("\n}\n", bb.indexOf("export_lab_ca() {")));
  assert.match(exp, /cat \/data\/caddy\/pki\/authorities\/local\/root\.crt/);
  assert.doesNotMatch(exp, /\.key|intermediate/, "only the root certificate leaves caddy's data");
  assert.match(bb, /\n {2}export_lab_ca\n {2}info "all services healthy"/, "up copies it once everything runs");
  const skip = needs(dockerCompose, "docker compose"); if (skip) return t.skip(skip);
  const dir = mkdtempSync(path.join(tmpdir(), "bb-compose-"));
  try {
    const cfg = JSON.parse(execFileSync("docker", ["compose", "-f", path.join(here, "compose.yaml"), "-f", path.join(here, "compose.public.yaml"),
      "-f", path.join(here, "compose.lab.yaml"), "--project-directory", dir, "--env-file", path.join(here, ".env.example"), "config", "--format", "json"],
    { encoding: "utf8", env: { ...process.env, COMPOSE_PROFILES: "", COMPOSE_FILE: "" } }));
    for (const svc of ["web", "stream-api"]) {
      assert.equal(cfg.services[svc].environment.NODE_EXTRA_CA_CERTS, "/lab-ca/root.crt", svc);
      assert.ok(cfg.services[svc].volumes.some((v) => v.target === "/lab-ca" && v.read_only), `${svc}: lab-ca read-only`);
    }
    assert.equal(cfg.services.caddy.environment?.NODE_EXTRA_CA_CERTS, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const envValue = (env, key) => env.match(new RegExp(`^${key}="?([^"\\n]*)"?$`, "m"))?.[1] ?? null;

test("setup link: one token, root-only, its sha256 in .env for the site; reprinted while valid, retired once an admin exists", () => {
  const h = fakeHome();
  try {
    let r = h.run("setup-link");
    assert.equal(r.status, 0, r.stderr);
    const tokenFile = path.join(h.home, "state/setup-token");
    const token = readFileSync(tokenFile, "utf8").trim();
    assert.match(token, /^[0-9a-f]{48}$/);
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600, "the token file is root's alone");
    assert.match(r.stdout, new RegExp(`https://example\\.test/setup\\?token=${token}\\n`));
    const hash = execFileSync("sha256sum", { input: token, encoding: "utf8" }).split(" ")[0];
    assert.equal(envValue(h.env(), "SETUP_TOKEN_HASH"), hash, "the site gets the hash, never the token");
    assert.doesNotMatch(h.env(), new RegExp(token), "the token itself is not in .env");
    assert.match(h.calls(), /compose up -d --no-deps web/, "web restarted to read the new hash");
    // Again: the same link, nothing restarted.
    const before = h.calls().length;
    r = h.run("setup-link");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`token=${token}\\n`));
    assert.doesNotMatch(h.calls().slice(before), /compose up/);
    // --new: a different token, and the hash follows it.
    r = h.run("setup-link", "--new");
    assert.equal(r.status, 0, r.stderr);
    const token2 = readFileSync(tokenFile, "utf8").trim();
    assert.notEqual(token2, token);
    assert.equal(envValue(h.env(), "SETUP_TOKEN_HASH"), execFileSync("sha256sum", { input: token2, encoding: "utf8" }).split(" ")[0]);
    // The first admin exists: the link is dead and its token gone.
    writeFileSync(path.join(h.fake, "cfg/streamer.matrixId"), "@owner:example.test\n");
    r = h.run("setup-link");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /the setup link no longer works: the first admin \(@owner:example\.test\) exists/);
    assert.equal(existsSync(tokenFile), false);
    assert.doesNotMatch(r.stdout, /token=/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
  assert.match(read("install.sh"), /\nBB_HOME="\$BB_HOME" \/usr\/local\/bin\/blackbranch setup-link \|\| true\nexit 0\n\} # end of the group opened at the top\n$/, "the installer prints it last");
  assert.match(read("blackbranch"), /\n {2}ensure_setup_token\n {2}recovery_sheet_sweep\n {2}cmd_render\n/, "up makes the token once the database answers");
});

test("apply-install: the setup pages' values reach .env only after the host checks each again; a site that does not come back puts .env back", () => {
  const h = fakeHome();
  try {
    const tsv = (rows) => writeFileSync(path.join(h.fake, "install.tsv"), rows.map(([k, v]) => `${k}\t${v}`).join("\n") + "\n");
    const original = h.env();
    // Refused before anything is written: an identity key, a value .env cannot hold.
    for (const [rows, why] of [
      [[["SITE_NAME", "Fine"], ["SITE_ORIGIN", "https://elsewhere.test"]], /SITE_ORIGIN is not a display value/],
      [[["SITE_NAME", "a $HOME b"]], /SITE_NAME: the value may not contain/],
      [[["SITE_TAGLINE", 'say "hi"']], /SITE_TAGLINE: the value may not contain/],
    ]) {
      tsv(rows);
      const before = h.calls().length;
      const r = h.run("apply-install");
      assert.notEqual(r.status, 0, JSON.stringify(rows));
      assert.match(r.stderr, why);
      assert.doesNotMatch(h.calls().slice(before), /compose (run|config|up)/, "refused before .env or a service was touched");
      assert.equal(h.env(), original, `.env touched by a refused value: ${JSON.stringify(rows)}`);
    }
    // Good values, but the site does not come back healthy with them: .env is put back exactly.
    tsv([["SITE_NAME", "My Stream"], ["CURRENCY_NAME", "coin"]]);
    let r = h.runWith({ FAKE_UNHEALTHY: "web", BB_HEALTH_WAIT: "1" }, "apply-install");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not every service became healthy with the new values \(web:unhealthy\) — \.env put back as it was/);
    assert.equal(h.env(), original);
    assert.deepEqual(readdirSync(h.home).filter((f) => f.startsWith(".env.")), [], "no backup left behind");
    // Good values and a healthy site: .env holds them, and the services are recreated — no build.
    let before = h.calls().length;
    r = h.run("apply-install");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /applied SITE_NAME CURRENCY_NAME/);
    assert.equal(envValue(h.env(), "SITE_NAME"), "My Stream");
    assert.match(h.calls().slice(before), /compose up -d\n/);
    assert.doesNotMatch(h.calls().slice(before), /compose run|build/, "nothing is built: the site reads them when it starts");
    writeFileSync(path.join(h.home, ".env"), original, { mode: 0o600 });
    // Values .env already holds: nothing to restart.
    tsv([["SITE_NAME", envValue(original, "SITE_NAME")]]);
    before = h.calls().length;
    r = h.run("apply-install");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /unchanged — nothing to restart/);
    assert.doesNotMatch(h.calls().slice(before), /compose (run|up)/);
    // Once setup is finished the request is refused: later changes go through `set`.
    writeFileSync(path.join(h.fake, "cfg/setup.completedAt"), "2026-10-10T00:00:00Z\n");
    r = h.run("apply-install");
    assert.notEqual(r.status, 0); assert.match(r.stderr, /setup is finished/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
  const bb = read("blackbranch");
  assert.match(bb, /\n {6}apply-install\) verb=apply-install; if msg=\$\(cmd_apply_install 2>&1\); then ok=true; fi ;;/);
  assert.match(bb, /\n {6}matrix-bootstrap\) verb="matrix bootstrap"; if msg=\$\(matrix_bootstrap 2>&1\); then ok=true; fi ;;/);
  assert.doesNotMatch(bb, /grant-synapse-admin/, "the bootstrap's sign-in is the owner's own, never a server admin's");
  assert.match(bb, /SELECT value #>> '\{install,SITE_NAME\}' FROM site\.instance_config WHERE key = 'setup\.state';[\s\S]{0,200}space_name="\$\{space_name:-\$\(env_get SITE_NAME\)\}"/,
    "the community space takes the name typed during setup, before .env has it");
});

test("the setup pages may stage exactly the values `set` may change", () => {
  const state = INSTANCE_KEYS.find((e) => e.key === "setup.state");
  assert.ok(state, "setup.state is in the schema");
  assert.deepEqual([...state.values].sort(), [...arr("SETTABLE_KEYS")].sort());
});

test("an upgrade brings every migration since the FIRST baseline — a regenerated baseline must not strand an older box", () => {
  const inst = read("release-copy.sh");
  const first = Number(inst.match(/^FIRST_BASELINE_VERSION=(\d+)$/m)?.[1]);
  assert.equal(first, 146, "the first released baseline: v146 (nothing was published before the platform-key rename)");
  assert.match(inst, /if \[ "\$v" -gt "\$FIRST_BASELINE_VERSION" \]; then newer\+=\("--include=\/migrations\/migrate-v\$v\.sql"\); fi/,
    "the release copy selects by the first baseline, not by this release's");
  const base = Number(readFileSync(path.join(root, "migrations/baseline/schema.sql"), "utf8").match(/up to v(\d+)/)?.[1]);
  assert.ok(base >= first, `the baseline (v${base}) is older than the first one released (v${first})`);
  const shipped = readdirSync(path.join(root, "migrations")).map((f) => f.match(/^migrate-v(\d+)\.sql$/)?.[1]).filter(Boolean).map(Number).filter((v) => v > first);
  // Every version folded into the baseline since the first release still ships as a file. With no
  // migration since it (base === first) there is nothing an older box could need: the release
  // carries no chain file at all, which is the claim checked instead.
  if (base === first) assert.deepEqual(shipped, [], "a migration newer than the first baseline exists but the baseline was not regenerated");
  for (let v = first + 1; v <= base; v++) assert.ok(shipped.includes(v), `v${v} is folded into the baseline but an older box still needs its file`);
  // …and the runner applies only what the database does not record, so a fresh box applies none twice.
  assert.match(read("migrate.sh"), /case "\$applied" in \*" \$v "\*\) continue ;; esac/);
});

// Round 11 stranger read: the help says what is true.
test("help and the installer's header say what is true: #forum, the release key, the one-liner that exists", () => {
  const r = spawnSync("bash", [path.join(here, "blackbranch"), "help"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", BB_HOME: "/nonexistent" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /blackbranch matrix bootstrap [^\n]*create the community space, #general\n\s+and #forum/);
  const head = read("install.sh").split("\n").filter((l) => l.startsWith("#")).slice(0, 60).join("\n");
  // The key: no handover exists, so none is promised; what the code does is said.
  assert.doesNotMatch(head, /names the\s*#?\s*next key|key rotation/);
  assert.match(head, /Written once into \.env as BB_RELEASE_KEY\. The\n#\s+box then trusts that key alone: an update never changes it, and running\n#\s+the installer again with another key is refused\./);
  assert.match(read("install.sh"), /die "this box already trusts another release key/, "the refusal the help names exists");
  // The one-liner is the short form: blackbranch.app/install.sh serves the beta installer until the
  // first stable release (k 2026-10-21), and the header says so in words.
  assert.match(head, /curl -fsSL https:\/\/blackbranch\.app\/install\.sh \| sudo bash\n/);
  assert.match(head, /until the first stable release/i);
  assert.doesNotMatch(head, /curl -fsSL https:\/\/blackbranch\.app\/install-beta\.sh/);
});

test("the install README shows the short one-liner, and says it installs the beta until the first stable release", () => {
  const md = read("README.md");
  assert.match(md, /curl -fsSL https:\/\/blackbranch\.app\/install\.sh \| sudo bash\n/);
  assert.doesNotMatch(md, /curl -fsSL https:\/\/blackbranch\.app\/install-beta\.sh/);
  assert.match(md, /until the first stable release/i);
});

// Task 113c (the docs writer, task 114): a release's images all arrive ready-made by digest, so nothing a
// person reads says the server builds them. Only a checkout builds here, and only its own lines say so.
test("help, the update's step lines and the README say a release's images arrive ready-made: none says the server builds them", () => {
  const r = spawnSync("bash", [path.join(here, "blackbranch"), "help"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", BB_HOME: "/nonexistent" } });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /\bbuil(?:d|ds|ding|t)\b/i, "the help says nothing is built");
  assert.match(r.stdout, /releases\/<release>\/ \(each release's source\)/);
  const steps = [...read("blackbranch").matchAll(/^\s*(?:if [^\n]*then |elif [^\n]*then |else )?ustep (\d) "([^"]*)"/gm)];
  assert.ok(steps.length >= 10, `the step lines were found (${steps.length})`);
  for (const [, n, words] of steps) assert.doesNotMatch(words, /\bbuil(?:d|ds|ding|t)\b/i, `step ${n}: ${words}`);
  assert.ok(steps.some(([, n, words]) => n === "4" && words === "fetching $U_VERSION's images by digest"), "step 4 says what it does");
  const md = read("README.md");
  for (const stale of [/builds the other apps'/, /the images and the site are built from it/, /built from it as at\s+install/, /build the release's own images/, /the build's base/, /`ooye` \(Out Of Your Element, built here/]) {
    assert.doesNotMatch(md, stale);
  }
  assert.match(md, /pulls a release's images by digest \(installed from a checkout,\s+it builds the project's own images on the box instead\)/, "the installer's sentence names the checkout case");
  // The public install guide: a release brings every image ready-made; only a clone builds (and builds them all).
  const guide = readFileSync(path.join(here, "..", "docs/public/install.md"), "utf8");
  for (const stale of [/builds the other apps'/, /builds the site's image on the server/, /builds that image itself/, /downloads the site's image \(from a clone: builds it\)/, /brings the site as one prebuilt image/]) {
    assert.doesNotMatch(guide, stale);
  }
  assert.match(guide, /downloads every image by digest \(from a clone: builds the project's own images on the\s+server\)/);
  // Vacuity anchor: the checkout's own line, which is true where it prints, is still there.
  assert.match(read("blackbranch"), /say "Building the images of release \$\(release_tag\) from its source \(\$\{targets\[\*\]\}; a checkout/);
});
