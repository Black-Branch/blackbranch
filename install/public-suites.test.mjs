// tools/public-suites.sh runs the cut's web suite inside the memory cap the repo's rule names
// (`systemd-run --user --scope -p MemoryMax=8G`) where a user scope can be made, and as it is where it
// cannot (a CI runner, a container) — detected, never assumed. An uncapped web suite once took the
// owner's editor down (out of memory). A caller that already holds the run under a cap of 8G or less
// is left alone: a new user scope is a sibling of the caller's, outside its cap, not inside it.
// Every systemd-run and npm here is a stand-in; nothing real is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "..", "tools", "public-suites.sh");

// A tree whose web suite is a stand-in npm, a stand-in systemd-run, and a stand-in cgroup.
function scratch({ systemdRun = "works", cap = "max", parentCap = "max" } = {}) {
  const d = mkdtempSync(path.join(tmpdir(), "bb-suites-"));
  const tree = path.join(d, "tree"), bin = path.join(d, "bin"), cg = path.join(d, "cgroup");
  mkdirSync(path.join(tree, "web", "node_modules"), { recursive: true });
  mkdirSync(bin);
  const log = path.join(d, "calls");
  // npm says whether it runs inside the stand-in scope (the stand-in sets IN_SCOPE).
  writeFileSync(path.join(bin, "npm"), `#!/usr/bin/env bash\necho "npm $* in_scope=\${IN_SCOPE:-no}" >> "${log}"\n`, { mode: 0o755 });
  if (systemdRun !== "absent") {
    writeFileSync(path.join(bin, "systemd-run"), `#!/usr/bin/env bash
echo "systemd-run $*" >> "${log}"
${systemdRun === "fails" ? 'echo "Failed to connect to bus: No medium found" >&2; exit 1' : ""}
while [ $# -gt 0 ]; do case "$1" in -p) shift 2 ;; -*) shift ;; *) break ;; esac; done
IN_SCOPE=yes exec "$@"
`, { mode: 0o755 });
  }
  // The process's cgroup and its parent, each with its memory.max.
  mkdirSync(path.join(cg, "user.slice", "run-test.scope"), { recursive: true });
  writeFileSync(path.join(cg, "user.slice", "memory.max"), `${parentCap}\n`);
  writeFileSync(path.join(cg, "user.slice", "run-test.scope", "memory.max"), `${cap}\n`);
  writeFileSync(path.join(d, "self-cgroup"), "0::/user.slice/run-test.scope\n");
  return { d, tree, bin, cg, log };
}

function run(s, { path: PATH } = {}) {
  const r = spawnSync("/usr/bin/bash", [script, s.tree, "web"], {
    encoding: "utf8",
    env: { PATH: PATH ?? `${s.bin}:/usr/bin:/bin`, HOME: s.d, PUBLIC_SUITES_CGROUP_ROOT: s.cg, PUBLIC_SUITES_SELF_CGROUP: path.join(s.d, "self-cgroup") },
    timeout: 30_000,
  });
  const calls = existsSync(s.log) ? readFileSync(s.log, "utf8").trim().split("\n") : [];
  return { ...r, calls, out: `${r.stdout}${r.stderr}` };
}

test("public-suites: where a user scope can be made, the web suite runs inside MemoryMax=8G", () => {
  const s = scratch();
  try {
    const r = run(s);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.calls.includes("npm test in_scope=yes"), `the web suite ran inside the scope:\n${r.calls.join("\n")}`);
    assert.ok(r.calls.some((c) => /^systemd-run --user --scope -p MemoryMax=8G .*npm test$/.test(c)), `the scope carries the cap:\n${r.calls.join("\n")}`);
    assert.match(r.out, /memory cap 8G/, "the run says it is capped");
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

test("public-suites: a parent cap bigger than 8G still gets the 8G scope", () => {
  const s = scratch({ parentCap: String(32 * 1024 ** 3) });
  try {
    const r = run(s);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.calls.includes("npm test in_scope=yes"), r.calls.join("\n"));
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

test("public-suites: where systemd-run cannot make a user scope (a CI runner, a container), the web suite runs as it is and says why", () => {
  const s = scratch({ systemdRun: "fails" });
  try {
    const r = run(s);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.calls.includes("npm test in_scope=no"), `the suite ran plain:\n${r.calls.join("\n")}`);
    assert.equal(r.calls.filter((c) => c.startsWith("systemd-run")).length, 1, "one probe, no second try");
    assert.match(r.out, /no memory cap: systemd-run --user cannot make a scope here/);
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

test("public-suites: with no systemd-run at all, the web suite runs as it is and says why", () => {
  const s = scratch({ systemdRun: "absent" });
  // Only what the script needs, so no real systemd-run is reachable.
  const only = path.join(s.d, "only");
  mkdirSync(only);
  for (const c of ["bash", "sed", "timeout"]) symlinkSync(`/usr/bin/${c}`, path.join(only, c));
  symlinkSync(path.join(s.bin, "npm"), path.join(only, "npm"));
  try {
    const r = run(s, { path: only });
    assert.equal(r.status, 0, r.out);
    assert.ok(r.calls.includes("npm test in_scope=no"), r.calls.join("\n"));
    assert.match(r.out, /no memory cap: systemd-run --user cannot make a scope here/);
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

test("public-suites: a caller that already holds the run under a cap of 8G or less is not escaped — no new scope", () => {
  for (const [cap, parentCap] of [[String(8 * 1024 ** 3), "max"], ["max", String(4 * 1024 ** 3)]]) {
    const s = scratch({ cap, parentCap });
    try {
      const r = run(s);
      assert.equal(r.status, 0, r.out);
      assert.ok(r.calls.includes("npm test in_scope=no"), r.calls.join("\n"));
      assert.equal(r.calls.filter((c) => c.startsWith("systemd-run")).length, 0, `no scope is made (cap ${cap}, parent ${parentCap})`);
      assert.match(r.out, /already under a memory cap/);
    } finally { rmSync(s.d, { recursive: true, force: true }); }
  }
});

test("public-suites: a failing web suite inside the scope still fails the run", () => {
  const s = scratch();
  writeFileSync(path.join(s.bin, "npm"), `#!/usr/bin/env bash\necho "npm $* in_scope=\${IN_SCOPE:-no}" >> "${s.log}"\nexit 3\n`, { mode: 0o755 });
  try {
    const r = run(s);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /failed: web/);
  } finally { rmSync(s.d, { recursive: true, force: true }); }
});

// Vacuity: the script still runs the web suite through the one cap function.
test("public-suites: the web case is the one that goes through the cap", () => {
  const src = readFileSync(script, "utf8");
  assert.match(src, /\n {4}web\)\n[^\n]*with_memory_cap npm test/);
  assert.equal((src.match(/with_memory_cap /g) ?? []).length, 1, "only the web suite is capped");
});
