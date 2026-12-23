#!/usr/bin/env node
// The web suite: `npm test` runs this inside tools/tmp-guard.mjs.
//
//   node scripts/run-tests.mjs "<glob>"…        e.g. "app/**/*.test.ts" "scripts/**/*.test.mjs"
//
// It is `node --test` on the same files, with two differences in HOW they are run, none in what:
//
// 1. Test files run side by side, at least two at a time. Node's own default is one fewer than the
//    machine's cores: on GitHub's runner for a private repository (two cores) that is ONE, and the
//    web job ran its 1,231 files one after another for 23 minutes while a core sat idle; the tests
//    themselves took about 7 of them (run 48883500991, 2026-12-11). Where there are more cores the
//    number is Node's own.
// 2. The files that use the throwaway database run first, one at a time, as they always have. Some of
//    them empty whole tables between their tests (site.community_rooms, site.pinned_messages …), so
//    two of them at once against one database could see each other's rows. A file is one of them when
//    it names SQL_PARSE_DATABASE_URL — the only way a web test reaches that database: no other web
//    file reads the variable, and this script refuses to run if one starts to. With no database the
//    split is not needed (those files skip) and everything runs in one pass.
// 3. Node's compile cache is on, in node_modules/.cache/node-compile-cache (never the temp folder,
//    which tmp-guard.mjs empties and checks): each test file is a process of its own, and each one
//    compiled the same modules again. Only how fast code loads changes, never what runs.
//
// Measured on the sample of every fourth file, on two threads of one core as GitHub's runner has
// (2026-12-11): see the commit that added this file.
import { spawn } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";

const VAR = "SQL_PARSE_DATABASE_URL";
const WEB = path.join(import.meta.dirname, "..");
const patterns = process.argv.slice(2);
if (patterns.length === 0) {
  console.error('usage: node scripts/run-tests.mjs "<glob>"…');
  process.exit(2);
}

const isTest = (f) => /\.test\.(ts|mjs)$/.test(f);
const files = [...new Set(patterns.flatMap((p) => globSync(p, { cwd: WEB })))].sort();
if (files.length === 0) {
  // Never hand node no file: it would run every test it can find instead.
  console.error(`run-tests: no test file matches ${patterns.join(" ")}`);
  process.exit(2);
}

// The rule the split rests on: only a test file reads the database's address.
const readers = globSync(["app/**/*.{ts,tsx,mjs,js}", "lib/**/*.{ts,tsx,mjs,js}", "scripts/**/*.{ts,mjs,js}"], { cwd: WEB })
  .filter((f) => !isTest(f) && f !== "scripts/run-tests.mjs")
  .filter((f) => /process\.env(\.|\[["'`])SQL_PARSE_DATABASE_URL/.test(readFileSync(path.join(WEB, f), "utf8")));
if (readers.length) {
  console.error(`run-tests: ${readers.join(", ")} read${readers.length === 1 ? "s" : ""} ${VAR}; only a test file may,`
    + " or the database files can no longer be told apart and run one at a time");
  process.exit(2);
}

const concurrency = Math.max(2, availableParallelism() - 1);
const env = { ...process.env, NODE_COMPILE_CACHE: path.join(WEB, "node_modules", ".cache", "node-compile-cache") };
delete env.NODE_DISABLE_COMPILE_CACHE;
const usesDb = (f) => readFileSync(path.join(WEB, f), "utf8").includes(VAR);
const db = process.env[VAR] ? files.filter(usesDb) : [];
const rest = files.filter((f) => !db.includes(f));

// A stop reaches the pass that is running (tmp-guard.mjs signals only its own child, this script).
let running = null;
let stopped = false;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { stopped = true; running?.kill(sig); });

// `node --test` reads every argument as a pattern: app/api/matrix/media/[...path]/ is a character
// class there, matches nothing, and its files would silently not run. Each special character is
// written as a class of its own ([[] is "[").
const literal = (f) => f.replace(/[[\]*?{}()!+@]/g, "[$&]");

/** One `node --test` pass; resolves to its status (a signal counts as a failure). */
function pass(list, n) {
  return new Promise((resolve) => {
    running = spawn(process.execPath, ["--test", `--test-concurrency=${n}`, ...list.map(literal)], { cwd: WEB, stdio: "inherit", env });
    running.on("error", (e) => { console.error(`run-tests: ${e.message}`); resolve(1); });
    running.on("exit", (code) => { running = null; resolve(code ?? 1); });
  });
}

let failed = false;
if (db.length) {
  console.log(`run-tests: ${db.length} file(s) using the throwaway database, one at a time`);
  if ((await pass(db, 1)) !== 0) failed = true;
}
if (rest.length && !stopped) {
  console.log(`run-tests: ${rest.length} file(s), ${concurrency} at a time`);
  if ((await pass(rest, concurrency)) !== 0) failed = true;
}
process.exit(failed || stopped ? 1 : 0);
