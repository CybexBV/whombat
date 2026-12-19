#!/bin/sh
# Prints how many Vitest workers fit this container's memory: one per <GB per worker> of the cgroup's limit, no more
# than the processors it has or 16, at least 2. The server's integration tests share a module graph per worker, which
# grows to about 2.5 GB, and their Postgres runs in the same container; 16 of them outgrow a 24 GB container.
#
#   scripts/ci/workers-for-memory.sh <GB per worker>
set -eu
per=${1:?usage: workers-for-memory.sh <GB per worker>}
cpus=${FAST_TEST_CPUS:-$(nproc)}
max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo max)
if [ "$max" = max ]; then n=$cpus; else n=$((max / 1073741824 / per)); fi
[ "$n" -le "$cpus" ] || n=$cpus
[ "$n" -le 16 ] || n=16
[ "$n" -ge 2 ] || n=2
echo "$n"
