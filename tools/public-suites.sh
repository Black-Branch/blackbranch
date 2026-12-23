#!/usr/bin/env bash
# Every test suite of a public tree, run the way the public CI runs them — and the proof that no
# test needs a production database: DATABASE_URL and DB_PASSWORD are removed from the environment
# before anything starts.
#
#   tools/public-suites.sh [<tree>] [stream-api|stream-ingest|web|install|install:<n>/<of>]…   (default: all four)
#
# install:<n>/<of> runs one shard of the install suite: the files tools/install-shards.mjs names for
# shard n of of (CI runs the shards side by side). Plain `install` runs the whole folder, as at a desk.
# A malformed, out-of-range or empty shard stops the run before any test starts.
#
# SUITES_DB_URL (optional): an EMPTY throwaway Postgres (pgvector) the database tests may use. It is
# filled the way an install fills its own — install/migrate.sh: the baseline, then every newer
# migration — and handed to the suites as SQL_PARSE_DATABASE_URL. It must be on this machine (or
# SUITES_DB_THROWAWAY=1) and hold no relation at all, or nothing runs. Without it those tests skip, as
# they do on a laptop; with CI set they refuse to (the public CI sets both).
set -euo pipefail

tree="$(cd "${1:-$(dirname "$0")/..}" && pwd)"
shift || true
suites=("$@")
[ "${#suites[@]}" -gt 0 ] || suites=(stream-api stream-ingest web install)

# No connection a shell may carry reaches the suites: only SUITES_DB_URL, checked below.
unset DATABASE_URL DB_PASSWORD SQL_PARSE_DATABASE_URL PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE PGPASSFILE
export PGPASSFILE=/dev/null
if [ -n "${SUITES_DB_URL:-}" ]; then
  # libpq's own variables, from the URL, for the migration runner (one value per line; no eval).
  mapfile -t pg < <(node -e '
    const u = new URL(process.argv[1]);
    for (const v of [u.hostname, u.port || "5432", decodeURIComponent(u.username), decodeURIComponent(u.password), u.pathname.slice(1)]) console.log(v);
  ' "$SUITES_DB_URL")
  export PGHOST="${pg[0]}" PGPORT="${pg[1]}" PGUSER="${pg[2]}" PGPASSWORD="${pg[3]}" PGDATABASE="${pg[4]}"
  # A throwaway is on this machine, and EMPTY: the suites write and delete rows, and migrate.sh would
  # happily take a database that already has its history. Anything else is refused before a query.
  case "$PGHOST" in localhost|127.0.0.1|::1|'[::1]') ;; *)
    [ "${SUITES_DB_THROWAWAY:-}" = "1" ] || { echo "public-suites: SUITES_DB_URL is not on this machine ($PGHOST) — set SUITES_DB_THROWAWAY=1 if it truly is a throwaway" >&2; exit 2; } ;;
  esac
  rel=$(psql -X -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')") \
    || { echo "public-suites: cannot reach SUITES_DB_URL" >&2; exit 2; }
  [ "$rel" = "0" ] || { echo "public-suites: SUITES_DB_URL is not an empty database ($rel relations) — the suites need a fresh throwaway" >&2; exit 2; }
  MIGRATIONS_DIR="$tree/migrations" bash "$tree/install/migrate.sh"
  export SQL_PARSE_DATABASE_URL="$SUITES_DB_URL"
fi

# The web suite's memory cap: an uncapped web suite once took the owner's editor down (out of memory).
# It runs inside a systemd user scope with MemoryMax=8G where one can be made, and as it is where one
# cannot (a CI runner, a container): a probe decides, never a guess. A caller that already holds this
# run under a cap of 8G or less is left alone: a new user scope is a sibling of the caller's cgroup, not
# a child, so it would run the suite OUTSIDE the caller's cap. (PUBLIC_SUITES_CGROUP_ROOT and
# PUBLIC_SUITES_SELF_CGROUP stand in for /sys/fs/cgroup and /proc/self/cgroup in its test.)
WEB_MEMORY_MAX=8G WEB_MEMORY_MAX_BYTES=$((8 * 1024 * 1024 * 1024))
held_under_cap() {
  local root="${PUBLIC_SUITES_CGROUP_ROOT:-/sys/fs/cgroup}" rel dir max
  rel=$(sed -n 's/^0:://p' "${PUBLIC_SUITES_SELF_CGROUP:-/proc/self/cgroup}" 2>/dev/null) || return 1
  [ -n "$rel" ] || return 1
  dir="$root${rel%/}"
  while [ "${#dir}" -gt "${#root}" ]; do
    max=""; [ -r "$dir/memory.max" ] && read -r max < "$dir/memory.max"
    if [[ "$max" =~ ^[0-9]+$ ]] && [ "$max" -le "$WEB_MEMORY_MAX_BYTES" ]; then return 0; fi
    dir="${dir%/*}"
  done
  return 1
}
with_memory_cap() {
  if held_under_cap; then
    echo "   already under a memory cap of $WEB_MEMORY_MAX or less: the suite runs inside it"
    "$@"
  elif command -v systemd-run >/dev/null 2>&1 \
      && timeout 30 systemd-run --user --scope -p MemoryMax="$WEB_MEMORY_MAX" --quiet true >/dev/null 2>&1; then
    echo "   memory cap $WEB_MEMORY_MAX (systemd-run --user --scope)"
    systemd-run --user --scope -p MemoryMax="$WEB_MEMORY_MAX" --quiet "$@"
  else
    echo "   no memory cap: systemd-run --user cannot make a scope here (a CI runner or a container) — the suite runs as it is"
    "$@"
  fi
}

failed=()
for s in "${suites[@]}"; do
  echo "== suite: $s"
  case "$s" in
    stream-api|stream-ingest)
      (cd "$tree/$s" && { [ -d node_modules ] || PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --no-audit --no-fund --loglevel=error; } && npm test) || failed+=("$s") ;;
    web)
      (cd "$tree/web" && { [ -d node_modules ] || npm ci --no-audit --no-fund --loglevel=error; } && with_memory_cap npm test) || failed+=("$s") ;;
    install)
      (cd "$tree" && node tools/tmp-guard.mjs node --test install/) || failed+=("$s") ;;
    install:*)
      [[ "$s" =~ ^install:([1-9][0-9]*)/([1-9][0-9]*)$ ]] || { echo "public-suites: a shard is install:<n>/<of>, not $s" >&2; exit 2; }
      # The list first, on its own: an empty one would hand node no file, and node would run the whole tree.
      files=$(cd "$tree" && node tools/install-shards.mjs "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}") || exit 2
      mapfile -t list <<<"$files"
      (cd "$tree" && node tools/tmp-guard.mjs node --test "${list[@]}") || failed+=("$s") ;;
    *) echo "public-suites: unknown suite $s" >&2; exit 2 ;;
  esac
done
if [ "${#failed[@]}" -gt 0 ]; then echo "public-suites: failed: ${failed[*]}" >&2; exit 1; fi
echo "== every suite passed"
