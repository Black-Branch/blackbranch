// MAS's signing keys (install/matrix/render.sh mx_generate_mas_keys): MAS's own `config generate`,
// run once in a throwaway container. Run: node --test install/ (CI job `install`). No Docker: a
// stand-in `docker` on PATH answers as the case needs.
//
// What they hold: a run that gives no keys is tried once more, saying why (Docker's exit status and
// the last lines it printed on stderr); a second failure stops with that cause, never a bare "no keys";
// what `config generate` prints on stdout (the keys) is never printed; an existing file is kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const render = path.join(here, "matrix/render.sh");

// A stand-in key (not a key at all), its armor lines built so no scanner reads this file as holding one.
const ARMOR = (w) => `-----${w} ${["PRIVATE", "KEY"].join(" ")}-----`;
const GOOD = [
  "http:", "  listeners: []", "secrets:", "  encryption: 0000", "  keys:",
  "  - kid: abc", "    key: |", `      ${ARMOR("BEGIN")}`, "      SECRETSECRET", `      ${ARMOR("END")}`,
  "passwords:", "  enabled: true",
].join("\n");

// One stand-in docker: answer N (1-based) is the Nth line of `answers` (good | fail | empty).
function run(answers) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bb-maskeys-"));
  const bin = path.join(dir, "bin");
  spawnSync("mkdir", ["-p", bin]);
  writeFileSync(path.join(dir, "answers"), answers.join("\n") + "\n");
  writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env bash
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${dir}/count"
case "$(sed -n "\${n}p" "${dir}/answers")" in
  good) printf '%s\\n' "INFO mas: generating a config" >&2; cat <<'EOF'
${GOOD}
EOF
    exit 0 ;;
  fail) printf '%s\\n' "Unable to find image locally" "docker: Error response from daemon: the stand-in daemon said no (try $n)" >&2; exit 125 ;;
  empty) printf '%s\\n' "INFO mas: a warning only (try $n)" >&2; exit 0 ;;
esac
exit 99
`);
  chmodSync(path.join(bin, "docker"), 0o755);
  const out = path.join(dir, "mas-keys.yaml");
  const r = spawnSync("bash", ["-c", `set -euo pipefail; . "$1"; mx_generate_mas_keys mas:1 "$2"`, "bash", render, out],
    { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir } });
  const res = { status: r.status, stderr: r.stderr, stdout: r.stdout, out, dir, tries: Number(readFileSync(path.join(dir, "count"), "utf8")) };
  res.keys = existsSync(out) ? readFileSync(out, "utf8") : null;
  res.left = readdirSync(dir).filter((f) => f.startsWith(".mas-keys"));
  return res;
}

test("a first run that fails is tried once more, saying why, and its keys are written", () => {
  const r = run(["fail", "good"]);
  try {
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.tries, 2);
    assert.match(r.keys, /^ {2}keys:\n {2}- kid: abc\n[\s\S]*PRIVATE KEY-----/);
    assert.match(r.stderr, /MAS key generation gave no keys \(docker exited 125: .*the stand-in daemon said no \(try 1\)\): trying once more/);
    assert.doesNotMatch(r.stderr + r.stdout, /SECRETSECRET/, "the keys are never printed");
    assert.deepEqual(r.left, [], "no scratch file is left");
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test("two failed runs stop with the cause Docker gave, not a bare 'no keys'", () => {
  const r = run(["fail", "fail"]);
  try {
    assert.equal(r.status, 1);
    assert.equal(r.tries, 2);
    assert.equal(r.keys, null);
    assert.match(r.stderr, /render: MAS key generation produced no keys, twice \(the last: docker exited 125: .*the stand-in daemon said no \(try 2\)\)/);
    assert.deepEqual(r.left, []);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test("a run that ends well but prints no keys says what it printed on stderr", () => {
  const r = run(["empty", "empty"]);
  try {
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no keys \(docker exited 0: INFO mas: a warning only \(try 1\)\): trying once more/);
    assert.match(r.stderr, /twice \(the last: docker exited 0: INFO mas: a warning only \(try 2\)\)/);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test("an existing file is kept: Docker is not asked", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "bb-maskeys-"));
  try {
    const out = path.join(dir, "mas-keys.yaml");
    writeFileSync(out, "  keys:\n  - kept\n");
    const r = spawnSync("bash", ["-c", `set -euo pipefail; . "$1"; mx_generate_mas_keys mas:1 "$2"`, "bash", render, out],
      { encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(out, "utf8"), "  keys:\n  - kept\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("vacuity: the function these tests run is render.sh's, to its last line", () => {
  const src = readFileSync(render, "utf8");
  assert.match(src, /^mx_generate_mas_keys\(\) \{$/m);
  assert.match(src.trimEnd().split("\n").at(-1), /\S/);
});
