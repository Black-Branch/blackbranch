// Task 106: a Docker test leaves nothing behind, however it ends. Run: node --test install/
// RUN in Docker (skipped without it outside CI, like the other Docker suites): a child test file
// starts a container with an anonymous volume, a named volume, a network and a Compose project whose
// profiled service holds a volume of its own (the shape that left 271 `bbtest*_backup-cache`
// volumes), then FAILS, TIMES OUT, or is sent TERM / INT; afterwards nothing carrying its run's label
// or project is left, its anonymous volume included. And two pins: the tests and the baseline gate
// remove a container with its anonymous volumes (`rm -fv`, never `rm -f`), and every file that starts
// a real container uses the scope.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dockerScope } from "./docker-scope.mjs";

const here = import.meta.dirname;
const root = path.join(here, "..");
const CI = process.env.CI === "true";
const docker = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const skip = docker ? false : CI ? assert.fail("docker compose is required in CI") : "docker compose not installed";
const IMG = "alpine:3.20";
const d = (args) => spawnSync("docker", args, { encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The child: one test file that makes one of everything, writes what it made, then ends as `how` says.
const CHILD = (how) => `import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { dockerScope } from ${JSON.stringify(pathToFileURL(path.join(here, "docker-scope.mjs")).href)};
const must = (a, opts = {}) => { const r = spawnSync("docker", a, { encoding: "utf8", ...opts }); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr); return r.stdout.trim(); };
test("makes things, then ${how}", { timeout: ${how === "times out" ? 30_000 : 120_000} }, async (t) => {
  const s = dockerScope(t, "scope-test");
  const dir = process.env.WORK;
  const project = s.project("bbscope" + process.pid);
  must(["volume", "create", ...s.labels, project + "-named"]);
  must(["network", "create", ...s.labels, project + "-net"]);
  const c = must(["run", "-d", "--pull=never", ...s.labels, "--name", project + "-c", "-v", "/anon", "-v", project + "-named:/named", ${JSON.stringify(IMG)}, "sleep", "600"]);
  const anon = must(["inspect", "-f", '{{range .Mounts}}{{if eq .Destination "/anon"}}{{.Name}}{{end}}{{end}}', c]);
  mkdirSync(path.join(dir, "p"));
  writeFileSync(path.join(dir, "p/compose.yaml"), [
    "services:",
    "  app:", "    image: ${IMG}", "    command: [sleep, '600']", "    volumes: [data:/data]",
    "  side:", "    image: ${IMG}", "    profiles: [side]", "    command: ['true']", "    volumes: [cache:/cache]",
    "volumes:", "  data:", "  cache:", ""].join("\\n"));
  // Every service, volume and network of the project carries the run's labels (an override beside its compose.yaml).
  const ov = s.composeLabels(path.join(dir, "p"), [path.join(dir, "p/compose.yaml")]);
  const dc = (...a) => must(["compose", "-p", project, "--project-directory", path.join(dir, "p"), "-f", path.join(dir, "p/compose.yaml"), "-f", ov, ...a], { env: { ...process.env, COMPOSE_PROFILES: "" } });
  dc("up", "-d", "--pull", "never", "app");
  dc("--profile", "side", "run", "--rm", "--pull", "never", "side");
  const tmp = s.tmp("bb-scope-tmp-");
  writeFileSync(path.join(tmp, "a-file"), "x");
  writeFileSync(path.join(dir, "made.json"), JSON.stringify({ run: s.run, project, anon, container: c, tmp }));
  ${how === "fails" ? 'throw new Error("this test fails on purpose");' : ""}
  ${how === "times out" || how.startsWith("gets") ? "await new Promise(() => {}); // never ends" : ""}
  ${how === "passes" ? 'dc("down", "-v"); // as the backup test did: no profile, so the profiled service\'s volume stays' : ""}
});
`;

// The runner marks its own children (NODE_TEST_CONTEXT); a file run by this test is a run of its own.
const childEnv = (work) => { const e = { ...process.env, WORK: work }; delete e.NODE_TEST_CONTEXT; return e; };
function child(how) {
  const work = mkdtempSync(path.join(tmpdir(), "bb-scope-"));
  writeFileSync(path.join(work, "child.test.mjs"), CHILD(how));
  return { work, file: path.join(work, "child.test.mjs") };
}
function assertNothingLeft(made, what) {
  const left = {
    containers: d(["ps", "-aq", "--filter", `label=bb.run=${made.run}`]).stdout.trim(),
    project: d(["ps", "-aq", "--filter", `label=com.docker.compose.project=${made.project}`]).stdout.trim(),
    volumes: d(["volume", "ls", "-q", "--filter", `label=bb.run=${made.run}`]).stdout.trim(),
    projectVolumes: d(["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${made.project}`]).stdout.trim(),
    networks: d(["network", "ls", "-q", "--filter", `label=bb.run=${made.run}`]).stdout.trim(),
    projectNetworks: d(["network", "ls", "-q", "--filter", `label=com.docker.compose.project=${made.project}`]).stdout.trim(),
    anon: d(["volume", "inspect", made.anon]).status === 0 ? made.anon : "",
    tmp: existsSync(made.tmp) ? made.tmp : "",
  };
  assert.match(made.tmp, /bb-scope-tmp-/, "vacuity: the child made a temp folder through the scope");
  for (const [k, v] of Object.entries(left)) assert.equal(v, "", `${what}: ${k} left behind: ${v}`);
}
// A safety net for this file's own runs: whatever a child left (the assertion above failed) is removed.
function sweep(made) {
  if (!made) return;
  for (const f of [`label=bb.run=${made.run}`, `label=com.docker.compose.project=${made.project}`]) {
    const c = d(["ps", "-aq", "--filter", f]).stdout.trim().split("\n").filter(Boolean); if (c.length) d(["rm", "-fv", ...c]);
    const v = d(["volume", "ls", "-q", "--filter", f]).stdout.trim().split("\n").filter(Boolean); if (v.length) d(["volume", "rm", "-f", ...v]);
    const n = d(["network", "ls", "-q", "--filter", f]).stdout.trim().split("\n").filter(Boolean); if (n.length) d(["network", "rm", ...n]);
  }
  d(["volume", "rm", "-f", made.anon]);
  if (made.tmp) rmSync(made.tmp, { recursive: true, force: true });
}

for (const how of ["fails", "times out", "passes"]) {
  test(`a Docker test that ${how} leaves nothing: its containers, their anonymous volumes, its volumes, its network, its Compose project with every profile's volumes`, { skip, timeout: 240_000 }, () => {
    if (d(["image", "inspect", IMG]).status !== 0) assert.equal(d(["pull", "-q", IMG]).status, 0, `could not fetch ${IMG}`);
    const { work, file } = child(how);
    let made;
    try {
      const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], { encoding: "utf8", env: childEnv(work), timeout: 180_000 });
      assert.ok(existsSync(path.join(work, "made.json")), `vacuity: the child made its things\n${r.stdout}${r.stderr}`);
      made = JSON.parse(readFileSync(path.join(work, "made.json"), "utf8"));
      assert.equal(r.status === 0, how === "passes", `the child ${how}:\n${r.stdout.slice(-2000)}`);
      assertNothingLeft(made, how);
    } finally { sweep(made); rmSync(work, { recursive: true, force: true }); }
  });
}

for (const sig of ["SIGTERM", "SIGINT"]) {
  test(`a Docker test stopped by ${sig} leaves nothing`, { skip, timeout: 240_000 }, async () => {
    const { work, file } = child(`gets ${sig}`);
    let made;
    try {
      // The file run on its own (as the runner runs each file in its own process), so the signal
      // reaches the process that holds the scope.
      const p = spawn(process.execPath, [file], { env: childEnv(work), stdio: "ignore" });
      const gone = new Promise((r) => p.once("exit", (code, signal) => r(code ?? signal)));
      for (let i = 0; i < 600 && !existsSync(path.join(work, "made.json")); i++) await sleep(100);
      assert.ok(existsSync(path.join(work, "made.json")), "vacuity: the child made its things");
      made = JSON.parse(readFileSync(path.join(work, "made.json"), "utf8"));
      assert.notEqual(d(["ps", "-q", "--filter", `label=bb.run=${made.run}`]).stdout.trim(), "", "vacuity: its container runs");
      assert.ok(existsSync(path.join(made.tmp, "a-file")), "vacuity: its temp folder is there");
      p.kill(sig);
      const code = await Promise.race([gone, sleep(120_000).then(() => "still running")]);
      if (code === "still running") p.kill("SIGKILL");
      assert.equal(code, sig === "SIGTERM" ? 143 : 130, "it ends with the signal's code");
      assertNothingLeft(made, sig);
    } finally { sweep(made); rmSync(work, { recursive: true, force: true }); }
  });
}

// Task 107 item 11: a SIGKILL (or the out-of-memory killer) runs no clean-up at all. What it leaves must carry the
// run's labels, its Compose project's containers, volumes and network included, so ops/leftovers.sh can attribute
// it; before, the project carried only its name and stayed "not attributed" for ever.
test("a Docker test killed by SIGKILL leaves only what carries its labels: its Compose project's containers, volumes and network are found by bb.run", { skip, timeout: 240_000 }, async () => {
  const { work, file } = child("gets SIGKILL");
  let made;
  try {
    const p = spawn(process.execPath, [file], { env: childEnv(work), stdio: "ignore" });
    const gone = new Promise((r) => p.once("exit", (code, signal) => r(code ?? signal)));
    for (let i = 0; i < 600 && !existsSync(path.join(work, "made.json")); i++) await sleep(100);
    assert.ok(existsSync(path.join(work, "made.json")), "vacuity: the child made its things");
    made = JSON.parse(readFileSync(path.join(work, "made.json"), "utf8"));
    p.kill("SIGKILL");
    assert.equal(await gone, "SIGKILL");
    const by = (kind, f) => d([...kind, "--filter", f]).stdout.trim().split("\n").filter(Boolean).sort();
    for (const [what, kind] of [["containers", ["ps", "-aq", "--no-trunc"]], ["volumes", ["volume", "ls", "-q"]], ["networks", ["network", "ls", "-q", "--no-trunc"]]]) {
      const ofProject = by(kind, `label=com.docker.compose.project=${made.project}`);
      assert.ok(ofProject.length > 0, `vacuity: the killed run left its project's ${what}`);
      const ofRun = new Set(by(kind, `label=bb.run=${made.run}`)), ours = new Set(by(kind, "label=bb.made-by=scope-test"));
      for (const x of ofProject) assert.ok(ofRun.has(x) && ours.has(x), `${what}: ${x} of the killed project carries no bb.run / bb.made-by`);
    }
  } finally { sweep(made); rmSync(work, { recursive: true, force: true }); }
});

test("every test that registers a Compose project gives it the scope's labels (composeLabels)", () => {
  const files = readdirSync(here).filter((f) => f.endsWith(".test.mjs") && f !== "docker-scope.test.mjs");
  const registering = files.filter((f) => /\.project\(/.test(readFileSync(path.join(here, f), "utf8")));
  assert.ok(registering.length >= 1, "vacuity: the scan sees the backup test's project");
  for (const f of registering) assert.match(readFileSync(path.join(here, f), "utf8"), /\.composeLabels\(/, `${f} registers a Compose project without its labels`);
});

test("a scope removes only its own run: another run's container is left alone", { skip, timeout: 120_000 }, (t) => {
  const mine = dockerScope(null, "scope-test"), other = dockerScope(null, "scope-test");
  t.after(() => { mine.clean(); other.clean(); });
  for (const s of [mine, other]) assert.equal(d(["create", "--pull=never", ...s.labels, IMG, "true"]).status, 0);
  mine.clean();
  assert.deepEqual(mine.left().containers, []);
  assert.equal(other.left().containers.length, 1, "the other run's container is still there");
});

test("a scope registers only a test's own random project name, never a real one such as the pair's (fix round 1)", () => {
  const s = dockerScope(null, "scope-test");
  for (const bad of ["bb-throwaway", "bb-ci", "blackbranch", "other", "bbtest", "bbscope"]) assert.throws(() => s.project(bad), /not a test's own Compose project/, bad);
  for (const ok of ["bbtest1a2b3c", "bbscope12345"]) assert.equal(s.project(ok), ok);
});

test("an image is built with the image's own keys and never under a tag a real install uses (second review S3)", () => {
  const files = readdirSync(here).filter((f) => f.endsWith(".test.mjs") && f !== "docker-scope.test.mjs");
  let builds = 0;
  for (const f of files) {
    const src = readFileSync(path.join(here, f), "utf8");
    for (const m of src.matchAll(/\["build", [^\]\n]*/g)) {
      builds++;
      assert.ok(!m[0].includes("...scope.labels"), `${f}: a build carries the container labels (bb.made-by), which its containers would inherit`);
      assert.ok(/\.\.\.scope\.imageLabels/.test(m[0]), `${f}: a build without the image's own keys`);
      assert.ok(!/blackbranch\/[a-z-]+:local/.test(m[0]), `${f}: a build under a real install's tag`);
    }
  }
  assert.ok(builds >= 2, "vacuity: the scan sees the builds");
});

// ── pins: what the tests start, they start inside a scope, and they remove with -v ─────────────────
const RUNS_REAL = /spawnSync\("docker", \[\s*"(run|create)"|\b(d|dk|sh|run|must)\(\[?"(run|create)", "-d"|\["run", "-d"|"network", "create"|"volume", "create"/;
test("every install test file that starts a real container, volume or network uses the scope", () => {
  const files = readdirSync(here).filter((f) => f.endsWith(".test.mjs") && f !== "docker-scope.test.mjs");
  const starters = files.filter((f) => RUNS_REAL.test(readFileSync(path.join(here, f), "utf8")));
  assert.ok(starters.length >= 6, `vacuity: the scan sees the Docker tests (${starters.join(" ")})`);
  const without = starters.filter((f) => !/from "\.\/docker-scope\.mjs"/.test(readFileSync(path.join(here, f), "utf8")));
  assert.deepEqual(without, [], "these files start Docker things without the scope");
});
test("a container is removed with its anonymous volumes: no `rm -f` without -v in the Docker tests and the baseline gate", () => {
  const files = [...readdirSync(here).filter((f) => f.endsWith(".test.mjs") && f !== "docker-scope.test.mjs").map((f) => path.join(here, f)), path.join(root, "tools/check-baseline.mjs")].filter(existsSync);
  let seen = 0;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    seen += (src.match(/"rm", "-fv"/g) ?? []).length;
    assert.ok(!/[[(]\s*"rm", "-f"\s*[,\])]/.test(src), `${path.relative(root, f)}: rm -f leaves the container's anonymous volumes`);
  }
  assert.ok(seen >= 3, "vacuity: the scan sees the removals");
});
// The product's own removals (an install's server): the backup image (pgvector's) declares a VOLUME, so a
// backup or restore one-off removed without -v left an anonymous volume on the owner's disk each time; the
// node images declare none, and -v never touches a named volume (media, web-cache stay).
test("the host command and the rehearsal remove a container with its anonymous volumes (docker rm -fv)", () => {
  const files = ["blackbranch", "install.sh", "ci/release-candidate.sh", "migrate.sh", ...readdirSync(path.join(here, "backup")).filter((f) => f.endsWith(".sh")).map((f) => `backup/${f}`), ...readdirSync(path.join(here, "matrix")).filter((f) => f.endsWith(".sh")).map((f) => `matrix/${f}`)];
  let seen = 0;
  for (const f of files) {
    for (const l of readFileSync(path.join(here, f), "utf8").split("\n")) {
      if (/^\s*#/.test(l)) continue;
      for (const m of l.matchAll(/\bdocker\s+(?:container\s+)?rm\b((?:\s+-[a-z-]+)*)/g)) {
        seen++;
        assert.match(m[1], /\s-[a-z]*v|--volumes/, `${f}: ${l.trim()} keeps the container's anonymous volumes`);
      }
    }
  }
  assert.ok(seen >= 5, `vacuity: the scan sees the host command's removals (${seen})`);
});

test("vacuity: this file was read to its end", () => {
  assert.match(readFileSync(new URL(import.meta.url), "utf8").trimEnd(), /this file was read to its end[\s\S]*\}\);$/);
});
