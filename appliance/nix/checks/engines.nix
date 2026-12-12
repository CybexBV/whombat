# The runtime's engine is Digger alone, with the upstream skill catalog beside it, and the host checks it at every start
# of the runtime (NX-484, NX-546):
#   - the runtime bundle and a release's runtime carry the catalog built from the flake input `hermes`, and no Hermes;
#   - the Whombat image gives the runner the agent's home, keeps the check unit under its name and entry point (so a
#     go-back to a bundle from before Digger alone runs that bundle's own check), and the manager counts it; an image
#     with the stand-in runtime has neither;
#   - nothing of Hermes Agent's program or its Python is in the runtime's closure; the catalog names no store path;
#   - the bundle's runner names the catalog, and the bundle's check passes as the unit runs it (no environment).
{
  self,
  lib,
  pkgs,
  hermes,
  applianceRelease,
}:
let
  rt = pkgs.whombat-runtime;
  catalog = pkgs.whombat-skill-catalog;
  checkPath = "/nix/var/nix/profiles/whombat-runtime/bin/whombat-hermes-check";
  withEngine =
    c:
    let
      r = c.systemd.services.whombat-runner;
      hc = c.systemd.services.whombat-hermes-check;
      t = c.systemd.tmpfiles.settings."20-whombat-hermes"."/persist/whombat/hermes".d;
    in
    c.whombat.hermes.enable
    && c.whombat.agent.agentBrowser.outPath == pkgs.whombat-agent-browser.outPath
    # The engine and its catalog are the bundle's: the unit names neither.
    && !(r.environment ? WHOMBAT_HERMES_BIN)
    && !(r.environment ? WHOMBAT_SKILL_CATALOG)
    && r.environment.WHOMBAT_HERMES_ROOT == "/persist/whombat/hermes"
    && lib.elem "/persist/whombat/hermes" r.serviceConfig.ReadWritePaths
    && hc.serviceConfig.ExecStart == checkPath
    && hc.serviceConfig.DynamicUser
    && hc.serviceConfig.PrivateNetwork
    # Its throwaway profile in a folder of its own, not a dynamic user's private /tmp.
    && hc.serviceConfig.RuntimeDirectory == "whombat-hermes-check"
    && hc.environment.TMPDIR == "/run/${hc.serviceConfig.RuntimeDirectory}"
    && lib.elem "whombat-runtime.target" hc.wantedBy
    && lib.elem "whombat-runtime.target" hc.partOf
    && !(hc.unitConfig.DefaultDependencies or true)
    && t.mode == "0700"
    && t.user == "whombat-runner"
    && t.group == "whombat-runner"
    && lib.elem "whombat/hermes" c.whombat.storage.extraSubvolumes
    && !(c.systemd.services.whombat-server.environment ? WHOMBAT_HERMES_BIN)
    && !(c.systemd.services.whombat-server.environment ? WHOMBAT_SKILL_CATALOG)
    && !(lib.elem "/persist/whombat/hermes" c.systemd.services.whombat-server.serviceConfig.ReadWritePaths);
  digger =
    runtime:
    let
      c = runtime.passthru.skillCatalog or null;
    in
    !(runtime.passthru ? hermes) && c != null && c.outPath == catalog.outPath;
  prod = self.nixosConfigurations.self-installed-prod.config;
  hw = self.nixosConfigurations.appliance-x86_64.config;
  # A release as release/build makes one (a fixed stamp; only evaluated here: its runtime is the bundle below under
  # another version).
  release = applianceRelease {
    env = "prod";
    releaseId = "whombat-20260101.1";
    runtimeStamp = {
      rev = "0123456789abcdef0123456789abcdef01234567";
      time = 1767225600;
      date = "20260101000000";
    };
  };
  managerJson = c: c.environment.etc."whombat/manager.json".source;
in
assert lib.assertMsg (catalog.passthru.hermesRev == hermes.rev)
  "the skill catalog is built from ${catalog.passthru.hermesRev}, the flake input hermes is ${hermes.rev} (NX-546)";
assert lib.assertMsg (digger rt)
  "the runtime bundle carries Hermes or lacks pkgs.whombat-skill-catalog (NX-546)";
assert lib.assertMsg (digger release.runtime)
  "a release's runtime carries Hermes or lacks pkgs.whombat-skill-catalog (NX-546)";
assert lib.assertMsg (
  prod.whombat.runtime.package.outPath == rt.outPath && withEngine prod
) "the Whombat image's runner lacks its home or the engine check (NX-484, NX-546)";
assert lib.assertMsg (withEngine release.appliance.config)
  "a release's image lacks the agent's home or the engine check (NX-484, NX-546)";
assert lib.assertMsg (
  !hw.whombat.hermes.enable
  && !(hw.systemd.services.whombat-runner.environment ? WHOMBAT_HERMES_BIN)
  && !(hw.systemd.services ? whombat-hermes-check)
) "an image with the stand-in runtime checks an engine (NX-484)";
pkgs.runCommand "engine-check"
  {
    nativeBuildInputs = [ pkgs.jq ];
    closure = pkgs.closureInfo { rootPaths = [ rt ]; };
  }
  ''
    # The manager counts the check among the runtime's units where there is an engine, and only there (NX-484).
    units() { jq -c .runtime.units "$1"; }
    for f in ${managerJson prod} ${managerJson release.appliance.config}; do
      units "$f" | grep -qF '"whombat-hermes-check.service"' || { echo "$f: $(units "$f")"; exit 1; }
    done
    if units ${managerJson hw} | grep -qF hermes; then echo "the stand-in counts an engine check"; exit 1; fi

    # Nothing of Hermes Agent's program, its Python or its tools in the runtime's closure; the catalog is there.
    if grep -E -e '-hermes-agent-[0-9]' -e '-hermes-agent-env' -e '-python3-[0-9]' -e '-python3\.[0-9]+-' \
         -e '-agent-browser-' $closure/store-paths; then
      echo "the runtime's closure holds an agent besides Digger (NX-546)"; exit 1
    fi
    grep -qxF ${catalog} $closure/store-paths

    # The catalog: both folders, with skills, and nothing else of the source.
    for f in skills optional-skills; do
      test -n "$(find ${catalog}/$f -name SKILL.md -print -quit)"
    done
    test "$(ls ${catalog} | tr '\n' ' ')" = "LICENSE optional-skills skills source.json "
    jq -e --arg rev ${hermes.rev} '.rev == $rev and .license == "MIT"' ${catalog}/source.json > /dev/null

    # The bundle: its runner names the catalog and no Hermes, and the check passes as the unit runs it, with no
    # environment of its own (DynamicUser, a private /tmp).
    grep -qF 'WHOMBAT_SKILL_CATALOG' ${rt}/bin/whombat-runner
    grep -qF '${catalog}' ${rt}/bin/whombat-runner
    if grep -qF 'WHOMBAT_HERMES_BIN' ${rt}/bin/whombat-runner; then echo "the runner's wrapper names a Hermes"; exit 1; fi
    test "$(readlink ${rt}/skill-catalog)" = ${catalog}
    test ! -e ${rt}/hermes
    mkdir -p "$TMPDIR/check"
    env -i TMPDIR="$TMPDIR/check" ${rt}/bin/whombat-hermes-check | tee check.out
    grep -q '^Digger .* ready$' check.out
    touch $out
  ''
