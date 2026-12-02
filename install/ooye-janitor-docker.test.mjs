// The media janitor RUN in Docker as compose.yaml defines it (task 78; the reviewer, round 5: "one
// real execution" — docs/ENGINEERING-STANDARD.md §3). The image is the bundle's own Dockerfile (its
// final stage: the users, the socket folder, the bundle's files; OOYE's own build stage is left out,
// the janitor never runs it); the two services' users, groups, commands and mounts are read from
// `docker compose config` of install/compose.yaml; the socket is a FRESH named volume, as Compose
// makes one. Then install/ooye/janitor-check.js — the check JANITOR.md tells an operator to run — is
// run from all three sides:
//   the janitor itself:  its uid, its folder 0700, its token its own 0400, its accounts accepted, its
//                        socket the bridge's group's (0660), its status answering;
//   the bridge's user:   it connects; no token in its container;
//   a third user:        it cannot connect (EACCES).
// Twice: on the volume as Docker made it, and with the folder's setgid bit taken away — the janitor
// sets its socket's group itself and never relies on that bit. Skipped without Docker (required in
// CI, like the other Docker suites). Local names only (bb-jt-*); everything it makes is removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dockerScope } from "./docker-scope.mjs";

const here = import.meta.dirname;
const CI = process.env.CI === "true";
const docker = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const skip = docker ? false : CI ? assert.fail("docker compose is required in CI") : "docker compose not installed";
const ID = `bb-jt-${process.pid}`;
const IMAGE = `${ID}:test`;
const run = (args, opts = {}) => spawnSync("docker", args, { encoding: "utf8", ...opts });
const must = (args) => { const r = run(args); assert.equal(r.status, 0, `docker ${args.join(" ")}\n${r.stdout}${r.stderr}`); return r.stdout; };

/** The bundle's two services as Compose reads them. */
function services() {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-jt-compose-"));
  try {
    const cfg = JSON.parse(execFileSync("docker", ["compose", "-f", path.join(here, "compose.yaml"), "--project-directory", dir,
      "--env-file", path.join(here, ".env.example"), "--profile", "discord", "config", "--format", "json"],
    { encoding: "utf8", env: { ...process.env, COMPOSE_PROFILES: "", COMPOSE_FILE: "" } }));
    return { janitor: cfg.services["ooye-janitor"], bridge: cfg.services.ooye };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The image's final stage, built from the real Dockerfile without OOYE's build stage. */
function buildImage(scope) {
  const df = readFileSync(path.join(here, "ooye", "Dockerfile"), "utf8");
  const stages = df.split(/^(?=FROM )/m).filter((x) => x.startsWith("FROM "));
  const last = stages.at(-1).split("\n").filter((l) => !/^COPY --from=build /.test(l)).join("\n");
  assert.match(last, /^USER 60793:60793$/m, "vacuity: the final stage");
  const dir = mkdtempSync(path.join(tmpdir(), "bb-jt-build-"));
  try {
    writeFileSync(path.join(dir, "Dockerfile"), last);
    must(["build", "-q", ...scope.imageLabels, "-t", IMAGE, "-f", path.join(dir, "Dockerfile"), path.join(here, "ooye")]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the janitor in Docker, as compose.yaml defines it, on a fresh volume: the bridge's user connects, a third user cannot, nobody but the janitor reads the token — with the folder's setgid bit as Docker left it, and without it", { skip, timeout: 600_000 }, async (t) => {
  const { janitor, bridge } = services();
  // What the definition says, before anything runs.
  assert.equal(janitor.user, "1001:1001");
  // The bridge's own account (task 107), from .env.example's BB_BRIDGE_UID: the janitor is given its group.
  assert.deepEqual(janitor.group_add, ["60793"]);
  assert.equal(janitor.environment.BB_JANITOR_SOCKET_GROUP, "60793");
  assert.equal(bridge.user, "60793:60793", "the bridge runs as its own account");
  const sockMount = janitor.volumes.find((v) => v.target === "/run/janitor");
  assert.equal(sockMount?.type, "volume");
  assert.ok(bridge.volumes.some((v) => v.type === "volume" && v.source === sockMount.source && v.target === "/run/janitor"), "the bridge mounts the same socket volume");
  const cfgMount = janitor.volumes.find((v) => v.target === "/config");
  assert.equal(cfgMount?.read_only, true);
  const scope = dockerScope(t);
  buildImage(scope);
  const made = [];
  t.after(() => {
    // The image declares /data a volume: -v takes each container's anonymous one with it.
    for (const c of made.filter((x) => x.kind === "container")) run(["rm", "-fv", c.name]);
    for (const v of made.filter((x) => x.kind === "volume")) run(["volume", "rm", "-f", v.name]);
    run(["image", "rm", "-f", IMAGE]);
  });
  // fresh: the volume as Docker makes it from the image; nosgid: its setgid bit gone; old: made by the image
  // before task 107 (the folder's group node, 1000): the janitor gives its folder to the bridge's group itself.
  for (const kind of ["fresh", "nosgid", "old"]) {
    const strip = kind === "nosgid";
    const vol = `${ID}-sock-${kind}`, cfg = `${ID}-cfg-${kind}`, name = `${ID}-janitor-${kind}`;
    must(["volume", "create", ...scope.labels, vol]); made.push({ kind: "volume", name: vol });
    must(["volume", "create", ...scope.labels, cfg]); made.push({ kind: "volume", name: cfg });
    // A fresh named volume takes the image's /run/janitor on first mount (as Compose's does).
    must(["run", "--rm", ...scope.labels, "-v", `${vol}:/run/janitor`, "--entrypoint", "sh", IMAGE, "-c", "true"]);
    const folder = must(["run", "--rm", ...scope.labels, "-u", "0", "-v", `${vol}:/run/janitor`, "--entrypoint", "stat", IMAGE, "-c", "%a %u:%g", "/run/janitor"]).trim();
    t.diagnostic(`socket folder on a fresh volume: ${folder}`);
    if (strip) must(["run", "--rm", ...scope.labels, "-u", "0", "-v", `${vol}:/run/janitor`, "--entrypoint", "chmod", IMAGE, "0750", "/run/janitor"]);
    if (kind === "old") must(["run", "--rm", ...scope.labels, "-u", "0", "-v", `${vol}:/run/janitor`, "--entrypoint", "sh", IMAGE, "-c", "chown 1001:1000 /run/janitor && chmod 2750 /run/janitor"]);
    // The janitor's folder, as the render (and an operator's token) leave it.
    must(["run", "--rm", ...scope.labels, "-u", "0", "-v", `${cfg}:/x`, "--entrypoint", "sh", IMAGE, "-c",
      [`printf '%s' '{"sender_localpart":"_ooye_bot","namespaces":{"users":[{"exclusive":true,"regex":"@_ooye_.*:example\\\\.test"}]},"ooye":{"server_name":"example.test"}}' > /x/accounts.json`,
        `printf '%s\\n' "bb-jt-token-${"q".repeat(30)}" > /x/media-admin.token`,
        "chown -R 1001:1001 /x", "chmod 0700 /x", "chmod 0600 /x/accounts.json", "chmod 0400 /x/media-admin.token"].join(" && ")]);
    // The janitor as its service says: its user, its extra group, its command, its environment.
    const env = Object.entries(janitor.environment ?? {}).flatMap(([k, v]) => ["-e", `${k}=${k === "BB_SYNAPSE_ADMIN_URL" ? "http://127.0.0.1:9" : v}`]);
    // Recorded before it is made: a container created but not started still makes `docker run` fail.
    made.push({ kind: "container", name });
    must(["run", "-d", ...scope.labels, "--name", name, "--init", "-u", janitor.user, ...janitor.group_add.flatMap((g) => ["--group-add", g]), ...env,
      "-v", `${cfg}:/config:ro`, "-v", `${vol}:/run/janitor`, "--entrypoint", janitor.command[0], IMAGE, ...janitor.command.slice(1)]);
    let logs = "";
    for (let i = 0; i < 100 && !/listening|REFUSING/.test(logs); i++) { await new Promise((r) => setTimeout(r, 100)); logs = run(["logs", name]).stdout + run(["logs", name]).stderr; }
    assert.match(logs, /\[janitor\] listening/, `${kind}: it listens\n${logs}`);
    const check = (args) => run(args);
    const asJanitor = check(["exec", name, "node", "/opt/blackbranch-ooye/janitor-check.js", "janitor"]);
    assert.equal(asJanitor.status, 0, `the janitor's own check:\n${asJanitor.stdout}`);
    assert.match(asJanitor.stdout, /ok {4}the socket is the bridge's group's \(60793, mode 0660\)/);
    const after = must(["run", "--rm", ...scope.labels, "-u", "0", "-v", `${vol}:/run/janitor`, "--entrypoint", "stat", IMAGE, "-c", "%a %u:%g", "/run/janitor"]).trim();
    assert.equal(after, "2750 1001:60793", `${kind}: the folder is the janitor's, entered by the bridge's group`);
    // The bridge's user, as its service says (the image's user), with the socket volume only.
    const asBridge = check(["run", "--rm", ...scope.labels, ...(bridge.user ? ["-u", bridge.user] : []), "-v", `${vol}:/run/janitor`, "--entrypoint", "node", IMAGE, "/opt/blackbranch-ooye/janitor-check.js", "bridge"]);
    assert.equal(asBridge.status, 0, `the bridge's check:\n${asBridge.stdout}`);
    assert.match(asBridge.stdout, /ok {4}the bridge's user connects to the janitor/);
    const outsider = check(["run", "--rm", ...scope.labels, "-u", "65534:65534", "-v", `${vol}:/run/janitor`, "--entrypoint", "node", IMAGE, "/opt/blackbranch-ooye/janitor-check.js", "outsider"]);
    assert.equal(outsider.status, 0, `a third user's check:\n${outsider.stdout}`);
    // Even with the janitor's folder mounted, the bridge's user reads neither file in it.
    const peek = check(["run", "--rm", ...scope.labels, "-v", `${cfg}:/config:ro`, "--entrypoint", "sh", IMAGE, "-c", "cat /config/media-admin.token >/dev/null 2>&1 && echo READ || echo refused"]);
    assert.equal(peek.stdout.trim(), "refused");
    // Restarted, it comes back on its socket (twice: the first signal reaches the old process).
    for (let n = 0; n < 2; n++) {
      must(["restart", name]);
      let ok = null;
      for (let i = 0; i < 50 && ok?.status !== 0; i++) { await new Promise((r) => setTimeout(r, 200)); ok = check(["run", "--rm", ...scope.labels, "-v", `${vol}:/run/janitor`, "--entrypoint", "node", IMAGE, "/opt/blackbranch-ooye/janitor-check.js", "bridge"]); }
      assert.equal(ok.status, 0, `after restart ${n + 1}:\n${ok.stdout}`);
    }
    const st = must(["inspect", "-f", "{{.State.Status}} {{.RestartCount}}", name]).trim();
    assert.equal(st, "running 0");
    assert.doesNotMatch(run(["logs", name]).stdout, /bb-jt-token-/, "its log never carries the token");
  }
});

test("vacuity: this file was read to its end", () => {
  assert.match(readFileSync(new URL(import.meta.url), "utf8").trimEnd(), /this file was read to its end[\s\S]*\}\);$/);
});
