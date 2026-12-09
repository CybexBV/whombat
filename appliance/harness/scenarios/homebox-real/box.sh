#!/usr/bin/env bash
# The real Whombat Home box for scenarios/t-homebox-standalone-real (compose.yml's `box`): core, drivers and
# box-manager from the whombat-home checkout at $HB/src/home, run as whombat-home's scripts/local-pair/box.sh runs them
# outside NixOS, with its own Link pointed at this world's control and relay, its ACME directory at Pebble, and the
# environment `local` (control's). The container is the box's computer on the home network (10.213.71.10); nothing
# else is published.
set -euo pipefail

home="$HB/src/home"
tsx="$home/node_modules/.bin/tsx"
persist="$RUN/box"
logs="$RUN/logs"
mkdir -p "$persist" "$logs" "$HOME"

# /etc/whombat-home/own-link.json on a box (whombat-home nix/modules: whombatHome.ownLink).
cat >"$RUN/own-link.json" <<EOF
{
  "controlUrl": "http://10.213.71.2:4600",
  "relayUrls": ["ws://10.213.71.2:4610/v1/connect"],
  "timeServers": [],
  "timeHttpsUrl": null,
  "directUpdatesUrl": null,
  "ownAddressZone": "dev.whombat.app",
  "acmeDirectoryUrl": "https://pebble:14000/dir",
  "environment": "local",
  "caFile": "$RUN/pebble/ca.crt"
}
EOF

wait_http() {
  for _ in $(seq 240); do
    node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "$1" && return 0
    sleep 0.5
  done
  echo "box.sh: $1 didn't answer" >&2
  exit 1
}

"$tsx" "$home/services/core/src/cli.ts" --data-dir "$persist/data" --box-socket "$persist/box-core.sock" \
  --transfer-dir "$persist/transfer" --port 4781 >"$logs/core.log" 2>&1 &
wait_http http://127.0.0.1:4781/health
"$tsx" "$home/services/drivers/src/cli.ts" --data-dir "$persist/data" --port 4782 >"$logs/drivers.log" 2>&1 &
wait_http http://127.0.0.1:4782/health
"$tsx" "$home/services/box-manager/src/cli.ts" --persist-dir "$persist" --port 4783 --link-host 0.0.0.0 \
  --box-name "Linden Lane" --own-link-config "$RUN/own-link.json" >"$logs/box-manager.log" 2>&1 &
wait_http http://127.0.0.1:4783/health
echo "box.sh: core, drivers and box-manager up at 10.213.71.10"
touch "$RUN/box-ready"
wait -n
echo "box.sh: a box service stopped" >&2
exit 1
