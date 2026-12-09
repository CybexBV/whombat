#!/usr/bin/env bash
# Inside the lease on the build server (run.sh starts it with `agent-resource run`): installs and builds what the world needs
# from the copies run.sh put in $HB, starts the world (compose.yml) and runs scenarios/t-homebox-standalone-real.
#
# Usage: in-lease.sh <HB>   ($HB holds node/, src/{whombat,home,cloud/control,cloud/relay}/, pins.json)
set -euo pipefail

export HB=$1
[ -n "${AGENT_RESOURCE_LEASE:-}" ] || { echo "in-lease.sh: run me with agent-resource run" >&2; exit 2; }
here="$HB/src/whombat/appliance/harness/scenarios/homebox-real"
stamp=$(date +%Y%m%d-%H%M%S)
export RUN="$HB/run/$stamp"
export HB_UID HB_GID
HB_UID=$(id -u)
HB_GID=$(id -g)
export PATH="$HB/node/bin:$PATH" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
# Short socket paths: TMPDIR is a short link to the lease's own workspace.
tmp=$(mktemp -u /tmp/hb.XXXX)
ln -s "${AGENT_RESOURCE_WORKSPACE:?}" "$tmp"
export TMPDIR="$tmp"
trap 'rm -f "$tmp"' EXIT
mkdir -p "$RUN"/{logs,home,pebble,mgd} "$HB/bin"
log() { printf '[%s] %s\n' "$(date +%T)" "$*"; }

log "installing (pnpm, frozen lockfiles)"
(cd "$HB/src/whombat" && corepack pnpm install --frozen-lockfile --filter whombat --filter '@whombat/client...') \
  >"$RUN/logs/install-whombat.log" 2>&1
(cd "$HB/src/whombat/appliance/harness" && corepack pnpm install --frozen-lockfile) >"$RUN/logs/install-harness.log" 2>&1
(cd "$HB/src/home" && corepack pnpm install --frozen-lockfile) >"$RUN/logs/install-home.log" 2>&1
(cd "$HB/src/cloud/control" && corepack pnpm install --frozen-lockfile) >"$RUN/logs/install-control.log" 2>&1

log "building the relay and Pebble (Go, static)"
export GOPATH="$HB/go" GOTOOLCHAIN=auto CGO_ENABLED=0 GOFLAGS=-modcacherw
(cd "$HB/src/cloud/relay" && go build -o "$HB/bin/relay" ./cmd/relay) >"$RUN/logs/build-relay.log" 2>&1
[ -x "$HB/bin/pebble" ] && [ -x "$HB/bin/pebble-challtestsrv" ] ||
  GOBIN="$HB/bin" go install github.com/letsencrypt/pebble/v2/cmd/pebble@v2.8.0 \
    github.com/letsencrypt/pebble/v2/cmd/pebble-challtestsrv@v2.8.0 >"$RUN/logs/build-pebble.log" 2>&1

log "Pebble's own HTTPS certificate (a CA made for this run) and its settings"
p="$RUN/pebble"
cat >"$p/san.cnf" <<'EOF'
[req]
distinguished_name = dn
[dn]
[v3_ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
[v3_srv]
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:pebble,IP:10.213.71.20,IP:10.213.72.20
EOF
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$p/ca.key" -sha256 -days 2 -subj "/CN=hbreal test CA" \
  -extensions v3_ca -config "$p/san.cnf" -out "$p/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout "$p/server.key" -subj "/CN=pebble" -out "$p/server.csr" 2>/dev/null
openssl x509 -req -in "$p/server.csr" -CA "$p/ca.crt" -CAkey "$p/ca.key" -CAcreateserial -out "$p/server.crt" \
  -days 2 -sha256 -extensions v3_srv -extfile "$p/san.cnf" 2>/dev/null
chmod 0644 "$p"/*
cat >"$p/pebble.json" <<EOF
{"pebble": {"listenAddress": "0.0.0.0:14000", "managementListenAddress": "0.0.0.0:15000",
  "certificate": "$p/server.crt", "privateKey": "$p/server.key", "httpPort": 5002, "tlsPort": 443,
  "ocspResponderURL": "", "externalAccountBindingRequired": false}}
EOF

log "starting the world (compose.yml)"
agent-resource compose-up -f "$here/compose.yml" >"$RUN/logs/compose-up.log" 2>&1
project="agent-${AGENT_RESOURCE_LEASE}-compose"
for _ in $(seq 360); do
  [ -e "$RUN/cloud-ready" ] && [ -e "$RUN/box-ready" ] && break
  sleep 0.5
done
if [ ! -e "$RUN/cloud-ready" ] || [ ! -e "$RUN/box-ready" ]; then
  log "the world didn't come up"
  docker compose -p "$project" ps -a || true
  tail -n 40 "$RUN"/logs/*.log || true
  exit 1
fi
log "world up: project $project, run folder $RUN"

status=0
if ! (
  cd "$HB/src/whombat/appliance/harness"
  WHOMBAT_HOME_CHECKOUT="$HB/src/home" WB_HBREAL_RUN="$RUN" WB_HBREAL_PROJECT="$project" \
    WB_APP_DIR="$HB/src/whombat" WB_MGD_PINS="$HB/pins.json" WB_MGD_HOME="$RUN/mgd" \
    MAILPIT_API=http://10.213.72.6:8025 \
    corepack pnpm exec vitest run --config vitest.scenarios.config.ts scenarios/t-homebox-standalone-real.scenario.ts
) 2>&1 | tee "$RUN/logs/scenario.log"; then
  status=1
fi
log "result ($RUN/result.txt):"
cat "$RUN/result.txt" 2>/dev/null || echo "(no result.txt: the scenario did not finish)"
if ! grep -q '^PASS 6' "$RUN/result.txt" || grep -q '^FAIL' "$RUN/result.txt"; then
  status=1
  log "logs of the run:"
  for f in control relay box-manager core; do
    echo "--- $f.log (tail)"
    tail -n 60 "$RUN/logs/$f.log" 2>/dev/null || true
  done
fi
exit "$status"
