// The environment-name gate (tools/check-env-names.mjs), against fixtures and the real tree: a
// package's code reads only names an install can set, or names listed with why not.
// `.test.mjs`: it imports an ES module, and the deploy copies `*.js` (orphan-gate.test.mjs).
//
// Run: node --test env-names-gate.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { checkEnvNames, envReads, passedNames, serviceEnv, NOT_SETTINGS, COMPUTED } from "../tools/check-env-names.mjs";
import { REPO } from "../tools/check-owner-seam.mjs";

/** The gate over one made-up stream-api file. */
const gate = (text, { path = "stream-api/x.js", notSettings = {}, computed = {} } = {}) =>
  checkEnvNames({ pkg: "stream-api", files: { "stream-api": [{ path, text }] }, passed: new Set(["SITE_NAME"]), notSettings, computed });

test("a made-up name is red, in every spelling", () => {
  for (const text of [
    "const a = process.env.MADE_UP_NAME || 5;", "const a = process.env?.MADE_UP_NAME;",
    "const a = process.env['MADE_UP_NAME'];", 'const a = process.env["MADE_UP_NAME"];', "const a = process.env[`MADE_UP_NAME`];",
    "function f(env = process.env) { return env.MADE_UP_NAME; }", "const a = env['MADE_UP_NAME'];",
    "const { SITE_NAME, MADE_UP_NAME: a = '5' } = process.env;",
  ]) {
    assert.deepEqual(gate(text), ["stream-api/x.js reads MADE_UP_NAME, which no install can set"], text);
  }
});

test("a computed read is red until its file is listed", () => {
  for (const text of ["const a = process.env[name];", "const a = env[k];", "const a = process.env[`BB_${x}`];", "const { ...all } = process.env;"]) {
    assert.deepEqual(gate(text), ["stream-api/x.js reads the environment by a computed name"], text);
    assert.deepEqual(gate(text, { computed: { "stream-api/x.js": "why" } }), [], text);
  }
});

test("an entry nothing reads any more is red, in both lists", () => {
  assert.deepEqual(gate("process.env.MADE_UP_NAME", { notSettings: { MADE_UP_NAME: "why", GONE_NAME: "why" } }), ["NOT_SETTINGS lists GONE_NAME, which nothing reads"]);
  assert.deepEqual(gate("process.env.SITE_NAME", { computed: { "stream-api/x.js": "why" } }), ["COMPUTED lists stream-api/x.js, which reads no computed name"]);
});

test("what is no read: a comment, another object's env, a settable name, a test, the owner's folder, a script", () => {
  for (const text of ["// process.env.MADE_UP_NAME", "/* env.MADE_UP_NAME */", "const a = entry.env[0];", "const a = sheet.env.MADE_UP_NAME;", "process.env.SITE_NAME"]) {
    assert.deepEqual(gate(text), [], text);
  }
  for (const path of ["stream-api/x.test.js", "stream-api/testlib/x.js", "stream-api/owner/x.js", "web/app/(owner)/x.ts", "web/scripts/x.mjs"]) {
    assert.deepEqual(gate("process.env.MADE_UP_NAME", { path }), [], path);
  }
  assert.deepEqual(envReads("const a = 1;"), { names: [], computed: false });
});

test("compose.yaml: a service's own keys and the shared block it merges, never another service's", () => {
  const yaml = "x-shared: &shared\n  SHARED_NAME: a\n\nservices:\n  one:\n    environment:\n      <<: *shared\n      # NOT_THIS: x\n      ONE_NAME: b\n  two:\n    environment:\n      TWO_NAME: c\n";
  assert.deepEqual(serviceEnv(yaml, "one").sort(), ["ONE_NAME", "SHARED_NAME"]);
  assert.deepEqual(serviceEnv(yaml, "two"), ["TWO_NAME"]);
  const web = passedNames("web");
  assert.ok(web.has("NODE_ENV") && web.has("SITE_NAME") && web.has("BB_DOMAIN"));
  assert.ok(!web.has("TTS_TMP_DIR"), "stream-api's alone");
});

test("the real tree is green in every package, and every entry says why", () => {
  for (const pkg of ["web", "stream-api", "stream-ingest"]) {
    assert.match(execFileSync(process.execPath, [join(REPO, "tools", "check-env-names.mjs"), pkg], { encoding: "utf8" }), /every name settable or listed/);
  }
  for (const [k, why] of Object.entries({ ...NOT_SETTINGS, ...COMPUTED })) assert.ok(why.length > 10, `${k}: say why`);
});
