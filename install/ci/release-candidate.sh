#!/usr/bin/env bash
# The release-candidate rehearsal:
# on a fresh machine, cut real signed releases from one tree with a throwaway key, install the first
# with the published one-line form, update to the second, and prove that a third whose health check
# fails is rolled back. The workflow .github/workflows/release-candidate.yml calls one step at a
# time; each step can also be run by hand on a throwaway VM (Debian or Ubuntu with Docker, sudo and
# node; NEVER a box that runs a real install: it installs into /opt/blackbranch).
#
#   release-candidate.sh prepare <tree>   a test signing key, the tree copied with that key as the one
#                                         it trusts, a local registry, the third-party digests, a local
#                                         feed server, the test domain resolving to this machine
#   release-candidate.sh ports            (prepare does it) room beside a port 80 or 443 the machine
#                                         itself holds on another loopback address
#   release-candidate.sh cut A|B|C        build the release's own images from its tree (the site,
#                                         stream-api, stream-ingest, backup, the bridge), push them to
#                                         the local registry — never a public one — and remove them
#                                         from this machine (a box must PULL them), then cut and publish
#                                         the release to the feed: A from the tree, B with one changed
#                                         file, C whose stream-api closes every viewer's socket (its
#                                         update health check must fail)
#   release-candidate.sh tree B|C         only make that release's tree from A's (cut does it too)
#   release-candidate.sh install          the stamped one-line form: curl … | sudo bash -s -- …
#   release-candidate.sh check-install    every service healthy, the setup page and the homeserver
#                                         answer, the first setup step (the first admin) through the
#                                         site's own API, the update health check passes, and a second
#                                         run of the one-line form changes nothing
#   release-candidate.sh update-good      blackbranch update --apply B → the box runs B, healthy
#   release-candidate.sh update-bad       blackbranch update --apply C → rolled back to B, healthy
# The fourth stage, on a fresh machine of its own: the jump real installs make — from the last
# PUBLISHED release (its real tarball and installer, its database) to this candidate.
#   release-candidate.sh published <tree> the live feeds (RC_PUBLISHED_BASE, default
#                                         https://blackbranch.app/releases), checked with the tree's own
#                                         install/release-key.pub (the project's key): the newest
#                                         published release, not expired, and its one-line installer,
#                                         whose stamp must be that release's (and its .sig, when served)
#   release-candidate.sh cut E            this tree with C's break as E, above the published release and
#                                         below D
#   release-candidate.sh install-published   the published installer exactly as a person pipes it, told
#                                         to trust the throwaway key and to read this feed
#   release-candidate.sh check-published  the published release runs, healthy, with its first admin
#   release-candidate.sh rollback-to-published   blackbranch update --apply E, by the PUBLISHED release's
#                                         own updater: E fails its health check and the box is back on
#                                         the published release by itself — its images, the homeserver's
#                                         schema from before, the admin signing in, the sign-in pages
#   release-candidate.sh cut D            this tree (A's) as D, a version above E
#   release-candidate.sh update-from-published   blackbranch update --apply D, by the PUBLISHED release's
#                                         own updater → the box runs D, healthy, the admin signs in
#                                         and a message sent to the homeserver reads back
#   release-candidate.sh usage start|report   peak memory in use and the least disk free, sampled
#   release-candidate.sh versions         the three versions (from RC_TAG: v1.2.3 → 1.2.3-ci.1 …)
#   release-candidate.sh version A|B|C|D|E   one of them (D, E: once the published step has run)
#   release-candidate.sh logs             what to read when a step failed
#
# Everything lives in RC_WORK (default $RUNNER_TEMP/bb-rc): the key, the trees, the feed, the logs.
# The key is made for this run and thrown away with the machine; it signs nothing anyone else trusts.
# Test hooks (install/ci/release-candidate.test.mjs): RC_BOX (the install's folder, default
# /opt/blackbranch), RC_SUDO (default sudo; "" runs the box's commands as this user).
set -euo pipefail

W="${RC_WORK:-${RUNNER_TEMP:-/tmp}/bb-rc}"
BOX="${RC_BOX:-/opt/blackbranch}"
SUDO="${RC_SUDO-sudo}"
DOMAIN="${RC_DOMAIN:-bb.test}"
SITE_NAME="${RC_SITE_NAME:-RC Install}"
FEED_PORT="${RC_FEED_PORT:-8712}"
FEED="http://127.0.0.1:$FEED_PORT"
REGISTRY_PORT="${RC_REGISTRY_PORT:-5000}"
# The local registry the project's images are pushed to and every install here pulls from (Docker
# treats a registry on localhost as plain http without any setting). Pinned like every image the
# bundle uses. Candidate images exist only here: nothing of a rehearsal is ever published.
REGISTRY_IMAGE="registry:2.8.3@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373"
WEB_REPO="localhost:$REGISTRY_PORT/blackbranch/web"
# The project's own images: the site's repository with its last word replaced (tools/release.mjs imageRepository).
APP_NAMES=(web stream-api stream-ingest backup ooye)
app_repo() { printf '%s' "${WEB_REPO%web}$1"; }
ADMIN=rcadmin
# The one line C adds: stream-api's WebSocket server closes every viewer's socket (the update health
# check's probe is one) and keeps its internal ones. Not every socket: stream-ingest's internal socket
# is the only thing that keeps that process running on an install with no platform set up, so a C that
# closed it too failed at "not every service became healthy" (stream-ingest restarting), not at the
# probe — found on the first full run of this rehearsal.
WS_ANCHOR="    ws.internal = Boolean(req && req.headers && isInternalUpgrade(req.headers));"
WS_BREAK="    if (!ws.internal) { ws.close(1011, 'release candidate C/E: broken on purpose'); return; }"
MARKER_FILE=install/ci/RC-MARKER

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
info() { printf '   %s\n' "$*"; }
die()  { printf '\033[31mrelease-candidate: %s\033[0m\n' "$*" >&2; exit 1; }
box()  { if [ -n "$SUDO" ]; then "$SUDO" "$@"; else "$@"; fi; }

# ── versions ─────────────────────────────────────────────────────────────────────────────────
# A tag v1.2.3 rehearses as 1.2.3-ci.1 → -ci.2 → -ci.3 (a pre-release of the tag, ordered by number);
# a manual run without a tag as 0.0.0-ci.N. Never the tag's own version: these releases are signed
# by a throwaway key and must never be mistaken for the real one.
versions() {
  local tag="${RC_TAG:-}" v sep=-
  v="${tag#v}"
  if [ -z "$tag" ] || [ "$tag" = "$v" ] || ! [[ "$v" =~ ^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-[0-9a-z-]+(\.[0-9a-z-]+)*)?$ ]]; then
    v=0.0.0
  elif [[ "$v" == *-* ]]; then sep=.; fi
  printf '%s%sci.1 %s%sci.2 %s%sci.3\n' "$v" "$sep" "$v" "$sep" "$v" "$sep"
}
# D — the candidate as the update a published install receives: the tag's fourth pre-release when that
# is above the published release, else one just above it (a run by hand rehearses 0.0.0, which is not):
# <published>.ci.4 for a pre-release, X.Y.(Z+1)-ci.4 for a final one.
version_d() { version_above "$1" 4; } # version_d <published version>
# E — the broken release the published install is offered first: the same rule with ci.3, so it lies
# between the published release and D (D must still be newer once the box is back on the published one).
version_e() { # version_e <published version>
  local e d cmp; e=$(version_above "$1" 3); d=$(version_d "$1")
  cmp="$(dirname "${BASH_SOURCE[0]}")/../update/release.mjs"
  if ! { [ "$(node "$cmp" compare "$e" "$1")" = 1 ] && [ "$(node "$cmp" compare "$d" "$e")" = 1 ]; }; then
    die "E ($e) is not between the published release ($1) and D ($d)"
  fi
  echo "$e"
}
version_above() { # version_above <published version> <n>
  local v sep=- tag="${RC_TAG:-}" t x y z
  t="${tag#v}"
  if [ -n "$tag" ] && [ "$tag" != "$t" ] && [[ "$t" =~ ^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(-[0-9a-z-]+(\.[0-9a-z-]+)*)?$ ]]; then
    [[ "$t" == *-* ]] && sep=.
    v="$t${sep}ci.$2"
    if [ "$(node "$(dirname "${BASH_SOURCE[0]}")/../update/release.mjs" compare "$v" "$1")" = 1 ]; then echo "$v"; return 0; fi
  fi
  if [[ "$1" == *-* ]]; then echo "$1.ci.$2"
  else IFS=. read -r x y z <<<"$1"; echo "$x.$y.$((z + 1))-ci.$2"; fi
}
version_of() { # version_of A|B|C|D
  local a b c; read -r a b c <<<"$(versions)"
  case "$1" in
    A) echo "$a" ;; B) echo "$b" ;; C) echo "$c" ;;
    D|E) [ -s "$W/published/version" ] || die "run the published step first: $1's version is above the published release's"
       if [ "$1" = D ]; then version_d "$(cat "$W/published/version")"; else version_e "$(cat "$W/published/version")"; fi ;;
    *) die "a release is A, B, C, D or E" ;;
  esac
}

# ── the box, read ────────────────────────────────────────────────────────────────────────────
env_of() { box grep -m1 -E "^$1=" "$BOX/.env" | sed -E 's/^[^=]*=//; s/^"//; s/"$//'; }
last_update() { box cat "$BOX/results/update-last.json"; }
jget() { node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")); const v=j[process.argv[1]]; process.stdout.write(v===undefined||v===null?"":String(v))' "$1"; }

# expect_runs <version> — the box runs exactly this release: .env, the release pointer, its RELEASE file.
expect_runs() {
  local v="$1" got
  got=$(env_of BB_RELEASE); [ "$got" = "$v" ] || die ".env BB_RELEASE is \"$got\", expected $v"
  got=$(box readlink "$BOX/release"); [ "$got" = "releases/$v" ] || die "release points at \"$got\", expected releases/$v"
  got=$(box head -1 "$BOX/release/RELEASE"); [ "$got" = "$v" ] || die "the release in use names itself \"$got\", expected $v"
  info "the box runs $v (.env, the release pointer and its RELEASE file agree)"
}
# expect_last <result> <from> <to> — the update's own record (results/update-last.json).
expect_last() {
  local j r f t
  j=$(last_update) || die "no results/update-last.json: the update recorded nothing"
  r=$(jget result <<<"$j"); f=$(jget from <<<"$j"); t=$(jget to <<<"$j")
  if ! { [ "$r" = "$1" ] && [ "$f" = "$2" ] && [ "$t" = "$3" ]; }; then
    die "the last update says result=$r from=$f to=$t; expected $1 from $2 to $3 ($(jget message <<<"$j"))"
  fi
  info "the update recorded: $r, $f → $t — $(jget message <<<"$j")"
}
expect_health() { # the update's own health check, run by hand: exit 0 and every probe that ran passed
  local out rc=0 line
  out=$(box blackbranch health 2>&1) || rc=$?
  printf '%s\n' "$out" | { grep -v '^BBHEALTH ' || true; } | sed 's/^/   | /'
  line=$(printf '%s\n' "$out" | sed -n 's/^BBHEALTH //p' | tail -1)
  if ! { [ "$rc" = 0 ] && [[ "$line" == '{"ok":true,'* ]]; }; then
    die "blackbranch health failed (exit $rc): ${line:-no BBHEALTH line}"
  fi
  # With the first admin made, the sign-in probe has an account: "not checked" would be a hole here.
  if [ -n "${1:-}" ] && ! [[ "$line" == *'"whoami":{"ok":true'* ]]; then die "the health check did not sign the first admin in (whoami not ok): $line"; fi
  info "blackbranch health: ok"
}
expect_pinned() { # expect_pinned <version> <which> — stream-api and stream-ingest run that release's pulled images
  local v="$1" n out d
  for n in stream-api stream-ingest; do
    # shellcheck disable=SC2016 # JavaScript, not shell
    d=$(node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]]; process.stdout.write((t&&t.digest)||"")' "$W/digests.json" "$(app_repo "$n"):$v")
    out=$(box docker inspect -f '{{.Config.Image}}' "$(box docker compose --project-directory "$BOX" ps -q "$n")")
    [ "$out" = "$(app_repo "$n"):$v@$d" ] || die "$n runs $out, not release $2's pinned image ($(app_repo "$n"):$v@$d)"
  done
}
expect_status() { # blackbranch status: exit 0 (every service healthy) and the release named
  local out rc=0
  out=$(box blackbranch status 2>&1) || rc=$?
  printf '%s\n' "$out" | sed 's/^/   | /'
  [ "$rc" = 0 ] || die "blackbranch status: not every service is healthy (exit $rc)"
  grep -qE "^  release +$1 " <<<"$out" || die "blackbranch status does not name release $1"
  if [ -n "${2:-}" ]; then grep -qF "first admin: $2" <<<"$out" || die "blackbranch status does not show the first admin $2 (the data did not survive)"; fi
}

# ── usage ────────────────────────────────────────────────────────────────────────────────────
# Sampled every 2 s for the whole run: memory in use (MemTotal − MemAvailable), swap, and the free
# disk where Docker keeps its data. The report prints the peaks.
usage() {
  case "${1:-}" in
    start)
      mkdir -p "$W"
      if [ -f "$W/usage.pid" ] && kill -0 "$(cat "$W/usage.pid")" 2>/dev/null; then return 0; fi
      # shellcheck disable=SC2016 # the sampler's own script: expanded by the bash it starts, not here
      setsid bash -c 'root=$(docker info -f "{{.DockerRootDir}}" 2>/dev/null || echo /); [ -d "$root" ] || root=/
        while :; do
          m=$(awk "/^MemTotal:/{t=\$2} /^MemAvailable:/{a=\$2} /^SwapTotal:/{st=\$2} /^SwapFree:/{sf=\$2} END{printf \"%d %d %d\", (t-a)/1024, a/1024, (st-sf)/1024}" /proc/meminfo)
          d=$(df -Pk "$root" 2>/dev/null | awk "NR==2{printf \"%d\", \$4/1024}")
          echo "$(date +%s) $m ${d:-0}"; sleep 2
        done' >> "$W/usage.log" 2>/dev/null < /dev/null &
      echo $! > "$W/usage.pid"; info "sampling memory and disk every 2 s ($W/usage.log)" ;;
    report)
      [ -s "$W/usage.log" ] || { info "no usage samples"; return 0; }
      awk 'NR==1{mu=$2; ma=$3; sw=$4; df=$5; t0=$1} {if($2>mu)mu=$2; if($3<ma)ma=$3; if($4>sw)sw=$4; if($5<df)df=$5; t=$1}
           END{printf "   usage over %d s: memory in use at most %d MiB, MemAvailable at least %d MiB, swap at most %d MiB, least disk free %d MiB\n", t-t0, mu, ma, sw, df}' "$W/usage.log" ;;
    *) die "usage start|report" ;;
  esac
}

# ── prepare ──────────────────────────────────────────────────────────────────────────────────
wait_url() { # wait_url <url> <seconds>
  local end=$(( $(date +%s) + $2 ))
  until curl -fsS -o /dev/null "$1" 2>/dev/null; do [ "$(date +%s)" -lt "$end" ] || return 1; sleep 1; done
}
prepare() {
  local src="${1:?prepare <tree>}" a b c out d v
  if ! { [ -f "$src/install/compose.yaml" ] && [ -f "$src/tools/release.mjs" ]; }; then
    die "$src is not a release tree (no install/compose.yaml or tools/release.mjs)"
  fi
  [ ! -e "$W/key" ] || die "$W already holds a rehearsal's key: start again with a new RC_WORK (and a fresh machine)"
  read -r a b c <<<"$(versions)"
  mkdir -p "$W"; usage start
  ports_beside
  say "A throwaway signing key, and the tree trusting it ($a, $b, $c)"
  node "$src/tools/release.mjs" keygen --out "$W/key"
  rm -rf "$W/tree-A"; mkdir -p "$W/tree-A"
  rsync -a --exclude=.git/ --exclude=node_modules/ --exclude=.next/ "$src/" "$W/tree-A/"
  cp "$W/key/release-key.pub" "$W/tree-A/install/release-key.pub"
  # The tool that cuts the rehearsal's releases sits in a tree still holding the project's key: a cut
  # from --tree is refused with the key of the tool's own tree, so the project's key never signs one.
  rm -rf "$W/tool"; mkdir -p "$W/tool"
  rsync -a --exclude=node_modules/ "$src/tools" "$src/install" "$W/tool/"
  info "tree: $W/tree-A ($(find "$W/tree-A" -type f | wc -l) files), trusting $(cat "$W/key/release-key.pub")"

  say "The test domain resolves to this machine"
  if ! grep -qE "^127\.0\.0\.1 $DOMAIN api\.$DOMAIN matrix\.$DOMAIN\$" /etc/hosts; then
    echo "127.0.0.1 $DOMAIN api.$DOMAIN matrix.$DOMAIN" | box tee -a /etc/hosts >/dev/null
  fi
  [[ "$(getent hosts "matrix.$DOMAIN")" == '127.0.0.1 '* ]] || die "matrix.$DOMAIN does not resolve to 127.0.0.1"

  say "A local registry, and the feed served from $W/feed"
  docker rm -fv bb-rc-registry >/dev/null 2>&1 || true
  docker run -d --name bb-rc-registry -p "127.0.0.1:$REGISTRY_PORT:5000" "$REGISTRY_IMAGE" >/dev/null
  wait_url "http://127.0.0.1:$REGISTRY_PORT/v2/" 60 || die "the local registry did not answer"
  mkdir -p "$W/feed"
  if [ -f "$W/feed.pid" ]; then kill "$(cat "$W/feed.pid")" 2>/dev/null || true; fi
  setsid python3 -m http.server "$FEED_PORT" --bind 127.0.0.1 --directory "$W/feed" > "$W/feed.log" 2>&1 < /dev/null &
  echo $! > "$W/feed.pid"
  wait_url "$FEED/" 30 || die "the feed server did not answer on $FEED"
  info "registry localhost:$REGISTRY_PORT, feed $FEED"

  say "The third-party images' digests and sizes, looked up once (every release here pins the same ones)"
  # --sizes pulls each to read its size (cut refuses a release that leaves one out); then they are
  # removed again, so the install below fetches them as a fresh server does.
  node "$W/tree-A/tools/release.mjs" digests --tree "$W/tree-A" --out "$W/digests.json" --sizes
  sed 's/^/   /' "$W/digests.json"
  local ref
  # shellcheck disable=SC2016 # JavaScript, not shell
  while IFS= read -r ref; do docker image rm "$ref" >/dev/null 2>&1 || true; done < <(node -e 'for (const [k, v] of Object.entries(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")))) console.log(`${k.split("@")[0]}@${v.digest}`)' "$W/digests.json")
}

# forget_image <repo> <version> <digest> — a pushed image of ours off this machine, so the box must pull
# it. Except one a release installed here already runs (its compose.yaml, or one under releases/, names
# the digest): on Docker's classic image store (Docker 28, the public runner) an unchanged image builds to
# the same digest, and removing the new tag alone also drops every digest name of that image in the
# same repository — the very name the box runs it by (…/stream-api:A@sha256:X), and its updater then
# stops on "this server's stream-api image is not here". Kept, the box finds it present, as a real box
# does when a release reuses an unchanged image. (The containerd store, Docker 29, gives each build its
# own digest: nothing is kept there.)
forget_image() {
  if box grep -qsF "@$3" "$BOX/compose.yaml" || box grep -rqsF --include=compose.yaml "@$3" "$BOX/releases"; then
    info "${1##*/}: the same image as a release installed here runs ($3): kept on this machine"; return 0
  fi
  docker image rm "$1:$2" >/dev/null 2>&1 || true
  if docker image inspect "$1@$3" >/dev/null 2>&1; then docker image rm "$1@$3" >/dev/null 2>&1 || true; fi
}
# release_images <which> — the release's own images, built from its tree, pushed to the local registry (their
# digests and sizes added to the digests table cut reads), then removed from this machine (forget_image):
# an install or an update here must PULL them, as a real box does.
release_images() {
  local which="$1" v t0 n r d out
  v=$(version_of "$which")
  say "Release $which's own images ($v): built from its tree, pushed to localhost:$REGISTRY_PORT"
  t0=$(date +%s)
  node "$W/tree-$which/tools/release.mjs" image --version "$v" --tree "$W/tree-$which" --web-image "$WEB_REPO" --push --digests "$W/digests.json" \
    > "$W/image-$which.log" 2>&1 || { tail -40 "$W/image-$which.log"; die "release $which's images did not build or push"; }
  grep '^pushed ' "$W/image-$which.log" | sed 's/^/   /'
  info "built and pushed in $(( $(date +%s) - t0 )) s"
  for n in "${APP_NAMES[@]}"; do
    r=$(app_repo "$n")
    # shellcheck disable=SC2016 # JavaScript, not shell
    d=$(node -e 'const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]]; process.stdout.write((t&&t.digest)||"")' "$W/digests.json" "$r:$v")
    [ -n "$d" ] || die "no digest for $r:$v in the table"
    # The registry holds exactly that digest under the release's tag.
    out=$(curl -fsSI -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json' \
      "http://127.0.0.1:$REGISTRY_PORT/v2/${r#localhost:"$REGISTRY_PORT"/}/manifests/$v" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: //p')
    [ "$out" = "$d" ] || die "$r:$v is $out in the registry, not $d"
    forget_image "$r" "$v" "$d"
    [ "$n" != web ] || echo "$d" > "$W/web-digest-$which"
  done
  [ "$which" != A ] || cp "$W/web-digest-A" "$W/web-digest"
}

# ── cut ──────────────────────────────────────────────────────────────────────────────────────
# make_tree B|C — B: A's tree and one changed file; C: B's tree with stream-api's socket broken.
# E: A's tree with C's break, for the published install (its updater runs THIS tree's `blackbranch health`
# once it has switched — install_files puts the new release's host command in place first — so the
# same WebSocket probe fails it).
make_tree() {
  local which="$1" from n
  case "$which" in A) return 0 ;; B|D|E) from=A ;; C) from=B ;; *) die "a release is A, B, C, D or E" ;; esac
  [ -d "$W/tree-$from" ] || make_tree "$from"
  rm -rf "$W/tree-$which"; cp -a "$W/tree-$from" "$W/tree-$which"
  case "$which" in
    B) printf 'release candidate rehearsal: tree B (%s)\n' "$(version_of B)" > "$W/tree-B/$MARKER_FILE" ;;
    C|E)
      n=$(grep -cxF "$WS_ANCHOR" "$W/tree-$which/stream-api/ws-hub.js" || true)
      [ "$n" = 1 ] || die "stream-api/ws-hub.js has $n lines \"$WS_ANCHOR\" (expected 1): release $which cannot be broken where the health check looks — update WS_ANCHOR"
      WS_BREAK="$WS_BREAK" awk -v a="$WS_ANCHOR" '{ print } $0 == a { print ENVIRON["WS_BREAK"] }' "$W/tree-$from/stream-api/ws-hub.js" > "$W/tree-$which/stream-api/ws-hub.js"
      [ "$(grep -cxF "$WS_BREAK" "$W/tree-$which/stream-api/ws-hub.js")" = 1 ] || die "release $which's break did not apply" ;;
  esac
}
cut_release() {
  local which="$1" v prev
  v=$(version_of "$which")
  if ! { [ -f "$W/key/release-signing.key" ] && [ -s "$W/digests.json" ]; }; then die "run prepare first"; fi
  make_tree "$which"
  release_images "$which"
  # A feed is newer than the last one only by its `published` second: never cut two in one second.
  prev=$(stat -c %Y "$W/feed/stable.json" 2>/dev/null || echo 0)
  while [ "$(date +%s)" -le "$prev" ]; do sleep 1; done
  say "Cutting release $which ($v)"
  [ -f "$W/tool/tools/release.mjs" ] || die "run prepare first (no $W/tool)"
  node "$W/tool/tools/release.mjs" cut --version "$v" --channel stable --key "$W/key/release-signing.key" --out "$W/feed" \
    --tree "$W/tree-$which" --digests "$W/digests.json" --web-image "$WEB_REPO" --base-url "$FEED" \
    --notes "Release candidate rehearsal: release $which." | sed 's/^/   /'
  node "$W/tree-$which/tools/release.mjs" verify --feed "$W/feed/stable.json" --key "$W/key/release-key.pub" | sed 's/^/   /'
  grep -q "^BOOTSTRAP_VERSION=\"$v\"\$" "$W/feed/install.sh" || die "the one-line installer is not stamped with $v"
}

# ── install ──────────────────────────────────────────────────────────────────────────────────
# ports_held <when> — what holds ports 80 and 443 (every socket state, with its process) and which
# containers publish them: printed before each install, and again when a step failed.
ports_held() {
  local out
  say "Ports 80 and 443 $1"
  out=$({ box ss -Htuanp '( sport = :80 or sport = :443 )'; box docker ps -a --format '{{.Names}} {{.Status}} {{.Ports}}' | grep -E ':(80|443)->'; } 2>&1 || true)
  if [ -n "$out" ]; then printf '%s\n' "$out" | sed 's/^/   | /'; else info "nothing holds either"; fi
}
# ports_beside — some GitHub runners run a proxy of GitHub's own on 127.0.0.2:443 (outbound-proxy; seen
# 2026-12-22, actions/runner-images issue 15496), and a port held on one address cannot be published on
# all of them, as the bundle does: caddy did not start, three times. The proxy is left alone. Only where
# another loopback address holds 80 or 443, Docker is told to publish on 127.0.0.1, where the test domain
# resolves, for every network made after this (a machine's setting: the release itself is not changed).
ports_beside() {
  local conf="${RC_DOCKER_CONF:-/etc/docker/daemon.json}" held new
  held=$(ss -Hltn '( sport = :80 or sport = :443 )' | awk '{print $4}' | grep -E '^127\.' | grep -v '^127\.0\.0\.1:' || true)
  if [ -z "$held" ]; then info "no other loopback address holds port 80 or 443"; return 0; fi
  say "$(tr '\n' ' ' <<<"$held")is held by this machine: Docker publishes on 127.0.0.1 here"
  # shellcheck disable=SC2016 # JavaScript, not shell
  new=$({ box cat "$conf" 2>/dev/null || true; } | node -e 'const s=require("fs").readFileSync(0,"utf8").trim(); const c=s?JSON.parse(s):{}; const o=c["default-network-opts"]??={}; (o.bridge??={})["com.docker.network.bridge.host_binding_ipv4"]="127.0.0.1"; console.log(JSON.stringify(c,null,2))') \
    || die "$conf could not be read as JSON"
  printf '%s\n' "$new" | box tee "$conf" >/dev/null
  box systemctl restart docker || die "Docker did not restart with $conf"
}
one_line() { # the published form, exactly as an operator types it (the feed's install.sh, piped)
  curl -fsSL "$FEED/install.sh" | box bash -s -- --domain "$DOMAIN" --mode internal --site-name "$SITE_NAME" \
    --release-key "$W/key/release-key.pub" --no-swap
}
install_box() {
  local a t0 rc=0 d
  a=$(version_of A); d=$(cat "$W/web-digest")
  [ ! -e "$BOX/.env" ] || die "$BOX already holds an install: this runs on a fresh machine only"
  for n in "${APP_NAMES[@]}"; do
    ! docker image inspect "$(app_repo "$n"):$a" >/dev/null 2>&1 || die "$(app_repo "$n"):$a is already on this machine: the install would not pull it"
  done
  ! docker image inspect "$WEB_REPO@$d" >/dev/null 2>&1 || die "the site's image is already on this machine: the install would not pull it"
  grep -q "^BOOTSTRAP_VERSION=\"$a\"\$" "$W/feed/install.sh" || die "the feed's install.sh is not release A's (cut A first)"
  ports_held "before the install"
  say "curl -fsSL $FEED/install.sh | sudo bash -s -- --domain $DOMAIN --mode internal --site-name \"$SITE_NAME\" --release-key … --no-swap"
  t0=$(date +%s)
  # Its output, minus the setup link (the link is the way in to the first admin: never in a log).
  set +e; one_line 2>&1 | tee "$W/install-1.log" | grep -v 'setup?token='; rc=${PIPESTATUS[0]}; set -e
  info "the one-line install: exit $rc in $(( $(date +%s) - t0 )) s"
  [ "$rc" = 0 ] || die "the one-line install failed (exit $rc)"
  grep -q "Fetching release $a" "$W/install-1.log" || die "the installer did not fetch release $a"
  grep -q "setup?token=" "$W/install-1.log" || die "the install printed no setup link"
  ! grep -q "Building the images" "$W/install-1.log" || die "the install built images: a release's are pulled by digest, never built on the box"
  grep -q "Fetching the images of release $a by digest" "$W/install-1.log" || die "the install did not fetch the release's images by digest"
}

# ── first boot ───────────────────────────────────────────────────────────────────────────────
box_snapshot() { # what a second run must leave as it was: .env, the release, every container
  box sha256sum "$BOX/.env" | cut -d' ' -f1
  box readlink "$BOX/release"
  box docker ps -a --no-trunc --format '{{.Names}} {{.ID}} {{.Image}}' | grep -v ' bb-rc-registry ' | LC_ALL=C sort
}
# page_has <url> <text> — read whole, then matched: `curl | grep -q` fails under pipefail when grep
# stops reading first (curl: (23) on the first run of this rehearsal).
page_has() { local body; body=$(curl -fsSk "$1") || return 1; grep -qF -- "$2" <<<"$body"; }
first_admin() { # setup's first step through the site's own API; then the setup link is retired
  local tok pw out
  say "Setup's first step through the site's own API: the first admin (the later steps sign in with a browser)"
  tok=$(box cat "$BOX/state/setup-token")
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::add-mask::$tok"; fi
  pw=$(openssl rand -hex 16)
  out=$(curl -sSk -X POST "https://$DOMAIN/api/setup/admin" -H "Origin: https://$DOMAIN" -H 'Content-Type: application/json' \
    --data-binary @- <<<"{\"token\":\"$tok\",\"username\":\"$ADMIN\",\"password\":\"$pw\"}")
  [[ "$out" == *"\"matrixId\":\"@$ADMIN:$DOMAIN\""* ]] || die "the first admin was not made: $out"
  out=$(box blackbranch setup-link 2>&1 || true)
  grep -qF "first admin (@$ADMIN:$DOMAIN) exists" <<<"$out" || die "the setup link still works after the first admin: $out"
  info "@$ADMIN:$DOMAIN made; the setup link is retired"
}
check_install() {
  local a pub out before after t0 rc=0
  a=$(version_of A); pub=$(cat "$W/key/release-key.pub")
  say "Release A ($a) runs, every service healthy"
  expect_runs "$a"
  expect_status "$a"
  [ "$(env_of BB_UPDATE_FEED)" = "$FEED" ] || die ".env BB_UPDATE_FEED is not the feed the one-line form came from"
  [ "$(env_of BB_RELEASE_KEY)" = "$pub" ] || die ".env BB_RELEASE_KEY is not the test key"
  out=$(box docker inspect -f '{{.Config.Image}}' "$(box docker compose --project-directory "$BOX" ps -q web)")
  [ "$out" = "$WEB_REPO:$a@$(cat "$W/web-digest")" ] || die "web runs $out, not the release's pinned image"
  expect_pinned "$a" A
  info "the site, stream-api and stream-ingest run the release's pinned images, pulled from the registry"
  for n in stream-api stream-ingest web; do
    # shellcheck disable=SC2016 # sh inside the container, not this shell
    out=$(box docker compose --project-directory "$BOX" exec -T "$n" sh -c 'for t in npm npx corepack yarn yarnpkg pnpm; do command -v "$t" || true; done') \
      || die "could not look inside $n's container"
    [ -z "$out" ] || die "$n's image holds a package manager: $out"
  done
  info "no npm, npx, corepack or yarn in the site's, stream-api's or stream-ingest's image"

  say "The setup page and the homeserver answer"
  page_has "https://$DOMAIN/setup" "$SITE_NAME" || die "https://$DOMAIN/setup does not answer with the site's name"
  page_has "https://matrix.$DOMAIN/_matrix/client/versions" '"versions"' || die "the homeserver's versions do not answer"
  page_has "https://matrix.$DOMAIN/_matrix/client/v1/auth_metadata" "\"issuer\":\"https://matrix.$DOMAIN/auth/\"" \
    || die "the homeserver's sign-in metadata does not name its account server"
  info "https://$DOMAIN/setup, https://matrix.$DOMAIN versions and auth_metadata answer"

  first_admin
  expect_health admin

  say "A second run of the one-line form changes nothing"
  before=$(box_snapshot)
  t0=$(date +%s)
  one_line > "$W/install-2.log" 2>&1 || rc=$?
  info "second run: exit $rc in $(( $(date +%s) - t0 )) s"
  [ "$rc" = 0 ] || { grep -v 'setup?token=' "$W/install-2.log" | tail -40; die "the second run failed (exit $rc)"; }
  ! grep -q 'Fetching release' "$W/install-2.log" || die "the second run fetched the release again"
  after=$(box_snapshot)
  if [ "$before" != "$after" ]; then diff <(echo "$before") <(echo "$after") | sed 's/^/   /' || true; die "the second run changed .env, the release or a container"; fi
  info ".env, the release pointer and every container are as they were"
  expect_status "$a" "@$ADMIN:$DOMAIN"
}

# ── updates ──────────────────────────────────────────────────────────────────────────────────
run_update() { # run_update <version> <log> → the update's exit status
  local rc=0 t0; t0=$(date +%s)
  box blackbranch update --check 2>&1 | sed 's/^/   | /' || true
  box blackbranch update --apply "$1" > "$2" 2>&1 || rc=$?
  sed 's/^/   | /' "$2"
  info "blackbranch update --apply $1: exit $rc in $(( $(date +%s) - t0 )) s"
  return "$rc"
}
update_good() {
  local a b rc=0
  a=$(version_of A); b=$(version_of B)
  say "Update A ($a) → B ($b), the named-release path"
  run_update "$b" "$W/update-B.log" || rc=$?
  [ "$rc" = 0 ] || die "the update to $b failed (exit $rc)"
  expect_last updated "$a" "$b"
  expect_runs "$b"
  box cmp -s "$W/tree-B/$MARKER_FILE" "$BOX/release/$MARKER_FILE" || die "the release in use does not hold B's changed file"
  info "B's changed file is in the release in use"
  expect_pinned "$b" B
  ! grep -q "did not build\| build " "$W/update-B.log" || die "the update built images: a release's are pulled by digest"
  expect_status "$b" "@$ADMIN:$DOMAIN"
  expect_health admin
}
update_bad() {
  local b c rc=0 out
  b=$(version_of B); c=$(version_of C)
  say "Update B ($b) → C ($c), whose health check must fail: the box goes back to B"
  run_update "$c" "$W/update-C.log" || rc=$?
  [ "$rc" != 0 ] || die "the update to $c exited 0: a release that fails its health check must not report success"
  grep -q "ROLLED BACK: $c" "$W/update-C.log" || die "the update did not say it rolled back"
  grep -q 'the socket closed before a frame' "$W/update-C.log" || die "C failed, but not where it was broken (the WebSocket probe)"
  expect_last rolled-back "$b" "$c"
  expect_runs "$b"
  expect_pinned "$b" B
  info "after the rollback stream-api and stream-ingest run B's images again"
  expect_status "$b" "@$ADMIN:$DOMAIN"
  expect_health admin
}

# ── the fourth stage: from the last published release ─────────────────────────────────────────
PUBLISHED_BASE="${RC_PUBLISHED_BASE:-https://blackbranch.app/releases}"
# published <tree> — the newest release the live feeds name, verified with the project's own key (the
# tree's install/release-key.pub, read before prepare replaces it), and its one-line installer.
published() {
  local src="${1:?published <tree>}" P="$W/published" ch best="" bestch="" v out inst want
  { [ -f "$src/install/release-key.pub" ] && [ -f "$src/tools/release.mjs" ]; } || die "$src is not a release tree"
  [ ! -e "$W/key" ] || die "run published before prepare (prepare makes the tree trust the throwaway key)"
  rm -rf "${P:?}"; mkdir -p "$P"
  head -1 "$src/install/release-key.pub" > "$P/key.pub"
  say "The last published release: the live feeds at $PUBLISHED_BASE, checked with $(cat "$P/key.pub")"
  for ch in stable beta; do
    if ! curl -fsS --max-time 60 --max-filesize 262144 -o "$P/$ch.json" "$PUBLISHED_BASE/$ch.json" 2>/dev/null; then
      info "$ch: no feed"; rm -f "${P:?}/${ch:?}.json"; continue
    fi
    out=$(node "$src/tools/release.mjs" verify --feed "$P/$ch.json" --key "$P/key.pub" 2>&1) || die "the live $ch feed does not verify with the project's key: $out"
    info "$ch: $out"
    # shellcheck disable=SC2016 # JavaScript, not shell
    v=$(node -e 'const e=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(JSON.parse(Buffer.from(e.payload,"base64")).version)' "$P/$ch.json")
    if [ -z "$best" ] || [ "$(node "$src/install/update/release.mjs" compare "$v" "$best")" = 1 ]; then best="$v"; bestch="$ch"; fi
  done
  [ -n "$best" ] || die "no live feed names a release at $PUBLISHED_BASE"
  # shellcheck disable=SC2016 # JavaScript, not shell
  node -e 'const fs=require("fs"); const e=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const m=JSON.parse(Buffer.from(e.payload,"base64"));
    if (!(Date.parse(m.expires) > Date.now())) { console.error(`the live feed expired ${m.expires}: no install can read it`); process.exit(1); }
    fs.writeFileSync(process.argv[2], JSON.stringify(m, null, 2) + "\n");' "$P/$bestch.json" "$P/manifest.json" || die "the published release cannot be installed today"
  inst=install.sh; [ "$bestch" = stable ] || inst="install-$bestch.sh"
  curl -fsS --max-time 60 --max-filesize 1048576 -o "$P/installer.sh" "$PUBLISHED_BASE/$inst" || die "$PUBLISHED_BASE/$inst does not answer"
  # The installer is what runs as root: its stamp must be the signed release's, to the byte.
  # shellcheck disable=SC2016 # JavaScript, not shell
  want=$(node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const base=process.argv[2].replace(/\/+$/,"");
    console.log([`BOOTSTRAP_VERSION="${m.version}"`, `BOOTSTRAP_SHA256="${m.source.sha256}"`, `BOOTSTRAP_SIZE="${m.source.size}"`, `BOOTSTRAP_BASE="${base}"`, `BOOTSTRAP_CHANNEL="${m.channel}"`].join("\n"))' \
    "$P/manifest.json" "$PUBLISHED_BASE")
  [ "$(grep -E '^BOOTSTRAP_(VERSION|SHA256|SIZE|BASE|CHANNEL)=' "$P/installer.sh")" = "$want" ] \
    || die "$inst is not stamped with the signed release $best (its BOOTSTRAP_ lines differ from the feed's manifest)"
  if curl -fsS --max-time 60 --max-filesize 65536 -o "$P/installer.sh.sig" "$PUBLISHED_BASE/$inst.sig" 2>/dev/null \
     && curl -fsS --max-time 60 --max-filesize 65536 -o "$P/installer.sh.sha256" "$PUBLISHED_BASE/$inst.sha256" 2>/dev/null; then
    sed -i "s/  $inst\$/  installer.sh/" "$P/installer.sh.sha256"
    node "$src/tools/release.mjs" verify --installer "$P/installer.sh" --key "$P/key.pub" | sed 's/^/   /' || die "$inst's signature does not verify with the project's key"
  else
    rm -f "${P:?}/installer.sh.sig" "${P:?}/installer.sh.sha256"
    info "$inst has no signature beside it (a release from before the installer's signature): its stamp is checked against the signed feed"
  fi
  echo "$best" > "$P/version"; echo "$bestch" > "$P/channel"
  info "the last published release: $best ($bestch); the candidate updates it as $(version_d "$best")"
}
install_published() {
  local pv t0 rc=0
  pv=$(cat "$W/published/version" 2>/dev/null) || die "run the published step first"
  [ -s "$W/feed/stable.json" ] || die "cut E first: the box reads this feed as soon as it is installed"
  [ ! -e "$BOX/.env" ] || die "$BOX already holds an install: this runs on a fresh machine only"
  ports_held "before the install"
  say "The published $pv installer, as a person pipes it — trusting the throwaway key, reading this feed"
  t0=$(date +%s)
  set +e
  box bash -s -- --domain "$DOMAIN" --mode internal --site-name "$SITE_NAME" --release-key "$W/key/release-key.pub" \
    --update-feed "$FEED" --update-channel stable --no-swap < "$W/published/installer.sh" 2>&1 | tee "$W/install-published.log" | grep -v 'setup?token='
  rc=${PIPESTATUS[0]}; set -e
  info "the published installer: exit $rc in $(( $(date +%s) - t0 )) s"
  [ "$rc" = 0 ] || die "the published release did not install (exit $rc)"
  grep -q "Fetching release $pv" "$W/install-published.log" || die "the installer did not fetch the published release $pv"
}
check_published() {
  local pv; pv=$(cat "$W/published/version" 2>/dev/null) || die "run the published step first"
  say "The published release ($pv) runs, every service healthy"
  expect_runs "$pv"
  expect_status "$pv"
  [ "$(env_of BB_UPDATE_FEED)" = "$FEED" ] || die ".env BB_UPDATE_FEED is not this rehearsal's feed"
  [ "$(env_of BB_RELEASE_KEY)" = "$(cat "$W/key/release-key.pub")" ] || die ".env BB_RELEASE_KEY is not the throwaway key"
  [ "$(env_of BB_UPDATE_CHANNEL)" = stable ] || die ".env BB_UPDATE_CHANNEL is not stable (the channel D is cut on)"
  first_admin
  expect_health admin
  # The homeserver's schema before any update: after a rollback it must be this again (the snapshot).
  synapse_schema > "$W/published/synapse-schema" || die "could not read the homeserver's schema version"
  info "the homeserver's database schema: $(cat "$W/published/synapse-schema")"
}
synapse_schema() { # the version Synapse's database is at (its schema_version row)
  local v
  v=$(box docker compose --project-directory "$BOX" exec -T postgres psql -U postgres -d synapse -qAt -c 'SELECT version FROM schema_version' 2>/dev/null) || return 1
  [[ "$v" =~ ^[0-9]{1,4}$ ]] || return 1
  printf '%s\n' "$v"
}
# expect_compose_images <never> — every running container of the install's compose project runs an image
# its compose.yaml names (with .env's release filled in), and none is release <never>'s. Found by the
# project's label, not `compose ps`: a service only the newer release has (an orphan to the older
# compose.yaml) is still seen.
expect_compose_images() {
  local want cid img n=0 project
  want=$(box docker compose --project-directory "$BOX" config --images 2>/dev/null) || die "docker compose config --images failed"
  project=$(env_of COMPOSE_PROJECT_NAME || true); project="${project:-$(basename "$BOX")}"
  for cid in $(box docker ps -q --filter "label=com.docker.compose.project=$project"); do
    img=$(box docker inspect -f '{{.Config.Image}}' "$cid")
    grep -qxF -- "$img" <<<"$want" || die "a container runs $img, which this install's compose.yaml does not name"
    case "$img" in *":$1"|*":$1@"*) die "a container still runs release $1's image $img" ;; esac
    n=$((n + 1))
  done
  [ "$n" -gt 0 ] || die "no container of the install runs"
  info "all $n running containers run images the release in use names; none is $1's"
}
# The one way back the product has: an update whose health check fails goes back by itself (it never
# moves to an older release after a good one). Here the PUBLISHED release's own updater meets a release
# above it that fails (E: C's break), and must put the box back on the published release and its data.
rollback_to_published() {
  local pv e rc=0 s0 s1
  pv=$(cat "$W/published/version" 2>/dev/null) || die "run the published step first"
  s0=$(cat "$W/published/synapse-schema" 2>/dev/null) || die "run check-published first"
  e=$(version_of E)
  say "Update the published $pv → $e (broken on purpose), by $pv's own updater: it must go back to $pv by itself"
  run_update "$e" "$W/update-E.log" || rc=$?
  [ "$rc" != 0 ] || die "the update to $e exited 0: a release that fails its health check must not report success"
  grep -q "ROLLED BACK: $e" "$W/update-E.log" || die "the published updater did not say it rolled back"
  grep -q 'the socket closed before a frame' "$W/update-E.log" || die "E failed, but not where it was broken (the WebSocket probe)"
  expect_last rolled-back "$pv" "$e"
  expect_runs "$pv"
  expect_compose_images "$e"
  s1=$(synapse_schema) || die "could not read the homeserver's schema version after the rollback"
  [ "$s1" = "$s0" ] || die "the homeserver's database is at schema $s1 after the rollback, not $s0 as before the update"
  info "the homeserver's database is back at schema $s1"
  expect_status "$pv" "@$ADMIN:$DOMAIN"
  expect_health admin
  page_has "https://matrix.$DOMAIN/_matrix/client/versions" '"versions"' || die "the homeserver's versions do not answer"
  page_has "https://matrix.$DOMAIN/_matrix/client/v1/auth_metadata" "\"issuer\":\"https://matrix.$DOMAIN/auth/\"" \
    || die "the homeserver's sign-in metadata does not name its account server"
  curl -fsSk -o /dev/null "https://matrix.$DOMAIN/auth/login" || die "the sign-in page (https://matrix.$DOMAIN/auth/login) does not answer"
  info "the homeserver, its sign-in metadata and the sign-in page answer"
}
# homeserver_message — the first admin makes a room, sends a message and reads it back, through the
# homeserver's public name: after the update its database takes writes, not only sign-ins. The token
# goes to curl on stdin and is never printed.
homeserver_message() {
  local tok hs="https://matrix.$DOMAIN/_matrix/client/v3" room text out
  tok=$(box docker compose --project-directory "$BOX" exec -T mas mas-cli manage issue-compatibility-token "$ADMIN" "RCMSG$(date +%s)" 2>&1 | grep -oE 'mct_[A-Za-z0-9_]+' | head -1 || true)
  [ -n "$tok" ] || die "the account server issued no token for $ADMIN"
  text="release candidate message $(date +%s)"
  as_admin() { printf 'Authorization: Bearer %s\n' "$tok" | curl -sSk -m 30 -H @- "$@"; }
  room=$(as_admin -X POST --data '{"preset":"private_chat"}' "$hs/createRoom" | sed -n 's/.*"room_id":"\([^"]*\)".*/\1/p')
  [ -n "$room" ] || die "the homeserver made no room for the first admin"
  out=$(as_admin -X PUT --data "{\"msgtype\":\"m.text\",\"body\":\"$text\"}" "$hs/rooms/$room/send/m.room.message/rc1")
  [[ "$out" == *'"event_id"'* ]] || die "the homeserver did not take a message"
  out=$(as_admin "$hs/rooms/$room/messages?dir=b&limit=5")
  grep -qF "$text" <<<"$out" || die "the message sent to the homeserver does not read back"
  info "a message sent to the homeserver reads back"
}
# What the homeserver's two services did to their databases as they started on the new release.
homeserver_steps() {
  say "The homeserver's own database steps in this update"
  box docker compose --project-directory "$BOX" logs --no-color synapse mas 2>/dev/null \
    | grep -E 'prepare_database|Running pending database migrations|Starting up version|background_updates' | cut -c1-240 | sed 's/^/   | /' || true
  info "the homeserver's database schema: $(cat "$W/published/synapse-schema" 2>/dev/null || echo unknown) before, $(synapse_schema || echo unknown) after"
}
update_from_published() {
  local pv d rc=0
  pv=$(cat "$W/published/version" 2>/dev/null) || die "run the published step first"
  d=$(version_of D)
  say "Update the published $pv → the candidate $d, by $pv's own updater — its database to this release's"
  run_update "$d" "$W/update-D.log" || rc=$?
  [ "$rc" = 0 ] || die "the update from the published $pv to $d failed (exit $rc)"
  expect_last updated "$pv" "$d"
  expect_runs "$d"
  expect_pinned "$d" D
  homeserver_steps
  expect_status "$d" "@$ADMIN:$DOMAIN"
  expect_health admin
  homeserver_message
}

logs() {
  ports_held "now, after the failure"
  box docker compose --project-directory "$BOX" ps -a 2>&1 || true
  box docker compose --project-directory "$BOX" logs --no-color --tail 150 2>&1 || true
  for f in update-last.json update-state.json update-feed.json; do echo "--- results/$f"; box cat "$BOX/results/$f" 2>/dev/null || true; done
  for f in install-1.log install-2.log update-B.log update-C.log install-published.log update-E.log update-D.log image.log feed.log; do
    [ -f "$W/$f" ] && { echo "--- $f (last 60 lines)"; grep -v 'setup?token=' "$W/$f" | tail -60; }
  done
  usage report
}

step="${1:-}"; shift || true
case "$step" in
  versions)      versions ;;
  version)       version_of "${1:?version A|B|C|D}" ;;
  prepare)       prepare "$@" ;;
  cut)           cut_release "${1:?cut A|B|C|D|E}" ;;
  tree)          make_tree "${1:?tree B|C|D|E}" ;;
  published)     published "$@" ;;
  install-published) install_published ;;
  check-published)   check_published ;;
  rollback-to-published) rollback_to_published ;;
  update-from-published) update_from_published ;;
  install)       install_box ;;
  check-install) check_install ;;
  update-good)   update_good ;;
  update-bad)    update_bad ;;
  usage)         usage "$@" ;;
  ports)         ports_beside ;;
  logs)          logs ;;
  *) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"; [ -z "$step" ] || exit 2 ;;
esac
