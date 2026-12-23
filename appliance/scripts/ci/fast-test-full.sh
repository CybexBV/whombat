#!/usr/bin/env bash
# fast-test's full run on the build server: check.sh without the host tools a container lacks (Postgres, restic, sshd,
# MinIO, nft), whose tests skip themselves. The Nix checks and the VM tests run on ci-platform (nix-checks.sh,
# virtual-machines.sh). GO_PACKAGES limits the Go tests to some packages.
set -euo pipefail
modules=(nix/packages/standins nix/packages/hosts/manifest-check)
# Several tests refuse to run as root (remote help's commands, the manager's peer checks), and the container's user
# is root: the Go tests run as nobody, in a copy of the commit that nobody can read, with a build cache of their own.
# The copy holds this folder and, beside it, the contracts' Go module that go.mod uses (replace … => ../contracts/go).
# The build cache stays between runs in the folder the build server keeps for the repository (FAST_TEST_CACHE_DIR):
# built afresh, the race detector's packages took about three minutes of every run.
top=$PWD
repo=$(git rev-parse --show-toplevel)
folder=${top#"$repo"}
gocache=/tmp/ft-user/go-build
[ -z "${FAST_TEST_CACHE_DIR:-}" ] || gocache=$FAST_TEST_CACHE_DIR/go-build-nobody
as_user() {
  if [ "$(id -u)" != 0 ]; then "$@"; return; fi
  if [ ! -d /tmp/ft-user/src ]; then
    mkdir -p /tmp/ft-user/src
    git -C "$repo" archive HEAD -- "${folder#/}" contracts/go | tar -x -C /tmp/ft-user/src
    chown -R 65534:65534 /tmp/ft-user
  fi
  mkdir -p "$gocache" && chown 65534:65534 "$gocache"
  (cd "/tmp/ft-user/src$folder${PWD#"$top"}" && setpriv --reuid=65534 --regid=65534 --clear-groups \
    env HOME=/tmp/ft-user TMPDIR=/tmp/ft-user GOCACHE="$gocache" GOMODCACHE="$(go env GOMODCACHE)" \
    GOTOOLCHAIN=local "$@")
}
# These try power cuts, so they flush to the disk thousands of times, and the backup's undo flushes its whole file
# system. On the build server's disk that waits for what every other job writes: minutes for a second of work, past
# go test's limit. Their temporary files go in memory (under 10 MB in all; a container's /dev/shm has 62 MB). Only the
# test programs are told: go itself builds on the disk, since nothing in /dev/shm may be executed.
flushing=(./backup/internal/quarantine ./manager/internal/{broker,daemon,envmove,netguard,update})
go_test() { # go_test <package>...: their tests, those of `flushing` with their temporary files in memory
  local all rest=() mem=() p heavy
  heavy=$(go list "${flushing[@]}")
  all=$(go list "$@")
  for p in $all; do
    if [ -w /dev/shm ] && grep -qxF -- "$p" <<<"$heavy"; then mem+=("$p"); else rest+=("$p"); fi
  done
  if [ ${#mem[@]} -gt 0 ]; then
    local dir rc=0
    dir=$(mktemp -d /dev/shm/ft.XXXXXX)
    [ "$(id -u)" != 0 ] || chown 65534:65534 "$dir"
    as_user go test -race -count=1 -exec "env -u GOTMPDIR TMPDIR=$dir" "${mem[@]}" || rc=$?
    rm -rf "$dir"
    [ "$rc" = 0 ] || return "$rc"
    # This one moves files from TMPDIR to /dev/shm, so it needs TMPDIR on the disk (it skips itself above).
    ! grep -q '/backup/internal/quarantine$' <<<"$all" ||
      as_user go test -race -count=1 -run '^TestMoveIntoAcrossFilesystems$' ./backup/internal/quarantine
  fi
  [ ${#rest[@]} = 0 ] || as_user go test -race -count=1 "${rest[@]}"
}
go mod download
for m in "${modules[@]}"; do (cd "$m" && go mod download); done
if [ -n "${GO_PACKAGES:-}" ]; then
  # shellcheck disable=SC2086
  go_test $GO_PACKAGES
  exit
fi
test -z "$(git ls-files '*.go' ':!:nix/packages/standins/**' | xargs gofmt -l)"
go vet ./...
go_test ./...
as_user go test -race -tags linkgateway_integration -count=1 -run '^TestSocketFailover$' ./network/linkgateway/daemon
for m in "${modules[@]}"; do
  (cd "$m" && go vet ./... && as_user go test -count=1 ./...)
done
# The hashes of what the Nix build downloads were taken for this commit's lockfiles and Go modules (no Nix needed).
scripts/ci/fixed-hashes.sh --check
python3 -I -m unittest discover -s scripts/ci -p 'test_fixed_hashes.py'
# The harness tests make their temporary folders in ~/.cache/wb-tmp.
mkdir -p "$HOME/.cache/wb-tmp"
pnpm --dir harness contracts:verify
pnpm --dir harness check
pnpm --dir console/ui check
pnpm --dir console/ui build
