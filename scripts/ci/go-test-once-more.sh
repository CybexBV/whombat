#!/usr/bin/env bash
# `go test`, with the packages that failed run once more before they count as failing: the same rule as fast-test,
# which lands a change only when its tests pass, a failing one run once more. Public CI uses it so that a test that
# fails now and then doesn't fail `main` after fast-test passed it. A package that passes only the second time is named
# as flaky (a warning on the run's page under GitHub Actions), so it still gets fixed.
#
#   scripts/ci/go-test-once-more.sh [go test arguments…]     # e.g. -race ./...
#
# GO names the go command (default `go`; hosts' Makefile passes `mise exec -- go`). A package that doesn't build is
# never run again. The second run takes the same arguments with the failed packages in place of the package patterns
# (an argument that starts with `./` or is `all`).
set -uo pipefail
read -ra go <<<"${GO:-go}"
log=$(mktemp "${TMPDIR:-/tmp}/go-test-once-more.XXXXXX")
trap 'rm -f "$log"' EXIT

"${go[@]}" test "$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
[ "$status" -eq 0 ] && exit 0

if grep -qE '^FAIL[[:space:]].*\[(build|setup) failed\]' "$log"; then
  echo "go-test-once-more: a package doesn't build; not running it again" >&2
  exit "$status"
fi
mapfile -t failed < <(grep -E '^FAIL[[:space:]]+[^[:space:]]+[[:space:]]+[0-9.]+s$' "$log" | awk '{print $2}' | sort -u)
if [ ${#failed[@]} -eq 0 ]; then
  echo "go-test-once-more: go test failed without a failing package to run again" >&2
  exit "$status"
fi
mapfile -t tests < <(grep -oE -- '--- FAIL: [^ ]+' "$log" | awk '{print $3}' | sort -u)

args=()
for a in "$@"; do
  case "$a" in ./* | all) ;; *) args+=("$a") ;; esac
done
echo "go-test-once-more: running ${failed[*]} once more" >&2
"${go[@]}" test -count=1 "${args[@]}" "${failed[@]}" || exit $?

for pkg in "${failed[@]}"; do
  msg="$pkg passed only when run again, likely flaky: ${tests[*]:-a test}"
  if [ "${GITHUB_ACTIONS:-}" = true ]; then echo "::warning title=Flaky Go test::$msg"; else echo "go-test-once-more: $msg" >&2; fi
done
