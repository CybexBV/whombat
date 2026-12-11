#!/usr/bin/env bash
# The end-to-end proof that Whombat Home works without a Whombat (scenarios/t-homebox-standalone-real), run on
# the build server in a lease of its own, with the real code on every side:
#   - the Home box: whombat-home's services (core, drivers, box-manager) from a whombat-home checkout;
#   - the account service and the relay: whombat-cloud's control/ and relay/ at the commits production runs with this
#     checkout (the pins, `manifest/pins-at`);
#   - the phone: this checkout's packages/client.
# Stand-ins: Pebble for Let's Encrypt, a test DNS (pebble-challtestsrv) for the zone, Mailpit for sign-in mail.
#
# Usage (on the maintainer's machine, from a Whombat checkout with appliance/harness installed):
#   appliance/harness/scenarios/homebox-real/run.sh --home <whombat-home checkout> [--cloud <whombat-cloud checkout>]
#
# The build server is the ssh target in WHOMBAT_PROOF_HOST, else the first line of ~/.config/whombat/proof/host; without
# either it stops and says so. Its lease is taken with WHOMBAT_PROOF_LEASE (default `beast-resource`, the maintainers'
# lease helper for that server). It copies the code there (~/.cache/wb-tmp/hbreal, without node_modules or .git), then
# runs in-lease.sh under the lease (3 h at most; every container and volume of the run goes with the lease). The run's
# folder (logs, the box's files, result.txt) stays under ~/.cache/wb-tmp/hbreal/run/ on the build server.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../../../.." && pwd)
home_checkout=${WHOMBAT_HOME_CHECKOUT:-}
cloud=$HOME/Code/whombat-cloud
host=${WHOMBAT_PROOF_HOST:-}
[ -n "$host" ] || [ ! -r "$HOME/.config/whombat/proof/host" ] || host=$(head -n 1 "$HOME/.config/whombat/proof/host")
lease=${WHOMBAT_PROOF_LEASE:-beast-resource}
while [ $# -gt 0 ]; do
  case "$1" in
    --home) home_checkout=$2; shift 2 ;;
    --cloud) cloud=$2; shift 2 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "run.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$home_checkout" ] || { echo "run.sh: --home <whombat-home checkout> (or WHOMBAT_HOME_CHECKOUT)" >&2; exit 2; }
home_checkout=$(cd "$home_checkout" && pwd)
cloud=$(cd "$cloud" && pwd)
node_dir=$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' ||
  { echo "run.sh: Node 24 is needed on PATH" >&2; exit 2; }

work=$(mktemp -d "${TMPDIR:-/tmp}/hbreal.XXXX")
trap 'rm -rf "$work"' EXIT

# The pins of this checkout's commit: which whombat-cloud commits control and the relay are.
(cd "$repo/appliance" && WHOMBAT_CLOUD="$cloud" node harness/src/manifest/components.ts "$(git -C "$repo" rev-parse HEAD)" --out "$work/pins.json") >/dev/null
read -r control_rev relay_rev < <(node -e '
  const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const c = (id) => p.components.find((x) => x.id === id).commit;
  console.log(c("whombat-api"), c("whombat-relay"));' "$work/pins.json")
echo "run.sh: control at ${control_rev:0:12}, the relay at ${relay_rev:0:12} (whombat-cloud); Whombat $(git -C "$repo" rev-parse --short=12 HEAD); whombat-home $(git -C "$home_checkout" rev-parse --short=12 HEAD 2>/dev/null || echo '?')"
mkdir -p "$work/cloud"
git -C "$cloud" archive "$control_rev" control | tar -x -C "$work/cloud"
git -C "$cloud" archive "$relay_rev" relay | tar -x -C "$work/cloud"

[ -n "$host" ] || { echo "run.sh: name the build server: WHOMBAT_PROOF_HOST, or ~/.config/whombat/proof/host" >&2; exit 2; }
remote="$(ssh -o BatchMode=yes "$host" 'printf %s "$HOME"')/.cache/wb-tmp/hbreal"
ssh -o BatchMode=yes "$host" "mkdir -p $remote/src/cloud $remote/node"
rsync -a --delete "$node_dir/" "$host:$remote/node/"
rsync -a --delete --exclude node_modules --exclude .git --exclude /docs --exclude '*.apk' --exclude '*.ipa' \
  --exclude '/apps/mobile/android' --exclude '/apps/mobile/ios' "$repo/" "$host:$remote/src/whombat/"
rsync -a --delete --exclude node_modules --exclude .git "$home_checkout/" "$host:$remote/src/home/"
rsync -a --delete --exclude node_modules "$work/cloud/" "$host:$remote/src/cloud/"
rsync -a "$work/pins.json" "$host:$remote/pins.json"

exec "$lease" run --task "Whombat Home stand-alone proof (t-homebox-standalone-real)" --ttl 3h --disposable-data -- \
  bash "$remote/src/whombat/appliance/harness/scenarios/homebox-real/in-lease.sh" "$remote"
