// Shared by the install tests: a scratch install home for `blackbranch render`. Not a test file.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { after } from "node:test";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// ── A hung test must fail (task 94) ────────────────────────────────────────────────────────────
// A stand-in server or child left running when a step fails keeps node's event loop alive, and the
// test file hangs until something outside kills it (in CI: a hung job burning paid minutes instead of
// going red). Two tools: every stand-in a test starts is registered and stopped when the file's tests
// end, whatever path they took; and every wait on a process has a deadline that stops it and fails the
// test with a plain message.
const LIVE = new Set();
/** Kills a child, and its whole process group when it leads one (a child spawned `detached`). */
export function killTree(p) {
  try { process.kill(-p.pid, "SIGKILL"); } catch { /* not a group leader */ }
  try { p.kill("SIGKILL"); } catch { /* already gone */ }
}
/** Registers a stand-in server or child process; it is stopped when the file's tests end. */
export function standIn(thing) {
  LIVE.add(thing);
  thing.once(typeof thing.listen === "function" ? "close" : "exit", () => LIVE.delete(thing));
  return thing;
}
after(() => {
  for (const t of LIVE) {
    if (typeof t.listen === "function") { t.endAll?.(); t.closeAllConnections?.(); t.close(); } else killTree(t);
  }
  LIVE.clear();
});
/** `promise`, or a plain failure after `ms` — `onLate` (a kill) runs first. */
export function deadline(promise, ms, what, onLate = () => {}) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => { onLate(); reject(new Error(`${what}: still waiting after ${ms / 1000} s — stopped it; the test fails instead of hanging`)); }, ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
/** The end of a child (resolves with its exit code, or its signal's name), within `ms`; past it the child is
 *  killed. `on`: "close" (default: its output is all read) or "exit" (the process alone, not what it left running). */
export function ended(p, what, ms = 120_000, on = "close") {
  const gone = on === "exit" ? p.exitCode !== null || p.signalCode !== null : p.stdout ? p.stdout.closed && p.exitCode !== null : p.exitCode !== null || p.signalCode !== null;
  const done = gone
    ? Promise.resolve(p.exitCode ?? p.signalCode)
    : new Promise((resolve) => p.once(on, (code, signal) => resolve(code ?? signal)));
  return deadline(done, ms, what, () => killTree(p));
}
/** spawnSync with a deadline: a command still running after `ms` is killed, and the test fails saying so. */
export function spawnSyncWithin(ms, cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { ...opts, timeout: ms, killSignal: "SIGKILL" });
  if (r.error?.code === "ETIMEDOUT") throw new Error(`${path.basename(cmd)} ${args.map((a) => path.basename(String(a))).slice(0, 4).join(" ")}: still running after ${ms / 1000} s — stopped it; the test fails instead of hanging`);
  return r;
}
// One host command against the stand-ins: the slowest real run in the suite takes seconds, so five minutes is a hang.
const HOST_COMMAND_MS = 300_000;

// Every scratch home is removed when the file's tests end, whatever path they took (task 106: 170
// were left in one day's /tmp, which is memory on the builders' machine). A test that removes its own
// first loses nothing; files a container wrote there as root are removed by the test that ran it.
const HOMES = new Set();
after(() => {
  for (const h of HOMES) { try { rmSync(h, { recursive: true, force: true }); } catch { /* not ours to remove */ } }
  HOMES.clear();
});

// A scratch install home for `blackbranch render`: .env.example made concrete for example.test
// (every placeholder secret a fresh hex value, as install.sh writes them), `extra` lines appended
// (a later line wins for that key), and a stand-in for MAS's signing keys so render needs no Docker.
export function renderHome(extra = "") {
  const home = mkdtempSync(path.join(tmpdir(), "bb-home-"));
  HOMES.add(home);
  let env = readFileSync(path.join(here, ".env.example"), "utf8").replaceAll("example.com", "example.test")
    .replace(/=change-me$/gm, () => `=${randomBytes(32).toString("hex")}`)
    // Its OWN Compose project and file: `render` and the doctor ask docker compose what runs (to
    // reload caddy, to read a service's state), and under the example's `blackbranch` /
    // /opt/blackbranch they found a REAL install on the same machine and reloaded its caddy
    // (2026-11-11: a lab install on the builders' machine failed 31 install tests of another task).
    .replace(/^COMPOSE_PROJECT_NAME=.*$/m, `COMPOSE_PROJECT_NAME=bbtest-${path.basename(home).replace(/[^a-z0-9]/gi, "").toLowerCase()}`)
    .replace(/^COMPOSE_FILE=.*$/m, `COMPOSE_FILE=${path.join(home, "compose.yaml")}`);
  for (const line of extra.split("\n").filter(Boolean)) {
    const key = line.split("=")[0];
    env = env.match(new RegExp(`^${key}=`, "m")) ? env.replace(new RegExp(`^${key}=.*$`, "m"), line) : `${env}${line}\n`;
  }
  writeFileSync(path.join(home, ".env"), env, { mode: 0o600 });
  // A box whose community service account's name was checked free at an earlier start (the render
  // registers it only then; render runs here without a database to ask). The check itself:
  // community-service.test.mjs.
  const lp = env.match(/^COMMUNITY_LOCALPART=(.*)$/m)?.[1] || "blackbranch";
  mkdirSync(path.join(home, "state"));
  writeFileSync(path.join(home, "state/community-name"), `free ${lp}\n`);
  mkdirSync(path.join(home, "matrix"), { mode: 0o700 });
  writeFileSync(path.join(home, "matrix/mas-keys.yaml"), "  keys:\n  - key: |\n      -----BEGIN EC PRIVATE KEY-----\n      test-only\n      -----END EC PRIVATE KEY-----\n", { mode: 0o600 });
  return home;
}
export const runRender = (home, ...args) => spawnSyncWithin(HOST_COMMAND_MS, "bash", [path.join(here, "blackbranch"), "render", ...args],
  { encoding: "utf8", env: { ...process.env, BB_HOME: home, PATH: "/usr/bin:/bin" } });

// A stand-in `docker` for the host commands that read the database through `compose exec`: each
// config key's value is a file under fake/cfg/, the setup pages' install values fake/install.tsv,
// every call is logged, and `compose run` prints fake/run-out[-<backup mode>] and exits with
// FAKE_RUN_STATUS (the target's keys it saw in its environment go to fake/env). FAKE_STATE=exited
// makes every container look stopped (the database down); FAKE_UNHEALTHY="web …" fails those
// services' health checks; fake/logs-<service> is what `docker logs` prints for one, and
// fake/restarts-<service> makes it a container that keeps restarting.
export function fakeHome(extra = "") {
  const home = renderHome(extra);
  const fake = path.join(home, "fake");
  mkdirSync(path.join(fake, "cfg"), { recursive: true });
  mkdirSync(path.join(fake, "bin"));
  writeFileSync(path.join(fake, "bin/docker"), `#!/usr/bin/env bash
# A test may limit the size of every file written (a full disk, install/write-failure.test.mjs);
# this stand-in is not what it tests, so its own log is never cut short.
ulimit -S -f unlimited 2>/dev/null || true
# The label every docker compose run inside up carries (com.blackbranch.up-run=<its pid>, task 107) is dropped
# here: the calls these tests match are the same with it or without it.
if [ "\${1:-}" = compose ] && [ "\${2:-}" = run ] && [ "\${3:-}" = --label ] && [[ "\${4:-}" == com.blackbranch.up-run=* ]]; then set -- compose run "\${@:5}"; fi
echo "$*" >> "$FAKE/calls"
FAKE_ARGS=("$@")
# fake/security-options: what \`docker info\` says of how the daemon runs (userns-remap, rootless).
if [ "$*" = "info -f {{json .SecurityOptions}}" ] && [ -f "$FAKE/security-options" ]; then cat "$FAKE/security-options"; exit 0; fi
# fake/anon-<service>: that service's container (id-<service>) holds an anonymous volume; its mounts, as inspect prints them.
if [ "\${1:-} \${2:-} \${3:-}" = "compose ps -aq" ] && [ -f "$FAKE/anon-\${4:-}" ]; then echo "id-\$4"; exit 0; fi
if [ "\${1:-}" = inspect ] && [[ "\${@: -1}" == id-* ]] && [ -f "$FAKE/anon-\${@: -1}" ]; then cat "$FAKE/anon-\${@: -1}"; exit 0; fi
# fake/fail-<n>: line 1 is a call's start ("compose up -d postgres"; ending in $, the whole call);
# that call fails, printing the rest of the file as Docker's own error text.
for f in "$FAKE"/fail-*; do
  [ -f "$f" ] || continue
  pat=$(head -n 1 "$f")
  case "$pat" in
    *'$') [ "$*" = "\${pat%'$'}" ] || continue ;;
    *) case "$*" in "$pat"*) ;; *) continue ;; esac ;;
  esac
  tail -n +2 "$f" >&2; exit 1
done
# FAKE_STRICT=1: Docker as a released box must never use it. Any fetch of an image of ours BY NAME —
# a pull, a \`docker (container) run\` or a compose command that would have to fetch a name without a
# digest — is refused and recorded in fake/refused, and every compose build is recorded in
# fake/builds. Compose resolves its images from the compose files in use (-f, else COMPOSE_FILE in the
# env file), with \${BB_RELEASE:-local} from that env file. \`docker run --entrypoint node <image> …\`
# of an image that is here runs FAKE_NODE with the -v mounts mapped (the verifier's own runs).
if [ "\${FAKE_STRICT:-}" = 1 ]; then
  here_img() { case "$1" in *@sha256:*) grep -qxF -- "$1" "$FAKE/pulled" 2>/dev/null ;; *) grep -qxF -- "$1" "$FAKE/tagged" 2>/dev/null || grep -qxF -- "$1" "$FAKE/built" 2>/dev/null ;; esac; }
  refuse() { echo "$1" >> "$FAKE/refused"; echo "strict stand-in docker: refused: $1" >&2; exit 1; }
  envval() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -n 1 | sed 's/^"//; s/"$//'; }
  svc_lines() { # svc_lines <file> → "service image build(0|1)" lines
    awk '/^[a-z]/ { ins = ($0 ~ /^services:/); svc = "" }
      ins && /^  [a-z0-9][a-z0-9-]*:[[:space:]]*$/ { if (svc != "") print svc, img, b; svc = $1; sub(/:$/, "", svc); img = "-"; b = 0; next }
      svc != "" && /^    image:/ { img = $2; gsub(/"/, "", img) } svc != "" && /^    build:/ { b = 1 }
      END { if (svc != "") print svc, img, b }' "$1"
  }
  ours() { case "$1" in blackbranch/*|docker.io/blackbranch/*|index.docker.io/blackbranch/*|registry-1.docker.io/blackbranch/*) return 0 ;; esac; return 1; }
  # Docker's own options before the subcommand (--context, -H, --config, -l, --log-level, --tls…, -D)
  # are read as Docker reads them, and left out: what follows them is the subcommand.
  while [ $# -gt 0 ]; do
    case "$1" in
      --context|-c|--host|-H|--config|--log-level|-l|--tlscacert|--tlscert|--tlskey) shift 2 ;;
      --context=*|--host=*|--config=*|--log-level=*|--tlscacert=*|--tlscert=*|--tlskey=*|-D|--debug|--tls|--tlsverify) shift ;;
      *) break ;;
    esac
  done
  FAKE_ARGS=("$@")
  a1="\${1:-}"; [ "$a1" = container ] && [ "\${2:-}" = run ] && { shift; a1=run; }
  [ "$a1" = image ] && [ "\${2:-}" = pull ] && { shift; a1=pull; }
  [ "$a1" = image ] && [ "\${2:-}" = build ] && { shift; a1=build; }
  [ "$a1" = buildx ] && [ "\${2:-}" = build ] && { shift; a1=build; }
  [ "$a1" = builder ] && [ "\${2:-}" = build ] && { shift; a1=build; }
  case "$a1" in
    pull) shift; ref=""; while [ $# -gt 0 ]; do case "$1" in --platform) shift ;; -*) ;; *) ref="$1" ;; esac; shift; done
      case "$ref" in *@sha256:*) ;; *) refuse "pull by name: $ref" ;; esac ;;
    # A build of a name of ours: on a released box nothing is built at all.
    build) shift; while [ $# -gt 0 ]; do case "$1" in -t|--tag) ours "$2" && refuse "build of a name of ours: $2"; shift ;; --tag=*) ours "\${1#--tag=}" && refuse "build of a name of ours: \${1#--tag=}" ;; esac; shift; done ;;
    run)
      shift; img=""; never=""; ep=""; mounts=()
      while [ $# -gt 0 ]; do
        case "$1" in
          # The last --pull wins, as in Docker.
          --pull=never) never=1 ;; --pull) if [ "$2" = never ]; then never=1; else never=""; fi; shift ;; --pull=*) never="" ;;
          -v|--volume) mounts+=("$2"); shift ;;
          --entrypoint) ep="$2"; shift ;;
          -e|--env|--user|-u|--network|--security-opt|--cap-drop|--name|-w|--workdir|--mount|--label|-l|--add-host|--tmpfs) shift ;;
          -*) ;;
          *) img="$1"; shift; break ;;
        esac; shift
      done
      if ! here_img "$img"; then
        [ -n "$never" ] && { echo "Unable to find image '$img' locally" >&2; exit 125; }
        case "$img" in *@sha256:*) echo "$img" >> "$FAKE/run-digest-fetches" ;; *) refuse "docker run fetches by name: $img" ;; esac
      fi
      echo "ran $img" >> "$FAKE/run-ran"
      if [ "$ep" = node ] && [ -n "\${FAKE_NODE:-}" ]; then
        out=(); for x in "$@"; do for m in "\${mounts[@]}"; do src="\${m%%:*}"; rest="\${m#*:}"; dst="\${rest%%:*}"; case "$x" in "$dst"|"$dst"/*) x="$src\${x#"$dst"}" ;; esac; done; out+=("$x"); done
        exec "$FAKE_NODE" "\${out[@]}"
      fi
      exit 0 ;;
    compose)
      shift; files=(); envf=""; sub=""; svcs=(); pd="$PWD"
      while [ $# -gt 0 ]; do
        case "$1" in
          --env-file) envf="$2"; shift ;; -f|--file) files+=("$2"); shift ;; --project-directory) pd="$2"; shift ;; --profile|-p|--project-name) shift ;;
          -*) [ -n "$sub" ] && case "$1" in -e|-v|--entrypoint|--name|-u|-w|--label|-l|--user) shift ;; esac ;;
          *) if [ -z "$sub" ]; then sub="$1"; else svcs+=("$1"); [ "$sub" = run ] && break; fi ;;
        esac; shift
      done
      [ -n "$envf" ] || envf="$pd/.env"
      if [ "\${#files[@]}" = 0 ]; then IFS=: read -r -a files <<< "$(envval "$envf" COMPOSE_FILE)"; fi
      rel=$(envval "$envf" BB_RELEASE); rel="\${rel:-local}"
      table=$(for f in "\${files[@]}"; do case "$f" in /*) ;; *) f="$pd/$f" ;; esac; [ -f "$f" ] && svc_lines "$f"; done)
      case "$sub" in
        pull) refuse "compose pull \${svcs[*]}" ;;
        build) for sv in "\${svcs[@]}"; do l=$(awk -v s="$sv" '$1 == s && $3 == 1 { print; exit }' <<< "$table"); [ -n "$l" ] || continue
                 i=$(awk '{ print $2 }' <<< "$l"); i="\${i/'\${BB_RELEASE:-local}'/$rel}"
                 ours "$i" && refuse "compose build of a name of ours: $i"
                 echo "$i" >> "$FAKE/built"; echo "$i" >> "$FAKE/builds"; done ;;
        run|up|create)
          [ "\${#svcs[@]}" = 0 ] && mapfile -t svcs < <(awk '{ print $1 }' <<< "$table")
          for sv in "\${svcs[@]}"; do
            i=$(awk -v s="$sv" '$1 == s && $2 != "-" { i = $2 } END { print i }' <<< "$table"); [ -n "$i" ] || continue
            i="\${i/'\${BB_RELEASE:-local}'/$rel}"
            here_img "$i" && continue
            case "$i" in *@sha256:*) echo "$i" >> "$FAKE/compose-digest-fetches" ;; *) refuse "compose $sub $sv fetches by name: $i" ;; esac
          done ;;
      esac ;;
  esac
  set -- "\${FAKE_ARGS[@]}"
fi
# \`compose --env-file <f> …\` (a render against another .env) answers as \`compose …\`.
if [ "$1" = compose ] && [ "\${2:-}" = --env-file ]; then set -- compose "\${@:4}"; fi
case "$*" in
  # An image pinned by digest is on this server only once pulled (fake/pulled); one named by a tag (a
  # checkout's, built here) always is. A pull records what it fetched.
  # FAKE_TRACK_TAGS=1: a name without a digest is here only once \`docker tag\` gave it (fake/tagged),
  # as on a box that pulled its images and built none.
  # An image's ID: a pinned one's is its digest; a name's the ID \`docker tag\` gave it (fake/tag-ids), or a
  # built one's own. FAKE_TAG_WRONG_ID=1: a tag that names another image.
  "image inspect -f {{.Id}} "*) ref="\${@: -1}"; case "$ref" in
      *@sha256:*) grep -qxF -- "$ref" "$FAKE/pulled" 2>/dev/null || exit 1; echo "sha256:\${ref##*@sha256:}" ;;
      *) id=$(awk -v r="$ref" '$1 == r { i = $2 } END { print i }' "$FAKE/tag-ids" 2>/dev/null)
         if [ -n "$id" ]; then echo "$id"; elif [ "\${FAKE_TRACK_TAGS:-}" = 1 ]; then exit 1; else echo "sha256:built-$ref"; fi ;;
    esac; exit 0 ;;
  "image inspect "*) ref="\${@: -1}"; case "$ref" in
      *@sha256:*) grep -qxF -- "$ref" "$FAKE/pulled" 2>/dev/null || exit 1 ;;
      *) if [ "\${FAKE_TRACK_TAGS:-}" = 1 ]; then grep -qxF -- "$ref" "$FAKE/tagged" 2>/dev/null || grep -qxF -- "$ref" "$FAKE/built" 2>/dev/null || exit 1; fi ;;
    esac; exit 0 ;;
  "pull -q "*) echo "\${@: -1}" >> "$FAKE/pulled"; echo "sha256:pulled"; exit 0 ;;
  "tag "*) src="$2"; grep -qxF -- "$src" "$FAKE/pulled" 2>/dev/null || grep -qxF -- "$src" "$FAKE/tagged" 2>/dev/null || exit 1; echo "$3" >> "$FAKE/tagged"
    id="sha256:\${src##*@sha256:}"; [ "\${FAKE_TAG_WRONG_ID:-}" = 1 ] && id="sha256:another-image"; echo "$3 $id" >> "$FAKE/tag-ids"; exit 0 ;;
  # \`docker run\` as Docker does it: an image not here is fetched by its name first (logged to
  # fake/run-pulls), unless --pull=never, which fails instead. The image is the word after --entrypoint <x>.
  "run "*) img=""; never=""; prev=""; for a in "$@"; do [ "$a" = --pull=never ] && never=1; if [ "$prev" = --entrypoint ]; then ep=1; elif [ -n "\${ep:-}" ] && [ -z "$img" ]; then img="$a"; fi; prev="$a"; done
    if [ -n "$img" ]; then
      here=""; case "$img" in *@sha256:*) grep -qxF -- "$img" "$FAKE/pulled" 2>/dev/null && here=1 ;; *) grep -qxF -- "$img" "$FAKE/tagged" 2>/dev/null && here=1 ;; esac
      if [ -z "$here" ]; then [ -n "$never" ] && { echo "Unable to find image '$img' locally" >&2; exit 125; }; echo "$img" >> "$FAKE/run-pulls"; exit 125; fi
      echo "ran $img" >> "$FAKE/run-ran"
    fi ;;
  "inspect -f {{.State.Status}}"*) echo "\${FAKE_STATE:-running}" ;;
  # FAKE_NOHEALTH="mas …": containers with no health check of their own (MAS's image has none).
  "inspect -f {{if .State.Health}}"*) id="\${@: -1}"; case " \${FAKE_NOHEALTH:-} " in *" \${id#id-} "*) echo; exit 0 ;; esac
    case " \${FAKE_UNHEALTHY:-} " in *" \${id#id-} "*) echo unhealthy ;; *) echo healthy ;; esac ;;
  # A container that keeps stopping: fake/restarts-<service> holds its restart count, one more each read.
  "inspect -f {{.RestartCount}}"*) id="\${@: -1}"; f="$FAKE/restarts-\${id#id-}"
    if [ -f "$f" ]; then n=$(cat "$f"); echo "$n"; echo $(( n + 1 )) > "$f"; else echo 0; fi ;;
  "logs "*) id="\${@: -1}"; cat "$FAKE/logs-\${id#id-}" 2>/dev/null ;;
  # When a container last started: fake/started-<service>, else long ago.
  "inspect -f {{.State.StartedAt}}"*) id="\${@: -1}"; cat "$FAKE/started-\${id#id-}" 2>/dev/null || echo 2026-01-01T00:00:00Z ;;
  "compose ps -a -q "*) echo "id-\${@: -1}" ;;
  # A sign-in for one account: fake/mas-token-<account> when there is one, else fake/mas-token.
  "compose exec -T mas mas-cli manage issue-compatibility-token"*) cat "$FAKE/mas-token-$8" 2>/dev/null || cat "$FAKE/mas-token" 2>/dev/null; exit 0 ;;
  # A password reset through the site's container (user reset-password): what arrived on stdin to
  # fake/reset-stdin, the answer fake/reset-out (else "set").
  "compose exec -T web node -e "*"/set-password"*) cat > "$FAKE/reset-stdin"; cat "$FAKE/reset-out" 2>/dev/null || echo set; exit 0 ;;
  # The community service account's whoami (doctor, token-check): the body is fake/community-whoami,
  # the curl status FAKE_COMMUNITY_WHOAMI_STATUS; what arrived on stdin goes to fake/community-whoami-stdin.
  "compose exec -T synapse curl -sS -m 10 "*"/account/whoami"*) cat > "$FAKE/community-whoami-stdin"
    cat "$FAKE/community-whoami" 2>/dev/null; exit "\${FAKE_COMMUNITY_WHOAMI_STATUS:-0}" ;;
  # The homeserver asked from inside its container (the token on stdin, never here): whoami fails
  # when fake/reader-invalid exists (a token MAS no longer knows); a join is logged and works.
  # The Twitch sign-in relay, asked from Synapse's container (the doctor): curl's "<code> <relay header>"
  # is fake/signin-relay, none by default (no answer).
  "compose exec -T synapse curl"*"/signin/twitch/token"*) cat "$FAKE/signin-relay" 2>/dev/null; exit 0 ;;
  "compose exec -T synapse curl"*"/account/whoami"*) cat >/dev/null; [ -f "$FAKE/reader-invalid" ] && exit 22; exit 0 ;;
  "compose exec -T synapse curl"*"/join/"*) cat >> "$FAKE/join-stdin"; exit "\${FAKE_JOIN_STATUS:-0}" ;;
  # The Discord bridge's own word for what it does (its entrypoint's state file): fake/ooye-state,
  # none by default (an older image without it).
  "compose exec -T ooye cat /tmp/bridge-state") cat "$FAKE/ooye-state" 2>/dev/null; exit 0 ;;
  # The bridge's links reader (install/ooye/links.js), run for real against fake/ooye.db with the
  # test's own node (FAKE_NODE: CI's node is not on this PATH).
  # The panel's link calls (install/ooye/link.js): every argument to fake/link-args, the answer
  # fake/link-out (else the bridge's 204), the status FAKE_LINK_STATUS.
  "compose exec -T ooye node --no-warnings /opt/blackbranch-ooye/link.js"*) shift 7; echo "$*" >> "$FAKE/link-args"
    if [ -f "$FAKE/link-out" ]; then cat "$FAKE/link-out"; else echo '{"ok":true,"status":204,"data":""}'; fi; exit "\${FAKE_LINK_STATUS:-0}" ;;
  # The panel's Discord reads (install/ooye/discord-read.js), run for real in fake/ (a registration.yaml
  # there) against the test's stand-in Discord (BB_DISCORD_API), OOYE's add-bot module from fake/ooye-root.
  "compose exec -T ooye node --no-warnings /opt/blackbranch-ooye/discord-read.js"*) shift 7
    cd "$FAKE" && BB_OOYE_ROOT="$FAKE/ooye-root" "$FAKE_NODE" --no-warnings "$FAKE_DISCORD_READ_JS" "$@"; exit $? ;;
  "compose exec -T ooye node --no-warnings /opt/blackbranch-ooye/links.js"*) shift 7
    cd "$FAKE" && BB_OOYE_DB="$FAKE/ooye.db" "$FAKE_NODE" --no-warnings "$FAKE_LINKS_JS" "$@"; exit $? ;;
  "compose exec -T postgres psql"*)
    sql=$(cat)
    case "$sql" in *jsonb_each_text*) cat "$FAKE/install.tsv" 2>/dev/null; exit 0 ;; esac
    # The sign-in providers MAS has enabled (the doctor): fake/mas-providers, one uuid a line.
    case "$sql" in *upstream_oauth_providers*) cat "$FAKE/mas-providers" 2>/dev/null; exit 0 ;; esac
    # The sign-in service's account count (the bootstrap's "does this account exist"): fake/mas-users.
    # Synapse has the account MAS made (the reader's first sign-in waits for it).
    case "$sql" in *"FROM users WHERE name ="*) echo 1; exit 0 ;; esac
    # The community service account's name check: whether a users table exists (t; fake/regclass to
    # change it), and a PERSON in Synapse under the name (no appservice_id: fake/synapse-person, else 0).
    # fake/psql-broken makes these queries fail as a broken database would: no answer, status 2.
    case "$sql" in *"to_regclass"*|*"appservice_id IS NULL"*) [ -f "$FAKE/psql-broken" ] && exit 2 ;; esac
    case "$sql" in *"to_regclass"*) cat "$FAKE/regclass" 2>/dev/null || echo t; exit 0 ;; esac
    case "$sql" in *"appservice_id IS NULL"*) cat "$FAKE/synapse-person" 2>/dev/null || echo 0; exit 0 ;; esac
    case "$sql" in *"FROM users WHERE username"*)
      for a in "$@"; do case "$a" in u=*) u="\${a#u=}" ;; esac; done
      cat "$FAKE/mas-users-$u" 2>/dev/null || cat "$FAKE/mas-users" 2>/dev/null || echo 0; exit 0 ;; esac
    # \`user admin\`: its SQL to fake/user-admin-sql; its one-word answer fake/user-admin-out.
    case "$sql" in *"'blackbranch user admin'"*) printf '%s' "$sql" > "$FAKE/user-admin-sql"; cat "$FAKE/user-admin-out" 2>/dev/null; exit 0 ;; esac
    # Synapse's own tables (the community rooms' check): fake/rooms-state, "complete" or "missing".
    case "$sql" in *"FROM room_aliases"*) cat "$FAKE/rooms-state" 2>/dev/null; exit 0 ;; esac
    # The Discord calls' rooms, from the site's rows: the hub (fake/hub-room) and the room marked for a
    # channel (fake/channel-room-<channel>, only while that row may be linked).
    case "$sql" in *"FROM site.community_spaces WHERE kind = 'hub'"*) cat "$FAKE/hub-room" 2>/dev/null; exit 0 ;; esac
    # The Discord server the community was imported from (the doctor's bot row): fake/import-guild.
    case "$sql" in *"FROM site.community_discord_import"*) cat "$FAKE/import-guild" 2>/dev/null; exit 0 ;; esac
    case "$sql" in *"WHERE discord_channel_id = :'c'"*)
      for a in "$@"; do case "$a" in c=*) ch="\${a#c=}" ;; esac; done
      cat "$FAKE/channel-room-$ch" 2>/dev/null; exit 0 ;; esac
    # The restart-only settings' last writes (status): fake/changed, "<key> <epoch seconds>" lines.
    case "$sql" in *"restart-pending"*) cat "$FAKE/changed" 2>/dev/null; exit 0 ;; esac
    for a in "$@"; do case "$a" in k=*) key="\${a#k=}" ;; esac; done
    cat "$FAKE/cfg/$key" 2>/dev/null; exit 0 ;;
  # The community service account's profile job: its stdin to fake/community-stdin, its answer
  # fake/community-out, its status FAKE_COMMUNITY_STATUS.
  "compose run "*"/bb-matrix/community-service.mjs"*) cat > "$FAKE/community-stdin"
    cat "$FAKE/community-out" 2>/dev/null; exit "\${FAKE_COMMUNITY_STATUS:-0}" ;;
  # The mail settings' reader (every render): fake/mail-out, none by default (no mail set).
  "compose run "*"/bb-matrix/mail.cjs"*) cat "$FAKE/mail-out" 2>/dev/null; exit 0 ;;
  # The sign-in providers' reader (every render): fake/signin-out, none by default (none switched on);
  # its status fake/signin-status (1: settings that cannot be read).
  "compose run "*"/bb-matrix/signin.cjs"*) cat "$FAKE/signin-out" 2>/dev/null; exit "$(cat "$FAKE/signin-status" 2>/dev/null || echo 0)" ;;
  # Each provider's discovery document, asked from inside stream-api (the doctor): fake/signin-discovery.
  "compose exec -T stream-api node -e "*"/.well-known/openid-configuration"*) cat "$FAKE/signin-discovery" 2>/dev/null; exit 0 ;;
  # The site's stored alert topics (the host's alerts with no BB_ALERT_NTFY_URL): fake/alert-topic-out,
  # none by default; its status FAKE_ALERT_TOPIC_STATUS.
  "compose run "*"/bb-alerts/topic.cjs"*) cat "$FAKE/alert-topic-out" 2>/dev/null; exit "\${FAKE_ALERT_TOPIC_STATUS:-0}" ;;
  # \`mail test\`: its answer fake/mail-send-out, its status FAKE_MAIL_SEND_STATUS.
  "compose run "*"/bb-matrix/mail-send.cjs"*) cat "$FAKE/mail-send-out" 2>/dev/null; exit "\${FAKE_MAIL_SEND_STATUS:-0}" ;;
  # The community reconciler's run: its stdin to fake/reconcile-stdin, its answer fake/reconcile-out,
  # its status FAKE_RECONCILE_STATUS. While fake/reconcile-hold exists the run keeps going (up to 30 s),
  # so a test can start a second one beside it; fake/reconcile-running says it has started.
  "compose run "*"/bb-matrix/reconcile.mjs"*) cat > "$FAKE/reconcile-stdin"; : > "$FAKE/reconcile-running"
    for _ in $(seq 300); do [ -f "$FAKE/reconcile-hold" ] || break; sleep 0.1; done
    cat "$FAKE/reconcile-out" 2>/dev/null; exit "\${FAKE_RECONCILE_STATUS:-0}" ;;
  "compose run "*)
    # What reached the container's environment rather than its command line (the backup target's keys).
    if [ -n "\${AWS_SECRET_ACCESS_KEY:-}" ]; then echo "AWS_SECRET_ACCESS_KEY=\$AWS_SECRET_ACCESS_KEY" >> "$FAKE/env"; fi
    # The recovery sheet's passphrase, when one was typed: through the environment too (Compose reads it).
    if [ -n "\${BACKUP_PASSPHRASE:-}" ]; then echo "BACKUP_PASSPHRASE=\$BACKUP_PASSPHRASE" >> "$FAKE/env"; fi
    # The backup image's mode (its last word among them) picks fake/run-out-<mode> when there is one;
    # check: run-out-check-good when the passphrase in use is fake/good-pass.
    m=""; for a in "$@"; do case "$a" in backup|verify|check|key|snapshots|restore-stage|restore-db|restore-media) m="$a" ;; esac; done
    if [ "$m" = check ] && [ -f "$FAKE/good-pass" ] && [ "\${BACKUP_PASSPHRASE:-}" = "$(cat "$FAKE/good-pass")" ]; then cat "$FAKE/run-out-check-good"; exit 0; fi
    if [ -f "$FAKE/run-out-$m" ]; then cat "$FAKE/run-out-$m"; else cat "$FAKE/run-out" 2>/dev/null; fi
    exit "\${FAKE_RUN_STATUS:-1}" ;;
esac
exit 0
`, { mode: 0o755 });
  // A stand-in `systemctl`, first on PATH like `docker`: the real one must never run from a test (as a
  // normal user it asks the desktop for a password: `up` starts a community run). Every call is
  // logged with the path it ran from; `is-enabled` answers from fake/enabled-<unit>, which enable
  // makes and disable removes.
  writeFileSync(path.join(fake, "bin/systemctl"), `#!/usr/bin/env bash
echo "systemctl $*" >> "$FAKE/calls"
echo "$0" >> "$FAKE/systemctl-ran-from"
unit="\${@: -1}"
case " $* " in
  *" is-enabled "*) [ -f "$FAKE/enabled-$unit" ] ;;
  *" enable "*) : > "$FAKE/enabled-$unit" ;;
  *" disable "*) rm -f "$FAKE/enabled-$unit" ;;
esac
`, { mode: 0o755 });
  const runWith = (extraEnv, ...args) => spawnSyncWithin(HOST_COMMAND_MS, "bash", [path.join(here, "blackbranch"), ...args], {
    encoding: "utf8", env: { ...process.env, BB_HOME: home, FAKE: fake, PATH: `${path.join(fake, "bin")}:/usr/bin:/bin`, ...extraEnv },
  });
  const run = (...args) => runWith({}, ...args);
  const calls = () => { try { return readFileSync(path.join(fake, "calls"), "utf8"); } catch { return ""; } };
  return { home, fake, run, runWith, calls, env: () => readFileSync(path.join(home, ".env"), "utf8") };
}
