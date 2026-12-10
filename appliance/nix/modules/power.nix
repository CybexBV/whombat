# A laptop that behaves like an appliance, and its battery as a UPS (Whombat DK-10, DK-11; NX-165…NX-167).
#
# - Never suspends: a closed lid or a folded keyboard cover, the suspend and hibernate keys and an idle box do nothing,
#   and systemd won't suspend or hibernate at all. Holding the power button shuts down cleanly.
# - A short press of the power button: on a machine with a battery or a lid (a laptop, a tablet) it does nothing in
#   logind, so it reaches the kiosk as a key and only wakes the screen. Everywhere else (VMs, whose hypervisor's
#   “Shutdown” is often an ACPI power button press; desktops and mini PCs in a cupboard) it shuts down as before.
#   Decided at boot from the firmware's ACPI devices (`whombat-power-key`), before logind starts.
# - UPower shuts the box down cleanly when the batteries reach `shutdownAt` percent on battery (percentage policy, not
#   the time estimate). The manager reads the battery itself for HostNow.power (MG-69); the runtime tells people
#   (Whombat DK-S…).
# - Plugged in, the battery stops charging at `chargeLimit` percent, or the level its owner chose in the apps (Whombat
#   battery-care.md): the manager keeps the choice, `whombat-charge-limit` (root) gives it to the
#   firmware where it takes one (`charge_control_end_threshold`: asus-wmi, thinkpad_acpi, dell-laptop, huawei-wmi,
#   lg-laptop, msi-ec, system76, toshiba, samsung-galaxybook, …), or turns on the machine's own battery care where that
#   is all it has (`charge_types` Long_Life: ideapad-laptop, …).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.whombat.power;
  inherit (lib) mkOption types;

  # The owner's choice (Whombat battery-care.md): the manager keeps it here (chargelimit.File of its folder); no file, or
  # one that isn't a level, is the image's.
  choiceFile = "${config.whombat.persistDir}/manager/power/charge-limit";

  chargeLimit = pkgs.writeShellApplication {
    name = "whombat-charge-limit";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.gnused
    ];
    # A refused write is logged and the next battery still gets its level.
    bashOptions = [ "nounset" ];
    text = builtins.readFile ./charge-limit.sh;
  };

  # A laptop or a tablet: the firmware describes a battery (PNP0C0A) or a lid (PNP0C0D) that is present (_STA bit 0).
  # The ACPI namespace is there before any driver loads, so this can't race udev.
  powerKey = pkgs.writeShellScript "whombat-power-key" ''
    mobile=""
    for d in /sys/bus/acpi/devices/PNP0C0A:* /sys/bus/acpi/devices/PNP0C0D:*; do
      [ -e "$d" ] || continue
      st=$(cat "$d/status" 2>/dev/null || echo 15)
      [ $((st & 1)) = 1 ] && mobile="''${d##*/}"
    done
    conf=/run/systemd/logind.conf.d/50-whombat-power-key.conf
    if [ -n "$mobile" ]; then
      mkdir -p /run/systemd/logind.conf.d
      printf '[Login]\nHandlePowerKey=ignore\n' > "$conf"
      echo "a battery or a lid ($mobile): a short press of the power button only wakes the screen"
    else
      rm -f "$conf"
    fi
  '';

  # Quiet thermal/power defaults where the firmware and CPU driver offer them: keeps always-on desk boxes cool and
  # quiet while still allowing full CPU boost for bursts (voice, agent commands).
  powerProfile = pkgs.writeShellScript "whombat-power-profile" ''
    ${lib.optionalString (cfg.profile != null) ''
      choices=/sys/firmware/acpi/platform_profile_choices
      profile=/sys/firmware/acpi/platform_profile
      if [ -r "$choices" ] && [ -w "$profile" ]; then
        case " $(cat "$choices" 2>/dev/null) " in
          *" ${cfg.profile} "*)
            if echo "${cfg.profile}" > "$profile" 2>/dev/null; then
              echo "platform_profile: set to $(cat "$profile" 2>/dev/null)"
            else
              echo "platform_profile: firmware refused ${cfg.profile}"
            fi
            ;;
        esac
      fi
    ''}
    ${lib.optionalString (cfg.cpuPreference != null) ''
      applied=0
      for epp in /sys/devices/system/cpu/cpu*/cpufreq/energy_performance_preference; do
        [ -w "$epp" ] || continue
        avail="''${epp%/*}/energy_performance_available_preferences"
        [ -r "$avail" ] || continue
        case " $(cat "$avail" 2>/dev/null) " in
          *" ${cfg.cpuPreference} "*)
            if echo "${cfg.cpuPreference}" > "$epp" 2>/dev/null; then
              applied=$((applied + 1))
            fi
            ;;
        esac
      done
      if [ "$applied" -gt 0 ]; then
        echo "cpufreq: energy_performance_preference set to ${cfg.cpuPreference} on $applied CPUs"
      fi
    ''}
    ${lib.optionalString (cfg.gpuPowerLevel != null) ''
      for dpm in /sys/class/drm/card*/device/power_dpm_force_performance_level; do
        [ -w "$dpm" ] || continue
        if echo "${cfg.gpuPowerLevel}" > "$dpm" 2>/dev/null; then
          echo "amdgpu: ''${dpm#/sys/class/drm/} set to $(cat "$dpm" 2>/dev/null)"
        else
          echo "amdgpu: ''${dpm#/sys/class/drm/} refused ${cfg.gpuPowerLevel}"
        fi
      done
    ''}
  '';
in
{
  options.whombat.power = {
    enable = mkOption {
      type = types.bool;
      default = true;
      description = "The appliance's power behaviour (DK-10, DK-11): never suspend, the power button, the battery as a UPS.";
    };
    chargeLimit = mkOption {
      type = types.nullOr (types.ints.between 50 100);
      default = 80;
      description = ''
        Plugged in, batteries stop charging at this percentage where the firmware takes a limit
        (`charge_control_end_threshold`), or the machine's own battery care is on (`charge_types` Long_Life): a battery
        held at 100 % around the clock wears out. The owner may choose another level in the apps (Settings → Voice and
        devices → Battery; Whombat battery-care.md), which the manager keeps; this is the level until they do. null
        leaves the firmware's own setting and offers no choice.
      '';
    };
    shutdownAt = mkOption {
      type = types.ints.between 3 50;
      default = 10;
      description = "On battery, UPower shuts the box down cleanly at this percentage (DK-10).";
    };
    profile = mkOption {
      type = types.nullOr (
        types.enum [
          "quiet"
          "balanced"
          "performance"
        ]
      );
      default = "quiet";
      description = ''
        ACPI platform profile where the firmware offers it (`platform_profile`): keeps desk appliances cool and quiet.
        null leaves the firmware's own setting.
      '';
    };
    cpuPreference = mkOption {
      type = types.nullOr (
        types.enum [
          "power"
          "balance_power"
          "balance_performance"
          "performance"
        ]
      );
      default = "balance_power";
      description = ''
        CPU energy/performance preference where the cpufreq driver offers it (`energy_performance_preference`): lets
        idle cores drop clocks while keeping full boost for bursts. null leaves the kernel's own setting.
      '';
    };
    gpuPowerLevel = mkOption {
      type = types.nullOr (
        types.enum [
          "auto"
          "low"
          "high"
        ]
      );
      default = "low";
      description = ''
        AMDGPU DPM performance level (`power_dpm_force_performance_level`) where supported: keeps Radeon integrated
        GPUs from boosting memory and fabric clocks to max for 60 fps 2D dashboard compositing, keeping desk appliances
        cool and fanless. null leaves the driver default.
      '';
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        services.logind.settings.Login = {
          HandleLidSwitch = "ignore";
          HandleLidSwitchExternalPower = "ignore";
          HandleLidSwitchDocked = "ignore";
          HandleSuspendKey = "ignore";
          HandleSuspendKeyLongPress = "ignore";
          HandleHibernateKey = "ignore";
          HandleHibernateKeyLongPress = "ignore";
          # Held (logind: 5 s): a clean shutdown, on every machine. A short press: see whombat-power-key.
          HandlePowerKeyLongPress = "poweroff";
          IdleAction = "ignore";
        };
        systemd.sleep.settings.Sleep = {
          AllowSuspend = "no";
          AllowHibernation = "no";
          AllowHybridSleep = "no";
          AllowSuspendThenHibernate = "no";
        };

        systemd.services.whombat-power-key = {
          description = "Let the power button wake the screen on a laptop or tablet";
          wantedBy = [ "multi-user.target" ];
          before = [ "systemd-logind.service" ];
          after = [ "systemd-tmpfiles-setup.service" ];
          unitConfig.DefaultDependencies = false;
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            ExecStart = powerKey;
          };
        };

        services.upower = {
          enable = true;
          usePercentageForPolicy = true;
          # Descending, or UPower falls back to its own defaults.
          percentageLow = cfg.shutdownAt + 10;
          percentageCritical = cfg.shutdownAt + 5;
          percentageAction = cfg.shutdownAt;
          criticalPowerAction = "PowerOff";
          # logind ignores the lid (above); UPower only reports it.
          ignoreLid = true;
        };
      }
      (lib.mkIf (cfg.chargeLimit != null) {
        # The owner's choice reaches the manager's route (POST /v1/host/battery) only with the image's level: without
        # it the manager keeps no choice and the apps offer none.
        systemd.services.whombat-manager.environment.WHOMBAT_CHARGE_LIMIT = toString cfg.chargeLimit;
        systemd.services.whombat-manager-recovery.environment.WHOMBAT_CHARGE_LIMIT = toString cfg.chargeLimit;
        # When it runs: at boot, once the platform drivers added their thresholds (asus-wmi adds its own after the
        # battery's `add` event, and writes 100 into it as it does); when the owner chooses (the manager's file); when
        # a battery is added or the charger plugged in or out (a firmware may forget the level then); and every hour,
        # for a driver that loaded late or a firmware that forgot.
        systemd.services.whombat-charge-limit = {
          description = "Stop charging the battery at its level while plugged in";
          wantedBy = [ "multi-user.target" ];
          after = [
            "systemd-udev-trigger.service"
            "whombat-persist.target"
          ];
          environment = {
            WHOMBAT_CHARGE_LIMIT = toString cfg.chargeLimit;
            WHOMBAT_CHARGE_LIMIT_FILE = choiceFile;
          };
          # A charger's negotiation sends a burst of events, and each start runs it again: no start limit. It reads one
          # small file and a few sysfs values, so it never needs long.
          unitConfig.StartLimitIntervalSec = 0;
          serviceConfig = {
            Type = "oneshot";
            ExecStart = lib.getExe chargeLimit;
            LogLevelMax = "notice";
            TimeoutStartSec = "30s";
          };
        };
        systemd.paths.whombat-charge-limit = {
          description = "Watch the owner's charge limit";
          wantedBy = [ "multi-user.target" ];
          after = [ "whombat-persist.target" ];
          pathConfig = {
            PathChanged = choiceFile;
            Unit = "whombat-charge-limit.service";
          };
        };
        systemd.timers.whombat-charge-limit = {
          wantedBy = [ "timers.target" ];
          timerConfig = {
            OnBootSec = "2min";
            OnUnitActiveSec = "1h";
          };
        };
        services.udev.extraRules = ''
          ACTION=="add", SUBSYSTEM=="power_supply", ATTR{type}=="Battery", RUN+="${config.systemd.package}/bin/systemctl --no-block start whombat-charge-limit.service"
          ACTION=="change", SUBSYSTEM=="power_supply", ATTR{type}=="Mains|USB*", RUN+="${config.systemd.package}/bin/systemctl --no-block start whombat-charge-limit.service"
        '';
      })
      (lib.mkIf (cfg.profile != null || cfg.cpuPreference != null || cfg.gpuPowerLevel != null) {
        # After udev trigger so platform drivers (asus-wmi, thinkpad_acpi, amd-pstate) have exposed their sysfs knobs.
        systemd.services.whombat-power-profile = {
          description = "Set quiet thermal and CPU power defaults where the hardware offers them";
          wantedBy = [ "multi-user.target" ];
          after = [ "systemd-udev-trigger.service" ];
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            ExecStart = powerProfile;
          };
        };
      })
      (lib.mkIf (cfg.gpuPowerLevel != null) {
        # amdgpu loads firmware asynchronously after systemd-udev-trigger returns, so apply DPM when DRM registers the card.
        services.udev.extraRules = ''
          ACTION=="add", SUBSYSTEM=="drm", KERNEL=="card[0-9]*", DRIVERS=="amdgpu", TEST=="device/power_dpm_force_performance_level", ATTR{device/power_dpm_force_performance_level}="${cfg.gpuPowerLevel}"
        '';
      })
    ]
  );
}
