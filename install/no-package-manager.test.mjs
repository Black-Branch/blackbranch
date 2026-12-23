// The images an install runs carry no package manager: npm, npx, corepack and yarn are build tools, and
// nothing in an install runs them after the build (every service starts with node; compose's commands and
// health checks, the host command's `compose exec`/`run`, the backup, the updater and the bridge call
// node, sh or a script). npm's own bundled dependencies were every npm finding a scanner reported against
// the base image (Grype 0.122.1, 2026-12-02: 22, none of them the product's).
//
//   · the Dockerfiles: the services' stages run FROM `runtime` (base without the tools), npm runs only in
//     the stages FROM base that install dependencies; the bridge's image removes them itself;
//   · real Docker: `runtime` holds none of them and still runs node as the services' account; stream-api,
//     built from the release selection, holds none of them and its start command loads every module and
//     reaches its database; the bridge's final stage holds none of them (apk, Alpine's own, stays).
// stream-ingest and web are not built here (a browser with its system libraries, and the site's ~3 GB
// build): the release rehearsal (install/ci/release-candidate.sh check-install) asks every running
// service of the real images. Skipped without Docker outside CI (required in CI, like the other Docker
// suites). Local names only (bb-npm-*); everything it makes is removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dockerScope } from "./docker-scope.mjs";

const here = import.meta.dirname;
const root = path.join(here, "..");
const read = (f) => readFileSync(path.join(here, f), "utf8");
const TOOLS = ["npm", "npx", "corepack", "yarn", "yarnpkg", "pnpm"];
const TOOL_RE = /\b(npm|npx|corepack|yarn|yarnpkg|pnpm)\b/;

/** A Dockerfile's stages: { name, from, body } in order (comment lines dropped from the body). */
function stages(df) {
  return df.split(/^(?=FROM )/m).filter((s) => s.startsWith("FROM ")).map((s) => {
    const [, from, name] = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/.exec(s);
    return { name: name ?? "", from, body: s.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n") };
  });
}

test("the Dockerfile: the services' images run FROM runtime, the only stage that removes the tools; npm runs only in the stages that install dependencies", () => {
  const all = stages(read("Dockerfile"));
  const by = Object.fromEntries(all.map((s) => [s.name, s]));
  assert.equal(by.runtime?.from, "base", "runtime is base without the tools");
  for (const t of TOOLS.filter((x) => x !== "pnpm")) assert.match(by.runtime.body, new RegExp(`/usr/local/bin/${t}\\b`), `runtime removes ${t}`);
  assert.match(by.runtime.body, /rm -rf \/usr\/local\/lib\/node_modules /, "and npm's (and corepack's) own folder");
  assert.match(by.runtime.body, /command -v "\$t"[^\n]*exit 1/, "the build fails if one is still on the PATH");
  // Every stage that becomes an image an install runs, and what it is built from.
  for (const s of ["stream-api", "stream-ingest", "web"]) {
    assert.equal(by[s]?.from, "runtime", `${s} is FROM runtime`);
    for (const l of by[s].body.split("\n").filter((x) => /^(RUN|CMD|ENTRYPOINT)\b/.test(x) || /^ &&/.test(x))) assert.doesNotMatch(l, TOOL_RE, `${s}: ${l}`);
  }
  for (const [img, deps] of [["stream-api", "stream-api-deps"], ["stream-ingest", "stream-ingest-deps"], ["web", "web-build"]]) {
    assert.equal(by[deps]?.from, "base", `${deps} installs with npm (FROM base)`);
    assert.match(by[deps].body, /\bnpm ci\b/);
    assert.match(by[img].body, new RegExp(`\\nCOPY --from=${deps} `), `${img} takes what ${deps} built`);
  }
  // The backup image is the database's own image: it takes node's binary from base, nothing of npm.
  assert.equal(by.backup?.from, "pgvector/pgvector:pg18@sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782");
  const fromBase = by.backup.body.split("\n").filter((l) => /^COPY --from=base /.test(l));
  assert.deepEqual(fromBase.map((l) => l.split(/\s+/)[2]), ["/usr/local/bin/node", "/usr/local/LICENSE"]);
  // Vacuity: the last stage is web's, whole.
  assert.equal(all.at(-1).name, "web");
  assert.match(all.at(-1).body, /\nCMD \["node", "server\.js"\]\n?$/);
});

test("the bridge's Dockerfile: its final stage removes the tools before anything else; npm runs only in the build stage", () => {
  const [build, final, extra] = stages(read("ooye/Dockerfile"));
  assert.equal(extra, undefined);
  assert.match(build.body, /\bnpm ci --omit=dev\b/);
  const runs = final.body.split("\n").slice(1).filter((l) => l && !/^ /.test(l));
  assert.match(runs[0], /^RUN rm -rf \/usr\/local\/lib\/node_modules \/opt\/yarn-v\* \\$/, "the first step of the image");
  for (const t of ["npm", "npx", "corepack", "yarn", "yarnpkg"]) assert.match(final.body, new RegExp(`rm -f [^\\n]*/usr/local/bin/${t}\\b`));
  assert.match(final.body, /command -v "\$t"[^\n]*exit 1/);
  for (const l of final.body.split("\n").filter((x) => /^(CMD|ENTRYPOINT|COPY|USER)\b/.test(x))) assert.doesNotMatch(l, TOOL_RE, l);
  assert.match(final.body, /\nCMD \["node", "\/opt\/blackbranch-ooye\/entrypoint\.js"\]\n?$/, "vacuity: the end of the file");
});

// ── real Docker ──────────────────────────────────────────────────────────────────────────────
const CI = process.env.CI === "true";
const dockerOk = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const skip = dockerOk ? false : CI ? assert.fail("docker compose is required in CI") : "docker compose not installed";
const ID = `bb-npm-${process.pid}`;
const docker = (args, timeout = 120_000) => spawnSync("docker", args, { encoding: "utf8", timeout });
const must = (args, timeout) => { const r = docker(args, timeout); assert.equal(r.status, 0, `docker ${args.join(" ")}\n${r.stdout}${r.stderr}`); return r.stdout; };
// Prints each tool's path that is there (on the PATH, or npm's and yarn's own folders); nothing when none is.
const LOOK = `for t in ${TOOLS.join(" ")}; do command -v "$t" || true; done; ls -d /usr/local/lib/node_modules /opt/yarn-v* 2>/dev/null || true`;
const look = (scope, image, name) => {
  const out = must(["run", "--rm", ...scope.labels, "--name", `${ID}-${name}`, "--network", "none", "--entrypoint", "sh", image, "-c", `${LOOK}; echo "node $(node -e 'process.stdout.write(process.version)')"; echo "uid $(id -u)"`]);
  return out.trim().split("\n");
};

test("real Docker: runtime holds none of the tools, and runs node as the services' account in /app", { skip, timeout: 600_000 }, (t) => {
  const scope = dockerScope(t, "no-npm-tests");
  const ctx = mkdtempSync(path.join(tmpdir(), "bb-npm-ctx-"));
  try {
    const image = `${ID}-runtime:test`;
    must(["build", "-q", ...scope.imageLabels, "--target", "runtime", "-t", image, "-f", path.join(here, "Dockerfile"), ctx], 540_000);
    const out = must(["run", "--rm", ...scope.labels, "--name", `${ID}-rt`, "--network", "none", "--user", "60790:60790", "--entrypoint", "sh", image,
      "-c", `${LOOK}; echo "node $(node -e 'process.stdout.write(process.version)')"; echo "uid $(id -u) $(id -un) $(pwd)"`]).trim().split("\n");
    assert.deepEqual(out.slice(0, -2), [], "no npm, npx, corepack, yarn or pnpm, and neither folder");
    assert.match(out.at(-2), /^node v\d+\.\d+\.\d+$/);
    assert.equal(out.at(-1), "uid 60790 blackbranch /app");
  } finally { rmSync(ctx, { recursive: true, force: true }); }
});

test("real Docker: stream-api, built from the release selection, holds none of the tools, and its start command loads every module and reaches for its database", { skip, timeout: 900_000 }, (t) => {
  const scope = dockerScope(t, "no-npm-tests");
  const work = mkdtempSync(path.join(tmpdir(), "bb-npm-rel-"));
  try {
    // The context a checkout's install builds from: the release selection (LICENSE at its root).
    const rel = path.join(work, "release");
    const c = spawnSync("bash", [path.join(here, "release-copy.sh"), root, rel], { encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
    const image = `${ID}-stream-api:test`;
    must(["build", "-q", ...scope.imageLabels, "--target", "stream-api", "-t", image, "-f", path.join(rel, "install", "Dockerfile"), rel], 840_000);
    const out = look(scope, image, "api-look");
    assert.deepEqual(out.slice(0, -2), [], "no npm, npx, corepack, yarn or pnpm, and neither folder");
    assert.equal(out.at(-1), "uid 60790");
    // The image's own command and user, with stand-in settings and a database port nothing listens on: it
    // gets past every require (express, pg, the modules) to its first database reads. Killed after 8 s.
    const cmd = JSON.parse(must(["image", "inspect", "-f", "{{json .Config.Cmd}}", image]));
    assert.deepEqual(cmd, ["node", "index.js"]);
    const r = docker(["run", "--rm", ...scope.labels, "--name", `${ID}-api-start`, "--network", "none",
      "-e", "STREAM_API_SECRET=stand-in-not-a-secret", "-e", "DB_PASSWORD=stand-in", "-e", "DB_HOST=127.0.0.1", "-e", "DB_PORT=1",
      image, "timeout", "-s", "KILL", "8", ...cmd], 120_000);
    const log = `${r.stdout}${r.stderr}`;
    assert.doesNotMatch(log, /Cannot find module|MODULE_NOT_FOUND|\[FATAL\]/, log);
    assert.match(log, /\[instance-config\] first load failed: connect ECONNREFUSED 127\.0\.0\.1:1/, log);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("real Docker: the bridge's final stage holds none of the tools; node runs as the bridge's account, apk stays", { skip, timeout: 600_000 }, (t) => {
  const scope = dockerScope(t, "no-npm-tests");
  // The final stage without OOYE's build stage (as ooye-janitor-docker.test.mjs builds it): the tools are the base image's.
  const final = read("ooye/Dockerfile").split(/^(?=FROM )/m).at(-1).split("\n").filter((l) => !/^COPY --from=build /.test(l)).join("\n");
  assert.match(final, /^USER 60793:60793$/m, "vacuity: the final stage");
  const dir = mkdtempSync(path.join(tmpdir(), "bb-npm-ooye-"));
  try {
    writeFileSync(path.join(dir, "Dockerfile"), final);
    const image = `${ID}-ooye:test`;
    must(["build", "-q", ...scope.imageLabels, "-t", image, "-f", path.join(dir, "Dockerfile"), path.join(here, "ooye")], 540_000);
    const out = look(scope, image, "ooye-look");
    assert.deepEqual(out.slice(0, -2), [], "no npm, npx, corepack, yarn or pnpm, and neither folder");
    assert.match(out.at(-2), /^node v22\.\d+\.\d+$/);
    assert.equal(out.at(-1), "uid 60793");
    assert.equal(must(["run", "--rm", ...scope.labels, "--name", `${ID}-ooye-apk`, "--network", "none", "--entrypoint", "sh", image, "-c", "command -v apk"]).trim(), "/sbin/apk");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
