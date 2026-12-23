// The install suite split into shards, so CI can run them side by side (as one job the suite took 27
// of its 30 minutes on 2026-12-06).
//
//   node tools/install-shards.mjs <n> <of> [dir]   → the test files of shard n (1-based), one per line
//
// Called by tools/public-suites.sh (`install:<n>/<of>`), which the CI workflow runs once per shard.
//
// The files are what `node --test install/` itself runs: Node turns a directory into the glob below
// (its kDefaultPattern, node_modules excluded), so a new test file lands in a shard with no list to
// edit. Each file goes, heaviest first, into the lightest shard (the lowest number on a tie): the
// same files give the same split on every run. A local run needs none of this: `node --test install/`.
// Pinned, through its caller, by install/public-suites.test.mjs.

import { globSync } from "node:fs";
import { join } from "node:path";

/** Node's own expansion of a directory argument to `node --test` (lib/internal/test_runner/utils.js). */
export const PATTERN = "**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs,ts,mts,cts}";

/** Seconds per file, from run 47643283486 (2026-12-06, 1afc4f1f): the sum of each file's top-level test
 *  durations in the `install` job's log, files of about 30 s and more. Every other file weighs DEFAULT
 *  (those files' mean, ~5.6 s, plus the ~2.4 s each file spent outside its tests). A stale number only
 *  makes the split less even; it never drops a file. */
export const SECONDS = {
  "update-2.test.mjs": 166,
  "update-3.test.mjs": 153,
  "update-4.test.mjs": 142,
  "update-1.test.mjs": 117,
  "backup.test.mjs": 90,
  "images.test.mjs": 81,
  "anon-volumes.test.mjs": 73,
  "ooye-forum.test.mjs": 72,
  "bundle.test.mjs": 69,
  "docker-scope.test.mjs": 52,
  "community-service.test.mjs": 49,
  "matrix.test.mjs": 48,
  "service-account-docker.test.mjs": 44,
  "service-account.test.mjs": 43,
  "ooye-registration.test.mjs": 35,
  "reconcile.test.mjs": 31,
};
export const DEFAULT = 8;

/** @param {string} dir @returns {string[]} the test files under dir, relative to it, sorted */
export function testFiles(dir) {
  return globSync(PATTERN, { cwd: dir, exclude: (name) => name === "node_modules" })
    .map((f) => f.split("\\").join("/"))
    .sort();
}

/** @param {string[]} files @param {number} of @returns {string[][]} of shards, each sorted */
export function split(files, of) {
  const shards = Array.from({ length: of }, () => ({ files: [], load: 0 }));
  const weight = (f) => SECONDS[f] ?? DEFAULT;
  const order = [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const f of order) {
    const lightest = shards.reduce((min, s) => (s.load < min.load ? s : min));
    lightest.files.push(f);
    lightest.load += weight(f);
  }
  return shards.map((s) => s.files.sort());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [n, of] = process.argv.slice(2, 4).map(Number);
  const dir = process.argv[4] ?? "install";
  if (!Number.isInteger(of) || of < 1 || !Number.isInteger(n) || n < 1 || n > of) {
    process.stderr.write("usage: install-shards.mjs <n> <of> [dir]   (1 <= n <= of)\n");
    process.exit(2);
  }
  const files = testFiles(dir);
  // ci.yml reads the list one name per line and node reads each name as a pattern: a name with a line
  // break, other whitespace or a glob character could be dropped or changed with the run still green.
  // Refuse it, by name.
  const unsafe = files.filter((f) => /[\s[\]*?{}]/.test(f));
  if (unsafe.length > 0) {
    process.stderr.write(`install-shards: a test file name the shell would split or expand: ${unsafe.map((f) => `"${join(dir, f)}"`).join(", ")}\n`);
    process.exit(1);
  }
  const mine = split(files, of)[n - 1];
  // An empty shard would hand `node --test` no file, and it would run every test file under the
  // checkout instead: refuse.
  if (mine.length === 0) {
    process.stderr.write(`install-shards: shard ${n} of ${of} is empty (${files.length} test files under ${dir})\n`);
    process.exit(1);
  }
  process.stdout.write(mine.map((f) => join(dir, f)).join("\n") + "\n");
}
