// Task 106: a test leaves no temp folder behind. /tmp is memory on the builders' machine (tmpfs), and one
// day's runs left 170 scratch homes and 90 release work folders there. Run: node --test install/
//   · a scratch home (scratch-home.mjs renderHome / fakeHome) is removed when its file's tests end, also
//     when the test that made it fails;
//   · tools/release.mjs removes its work folder when it stops on an error inside its work (its die()
//     ends the process, past the finally that removed it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const root = path.join(here, "..");
const childEnv = (extra) => { const e = { ...process.env, ...extra }; delete e.NODE_TEST_CONTEXT; return e; };

test("a scratch home is removed when its file's tests end, also when the test that made it fails", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-temp-"));
  try {
    writeFileSync(path.join(work, "child.test.mjs"), `import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { renderHome, fakeHome } from ${JSON.stringify(pathToFileURL(path.join(here, "scratch-home.mjs")).href)};
test("makes two homes, then fails", () => {
  writeFileSync(process.env.OUT, JSON.stringify([renderHome(), fakeHome()]));
  throw new Error("on purpose");
});
`);
    const out = path.join(work, "homes.json");
    const r = spawnSync(process.execPath, ["--test", path.join(work, "child.test.mjs")], { encoding: "utf8", env: childEnv({ OUT: out }), timeout: 60_000 });
    assert.notEqual(r.status, 0, "vacuity: the child failed");
    const homes = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(homes.length, 2);
    for (const h of homes) assert.equal(existsSync(h), false, `left behind: ${h}`);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("tools/release.mjs removes its work folder when it stops on an error inside its work", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "bb-temp-"));
  try {
    // A digests table that names no image: cut stops after it has staged the tree (before it opens the key).
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(path.join(tmp, "k.pem"), privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    writeFileSync(path.join(tmp, "d.json"), "{}");
    const scratch = path.join(tmp, "t"); spawnSync("mkdir", [scratch]);
    const r = spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), "cut", "--version", "9.9.9", "--channel", "beta",
      "--key", path.join(tmp, "k.pem"), "--out", path.join(tmp, "out"), "--tree", root, "--digests", path.join(tmp, "d.json")],
    { encoding: "utf8", env: childEnv({ TMPDIR: scratch }), timeout: 120_000 });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--digests has no sha256 for /, "vacuity: it stopped inside its work");
    assert.deepEqual(readdirSync(scratch), [], "its work folder is gone");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("vacuity: this file was read to its end", () => {
  assert.match(readFileSync(new URL(import.meta.url), "utf8").trimEnd(), /this file was read to its end[\s\S]*\}\);$/);
});
