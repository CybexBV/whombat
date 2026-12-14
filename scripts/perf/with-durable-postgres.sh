#!/bin/sh
# Runs a command against an isolated throwaway PostgreSQL 17 instance configured with the
# exact appliance durability settings (appliance/nix/modules/postgres.nix):
#   fsync = on, synchronous_commit = on, full_page_writes = on, shared_buffers = 256MB.
#
# Works inside The Beast's fast-test container (prepares postgres via scripts/ci/fast-test-prepare.sh)
# or locally on any machine with PostgreSQL 17 installed.
set -eu
[ $# -gt 0 ] || { echo "usage: scripts/perf/with-durable-postgres.sh <command>..." >&2; exit 2; }

bin=/usr/lib/postgresql/17/bin
if [ ! -x "$bin/initdb" ] && [ "$(id -u)" = 0 ]; then
  "$(dirname "$0")/../ci/fast-test-prepare.sh" postgres
fi
if [ ! -x "$bin/initdb" ]; then
  echo "with-durable-postgres: PostgreSQL 17 binaries not found at $bin" >&2
  exit 2
fi

data=$(mktemp -d)
cleanup() {
  if [ "$(id -u)" = 0 ]; then
    runuser -u postgres -- "$bin/pg_ctl" -D "$data/db" -m immediate stop >/dev/null 2>&1 || true
  else
    "$bin/pg_ctl" -D "$data/db" -m immediate stop >/dev/null 2>&1 || true
  fi
  rm -rf "$data"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

port="${PERF_PG_PORT:-55499}"
run_pg() {
  if [ "$(id -u)" = 0 ]; then
    runuser -u postgres -- "$@"
  else
    "$@"
  fi
}

if [ "$(id -u)" = 0 ]; then
  chown postgres "$data"
fi

run_pg "$bin/initdb" -D "$data/db" -U whombat --auth=trust -E UTF8 --locale=C.UTF-8 >/dev/null
run_pg "$bin/pg_ctl" -D "$data/db" -l "$data/log" -w -t 60 \
  -o "-h 127.0.0.1 -p $port -k $data -c fsync=on -c synchronous_commit=on -c full_page_writes=on -c shared_buffers=256MB -c max_connections=200 -c ssl=off" \
  start >/dev/null || { cat "$data/log" >&2; exit 2; }

run_pg "$bin/createdb" -h 127.0.0.1 -p "$port" -U whombat whombat
export DATABASE_URL="postgres://whombat:whombat@127.0.0.1:$port/whombat"
export PERF_PG_FSTYPE="$(df -T "$data" | awk 'NR==2 {print $2}')"
run_pg "$bin/psql" -h 127.0.0.1 -p "$port" -U whombat -d whombat -Atc \
  "SELECT 'pg_settings: fsync=' || current_setting('fsync') || ' synchronous_commit=' || current_setting('synchronous_commit') || ' full_page_writes=' || current_setting('full_page_writes') || ' shared_buffers=' || current_setting('shared_buffers') || ' fstype=$PERF_PG_FSTYPE';"
"$@"
