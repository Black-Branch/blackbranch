// An update refuses to start a release whose install/.env.example names a key the box's .env lacks,
// or that lacks one the box holds (env_shape_problems, run on the migrated copy of .env). So every key
// a release adds to, renames in or drops from .env.example needs an .env migration, or every box on
// the release before it refuses the update. 0.1.0-preview.10 nearly shipped CAPTIONS_INGEST_TOKEN
// without one: nothing in the suite compared .env.example with what an installed box holds.
// Run: node --test install/
//
// The guard: a box's .env as the last PUBLISHED release wrote it (install/migrations/published.keys:
// its keys and its BB_ENV_VERSION), run through this tree's migrations by the real runner, must pass
// the real check, both lifted out of blackbranch as community-service.test.mjs lifts the runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const read = (rel) => readFileSync(path.join(here, rel), "utf8");
const LIFT = `. <(sed -n '/^env_migrations() {/,/^}/p;/^env_shape_problems() {/,/^}/p;/^env_keys() {/p;/^env_get() {/,/^}/p;/^env_quote() {/p;/^replace_file() {/,/^}/p;/^env_set() {/,/^}/p;/^env_file_get() {/p;/^env_file_set() {/p' "$1")`;
const bash = (script, envFile) => spawnSync("bash", ["-c", `${LIFT} && ${script}`, "_", path.join(here, "blackbranch"), root, envFile],
  { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
const migrate = (f) => bash(`env_migrations "$2" "$3"`, f);
const shape = (f) => bash(`env_shape_problems "$2" "$3"`, f);

const lines = read("migrations/published.keys").split("\n").filter((l) => l && !l.startsWith("#"));
const PUBLISHED_VERSION = Number(lines.find((l) => l.startsWith("BB_ENV_VERSION="))?.split("=")[1]);
const PUBLISHED_KEYS = lines.filter((l) => !l.startsWith("BB_ENV_VERSION="));
const exampleValue = (k) => read(".env.example").match(new RegExp(`^${k}=(.*)$`, "m"))?.[1];

// A box's .env as the published release wrote it: its keys (with this example's value where the key is
// still there, a stand-in where it is not), at its BB_ENV_VERSION.
function publishedEnv(keys = PUBLISHED_KEYS) {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-env-"));
  const f = path.join(dir, ".env");
  const body = keys.map((k) => `${k}=${exampleValue(k) ?? "kept"}`).join("\n");
  writeFileSync(f, `${body}\nBB_ENV_VERSION=${PUBLISHED_VERSION}\n`, { mode: 0o600 });
  return { dir, f };
}

test("vacuity: the published release's key list is read", () => {
  assert.ok(Number.isInteger(PUBLISHED_VERSION) && PUBLISHED_VERSION >= 9, `BB_ENV_VERSION ${PUBLISHED_VERSION}`);
  assert.ok(PUBLISHED_KEYS.length >= 80, `${PUBLISHED_KEYS.length} keys`);
  for (const k of PUBLISHED_KEYS) assert.match(k, /^[A-Za-z_][A-Za-z0-9_]*$/);
});

test("a box on the last published release passes this release's .env check once this release's migrations ran", () => {
  const { dir, f } = publishedEnv();
  try {
    const m = migrate(f);
    assert.equal(m.status, 0, m.stderr);
    const after = shape(f);
    assert.equal(after.status, 0, after.stderr);
    assert.equal(after.stdout.trim(), "", "every key this release's .env.example names, and none it does not: a key added, renamed or dropped needs an .env migration (install/migrations/README.md)");
    assert.match(readFileSync(f, "utf8"), new RegExp(`^BB_ENV_VERSION="?${read(".env.example").match(/^BB_ENV_VERSION=(\d+)$/m)[1]}"?$`, "m"), "at the example's version");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the check is not vacuous: a key the box lacks and no migration adds is named", () => {
  const { dir, f } = publishedEnv(PUBLISHED_KEYS.filter((k) => k !== "AUTH_SECRET"));
  try {
    assert.equal(migrate(f).status, 0);
    assert.match(shape(f).stdout, /a key the release needs and \.env lacks: AUTH_SECRET/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("010: a box from before gets CAPTIONS_INGEST_TOKEN empty, as a new install writes it; a token the owner set is kept on a re-run", () => {
  const { dir, f } = publishedEnv(PUBLISHED_KEYS.filter((k) => k !== "CAPTIONS_INGEST_TOKEN"));
  try {
    writeFileSync(f, readFileSync(f, "utf8").replace(/^BB_ENV_VERSION=.*$/m, "BB_ENV_VERSION=9"), { mode: 0o600 });
    assert.equal(migrate(f).status, 0);
    assert.match(readFileSync(f, "utf8"), /^CAPTIONS_INGEST_TOKEN=$/m);
    assert.match(read("install.sh"), /^CAPTIONS_INGEST_TOKEN=$/m);
    const set = readFileSync(f, "utf8").replace(/^CAPTIONS_INGEST_TOKEN=$/m, "CAPTIONS_INGEST_TOKEN=owners-own");
    writeFileSync(f, set.replace(/^BB_ENV_VERSION=.*$/m, "BB_ENV_VERSION=9"), { mode: 0o600 });
    assert.equal(migrate(f).status, 0);
    const env = readFileSync(f, "utf8");
    assert.equal(env.split("\n").filter((l) => l.startsWith("CAPTIONS_INGEST_TOKEN=")).length, 1);
    assert.match(env, /^CAPTIONS_INGEST_TOKEN=owners-own$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
