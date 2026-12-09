#!/usr/bin/env bash
# The internet's Whombat side for scenarios/t-homebox-standalone-real (compose.yml's `cloud`): the real control
# (whombat-cloud `control/` at the commit production runs) and the real relay with its door on 443, configured as the
# harness's own environment configures them (src/dev/services.ts `controlEnv`, `startRelay`; src/dev/own-address.ts),
# except for the addresses: everything listens on the container's two networks instead of loopback, and the relay's
# address control hands out is the one the box reaches it at (10.213.71.2).
set -euo pipefail

ctl="$HB/src/cloud/control"
dir="$RUN/control"
local_dir="$dir/.local"
logs="$RUN/logs"
mkdir -p "$dir" "$logs" "$HOME"
zone=dev.whombat.app
public=http://10.213.71.2:4600

if [ ! -f "$local_dir/admission-keys.json" ]; then
  (cd "$dir" && RELAY_PORT=4610 node "$ctl/src/scripts/dev-init.ts" >"$logs/dev-init.log" 2>&1)
fi
# The relay worker control names in tickets: where the box reaches it.
printf '{"workers":[{"id":"local-1","url":"ws://10.213.71.2:4610/v1/connect"}]}\n' >"$local_dir/relay-workers.json"

(
  cd "$ctl"
  exec env \
    CONTROL_ENV=local HOST=0.0.0.0 PORT=4600 ADMIN_HOST=127.0.0.1 ADMIN_PORT=4601 PANEL_HOST=127.0.0.1 PANEL_PORT=4602 \
    DATABASE_URL=postgres://whombat:whombat@10.213.72.5:5432/whombat_control \
    PUBLIC_URL="$public" UI_URL=https://localhost:5190 UI_ORIGINS=http://localhost:5190,https://localhost:5190 \
    SMTP_URL=smtp://10.213.72.6:1025 MAIL_FROM='Whombat (local) <no-reply@whombat.local>' \
    ADMISSION_KEYS_FILE="$local_dir/admission-keys.json" ASSIGNMENT_KEYS_FILE="$local_dir/assignment-keys.json" \
    PROVISIONING_TOKENS_FILE="$local_dir/provisioning-tokens.txt" OPERATORS_FILE="$local_dir/operators.json" \
    RELAY_WORKERS_FILE="$local_dir/relay-workers.json" PUSH_HMAC_KEY_FILE="$local_dir/push-hmac.key" \
    VAPID_KEYS_FILE="$local_dir/vapid.json" DISCOVERY_KEY_FILE="$local_dir/discovery.key" \
    PANEL_USERS_FILE="$local_dir/panel-users.json" PUSH_MODE=fake BILLING_PROVIDER=manual \
    OWN_ADDRESS_ZONE="$zone" OWN_ADDRESS_LBL=on LOG_LEVEL=info \
    node src/index.ts
) >"$logs/control.log" 2>&1 &
control=$!

for _ in $(seq 240); do
  node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
    http://127.0.0.1:4600/v1/health && break
  kill -0 "$control" 2>/dev/null || { echo "cloud.sh: control exited (see control.log)" >&2; exit 1; }
  sleep 0.5
done

"$HB/bin/relay" -environment local -worker-id local-1 -audience whombat-relay:local -issuer "$public" \
  -jwks-url http://127.0.0.1:4600/v1/admission/jwks -jwks-allow-http -jwks-reload 10s \
  -listen 0.0.0.0:4610 -admin-listen 127.0.0.1:4611 -allowed-origins http://localhost:5190 \
  -ip-conn-rate 0 -subject-hello-rate 0 -max-preauth-per-prefix 1000 \
  -door-listen 0.0.0.0:443 -door-zone "$zone" -log-format text -log-level info >"$logs/relay.log" 2>&1 &
relay=$!

for _ in $(seq 120); do
  node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
    http://127.0.0.1:4611/readyz && break
  kill -0 "$relay" 2>/dev/null || { echo "cloud.sh: relay exited (see relay.log)" >&2; exit 1; }
  sleep 0.5
done
echo "cloud.sh: control on $public, relay on ws://10.213.71.2:4610, door on :443 for $zone"
touch "$RUN/cloud-ready"
wait -n
echo "cloud.sh: control or the relay stopped" >&2
exit 1
