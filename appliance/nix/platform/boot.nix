# Boot with a way back: boot counting, a local health check that blesses a new generation, a reboot when that check
# fails, and the watchdogs that reset a hung machine.
#
# lanzaboote writes every new generation as a signed UKI named ...+<tries>.efi. systemd-boot counts down on each
# attempt and skips an entry that reached +0-N, so the newest blessed generation (the known-good one) boots next.
# systemd blesses a boot only when boot-complete.target is reached, and that target requires <name>-boot-assessment:
# the product's own health command, which must pass before the timeout. When it fails on a counted entry,
# <name>-boot-failed reboots so the next attempt, or the known-good generation, follows without anyone at the box. On a
# blessed entry nothing reboots: there is nothing older to go back to.
#
# Whombat (appliance/nix/modules/boot.nix) and Whombat Home import this file unchanged, so it reads nothing of either
# product: each passes its names, words, health command and limits below. What a product adds to its assessment unit
# (conditions, groups, a PATH) it sets on systemd.services.<name>-boot-assessment itself. Secure Boot enrolment, the
# recovery image, disk unlocking and what happens after a blessing stay with the product.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.appliancePlatform.boot;
  inherit (lib) mkOption types;
  systemd = config.systemd.package;
  isx86 = pkgs.stdenv.hostPlatform.isx86_64;
  loaderGuid = "4a67b082-0a4c-41cf-b6c7-440b29bb8c4f";
  # Present only while systemd-boot is booting an entry that still counts its tries (not yet blessed).
  countPath = "/sys/firmware/efi/efivars/LoaderBootCountPath-${loaderGuid}";
  assessmentUnit = "${cfg.name}-boot-assessment";
  failedUnit = "${cfg.name}-boot-failed";

  # modprobe's `install` hook for iTCO_wdt: nothing where an i6300esb (8086:25ab) is on the PCI bus, else the module as
  # usual. Shell builtins only (udev's modprobe has no PATH to speak of).
  itcoUnlessEsb = pkgs.writeShellScript "${cfg.name}-itco-unless-i6300esb" ''
    for d in /sys/bus/pci/devices/*; do
      read -r vendor < "$d/vendor" || continue
      read -r device < "$d/device" || continue
      if [ "$vendor" = 0x8086 ] && [ "$device" = 0x25ab ]; then exit 0; fi
    done
    exec ${pkgs.kmod}/bin/modprobe --ignore-install iTCO_wdt "$@"
  '';

  strOption =
    description:
    mkOption {
      type = types.str;
      inherit description;
    };
in
{
  options.appliancePlatform.boot = {
    enable = lib.mkEnableOption "boot counting, the boot assessment, its rollback reboot and the watchdogs";
    name = mkOption {
      type = types.strMatching "[a-z][a-z0-9-]*";
      example = "example";
      description = "The product's prefix for the units and scripts made here: <name>-boot-assessment.service, <name>-boot-failed.service and <name>-itco-unless-i6300esb.";
    };
    tries = mkOption {
      type = types.ints.between 1 10;
      description = "Boot attempts a new generation gets before systemd-boot skips it.";
    };
    configurationLimit = mkOption {
      type = types.ints.positive;
      description = "Generations kept on the ESP.";
    };
    pkiBundle = mkOption {
      type = types.str;
      description = "The box's own Secure Boot keys, made on the box, that sign every generation.";
    };
    runtimeWatchdogSec = mkOption {
      type = types.str;
      description = "The hardware watchdog interval PID 1 keeps petting, in the initrd and after it.";
    };
    loaderBootCountPath = mkOption {
      type = types.str;
      readOnly = true;
      default = countPath;
      description = "The EFI variable that names the entry being booted while it still counts its tries. Products may read it in their messages.";
    };
    assessment = {
      description = strOption "The assessment unit's description.";
      after = mkOption {
        type = types.listOf types.str;
        description = "The product's units the assessment starts after, besides basic.target and multi-user.target.";
      };
      command = mkOption {
        type = types.str;
        description = "The health command (ExecStart). It exits 0 once the box has been healthy long enough and keeps trying until then.";
      };
      timeoutSec = mkOption {
        type = types.ints.positive;
        description = "Seconds the assessment may take (TimeoutStartSec) before the boot counts as failed.";
      };
      user = strOption "The user the health command runs as.";
      group = strOption "The group the health command runs as.";
    };
    failure = {
      description = strOption "The failure unit's description.";
      reboot = mkOption {
        type = types.bool;
        description = "Reboot when the assessment fails on a counted entry. Never on a blessed one.";
      };
      countedMessage = strOption "Logged when the assessment failed on a counted entry. Shell words inside double quotes.";
      rebootMessage = strOption "Logged before that reboot. Shell words inside double quotes.";
      blessedMessage = strOption "Logged when the assessment failed on a blessed entry. Shell words inside double quotes.";
    };
  };

  config = lib.mkIf cfg.enable {
    # Updates are `switch-to-configuration boot`: the new generation starts at the next boot, counted.
    system.switch.enable = true;
    boot.loader.systemd-boot.enable = lib.mkForce false;
    boot.loader.grub.enable = false;
    boot.loader.efi.canTouchEfiVariables = false; # boots through the removable path; no NVRAM writes
    boot.loader.timeout = 0;

    boot.lanzaboote = {
      enable = true;
      inherit (cfg) pkiBundle configurationLimit;
      bootCounting.initialTries = cfg.tries;
      autoGenerateKeys.enable = true; # only when the installer did not make them
      settings = {
        editor = false; # no kernel command line editing at the console
        timeout = 0;
        auto-entries = false;
        auto-firmware = false;
        console-mode = "keep";
      };
    };

    # The hardware watchdogs on every x86_64 machine: the chipset's own (Intel TCO; AMD's SP5100/FCH TCO loads by its
    # PCI id), or the i6300esb a VM is given. Where an i6300esb is on the PCI bus the Intel TCO stays unloaded: q35's
    # ICH9 has one too, and the i6300esb, whose action the hypervisor sets, must be the only watchdog. A q35 VM without
    # an i6300esb uses its TCO. Both modules load without their device.
    boot.kernelModules = lib.optionals isx86 [
      "i6300esb"
      "iTCO_wdt"
    ];
    boot.extraModprobeConfig = lib.optionalString isx86 ''
      install iTCO_wdt ${itcoUnlessEsb} $CMDLINE_OPTS
    '';

    # Panics reboot; a hung kernel or PID 1 is reset by the hardware watchdog.
    boot.kernelParams = [
      "panic=10"
      "oops=panic"
    ];
    systemd.settings.Manager = {
      RuntimeWatchdogSec = cfg.runtimeWatchdogSec;
      RebootWatchdogSec = "10min";
    };
    boot.initrd.systemd.settings.Manager.RuntimeWatchdogSec = cfg.runtimeWatchdogSec;
    # A failure in the initrd reboots instead of waiting at an emergency shell nobody can use; boot counting then moves
    # on.
    boot.initrd.systemd.services.emergency.serviceConfig.ExecStart = lib.mkForce [
      ""
      "${systemd}/bin/systemctl --no-block reboot"
    ];

    systemd.services.${assessmentUnit} = {
      inherit (cfg.assessment) description;
      # Runs on every boot. DefaultDependencies=no drops the implicit ordering before multi-user.target (it runs after
      # it); it pulls in boot-complete.target, which requires it.
      wantedBy = [ "multi-user.target" ];
      wants = [ "boot-complete.target" ];
      requiredBy = [ "boot-complete.target" ];
      before = [
        "boot-complete.target"
        "shutdown.target"
      ];
      conflicts = [ "shutdown.target" ];
      after = [
        "basic.target"
        "multi-user.target"
      ]
      ++ cfg.assessment.after;
      unitConfig = {
        DefaultDependencies = false;
        OnFailure = [ "${failedUnit}.service" ];
      };
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        User = cfg.assessment.user;
        Group = cfg.assessment.group;
        ExecStart = cfg.assessment.command;
        TimeoutStartSec = cfg.assessment.timeoutSec;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        PrivateTmp = true;
      };
    };

    systemd.services.${failedUnit} = {
      inherit (cfg.failure) description;
      serviceConfig.Type = "oneshot";
      path = [
        systemd
        pkgs.coreutils
      ];
      script = ''
        if [ -e ${countPath} ]; then
          echo "${cfg.failure.countedMessage}" >&2
          ${
            if cfg.failure.reboot then
              ''
                echo "${cfg.failure.rebootMessage}" >&2
                systemctl --no-block reboot
              ''
            else
              "true"
          }
        else
          echo "${cfg.failure.blessedMessage}" >&2
        fi
      '';
    };
  };
}
