#!/usr/bin/env bash
# Runs a benchmark or Postgres integration command against an isolated, durable Postgres 17 instance.
#
# By default, requires PERF_DATABASE_URL to point to a leased/externally-managed disposable Postgres 17
# instance (refusing unmanaged Docker creation on shared or managed hosts).
#
# For contributors on standalone workstations without a lease manager, pass `--local-docker` explicitly
# to spin up a temporary local Postgres 17 Unix-socket container with automatic teardown:
#   scripts/perf/with-isolated-pg.sh --local-docker <command...>
set -euo pipefail

LOCAL_DOCKER=0
if [ "${1:-}" = "--local-docker" ]; then
  LOCAL_DOCKER=1
  shift
fi

if [ $# -eq 0 ]; then
  echo "Usage: $0 [--local-docker] <command...>" >&2
  exit 2
fi

if [ -n "${PERF_DATABASE_URL:-}" ]; then
  exec "$@"
fi

if [ "$LOCAL_DOCKER" -ne 1 ]; then
  echo "PERF_DATABASE_URL is not set. Provide a leased disposable Postgres 17 URL, or pass --local-docker on a standalone workstation." >&2
  exit 2
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/wb-perf-pg-XXXXXX")"
chmod 700 "$TMP_ROOT"
SOCK_DIR="${TMP_ROOT}/pgsock"
mkdir -p "$SOCK_DIR"
# Parent TMP_ROOT is mode 0700 (owner-only traversal); pgsock allows container uid 999 (postgres) to bind its socket.
chmod 777 "$SOCK_DIR"
CID=""

cleanup() {
  if [ -n "$CID" ]; then
    docker exec "$CID" sh -c 'rm -rf /var/run/postgresql/* /var/run/postgresql/.s.*' >/dev/null 2>&1 || true
    docker rm -f "$CID" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_ROOT" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

PG_IMAGE="${POSTGRES_IMAGE:-postgres:17}"
PG_CPUS="$(nproc 2>/dev/null || echo 2)"
if [ "$PG_CPUS" -gt 4 ]; then
  PG_CPUS=4
fi
CID=$(docker run -d --rm \
  --volume "${SOCK_DIR}:/var/run/postgresql" \
  --env POSTGRES_USER=whombat \
  --env POSTGRES_HOST_AUTH_METHOD=trust \
  --env POSTGRES_DB=whombat \
  --cpus "$PG_CPUS" \
  --memory 2g \
  "$PG_IMAGE" \
  -c listen_addresses= \
  -c unix_socket_directories=/var/run/postgresql \
  -c fsync=on \
  -c synchronous_commit=on \
  -c full_page_writes=on \
  -c track_wal_io_timing=on \
  -c max_connections=100 \
  -c shared_buffers=256MB)

for _ in $(seq 1 120); do
  if docker exec "$CID" pg_isready -h /var/run/postgresql -U whombat -d whombat >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done
docker exec "$CID" pg_isready -h /var/run/postgresql -U whombat -d whombat >/dev/null

# Connect strictly over Unix domain socket matching production runtime transport (no TCP port published).
export PERF_PG_SOCKET_DIR="$SOCK_DIR"
export PERF_DATABASE_URL="postgres://whombat@/whombat?host=${SOCK_DIR}"
"$@"
