#!/usr/bin/env node
// A test run leaves nothing in the machine's temp folder: every suite runs through this.
//
//   node tools/tmp-guard.mjs <command> [args…]        e.g. node ../tools/tmp-guard.mjs node --test
//
// The command runs with TMPDIR (and TMP, TEMP) pointed at a fresh folder of its own. When it ends,
// however it ends — a pass, a failure, Ctrl-C, a SIGTERM — the folder is listed and removed. Anything
// left in it fails the run, named, even when every test passed. A run killed outright (SIGKILL, the
// memory cap) cannot clean up after itself: the next run removes the folder of any run whose process
// is gone. Why: on 2026-12-01 leaked test folders filled /tmp on the owner's machine and broke every
// shell; tests must not leave temp folders.
//
// NODE_DISABLE_COMPILE_CACHE: tsc and eslint, which some tests start, turn on Node's compile cache in
// the temp folder; it is a cache, not a leftover, and off for the run it is never written.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import path from "node:path";

const PREFIX = "bb-test-run-";
const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error("usage: node tools/tmp-guard.mjs <command> [args…]");
  process.exit(2);
}

const base = tmpdir();
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};
// A folder left by a run that was killed outright: its process is gone.
for (const name of readdirSync(base)) {
  const m = name.startsWith(PREFIX) && /^(\d+)-/.exec(name.slice(PREFIX.length));
  if (!m || alive(Number(m[1]))) continue;
  // One that cannot be removed (root-owned files a Docker test wrote, another user's run) must not stop
  // every later suite on the machine: say so and go on.
  try { rmSync(path.join(base, name), { recursive: true, force: true }); } catch (e) {
    console.error(`tmp-guard: a folder left by a killed run could not be removed: ${path.join(base, name)}: ${e.message}`);
  }
}

const dir = mkdtempSync(path.join(base, `${PREFIX}${process.pid}-`));
// The suite runs with the file mode mask a server runs with (022), never the one of the shell that
// started it: a shell with 002 made the install tests' stand-in folders group-writable, which the host
// command rightly refuses, and 78 tests failed on that machine alone.
process.umask(0o022);
const child = spawn(cmd, args, {
  stdio: "inherit",
  env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, NODE_DISABLE_COMPILE_CACHE: "1" },
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));

/** What the run left: each top-level entry, a folder with a trailing "/". */
function leftovers() {
  return readdirSync(dir).map((n) => {
    try { return statSync(path.join(dir, n)).isDirectory() ? `${n}/` : n; } catch { return n; }
  });
}

let done = false;
function finish(code, signal) {
  if (done) return;
  done = true;
  let failed = false;
  const left = leftovers();
  if (left.length) {
    failed = true;
    console.error(`\ntmp-guard: the run left ${left.length} thing(s) in its temp folder — a test must remove what it makes:`);
    for (const n of left.slice(0, 50)) console.error(`  ${n}`);
    if (left.length > 50) console.error(`  … and ${left.length - 50} more`);
  }
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    failed = true;
    console.error(`tmp-guard: could not remove ${dir}: ${e.message}`);
  }
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
    // Node ignores some signals (SIGPIPE, SIGXFSZ) and reads SIGUSR1 as "start the debugger": a suite
    // that died of one must never come out as a pass.
    process.exit(128 + (osConstants.signals[signal] ?? 1));
  }
  process.exit(code || (failed ? 1 : 0));
}

child.on("error", (e) => {
  console.error(`tmp-guard: cannot start ${cmd}: ${e.message}`);
  finish(127, null);
});
child.on("exit", finish);
