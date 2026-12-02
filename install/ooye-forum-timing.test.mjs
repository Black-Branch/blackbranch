// The relay's deadlines and waits (install/ooye/forum.js TIMING): the production values are pinned
// here, and a test run may shrink them — through BB_FORUM_TIMING, read once at start, honoured only
// when Discord itself is a loopback stand-in — so no test ever sleeps on a production timeout
// (CI run 43140678853 timed out waiting out 15 s Discord deadlines, one after another).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const FORUM = path.join(import.meta.dirname, "ooye", "forum.js");
/** forum.js's TIMING as a fresh process with this environment reads it. */
const timingWith = (env) => JSON.parse(execFileSync(process.execPath, ["-e", `process.stdout.write(JSON.stringify(require(${JSON.stringify(FORUM)}).TIMING))`],
  { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" }));

const PRODUCTION = { restMs: 15_000, matrixMs: 15_000, saveMs: 1000, stableMs: 60_000, readyMs: 30_000, backoffMs: 1000, backoffMaxMs: 60_000, uploadBytesPerS: 262_144, messageKeepMs: 108_000_000, siteWaitMs: 60_000 };

test("timing: the production values, with no override", () => {
  assert.deepEqual(timingWith({}), PRODUCTION);
});

test("timing: an override is honoured only against a loopback Discord, and only downward", () => {
  const short = { restMs: 300, matrixMs: 300, saveMs: 50, backoffMs: 20 };
  // Against the real Discord (no stand-in): ignored.
  assert.deepEqual(timingWith({ BB_FORUM_TIMING: JSON.stringify(short) }), PRODUCTION);
  // Against a loopback stand-in: honoured.
  assert.deepEqual(timingWith({ BB_FORUM_TIMING: JSON.stringify(short), BB_DISCORD_API: "http://127.0.0.1:9" }), { ...PRODUCTION, ...short });
  // Never longer than production, and nonsense ignored.
  assert.deepEqual(timingWith({ BB_FORUM_TIMING: JSON.stringify({ restMs: 999_999, saveMs: -1, readyMs: "x" }), BB_DISCORD_API: "http://127.0.0.1:9" }), PRODUCTION);
  assert.deepEqual(timingWith({ BB_FORUM_TIMING: "{not json", BB_DISCORD_API: "http://127.0.0.1:9" }), PRODUCTION);
});

test("timing: every deadline and wait in forum.js is read from TIMING (none left as a literal)", () => {
  const src = readFileSync(FORUM, "utf8");
  for (const name of ["REST_MS", "MATRIX_MS", "SAVE_MS", "STABLE_MS", "READY_MS"]) {
    assert.match(src, new RegExp(`const ${name} = TIMING\\.`), name);
  }
  assert.match(src, /let backoff = TIMING\.backoffMs/);
  assert.match(src, /backoff = Math\.min\(backoff \* 2, TIMING\.backoffMaxMs\)/);
  assert.doesNotMatch(src, /backoff = 1000\b/, "no reset to a literal second");
});

// Vacuity anchor (END of the file): the scanned file is the relay itself.
test("vacuity: forum.js is whole", () => {
  const src = readFileSync(FORUM, "utf8");
  assert.ok(src.length > 20_000 && src.includes("function createForumRelay"));
});
