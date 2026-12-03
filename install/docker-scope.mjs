// Shared by the tests that start real Docker things. Not a test file.
//
// Task 106: a test that starts a container, a volume, a network, an image or a Compose project removes
// exactly what it started, on EVERY way out: pass, fail, a test timeout, Ctrl-C, a TERM from the runner.
// Measured on the builders' machine (2026-11-20/23): 1,380 anonymous volumes (94 GB) left by
// `docker rm -f` of `--rm` containers (Docker keeps a removed container's anonymous volumes unless
// `-v` is given, even with `--rm`), 271 `bbtest*_backup-cache` volumes (a Compose `down -v` run with
// no profile skips the volumes only a profiled service uses), and whole projects left by runs that
// were killed before their `finally`.
//
// So: everything a scope starts carries two labels, `bb.made-by=<tool>` (what a clean-up tool can
// attribute it by) and `bb.run=<this run>`, and the clean-up removes by THIS run's label and by the
// exact Compose project names the test registered — never a prune, never anything of another run.
// Containers go with `rm -fv` (their anonymous volumes with them). The clean-up runs from the test's
// own `after` hook, from process exit, and on SIGINT / SIGTERM / SIGHUP (then the process ends with
// the signal's code). A SIGKILL cannot be caught: what is left carries the two labels, a Compose project's
// containers, volumes and networks too (composeLabels writes them into an override file beside the project's
// own compose files; the product's compose.yaml carries none), so ops/leftovers.sh finds it by them.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const MADE_BY = "bb.made-by";
export const RUN = "bb.run";
// An image's own keys: Docker merges an image's labels into every container made from it, so an image must
// never carry bb.made-by (a person's container from it would look like ours).
export const IMAGE_MADE_BY = "bb.image-made-by";
export const IMAGE_RUN = "bb.image-run";

const d = (args) => spawnSync("docker", args, { encoding: "utf8", timeout: 120_000 });
const ids = (args) => (d(args).stdout ?? "").split("\n").map((s) => s.trim()).filter(Boolean);

const SCOPES = new Set();
let hooked = false;
function hookProcess() {
  if (hooked) return;
  hooked = true;
  process.once("exit", () => { for (const s of SCOPES) s.clean(); });
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.once(sig, () => { for (const s of SCOPES) s.clean(); process.exit(code); });
  }
}

/** A scope for one test (or one file): `t` (a node:test context, optional) gets the clean-up as its
 *  `after` hook; `tool` names what made the things (the bb.made-by value). */
export function dockerScope(t, tool = "install-tests") {
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(tool)) throw new Error(`dockerScope: tool must be a short lower-case name: ${tool}`);
  const run = `${tool}-${process.pid}-${randomBytes(4).toString("hex")}`;
  const projects = new Set();
  const dirs = new Set();
  let cleaned = false;
  const scope = {
    run,
    tool,
    /** The label arguments for `docker run`, `create`, `volume create`, `network create` (never `build`). */
    labels: ["--label", `${MADE_BY}=${tool}`, "--label", `${RUN}=${run}`],
    /** The label arguments for `docker build`: the image's own keys. Build under a tag of this run, never a real one. */
    imageLabels: ["--label", `${IMAGE_MADE_BY}=${tool}`, "--label", `${IMAGE_RUN}=${run}`],
    /** A Compose project this test starts: removed by its own project label (every profile's volumes too). */
    project(name) {
      // A test's own random name only (bbtest<hex>, bbscope<pid>): never a real project such as the pair's,
      // whose volumes clean() would then remove.
      if (!/^bb[a-z]+[0-9a-f]{3,}$/.test(name)) throw new Error(`dockerScope: not a test's own Compose project name: ${name}`);
      projects.add(name); cleaned = false; return name;
    },
    /** The two labels on every service, volume and network of a Compose project (every profile's): an override
     *  file written into <dir>, to add after the project's own <files> (`-f`, or COMPOSE_FILE joined with ":").
     *  `env` is what compose reads its variables from (the project's own .env in <dir> is read as usual). */
    composeLabels(dir, files, env = process.env) {
      const r = spawnSync("docker", ["compose", "--project-directory", dir, ...files.flatMap((f) => ["-f", f]), "--profile", "*", "config", "--format", "json"],
        { encoding: "utf8", env, timeout: 120_000 });
      if (r.status !== 0) throw new Error(`dockerScope: compose config failed: ${r.stderr}`);
      const c = JSON.parse(r.stdout);
      const labels = { [MADE_BY]: tool, [RUN]: run };
      const each = (o) => Object.fromEntries(Object.keys(o ?? {}).map((k) => [k, { labels }]));
      const file = path.join(dir, "compose.bb-scope.yaml");
      writeFileSync(file, `${JSON.stringify({ services: each(c.services), volumes: each(c.volumes), networks: each(c.networks) }, null, 2)}\n`);
      cleaned = false;
      return file;
    },
    /** A temp folder of this run (what the test mounts into its containers): removed with everything else, so an
     *  interrupted run leaves none. A test's own `after` hook does not run on a signal; the clean-up does. */
    tmp(prefix) {
      const dir = mkdtempSync(path.join(tmpdir(), prefix));
      dirs.add(dir);
      return dir;
    },
    /** What is still there of this scope (for the tests of this file and for a test's own assertions). */
    left() {
      const by = [`label=${RUN}=${run}`, ...[...projects].map((p) => `label=com.docker.compose.project=${p}`)];
      const out = { containers: [], volumes: [], networks: [], images: [] };
      for (const f of by) {
        out.containers.push(...ids(["ps", "-aq", "--no-trunc", "--filter", f]));
        out.volumes.push(...ids(["volume", "ls", "-q", "--filter", f]));
        out.networks.push(...ids(["network", "ls", "-q", "--no-trunc", "--filter", f]));
        out.images.push(...ids(["images", "-q", "--no-trunc", "--filter", f === `label=${RUN}=${run}` ? `label=${IMAGE_RUN}=${run}` : f]));
      }
      for (const k of Object.keys(out)) out[k] = [...new Set(out[k])];
      return out;
    },
    /** Removes everything of this run and of its projects. Safe to call more than once. */
    clean() {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
      dirs.clear();
      if (cleaned) return;
      const l = scope.left();
      // Anonymous volumes go with their container (-v); a named one after every container that used it.
      if (l.containers.length) d(["rm", "-fv", ...l.containers]);
      if (l.volumes.length) d(["volume", "rm", "-f", ...l.volumes]);
      if (l.networks.length) d(["network", "rm", ...l.networks]);
      if (l.images.length) d(["image", "rm", "-f", ...l.images]);
      cleaned = true;
    },
  };
  // A thing started after a clean (a second step of the same test) is cleaned again at the end.
  const start = scope.labels;
  Object.defineProperty(scope, "labels", { get() { cleaned = false; return start; } });
  SCOPES.add(scope);
  hookProcess();
  if (t?.after) t.after(() => scope.clean());
  return scope;
}
