# The real Whombat runtime bundle (PI-07, NX-20, NX-41…NX-44), built from this repository (narrow copies of it:
# nix/lib/sources.nix) with the workspace's own `pnpm bundle:runtime`:
#
#   bin/whombat-server   the server unit's entry point   (node app/server.mjs)
#   bin/whombat-runner   the runner unit's entry point   (node app/runner.mjs)
#   bin/whombat          the CLI; the helper runs `schema-check` / `migrate --json --env` with it (MD-10)
#   bin/whombat-agent-net  the commands' network daemon's entry point (node app/agent-net.mjs), when the source
#                        ships it (Whombat OP-07, I-4; NX-456)
#   app/                 esbuild bundles (server, runner, cli, image-worker)
#   migrations/  skills/  what the runtime reads from its release directory (WHOMBAT_APP_DIR, set by the bundles):
#                        the shipped skills by category since Whombat skill-store.md SST-03 (NX-406), `packs/` before
#   node_modules/node-pty  the sign-in console's PTY with its addon, built here with node-gyp (NX-37, MR-72)
#   node_modules/@1password  1Password's SDK with its WASM core, which the 1Password worker loads
#   web/                 the web app the direct listener serves to browsers on the local network and Tailscale (Whombat
#                        HE-50, NX-442): a link to `passthru.web`, built from apps/web in a derivation of its own whose
#                        source is only what that build reads, so a runtime update that doesn't change the web app
#                        downloads none of it again (delta updates). A Whombat from before the app moved into it
#                        vendors the app's release instead (`vendor/whombat-app/PIN`).
#   share/whombat/       bundle.json, the release manifest and the third-party notices
#   skill-catalog        a link to the upstream skill catalog (`skillCatalog`: nix/packages/skill-catalog, Hermes Agent's
#                        `skills/` and `optional-skills/` as data), which bin/whombat-runner names as
#                        WHOMBAT_SKILL_CATALOG: the catalog moves with every runtime release (a runner restart, the
#                        manager's go-back) and never with the host. Its store path is shared with every runtime of the
#                        same catalog, so an update downloads it only when it changed (delta updates).
#   bin/whombat-hermes-check  the activation's check of the engine in this bundle, Digger's (`app/digger.mjs --check`:
#                        its skills, writable temporary storage, its socket's handshake). The host's
#                        whombat-hermes-check unit runs this name from the runtime profile in use, so an update and a
#                        go-back to an older bundle (which carries its Hermes and that Hermes's check under the same
#                        name) both go through the same unit (nix/modules/hermes.nix).
#
# There is no agent here but Digger: no Hermes Agent, no Python, no plugin (NX-546).
#
# The wrappers exec the pinned Node (the unit's main PID stays Node: its sd_notify and watchdog are that process's).
# Nothing of pnpm, the dependency store, node-gyp, Python or the compiler is in the closure (disallowedReferences).
#
# The stamp. A bundle says which commit it is and when that was committed: its version
# (`<package.json>-<commit time>.<short rev>`), `gitSha` in bundle.json, SOURCE_DATE_EPOCH. In one repository "this
# commit" is new with every change to anything, so the package never takes it by itself: a release is given its stamp
# (`stamp`: flake.nix `applianceRelease`'s `runtimeStamp`, chosen once by the release tools), and every other build
# (VM tests, `nix build .#whombat-runtime`) has the fixed one below and the version `<package.json>-0.dev`. The same
# files under the same stamp are then the same derivation, whatever commit they are built at.
{
  lib,
  stdenv,
  stdenvNoCC,
  # This repository's narrow sources (nix/lib/sources.nix), and the nixpkgs revision the pnpm store was fetched with.
  sources,
  nixpkgsRev,
  # { rev; time; date; }: the commit, its time in seconds since 1970 and as UTC YYYYMMDDHHMMSS. null: no release.
  stamp ? null,
  fetchPnpmDeps,
  pnpmConfigHook,
  pnpm_12,
  nodejs-slim_24,
  node-gyp,
  python3,
  makeBinaryWrapper,
  gitMinimal,
  skillCatalog,
}:
let
  # The Node major Whombat requires (`engines.node` ">=24"), from the pinned nixpkgs; pnpm runs on the same Node.
  nodejs = nodejs-slim_24;
  pnpm = pnpm_12.override { nodejs-slim = nodejs; };
  tree = sources.root;
  rootPkg = lib.importJSON (tree + "/package.json");
  releaseVersion = rootPkg.version;
  # A build that is no release: a fixed commit and time (2000-01-01 UTC; the bundler wants a time after 1970).
  devStamp = {
    rev = "0000000000000000000000000000000000000000";
    time = 946684800;
    date = "20000101000000";
  };
  theStamp = if stamp == null then devStamp else stamp;
  shortRev = builtins.substring 0 7 theStamp.rev;
  # `<package.json>-<commit time UTC YYYYMMDDHHMMSS>.<shortrev>` (NX-105, UP-A1): the version orders runtimes by
  # their stamp's time, where a bare `<package.json>-<shortrev>` compared revs as text. `<package.json>-0.dev` sorts
  # before every one of them.
  bundleVersion =
    if stamp == null then
      "${releaseVersion}-0.dev"
    else
      "${releaseVersion}-${theStamp.date}.${shortRev}${patchTag}";
  arch =
    {
      x86_64-linux = "x64";
      aarch64-linux = "arm64";
    }
    .${stdenv.hostPlatform.system};
  bundleName = "whombat-runtime-${releaseVersion}-linux-${arch}";

  # Fixes to apply on top of the source (NX-43). None: a fix is a commit of this repository.
  patches = [ ];
  # A patched bundle is other bytes than the commit's: its version says so (`.p<digest of the patches>`), so it never
  # takes a published `runtime/<version>/` target of the unpatched commit (NX-71, NX-77).
  patchTag = lib.optionalString (patches != [ ]) (
    ".p"
    + builtins.substring 0 7 (
      builtins.hashString "sha256" (lib.concatMapStrings builtins.readFile patches)
    )
  );

  # Whombat holds the apps and the contracts since whombat-app and whombat-contracts moved into it: the web app is built
  # from its source here. Before that it vendored the app's release (below), and the oldest sources have neither.
  appSource = builtins.pathExists (tree + "/apps/web/package.json");

  # The pnpm store: only what the runtime bundle and the web app need, so the mobile app's packages (Expo, React
  # Native) are never fetched.
  inherit (sources.fixedEntry "runtimePnpm") pnpmWorkspaces fetcherVersion;
  # This tree's store, fetched for the lockfile, the workspace's manifests and the patches and nothing else, so no
  # other change fetches it again. Its hash is in nix/fixed-hashes.json with the digest of exactly these inputs, and
  # its name carries that digest: a changed lockfile is then another store path, which Nix must fetch and compare,
  # where an old path of the same name would be reused unseen (appliance/scripts/ci/fixed-hashes.sh --refresh
  # runtimePnpm).
  fixed = sources.fixedHash "runtimePnpm" {
    files = sources.pnpmFiles;
    params = {
      nixpkgs = nixpkgsRev;
      fetcherVersion = toString fetcherVersion;
      pnpmWorkspaces = lib.concatStringsSep " " pnpmWorkspaces;
    };
  };
  pnpmDeps = fetchPnpmDeps {
    pname = "whombat-runtime-${fixed.tag}";
    src = sources.pnpm;
    inherit pnpm pnpmWorkspaces fetcherVersion;
    inherit (fixed) hash;
  };

  webSource = sources.web;
  appVersion = (lib.importJSON (tree + "/apps/web/package.json")).version;
  webFromSource = stdenv.mkDerivation {
    pname = "whombat-web";
    version = appVersion;
    src = webSource;
    inherit pnpmDeps;
    pnpmWorkspaces = [ "@whombat/web..." ];
    nativeBuildInputs = [
      nodejs
      pnpm
      pnpmConfigHook
    ];
    # The box's own page: it talks to the box's own origin, never to the fixtures. Without git the build id is the
    # version alone, so the output doesn't change with the commit.
    buildPhase = ''
      runHook preBuild
      VITE_FIXTURES= VITE_WHOMBAT_TARGET=box pnpm --filter @whombat/web build:prod
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      test -f apps/web/dist/index.html
      cp -r apps/web/dist $out
      runHook postInstall
    '';
    dontFixup = true;
    meta.description = "The web app ${appVersion} the Whombat runtime serves to direct browsers";
  };

  # A Whombat from before the app moved into it: `web/` of the whombat-app release it vendors
  # (`vendor/whombat-app/<PIN>/whombat-app-dist-<PIN>.tar.gz`, checked against its SHA256SUMS). Only that release's
  # directory is an input (builtins.path), so a commit that keeps the release builds the same store path.
  appPinFile = tree + "/vendor/whombat-app/PIN";
  appPin = lib.trim (builtins.readFile appPinFile);
  webLabel = if appSource then appVersion else appPin;
  web =
    if appSource then
      webFromSource
    else if !builtins.pathExists appPinFile then
      null
    else
      stdenvNoCC.mkDerivation {
        pname = "whombat-app-web";
        version = appPin;
        src = builtins.path {
          name = "whombat-app-${appPin}-release";
          path = tree + "/vendor/whombat-app/${appPin}";
        };
        dontConfigure = true;
        dontBuild = true;
        dontFixup = true;
        installPhase = ''
          runHook preInstall
          sha256sum -c SHA256SUMS
          mkdir "$NIX_BUILD_TOP/app"
          tar -xzf whombat-app-dist-${appPin}.tar.gz -C "$NIX_BUILD_TOP/app" web
          rm -f "$NIX_BUILD_TOP/app/web/.whombat-build"
          test -f "$NIX_BUILD_TOP/app/web/index.html"
          cp -r "$NIX_BUILD_TOP/app/web" $out
          runHook postInstall
        '';
        meta.description = "The whombat-app web build the Whombat runtime ${appPin} serves to direct browsers";
      };
in
assert lib.assertMsg (
  lib.versions.major pnpm.version == "12"
) "Whombat pins pnpm 12 (packageManager ${rootPkg.packageManager})";
assert lib.assertMsg (lib.hasPrefix "pnpm@${pnpm.version}" rootPkg.packageManager)
  "pnpm ${pnpm.version} from nixpkgs is not Whombat's ${rootPkg.packageManager}";
assert lib.assertMsg (skillCatalog != null)
  "nix/packages/runtime: a runtime of this tree needs the skill catalog (skillCatalog = pkgs.whombat-skill-catalog)";
stdenv.mkDerivation (finalAttrs: {
  pname = "whombat-runtime";
  version = bundleVersion;
  src = sources.runtime;
  inherit patches;

  # Fixed-output: the pnpm store for pnpm-lock.yaml (every platform's optional packages, `--force`).
  inherit pnpmDeps;
  # Only the runtime bundle's packages are installed here; the web app's are installed in its own build.
  pnpmWorkspaces = lib.optionals appSource [ "@whombat/package..." ];

  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
    # node-pty 1.1.0 has no Linux prebuilds: its addon is compiled here (NX-37). The compiler and make are stdenv's.
    node-gyp
    python3
    makeBinaryWrapper
  ];

  buildPhase = ''
    runHook preBuild

    # The same bytes as `pnpm bundle:runtime` in a checkout of the stamp's commit: its time, its sha. The Nix source
    # has no .git, so build.ts's three git questions are answered here, from the stamp; the tree is the commit plus
    # `patches` ("dirty" if any).
    export SOURCE_DATE_EPOCH=${toString theStamp.time}
    mkdir -p "$NIX_BUILD_TOP/git-shim"
    cat > "$NIX_BUILD_TOP/git-shim/git" <<'EOF'
    #!${stdenv.shell}
    case "$*" in
      "rev-parse HEAD") echo ${theStamp.rev} ;;
      "log -1 --format=%ct") echo ${toString theStamp.time} ;;
      "status --porcelain --untracked-files=no") ${
        lib.optionalString (patches != [ ]) "echo ' M patched'"
      } ;;
      *) echo "git shim: unexpected git $*" >&2; exit 1 ;;
    esac
    EOF
    chmod +x "$NIX_BUILD_TOP/git-shim/git"
    export PATH="$NIX_BUILD_TOP/git-shim:$PATH"

    # node-pty's addon against the pinned Node's headers (pnpmConfigHook installed with --ignore-scripts).
    pushd "$(readlink -f packages/agent-runtime/node_modules/node-pty)"
    node-gyp rebuild --nodedir=${nodejs}
    test -f build/Release/pty.node
    popd

    pnpm bundle:runtime --out "$NIX_BUILD_TOP/bundle"

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    b="$NIX_BUILD_TOP/bundle/${bundleName}"
    mkdir -p $out/bin $out/share/whombat
    cp -r "$b/app" "$b/migrations" "$b/node_modules" $out/
    # The shipped skills (`skills/<category>/<name>/`, Whombat SST-03): a managed server reads them only from its release
    # directory, so a runtime without them has none (NX-406). Runtimes before the skill store ship `packs/` instead.
    for d in skills packs; do
      if [ -d "$b/$d" ]; then cp -r "$b/$d" $out/; fi
    done
    if [ -d skills ] && [ ! -d $out/skills ]; then
      echo "the runtime bundle lacks the shipped skills (skills/, NX-406)" >&2
      exit 1
    fi
    # The embedded Postgres is the self-hosted CLI's (`whombat init`); the appliance has its own PostgreSQL 17
    # (NX-18) and never starts it. Its FHS binaries couldn't run here anyway.
    rm -rf $out/node_modules/@embedded-postgres
    # Kept for inspection; its file list still names the embedded Postgres removed above (NX-44).
    cp "$b/manifest.json" $out/share/whombat/release-manifest.json
    cp "$b/THIRD-PARTY-NOTICES.txt" $out/share/whombat/
    for f in LICENSE LICENSE.md NOTICE; do
      if [ -f "$b/$f" ]; then cp "$b/$f" $out/share/whombat/; fi
    done
    cat > $out/share/whombat/bundle.json <<EOF
    {"v":1,"kind":"runtime","version":"${releaseVersion}","gitSha":"${theStamp.rev}","patched":${
      lib.boolToString (patches != [ ])
    },"node":"${nodejs.version}","standIn":false,"web":${
      if web == null then "null" else ''"${webLabel}"''
    },"removed":["node_modules/@embedded-postgres"]}
    EOF
    # The web app for direct browsers (NX-442): the runtime finds it at $WHOMBAT_APP_DIR/web.
    ${lib.optionalString (web != null) "ln -s ${web} $out/web"}

    # The activation's check under the name the host's unit runs, through an update and a go-back alike.
    makeWrapper ${lib.getExe nodejs} $out/bin/whombat-hermes-check \
      --add-flags "--max-semi-space-size=4 $out/app/digger.mjs --check"
    ln -s ${skillCatalog} $out/skill-catalog
    # The entry points. Each wrapper passes its V8 young-generation cap directly to Node (never via NODE_OPTIONS so
    # spawned child processes stay isolated). The units' PATH comes first (systemd-notify for sd_notify); git is the
    # workspace manager's, appended so it is always available. The runner gets this bundle's skill catalog via `--set`.
    for spec in whombat:cli:4 whombat-server:server:8 whombat-runner:runner:4; do
      binName="''${spec%%:*}"
      rest="''${spec#*:}"
      appName="''${rest%%:*}"
      semiSpace="''${rest##*:}"
      runnerFlags=
      [ "$binName" != whombat-runner ] ||
        runnerFlags="--set WHOMBAT_SKILL_CATALOG ${skillCatalog}"
      makeWrapper ${lib.getExe nodejs} $out/bin/"$binName" \
        --add-flags "--max-semi-space-size=$semiSpace $out/app/$appName.mjs" \
        --suffix PATH : ${lib.makeBinPath [ gitMinimal ]} \
        $runnerFlags
    done
    # The agent's commands' network daemon, when the bundle includes it.
    if [ -f $out/app/agent-net.mjs ]; then
      makeWrapper ${lib.getExe nodejs} $out/bin/whombat-agent-net \
        --add-flags "--max-semi-space-size=4 $out/app/agent-net.mjs"
    fi

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    # No path of the build sandbox in the output (the bundler checks its text files; this checks everything).
    # ($NIX_BUILD_TOP alone is "/build", which also matches "dist/build.js"; these are the build's own directories.)
    if grep -rlF -e "$NIX_BUILD_TOP/source" -e "$NIX_BUILD_TOP/bundle" -e "$STORE_PATH" -e "$HOME" $out; then
      echo "the bundle names a directory of the build"; exit 1
    fi
    # Every entry point gets past its imports to its own configuration check (MR-72, MR-76: before them all three
    # failed while loading), and the addon runs a PTY.
    HOME=$NIX_BUILD_TOP $out/bin/whombat --help | grep -q 'Usage: whombat'
    # The managed sandbox's shim, which the runner opens next to its bundle (Whombat MR-77, NX-77).
    test -f $out/app/shim.mjs
    test -f $out/app/digger.mjs
    test -f $out/app/skill-scan-worker.mjs
    ${lib.optionalString (web != null) "test -f $out/web/index.html"}
    (cd $NIX_BUILD_TOP && NODE_ENV=production WHOMBAT_MODE=managed $out/bin/whombat-server 2>&1 || true) \
      | tee server.out | grep -q 'Invalid server configuration' || { cat server.out; exit 1; }
    (cd $NIX_BUILD_TOP && RUNNER_TOKEN_FILE=runner-token $out/bin/whombat-runner 2>&1 || true) \
      | tee runner.out | grep -q 'Invalid runner configuration' || { cat runner.out; exit 1; }
    # The activation's check passes as the box runs it (its own temporary folder, no provider, no network needed).
    $out/bin/whombat-hermes-check
    test ! -e $out/hermes
    grep -qF 'WHOMBAT_SKILL_CATALOG' $out/bin/whombat-runner
    grep -qF '${skillCatalog}' $out/bin/whombat-runner
    for f in ${toString skillCatalog.passthru.folders}; do test -d $out/skill-catalog/$f; done
    # 1Password's SDK compiles its WASM core as it loads, from beside itself; nothing is requested.
    (cd $out && ${lib.getExe nodejs} --input-type=module -e "await import('@1password/sdk')")
    (cd $out && ${lib.getExe nodejs} --input-type=module -e "
      const m = await import('node-pty');
      const t = m.spawn('${stdenv.shell}', ['-c', 'echo pty-ok'], {});
      let out = String(); t.onData((d) => { out += d; });
      t.onExit(() => { if (!out.includes('pty-ok')) { console.error('pty:', out); process.exit(1); } process.exit(0); });
    ")
    runHook postInstallCheck
  '';

  # Build-only inputs must not leak into the closure.
  disallowedReferences = [
    pnpm
    python3
    node-gyp
    finalAttrs.pnpmDeps
  ];

  passthru = {
    inherit nodejs web skillCatalog;
    # The stamp this bundle carries, and whether it was given one.
    stamp = theStamp;
    stamped = stamp != null;
    whombatRev = theStamp.rev;
    # The whole Whombat tree this bundle is of, for what reads its files while evaluating (the schema): this
    # repository's root.
    inherit tree;
    whombatStandIn = false;
  };

  meta = {
    description = "Whombat runtime bundle (server, runner, CLI) for the managed appliance";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
    mainProgram = "whombat";
  };
})
