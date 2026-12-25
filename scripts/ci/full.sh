#!/usr/bin/env bash
# fast-test's full run on the build server (.fast-test.json, `full`): the whole suite of each part of the repository.
#
#   whombat     pnpm check: everything outside appliance/ and hosts/
#   appliance   appliance/scripts/ci/fast-test-full.sh: its Go tests, the harness and the console page
#   hosts       the hosts service's Go lint and tests (with the race detector)
#   server-int  the server's Postgres integration tests (scripts/ci/fast-test-postgres.sh): all of them when the
#               database, commit pipeline, test harness or migrations changed, else those next to the changed files
#
# For a wide change fast-test names the commit the change started from (FAST_TEST_BASE): only the parts whose files
# changed run. Without one (the nightly run, `fast-test --full`) all four run. FULL_PARTS="appliance hosts" picks
# them by hand. The parts run side by side, each line of their output marked with the part's name, and every part
# runs to its end even when another failed; the last lines repeat the end of each failed part's output and name what
# failed. The NixOS builds and VM tests are not here: the maintainers' CI runs them (ci/platform/).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 2
all=(whombat appliance hosts server-int)
parts=("${all[@]}")
server_all=1
changed=
if [ -n "${FULL_PARTS:-}" ]; then
  read -r -a parts <<<"$FULL_PARTS"
elif [ -n "${FAST_TEST_BASE:-}" ] && changed=$(git diff --name-only "$FAST_TEST_BASE" HEAD 2>/dev/null) && [ -n "$changed" ]; then
  # What the parts share runs them all: the recipe, these scripts, public CI.
  if ! grep -qE '^(\.fast-test\.json$|scripts/ci/|\.github/)' <<<"$changed"; then
    parts=()
    ! grep -qvE '^(appliance|hosts)/' <<<"$changed" || parts+=(whombat)
    # The appliance's Go module builds against contracts/go (its go.mod's replace).
    ! grep -qE '^(appliance|contracts/go)/' <<<"$changed" || parts+=(appliance)
    ! grep -q '^hosts/' <<<"$changed" || parts+=(hosts)
    # The recipe's server-int-all and server-int steps, which a wide change leaves to this run.
    if grep -qE '^apps/server/(vitest\.int\.config\.ts$|drizzle/|src/(app|index|host-api|services|config)\.ts$)' <<<"$changed" ||
      grep -E '^apps/server/src/(db|commit|auth|approvals|vault|managed|runtime|test|seed)/' <<<"$changed" | grep -qvE '\.(int\.)?test\.ts$|\.md$'; then
      parts+=(server-int)
    elif grep -qE '^apps/server/src/.*\.ts$' <<<"$changed"; then
      parts+=(server-int); server_all=0
    fi
  fi
fi
for part in "${parts[@]}"; do
  case $part in
    whombat | appliance | hosts | server-int) ;;
    *) echo "full: unknown part $part (whombat, appliance, hosts or server-int)" >&2; exit 2 ;;
  esac
done
[ ${#parts[@]} -gt 0 ] || { echo "full: passed: nothing to run"; exit 0; }

# The container's CPU quota holds the parts together to the run's share. When several parts run side by side, divide
# workers across them (whombat 1/2, server-int 1/3, appliance and hosts 1/4) so they don't oversubscribe a 20-CPU
# container by 2x and starve timing-sensitive integration tests. A part running alone keeps all workers.
workers=${VITEST_MAX_WORKERS:-${FAST_TEST_CPUS:-$(nproc)}}
share() { # share <divisor>: the run's workers divided, at least 2
  local n=$((workers / $1))
  [ "$n" -ge 2 ] || n=2
  [ "$n" -le "$workers" ] || n=$workers
  printf '%s' "$n"
}
small() { # small <divisor> <command>...: the command with fewer workers, when other parts run beside it
  local d=$1
  shift
  if [ ${#parts[@]} -gt 1 ]; then
    local n
    n=$(share "$d")
    VITEST_MAX_WORKERS=$n GOMAXPROCS=$n FAST_TEST_CPUS=$n "$@"
  else
    "$@"
  fi
}

# The build server's container starts with the workspace's packages only; a folder's tools come when its part runs.
prepare() { [ "${WHOMBAT_CHECK:-}" != 1 ] || scripts/ci/fast-test-prepare.sh "$1"; }
# A throwaway Postgres of the run's own there; elsewhere the one DATABASE_URL names (the development one by default).
with_postgres() {
  if [ "${WHOMBAT_CHECK:-}" = 1 ]; then "$top/scripts/ci/fast-test-postgres.sh" "$@"; else "$@"; fi
}
top=$PWD

# fast-test gives a run room for so many type checks at TypeScript's own four checkers each; `pnpm typecheck` uses one,
# which takes half the memory, so twice as many fit.
whombat() { TYPECHECK_JOBS=$((${TYPECHECK_JOBS:-2} * 2)) small 2 pnpm check; }
appliance() { small 4 sh -c 'cd appliance && exec scripts/ci/fast-test-full.sh'; }
hosts() { small 4 sh -c 'cd hosts && exec make lint-go test-go GO=go'; }
server_int() {
  if [ "$server_all" = 1 ]; then
    small 3 with_postgres pnpm test:server
    return
  fi
  # The integration tests next to the changed server files, as the recipe's server-int step picks them.
  local tests=() f t
  while IFS= read -r f; do
    for t in "$(dirname "$f")"/*.int.test.ts; do
      [ -f "$t" ] && tests+=("${t#apps/server/}")
    done
  done < <(grep -E '^apps/server/src/.*\.ts$' <<<"$changed" | sort -u)
  if [ ${#tests[@]} -eq 0 ]; then
    echo 'No integration tests next to these files.'
    return 0
  fi
  readarray -t tests < <(printf '%s\n' "${tests[@]}" | sort -u)
  (cd apps/server && small 2 with_postgres pnpm exec vitest run --config vitest.int.config.ts "${tests[@]}")
}

logs=$(mktemp -d "${TMPDIR:-/tmp}/full.XXXXXX") || exit 2
trap 'rm -rf "$logs"' EXIT
# run <part>: the part, its lines marked with its name and kept in its own log, its result in <part>.result.
# Whombat's part and the server's integration tests retry a failing test themselves (scripts/vitest-project.ts); a
# folder's part runs again.
run() {
  local part=$1 fn=${1//-/_} started=$SECONDS rc
  {
    echo "full: $part started"
    "$fn"
    rc=$?
    if [ "$rc" != 0 ] && { [ "$part" = appliance ] || [ "$part" = hosts ]; }; then
      echo "full: $part failed, once more"
      "$fn"
      rc=$?
      [ "$rc" != 0 ] || echo "full: $part passed the second time"
    fi
    echo "$rc $((SECONDS - started))" > "$logs/$part.result"
  } 2>&1 | tee "$logs/$part.log" | sed -u "s/^/[$part] /"
}

pids=()
trap 'trap - INT TERM; kill 0; exit 130' INT TERM
# Whombat's part needs nothing more and starts at once. The throwaway Postgres and the folders' tools come one after
# the other (each installs packages, and only one package manager may run at a time), the integration tests' first:
# after Whombat's part they take longest. Each part starts as soon as its own are in.
for part in whombat server-int appliance hosts; do
  [[ " ${parts[*]} " == *" $part "* ]] || continue
  case $part in whombat) need= ;; server-int) need=postgres ;; *) need=$part ;; esac
  if [ -z "$need" ] || prepare "$need" 2>&1 | sed -u "s/^/[$part] /"; then
    run "$part" &
    pids+=($!)
  else
    echo "1 0" > "$logs/$part.result"
    echo "full: $part couldn't get its tools" | tee "$logs/$part.log" | sed "s/^/[$part] /"
  fi
done
wait "${pids[@]}"

failed=()
for part in "${parts[@]}"; do
  read -r rc seconds < "$logs/$part.result" 2>/dev/null || { rc=2; seconds='?'; }
  if [ "$rc" = 0 ]; then
    echo "full: $part passed in $seconds s"
  else
    echo "full: $part failed after $seconds s; its last lines:"
    tail -n 60 "$logs/$part.log" | sed "s/^/[$part] /"
    failed+=("$part")
  fi
done
[ ${#failed[@]} -eq 0 ] || { echo "full: failed: ${failed[*]}"; exit 1; }
echo "full: passed: ${parts[*]}"
