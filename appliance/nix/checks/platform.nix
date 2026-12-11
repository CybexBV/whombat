{
  lib,
  mkBare,
  system,
  lanzaboote,
  installed,
  factory,
}:
# Both profiles use the hardware watchdog and skip the Intel TCO beside an i6300esb.
assert lib.all
  (
    cfg:
    lib.all (m: lib.elem m cfg.boot.kernelModules) [
      "i6300esb"
      "iTCO_wdt"
    ]
    && !(lib.elem "iTCO_wdt" cfg.boot.blacklistedKernelModules)
    && lib.hasInfix "install iTCO_wdt /nix/store/" cfg.boot.extraModprobeConfig
  )
  [
    installed
    factory
  ];
# The platform's modules stand alone: Whombat Home imports them unchanged, without any Whombat module.
let
  p =
    (mkBare system [
      lanzaboote.nixosModules.lanzaboote
      ../platform/host.nix
      ../platform/boot.nix
      {
        appliancePlatform.host.enable = true;
        appliancePlatform.boot = {
          enable = true;
          name = "example";
          tries = 3;
          configurationLimit = 8;
          pkiBundle = "/var/lib/sbctl";
          runtimeWatchdogSec = "30s";
          assessment = {
            description = "Example boot assessment";
            after = [ "example.service" ];
            command = "/run/current-system/sw/bin/true";
            timeoutSec = 60;
            user = "nobody";
            group = "nogroup";
          };
          failure = {
            description = "Handle a failed example boot assessment";
            reboot = true;
            countedMessage = "counted";
            rebootMessage = "rebooting";
            blessedMessage = "blessed";
          };
        };
      }
    ]).config;
  s = p.systemd.services;
  unit = p.systemd.units."example-boot-assessment.service".text;
in
s.example-boot-assessment.after == [
  "basic.target"
  "multi-user.target"
  "example.service"
]
&& lib.hasInfix "OnFailure=example-boot-failed.service" unit
&& lib.hasInfix "systemctl --no-block reboot" s.example-boot-failed.script
&& lib.hasInfix "example-itco-unless-i6300esb" p.boot.extraModprobeConfig
&& p.boot.lanzaboote.bootCounting.initialTries == 3
&& p.nix.settings.max-jobs == 0
&& !p.services.openssh.enable
