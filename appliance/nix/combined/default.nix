# The combined host: Whombat and Whombat Home on one physical machine, each in a virtual machine of its own (KVM).
#
# The host is a small NixOS system that runs nothing of either product. Each guest has its own:
#   - volume: a partition of the host's disk named for it (combined-<guest>), its product's own whole disk inside the
#     guest, owned by the guest's own user on the host; the host never mounts, probes or reads it as root;
#   - identity: its firmware variables, its network address and its machine UUID, made at its first start and kept in
#     the host's state volume (combined-state), so a host reinstall keeps them;
#   - installer: its product's own installer ISO, started while its volume is blank (appliance/nix/platform/
#     guest-install.nix asks it to install onto that volume and nothing else);
#   - network: a macvtap of its own on the wired card, in bridge mode. The guests are two machines on the local
#     network, which reach it and each other; the host has no address and neither reaches it;
#   - budget: processors and memory decided once for this machine, its own slice with a memory ceiling and floor, and
#     weights for the processors and the disk (Whombat Home weighs more: a home's switches must work while the
#     assistant is busy);
#   - updates, restarts and recovery: its product's own, inside the guest. A guest's reboot, crash or hang (its
#     watchdog resets that guest only) never touches the other; the host restarts a guest whose QEMU failed;
#   - screen: its display on a console of its own (Ctrl+Alt+F1 Whombat, F2 Whombat Home), the status on F3.
# The host's own boot uses the platform's boot counting, watchdogs and assessment (../platform/boot.nix).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.whombat.combined;
  inherit (lib) mkOption types;

  hardware = pkgs.callPackage ../platform/hardware.nix { };
  tool = pkgs.callPackage ./tool.nix { inherit hardware; };

  # QEMU 11.1 frees its SPICE keyboard and mouse at exit while SPICE still uses them: a guest whose screen was shown
  # crashed as it stopped, and the host took a guest switched off from inside for a failure and started it again.
  # Only that release line gets the fix; the VM test stops a guest with its screen shown, whatever the version.
  qemuDefault =
    if lib.versions.majorMinor pkgs.qemu_kvm.version == "11.1" then
      pkgs.qemu_kvm.overrideAttrs (old: {
        patches = (old.patches or [ ]) ++ [ ./qemu-spice-input-cleanup.patch ];
      })
    else
      pkgs.qemu_kvm;

  guestModule =
    { name, config, ... }:
    {
      options = {
        product = mkOption {
          type = types.strMatching "[a-z][a-z0-9-]*";
          description = "The product the guest runs: its installer installs only a request with this name.";
        };
        title = mkOption {
          type = types.str;
          description = "The product's name for people (the status console, the logs).";
        };
        uid = mkOption {
          type = types.int;
          description = "The guest's own user on the host (its QEMU, its volume, its network device).";
        };
        installerLabels = mkOption {
          type = types.nonEmptyListOf types.str;
          description = "Volume labels of the product's installer ISOs. Another ISO is never started for this guest.";
        };
        diskLabels = mkOption {
          type = types.nonEmptyListOf types.str;
          description = "The partitions the product's installer makes on its disk: when all are there, it is installed.";
        };
        minVolumeBytes = mkOption {
          type = types.ints.positive;
          description = "The smallest volume the product's installer takes (the combined installer makes it at least this).";
        };
        memoryMiB = mkOption {
          type = types.nullOr types.ints.positive;
          default = null;
          description = "The guest's memory. null: what is left once the host and the other guests have theirs.";
        };
        minMemoryMiB = mkOption {
          type = types.ints.positive;
          description = "The least memory the product runs with: a machine that can't give it this isn't installed on.";
        };
        cpus = mkOption {
          type = types.nullOr types.ints.positive;
          default = null;
          description = "The guest's processor threads. null: as many as the machine has (the weights share them).";
        };
        minCpus = mkOption {
          type = types.ints.positive;
          default = 2;
        };
        cpuWeight = mkOption {
          type = types.ints.between 1 10000;
          default = 100;
        };
        ioWeight = mkOption {
          type = types.ints.between 1 10000;
          default = 100;
        };
        usb = mkOption {
          type = types.listOf (types.strMatching "[0-9a-f]{4}:[0-9a-f]{4}");
          default = [ ];
          description = "USB devices (vendor:product) given to this guest whenever they are plugged in.";
        };
        vt = mkOption {
          type = types.ints.between 1 12;
          description = "The console its screen is on.";
        };
        user = mkOption {
          type = types.str;
          readOnly = true;
          default = "whombat-combined-${name}";
        };
        partName = mkOption {
          type = types.str;
          readOnly = true;
          default = "combined-${name}";
        };
        serial = mkOption {
          type = types.str;
          readOnly = true;
          default = "wbc-${name}";
        };
        unit = mkOption {
          type = types.str;
          readOnly = true;
          default = "whombat-combined-guest-${name}.service";
        };
        slice = mkOption {
          type = types.str;
          readOnly = true;
          default = "whombat-combined-${name}.slice";
        };
      };
    };

  guests = cfg.guests;
  configFile = pkgs.writeText "whombat-combined.json" (
    builtins.toJSON {
      v = 1;
      inherit (cfg)
        stateDir
        mediaDir
        runDir
        screenDir
        softwareCpu
        hostReserveMiB
        overheadMiB
        stopTimeoutSec
        assessSettleSec
        ;
      screenGroup = "whombat-combined-screen";
      qemu = "${cfg.qemuPackage}/bin/qemu-system-x86_64";
      firmware = {
        code = "${pkgs.OVMF.fd}/FV/OVMF_CODE.fd";
        vars = "${pkgs.OVMF.fd}/FV/OVMF_VARS.fd";
      };
      network.interface = cfg.network.interface;
      guests = lib.mapAttrs (_: g: {
        inherit (g)
          product
          title
          installerLabels
          diskLabels
          memoryMiB
          minMemoryMiB
          cpus
          minCpus
          cpuWeight
          ioWeight
          usb
          vt
          user
          partName
          serial
          unit
          slice
          ;
      }) guests;
    }
  );

  # The screen of one guest: cage on its console, the guest's display through SPICE on a socket only the screen's user
  # reaches. When the guest isn't running it waits; when it stops, the viewer ends and the unit starts it again.
  viewer =
    name:
    pkgs.writeShellScript "whombat-combined-screen-${name}" ''
      sock=${cfg.screenDir}/${name}/spice.sock
      while [ ! -S "$sock" ]; do sleep 1; done
      exec ${pkgs.virt-viewer}/bin/remote-viewer --kiosk --kiosk-quit=on-disconnect "spice+unix://$sock"
    '';

  # A screen takes the display only while its console is the one shown, and wlroots gives up after 10 s of waiting
  # for that: cage starts once its console is shown, and keeps the guest's picture when someone switches away.
  screenStart =
    name: g:
    pkgs.writeShellScript "whombat-combined-screen-start-${name}" ''
      while [ "$(cat /sys/class/tty/tty0/active)" != tty${toString g.vt} ]; do sleep 1; done
      exec ${pkgs.cage}/bin/cage -s -- ${viewer name}
    '';

  statusScript = pkgs.writeShellScript "whombat-combined-status-screen" ''
    while :; do
      printf '\033[2J\033[H'
      printf 'This machine runs Whombat and Whombat Home side by side.\n\n'
      ${tool}/bin/whombat-combined status || true
      # Plain ASCII: the console's font has no ellipsis.
      printf '\nCtrl+Alt+F1 to F%s switch between the screens.\n' ${
        toString (lib.length (lib.attrNames guests) + 1)
      }
      sleep 5
    done
  '';

  # Rules for each guest's volume, before the persistent-storage rules: its own user, and no probing by the host
  # (whatever the guest wrote stays unread by the host's root).
  udevRules = pkgs.writeTextFile {
    name = "whombat-combined-udev-rules";
    destination = "/lib/udev/rules.d/55-whombat-combined.rules";
    text = ''
      KERNEL=="vhost-net", GROUP="kvm", MODE="0660"
    ''
    + lib.concatStrings (
      lib.mapAttrsToList (_: g: ''
        SUBSYSTEM=="block", ENV{DEVTYPE}=="partition", ENV{PARTNAME}=="${g.partName}", ENV{UDEV_DISABLE_PERSISTENT_STORAGE_RULES_FLAG}="1", ENV{SYSTEMD_READY}="0", OWNER="${g.user}", GROUP="${g.user}", MODE="0600"
      '') guests
    )
    + lib.concatStrings (
      lib.concatLists (
        lib.mapAttrsToList (
          _: g:
          map (
            id:
            let
              v = lib.head (lib.splitString ":" id);
              p = lib.last (lib.splitString ":" id);
            in
            ''
              SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="${v}", ATTR{idProduct}=="${p}", OWNER="${g.user}", GROUP="${g.user}", MODE="0600"
            ''
          ) g.usb
        ) guests
      )
    );
  };
  # The same for the host's early boot, which probes every partition for its own root: there the guests' volumes are
  # left alone too (no owner yet: the guests' users exist only once the system runs).
  initrdUdevRules = pkgs.writeTextFile {
    name = "whombat-combined-initrd-udev-rules";
    destination = "/lib/udev/rules.d/55-whombat-combined.rules";
    text = lib.concatStrings (
      lib.mapAttrsToList (_: g: ''
        SUBSYSTEM=="block", ENV{DEVTYPE}=="partition", ENV{PARTNAME}=="${g.partName}", ENV{UDEV_DISABLE_PERSISTENT_STORAGE_RULES_FLAG}="1", ENV{SYSTEMD_READY}="0"
      '') guests
    );
  };
in
{
  options.whombat.combined = {
    enable = lib.mkEnableOption "Whombat and Whombat Home side by side, each in a virtual machine of its own";
    guests = mkOption {
      type = types.attrsOf (types.submodule guestModule);
      default = { };
      description = "The guests, by short name (whombat, home).";
    };
    stateDir = mkOption {
      type = types.str;
      default = "/var/lib/whombat-combined";
      description = "The host's state volume: each guest's identity and budget. Kept when the host is reinstalled.";
    };
    mediaDir = mkOption {
      type = types.str;
      default = "/var/lib/whombat-combined-media";
      description = "Each guest's installer ISO (<guest>.iso), copied by the combined installer.";
    };
    runDir = mkOption {
      type = types.str;
      readOnly = true;
      default = "/run/whombat-combined";
      description = "Each guest's run folder (its RuntimeDirectory).";
    };
    screenDir = mkOption {
      type = types.str;
      default = "/run/whombat-combined-screen";
    };
    qemuPackage = mkOption {
      type = types.package;
      default = qemuDefault;
      defaultText = lib.literalMD "`pkgs.qemu_kvm`, with SPICE's exit fixed on QEMU 11.1";
    };
    softwareCpu = mkOption {
      type = types.bool;
      default = false;
      description = "Emulate the processor when the machine has no KVM. Far too slow for use: tests on machines without nested virtualisation only.";
    };
    hostReserveMiB = mkOption {
      type = types.ints.positive;
      default = 1024;
      description = "Memory kept for the host itself.";
    };
    overheadMiB = mkOption {
      type = types.ints.positive;
      default = 512;
      description = "Memory a guest's QEMU may use beyond the guest's own.";
    };
    stopTimeoutSec = mkOption {
      type = types.ints.positive;
      default = 120;
      description = "How long a guest has to shut down before it is stopped.";
    };
    assessSettleSec = mkOption {
      type = types.ints.positive;
      default = 20;
    };
    network.interface = mkOption {
      type = types.nullOr types.str;
      default = null;
      description = "The wired card the guests share. null: the one chosen before, else the first with a cable in.";
    };
    screens = mkOption {
      type = types.bool;
      default = true;
      description = "Each guest's screen on a console of its own, and the status on the next.";
    };
    configFile = mkOption {
      type = types.path;
      readOnly = true;
      default = configFile;
    };
    tool = mkOption {
      type = types.package;
      readOnly = true;
      default = tool;
    };
    hardwareTool = mkOption {
      type = types.package;
      readOnly = true;
      default = hardware;
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion =
          lib.length (lib.unique (lib.mapAttrsToList (_: g: g.vt) guests))
          == lib.length (lib.attrNames guests);
        message = "whombat.combined: each guest needs a console of its own";
      }
      {
        assertion = lib.length (lib.filter (g: g.memoryMiB == null) (lib.attrValues guests)) <= 1;
        message = "whombat.combined: at most one guest takes the memory that is left";
      }
      {
        assertion =
          lib.length (lib.unique (lib.mapAttrsToList (_: g: g.product) guests))
          == lib.length (lib.attrNames guests);
        message = "whombat.combined: one guest per product";
      }
      {
        # The guest's USB controller has 15 USB 2 ports; its tablet takes one.
        assertion = lib.all (g: lib.length g.usb <= 14) (lib.attrValues guests);
        message = "whombat.combined: at most 14 USB devices per guest";
      }
    ];

    environment.etc."whombat-combined/config.json".source = configFile;
    environment.systemPackages = [
      tool
      hardware
    ];

    boot.kernelModules = [
      "kvm-intel"
      "kvm-amd"
      "vhost_net"
      "macvtap"
    ];
    # Nothing on a guest's volume is ever assembled or activated by the host.
    services.lvm.enable = lib.mkForce false;
    boot.swraid.enable = lib.mkForce false;
    services.udev.packages = [ udevRules ];
    boot.initrd.services.udev.packages = [ initrdUdevRules ];

    users.groups = {
      whombat-combined-screen.gid = 952;
    }
    // lib.mapAttrs' (_: g: lib.nameValuePair g.user { gid = g.uid; }) guests;
    users.users = {
      whombat-combined-screen = {
        isSystemUser = true;
        uid = 952;
        group = "whombat-combined-screen";
        description = "The guests' screens";
      };
    }
    // lib.mapAttrs' (
      _: g:
      lib.nameValuePair g.user {
        isSystemUser = true;
        inherit (g) uid;
        group = g.user;
        extraGroups = [ "kvm" ];
        description = "The ${g.title} guest";
      }
    ) guests;

    fileSystems.${cfg.stateDir} = {
      device = "/dev/disk/by-partlabel/combined-state";
      fsType = "ext4";
      options = [
        "nodev"
        "nosuid"
        "noexec"
      ];
    };

    # The host takes part in no network: its wired cards carry the guests' own addresses only.
    networking.useNetworkd = true;
    networking.useDHCP = false;
    networking.dhcpcd.enable = false;
    networking.networkmanager.enable = false;
    networking.wireless.enable = false;
    # Unmanaged guest interfaces would otherwise acquire a link-local address on
    # the host as soon as the kernel brings them up. Guest IPv6 stays in the guest.
    boot.kernel.sysctl."net.ipv6.conf.default.disable_ipv6" = 1;
    systemd.network.enable = true;
    systemd.network.wait-online.enable = false;
    systemd.network.networks = {
      "10-whombat-combined-guests" = {
        matchConfig.Kind = "macvtap";
        linkConfig.Unmanaged = true;
      };
      "20-whombat-combined-wired" = {
        matchConfig = {
          Type = "ether";
          Kind = "!*";
        };
        networkConfig = {
          DHCP = "no";
          LinkLocalAddressing = "no";
          IPv6AcceptRA = false;
          LLMNR = false;
          MulticastDNS = false;
          ConfigureWithoutCarrier = true;
        };
        linkConfig = {
          RequiredForOnline = "no";
          ActivationPolicy = "up";
        };
      };
    };
    networking.firewall.enable = true;
    services.timesyncd.enable = false;
    services.resolved.enable = false;

    systemd.slices = {
      whombat-combined = {
        description = "Whombat and Whombat Home";
      };
    }
    // lib.mapAttrs' (
      _: g:
      lib.nameValuePair (lib.removeSuffix ".slice" g.slice) {
        description = "The ${g.title} guest";
        # The real numbers are this machine's (whombat-combined prepare sets them at start).
        sliceConfig = {
          MemoryAccounting = true;
          CPUWeight = g.cpuWeight;
          IOWeight = g.ioWeight;
        };
      }
    ) guests;

    systemd.tmpfiles.settings."10-whombat-combined" = {
      ${cfg.mediaDir}.d = {
        mode = "0755";
        user = "root";
        group = "root";
      };
      ${cfg.screenDir}.d = {
        mode = "0755";
        user = "root";
        group = "root";
      };
    };

    systemd.services =
      lib.mapAttrs' (
        name: g:
        lib.nameValuePair (lib.removeSuffix ".service" g.unit) {
          description = "${g.title}, in a virtual machine of its own";
          wantedBy = [ "multi-user.target" ];
          after = [
            "systemd-networkd.service"
            "local-fs.target"
          ];
          unitConfig = {
            RequiresMountsFor = [
              cfg.stateDir
              cfg.mediaDir
            ];
            StartLimitIntervalSec = 0;
          };
          environment.WHOMBAT_COMBINED_CONFIG = "/etc/whombat-combined/config.json";
          serviceConfig = {
            Slice = g.slice;
            User = g.user;
            Group = g.user;
            SupplementaryGroups = [ "kvm" ];
            ExecStartPre = "+${tool}/bin/whombat-combined prepare ${name}";
            ExecStart = "${tool}/bin/whombat-combined run ${name}";
            ExecStop = "${tool}/bin/whombat-combined stop ${name}";
            ExecStopPost = "+${tool}/bin/whombat-combined cleanup ${name}";
            Restart = "on-failure";
            RestartSec = "10s";
            RestartSteps = 5;
            RestartMaxDelaySec = "5min";
            # A disk that holds something else: off until a person decides.
            RestartPreventExitStatus = [ 78 ];
            TimeoutStartSec = "5min";
            TimeoutStopSec = cfg.stopTimeoutSec + 30;
            KillMode = "mixed";
            UMask = "0007";
            # Its own QEMU, no more: the devices it needs, nothing of the host's files beyond its own.
            DevicePolicy = "closed";
            DeviceAllow = [
              "/dev/kvm rw"
              "/dev/vhost-net rw"
              "char-macvtap rw"
              "block-blkext rw"
              "block-sd rw"
              "block-virtblk rw"
              "block-mmc rw"
              "block-device-mapper rw"
            ]
            ++ lib.optional (g.usb != [ ]) "char-usb_device rw";
            # Its run folder (sockets, its console's log, what prepare found), removed when it stops.
            RuntimeDirectory = "whombat-combined/${name}";
            RuntimeDirectoryMode = "0700";
            ProtectSystem = "strict";
            ReadWritePaths = [
              "-${cfg.stateDir}/${name}/firmware"
              "-${cfg.screenDir}/${name}"
            ];
            ProtectHome = true;
            PrivateTmp = true;
            NoNewPrivileges = true;
            ProtectKernelTunables = true;
            ProtectKernelModules = true;
            ProtectKernelLogs = true;
            ProtectControlGroups = true;
            ProtectClock = true;
            ProtectHostname = true;
            RestrictNamespaces = true;
            RestrictRealtime = true;
            RestrictSUIDSGID = true;
            LockPersonality = true;
            CapabilityBoundingSet = "";
            RestrictAddressFamilies = [
              "AF_UNIX"
              "AF_NETLINK"
            ];
          };
        }
      ) guests
      // lib.optionalAttrs cfg.screens (
        lib.mapAttrs' (
          name: g:
          lib.nameValuePair "whombat-combined-screen-${name}" {
            description = "${g.title}'s screen on console ${toString g.vt}";
            after = [
              "systemd-user-sessions.service"
              "systemd-logind.service"
              "getty@tty${toString g.vt}.service"
            ];
            wants = [ "systemd-logind.service" ];
            wantedBy = [ "multi-user.target" ];
            conflicts = [ "getty@tty${toString g.vt}.service" ];
            restartIfChanged = false;
            unitConfig.ConditionPathExists = "/dev/tty${toString g.vt}";
            environment = {
              # Software drawing: the screen only shows the guest's picture, the host needs no graphics drivers.
              WLR_RENDERER = "pixman";
              WLR_LIBINPUT_NO_DEVICES = "1";
              GDK_BACKEND = "wayland";
            };
            serviceConfig = {
              ExecStart = screenStart name g;
              User = "whombat-combined-screen";
              PAMName = "whombat-combined-screen";
              TTYPath = "/dev/tty${toString g.vt}";
              TTYReset = true;
              TTYVHangup = true;
              TTYVTDisallocate = true;
              StandardInput = "tty-fail";
              StandardOutput = "journal";
              StandardError = "journal";
              UtmpIdentifier = "%n";
              UtmpMode = "user";
              Restart = "always";
              RestartSec = 2;
            };
          }
        ) guests
        // {
          whombat-combined-status = {
            description = "The combined host's status on console ${
              toString (lib.length (lib.attrNames guests) + 1)
            }";
            wantedBy = [ "multi-user.target" ];
            after = [ "getty@tty${toString (lib.length (lib.attrNames guests) + 1)}.service" ];
            conflicts = [ "getty@tty${toString (lib.length (lib.attrNames guests) + 1)}.service" ];
            environment.WHOMBAT_COMBINED_CONFIG = "/etc/whombat-combined/config.json";
            serviceConfig = {
              ExecStart = statusScript;
              TTYPath = "/dev/tty${toString (lib.length (lib.attrNames guests) + 1)}";
              StandardInput = "null";
              StandardOutput = "tty";
              StandardError = "journal";
              Restart = "always";
              RestartSec = 5;
            };
          };
        }
      )
      // {
        "autovt@".enable = false;
      };

    security.pam.services.whombat-combined-screen.text = ''
      auth    required pam_unix.so nullok
      account required pam_unix.so
      session required pam_unix.so
      session required pam_env.so conffile=/etc/pam/environment readenv=0
      session required ${config.systemd.package}/lib/security/pam_systemd.so
    '';
    # The consoles are the screens' and the status's: no login prompt on them (nobody logs in on the host anyway).
    systemd.targets.getty.wants = lib.mkForce [ ];
  };
}
