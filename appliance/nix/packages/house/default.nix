# The house service (Whombat House, docs/house/plan.md "The house service", docs/decisions/house-appliance.md): `apps/house` bundled
# by its own `pnpm --filter @whombat/house build` into one file that runs on the pinned Node:
#
#   main.js              the bundle (esbuild, ESM; Node's built-ins such as node:sqlite stay outside it)
#   package.json         `{"type":"module"}`, so Node reads main.js as ESM without guessing
#   bin/whombat-house    the unit's entry point: exec node main.js (the unit's main PID stays Node)
#   share/whombat-house/house.json   what this is: its version, its Node's path and the bundle's sha256, which the
#                                    update helper compares to restart the house service only for another program
#   share/whombat-house/network.json the UDP ports its integrations listen on (scripts/network.mjs)
#
# The build refuses a bundle whose integrations listen on a UDP port the box's firewall doesn't open, and a list that
# opens one none of them listens on (./ports.nix `udp`, the list nix/modules/house.nix opens).
#
# It is built only from apps/house and what it imports (nix/lib/sources.nix `house`), from a pnpm store of its own
# (`housePnpm` in nix/fixed-hashes.json: the store of `@whombat/house...` only), so the runtime's and the web app's
# builds never fetch or read its libraries. The runtime bundle links it as `house/` (nix/packages/runtime), so it
# moves with every runtime release, and the update helper restarts the house unit only when `house/` changed.
{
  lib,
  stdenv,
  sources,
  nixpkgsRev,
  fetchPnpmDeps,
  pnpmConfigHook,
  pnpm_12,
  nodejs-slim_24,
  makeBinaryWrapper,
  jq,
}:
let
  # The Node major the house service is written for (Node 24: node:sqlite), the same pin as the runtime's.
  nodejs = nodejs-slim_24;
  pnpm = pnpm_12.override { nodejs-slim = nodejs; };
  entry = sources.fixedEntry "housePnpm";
  # The store is fetched for the lockfile, the workspace's manifests and the patches and nothing else; its name carries
  # the digest of exactly these inputs (appliance/scripts/ci/fixed-hashes.sh --refresh housePnpm).
  fixed = sources.fixedHash "housePnpm" {
    files = sources.pnpmFiles;
    params = {
      nixpkgs = nixpkgsRev;
      fetcherVersion = toString entry.fetcherVersion;
      pnpmWorkspaces = lib.concatStringsSep " " entry.pnpmWorkspaces;
    };
  };
  version = (lib.importJSON (sources.root + "/apps/house/package.json")).version;
  openPorts = builtins.toJSON (import ./ports.nix).udp;
in
stdenv.mkDerivation (finalAttrs: {
  pname = "whombat-house";
  inherit version;
  src = sources.house;

  pnpmDeps = fetchPnpmDeps {
    pname = "whombat-house-${fixed.tag}";
    src = sources.pnpm;
    inherit pnpm;
    inherit (entry) pnpmWorkspaces fetcherVersion;
    inherit (fixed) hash;
  };
  inherit (entry) pnpmWorkspaces;

  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
    makeBinaryWrapper
    jq
  ];

  buildPhase = ''
    runHook preBuild
    pnpm --filter @whombat/house build
    # The firewall opens exactly ./ports.nix's `udp` to the home network: a port an integration listens on that isn't
    # there would be dropped on every box, and one there that none listens on is open for nothing.
    node apps/house/scripts/network.mjs > network.json
    missing=$(jq -c --argjson open '${openPorts}' '.udpListen - $open' network.json)
    extra=$(jq -c --argjson open '${openPorts}' '$open - .udpListen' network.json)
    if [ "$missing" != "[]" ] || [ "$extra" != "[]" ]; then
      jq -c .integrations network.json
      [ "$missing" = "[]" ] || echo "the house service's integrations listen on UDP ports the box doesn't open: $missing"
      [ "$extra" = "[]" ] || echo "the box opens UDP ports none of the house service's integrations listens on: $extra"
      echo "make appliance/nix/packages/house/ports.nix's udp list exactly the ports they listen on"
      exit 1
    fi
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    test -f apps/house/dist/main.js
    mkdir -p $out/bin $out/share/whombat-house
    cp -r apps/house/dist/. $out/
    printf '{"type":"module"}\n' > $out/package.json
    makeWrapper ${lib.getExe nodejs} $out/bin/whombat-house --add-flags $out/main.js
    bundle=$(sha256sum $out/main.js | cut -d' ' -f1)
    cat > $out/share/whombat-house/house.json <<EOF
    {"v":1,"kind":"house","version":"${version}","nodeVersion":"${nodejs.version}","node":"${lib.getExe nodejs}","bundleSha256":"$bundle"}
    EOF
    cp network.json $out/share/whombat-house/network.json
    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    # No path of the build in the output.
    if grep -rlF -e "$NIX_BUILD_TOP/source" -e "$HOME" $out; then
      echo "the house bundle names a directory of the build"; exit 1
    fi
    # Self-contained: it gets past its imports with nothing beside it. Without its environment it stops at its own
    # configuration check (or waits, which the time limit ends); a module it can't find is the only failure here.
    rc=0
    (cd "$NIX_BUILD_TOP" && HOME="$NIX_BUILD_TOP" timeout -k 5 20 $out/bin/whombat-house > house.out 2>&1) || rc=$?
    if grep -qE 'ERR_MODULE_NOT_FOUND|Cannot find (module|package)' "$NIX_BUILD_TOP/house.out"; then
      cat "$NIX_BUILD_TOP/house.out"; echo "the house bundle isn't self-contained (exit $rc)"; exit 1
    fi
    runHook postInstallCheck
  '';

  # Build-only inputs must not leak into the closure: the closure is the bundle and Node.
  disallowedReferences = [
    pnpm
    finalAttrs.pnpmDeps
  ];

  passthru = { inherit nodejs; };

  meta = {
    description = "Whombat's house service (native integrations of Whombat House)";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
    mainProgram = "whombat-house";
  };
})
