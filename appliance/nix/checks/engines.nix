# Check the runner profile, activation units, browser and ChatGPT catalog against the pinned engine.
{
  self,
  lib,
  pkgs,
  hermes,
  assertHermesPin,
  chatgptModels,
}:
let
  hp = pkgs.whombat-hermes;
  rt = pkgs.whombat-runtime;
  withHermes =
    name:
    let
      c = self.nixosConfigurations.${name}.config;
      r = c.systemd.services.whombat-runner;
      hc = c.systemd.services.whombat-hermes-check;
      t = c.systemd.tmpfiles.settings."20-whombat-hermes"."/persist/whombat/hermes".d;
    in
    c.whombat.hermes.enable
    && c.whombat.runtime.package.outPath == rt.outPath
    && c.whombat.hermes.package.outPath == hp.outPath
    && c.whombat.agent.agentBrowser.outPath == pkgs.whombat-agent-browser.outPath
    && hp.passthru.agentBrowser.outPath == pkgs.whombat-agent-browser.outPath
    && !(r.environment ? WHOMBAT_HERMES_BIN)
    && r.environment.WHOMBAT_HERMES_ROOT == "/persist/whombat/hermes"
    && lib.elem "/persist/whombat/hermes" r.serviceConfig.ReadWritePaths
    && hc.serviceConfig.ExecStart == "/nix/var/nix/profiles/whombat-runtime/bin/whombat-hermes-check"
    && hc.serviceConfig.DynamicUser
    && hc.serviceConfig.PrivateNetwork
    && lib.elem "whombat-runtime.target" hc.wantedBy
    && lib.elem "whombat-runtime.target" hc.partOf
    && !(hc.unitConfig.DefaultDependencies or true)
    && t.mode == "0700"
    && t.user == "whombat-runner"
    && t.group == "whombat-runner"
    && lib.elem "whombat/hermes" c.whombat.storage.extraSubvolumes
    && !(c.systemd.services.whombat-server.environment ? WHOMBAT_HERMES_BIN)
    && !(lib.elem "/persist/whombat/hermes" c.systemd.services.whombat-server.serviceConfig.ReadWritePaths);
  hw = self.nixosConfigurations.appliance-x86_64.config;
in
assert lib.assertMsg (hp.passthru.hermesRev == hermes.rev)
  "whombat-hermes is built from ${hp.passthru.hermesRev}, the flake input hermes is ${hermes.rev} (NX-433)";
assert lib.assertMsg (
  rt.passthru.hermes.outPath == hp.outPath
) "the runtime bundle doesn't carry pkgs.whombat-hermes (NX-483)";
assert assertHermesPin rt;
assert lib.assertMsg (withHermes "self-installed-prod")
  "the Whombat image's runner lacks Hermes (NX-431)";
assert lib.assertMsg (
  !hw.whombat.hermes.enable
  && !(hw.systemd.services.whombat-runner.environment ? WHOMBAT_HERMES_BIN)
  && !(hw.systemd.services ? whombat-hermes-check)
) "an image with the stand-in runtime carries Hermes (NX-431)";
# The manager counts the check among the runtime's units (NX-484) where there is Hermes, and only there.
pkgs.runCommand "hermes-check" { nativeBuildInputs = [ pkgs.jq ]; } ''
  units() { jq -c .runtime.units "$1"; }
  for f in ${
    lib.concatMapStringsSep " "
      (n: self.nixosConfigurations.${n}.config.environment.etc."whombat/manager.json".source)
      [
        "self-installed-prod"
      ]
  }; do
    units "$f" | grep -qF '"whombat-hermes-check.service"' || { echo "$f: $(units "$f")"; exit 1; }
  done
  ! units ${hw.environment.etc."whombat/manager.json".source} | grep -qF hermes
  # Keep the independent model picker aligned with the pinned engine, including efforts and defaults.
  export HOME="$TMPDIR" HERMES_HOME="$TMPDIR/profile"
  mkdir -p "$HERMES_HOME"
  ${hp}/bin/python -m whombat_hermes.codex_auth models > models.json
  jq -e --slurpfile expected ${chatgptModels} \
    '. == $expected[0]' models.json > /dev/null || {
      echo "Refresh chatgpt-models.json from the pinned plugin's models step" >&2
      cat models.json >&2
      exit 1
    }
  touch $out
''
