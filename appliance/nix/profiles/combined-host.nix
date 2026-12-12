# The combined host (docs/runbooks/install-combined.md): Whombat and Whombat Home on one physical machine, each in a
# virtual machine of its own (../combined). This is the host's whole system: it runs neither product, holds none of
# their keys or data, has no network address and no login. The combined installer (combined-installer-base.nix) puts it on
# the machine's disk beside the guests' volumes.
#
# Disk (GPT, made by whombat-combined-install):
#   combined-esp      vfat   1 GiB   /boot                         the host's boot-counted UKIs
#   combined-root     ext4   32 GiB  /                             the host's Nix store, the guests' installer ISOs
#   combined-state    ext4   1 GiB   /var/lib/whombat-combined     each guest's identity and budget (kept on reinstall)
#   combined-home     raw    64 GiB  Whombat Home's whole disk     the Home guest's own
#   combined-whombat  raw    rest    Whombat's whole disk          the Whombat guest's own (at least 110 GiB)
{
  config,
  lib,
  pkgs,
  ...
}:
let
  isx86 = pkgs.stdenv.hostPlatform.isx86_64;
  tool = config.whombat.combined.tool;
in
{
  imports = [
    ../platform/host.nix
    ../platform/boot.nix
    ../combined
    # The appliance's kernel (NX-340): the newest stable, for the newest machines' network cards and disks.
    ../modules/kernel.nix
  ];

  system.stateVersion = "26.11";
  networking.hostName = lib.mkDefault "whombat-combined";
  time.timeZone = "UTC";
  # The host's own text (status console, boot menu) names it plainly.
  system.nixos.distroName = lib.mkForce "Whombat combined";

  appliancePlatform.host.enable = true;
  # The host builds nothing and fetches nothing: an offline store, root only.

  whombat.combined = {
    enable = true;
    guests = {
      whombat = {
        product = "whombat";
        title = "Whombat";
        uid = 950;
        # The Whombat installer ISO, every edition (installer.nix).
        installerLabels = [ "WHOMBAT-INSTALLER" ];
        diskLabels = [
          "whombat-esp"
          "whombat-root"
          "whombat-persist"
        ];
        # whombat-install's own minimum for a self-installed box (installer-base.nix).
        minVolumeBytes = 118111600640;
        # What is left: the assistant, its database and its containers want all they can get.
        memoryMiB = null;
        minMemoryMiB = 4096;
        cpus = null;
        minCpus = 2;
        cpuWeight = 100;
        ioWeight = 100;
        vt = 1;
      };
      home = {
        product = "home";
        title = "Whombat Home";
        uid = 951;
        # Whombat Home's installer ISO (its home-installer.nix mediumLabel).
        installerLabels = [ "WHOMBAT-HOME-INSTALL" ];
        diskLabels = [
          "whombat-home-esp"
          "whombat-home-root"
          "whombat-home-persist"
        ];
        # whombat-home-install's minimum (55 GiB, a nominal 64 GB disk).
        minVolumeBytes = 59055800320;
        # Fixed and weighted: a home's lights and rules keep working while the assistant is busy.
        memoryMiB = 4096;
        minMemoryMiB = 4096;
        cpus = 2;
        minCpus = 2;
        cpuWeight = 400;
        ioWeight = 400;
        vt = 2;
        # Whombat Home's radios and meter cables (USB serial: Zigbee and Thread sticks, Z-Wave sticks, P1 cables).
        usb = [
          "10c4:ea60" # Silicon Labs CP210x: Sonoff ZBDongle-P, Home Assistant SkyConnect/ZBT-1, many P1 cables
          "10c4:8a2a" # Silicon Labs: Nortek HUSBZB-1
          "1a86:55d4" # WCH CH9102: Sonoff ZBDongle-E
          "1a86:7523" # WCH CH340: P1 cables
          "0403:6001" # FTDI FT232R: P1 cables
          "0403:6015" # FTDI FT231X: P1 cables
          "1cf1:0030" # dresden elektronik ConBee II
          "0451:16a8" # Texas Instruments CC2531
          "0658:0200" # Sigma Designs: Aeotec and other Z-Wave sticks
        ];
      };
    };
  };

  # The platform's boot with a way back: boot counting, the watchdogs, and an assessment that both guests' units got
  # going (each guest's own health is its product's, inside it).
  boot.lanzaboote.autoEnrollKeys.enable = false;
  appliancePlatform.boot = {
    enable = true;
    name = "whombat-combined";
    tries = 3;
    configurationLimit = 4;
    pkiBundle = "/var/lib/sbctl";
    runtimeWatchdogSec = "30s";
    assessment = {
      description = "Combined host boot assessment (both guests started)";
      after = lib.mapAttrsToList (_: g: g.unit) config.whombat.combined.guests;
      command = "${tool}/bin/whombat-combined assess";
      timeoutSec = 600;
      user = "nobody";
      group = "nogroup";
    };
    failure = {
      description = "Handle a failed combined host boot assessment";
      reboot = true;
      countedMessage = "combined host: boot assessment failed on a counted entry";
      rebootMessage = "combined host: rebooting so boot counting can go back to the known-good generation";
      blessedMessage = "combined host: boot assessment failed on a blessed entry; not rebooting";
    };
  };
  boot.loader.efi.efiSysMountPoint = "/boot";
  boot.consoleLogLevel = lib.mkDefault 3;

  fileSystems = {
    "/" = {
      device = "/dev/disk/by-partlabel/combined-root";
      fsType = "ext4";
    };
    "/boot" = {
      device = "/dev/disk/by-partlabel/combined-esp";
      fsType = "vfat";
      options = [
        "fmask=0077"
        "dmask=0077"
      ];
    };
  };

  boot.initrd.availableKernelModules = [
    "nvme"
    "vmd"
    "ahci"
    "xhci_pci"
    "usb_storage"
    "uas"
    "sd_mod"
    "sdhci_pci"
    "sdhci_acpi"
    "mmc_block"
    "virtio_pci"
    "virtio_blk"
    "virtio_scsi"
  ];
  hardware.enableRedistributableFirmware = true;
  hardware.cpu.intel.updateMicrocode = isx86;
  hardware.cpu.amd.updateMicrocode = isx86;
  # Redistributable firmware and microcode are the only non-free software, as on both products. A default: a test's
  # package set is given from outside.
  nixpkgs.config = lib.mkDefault {
    allowUnfree = false;
    allowUnfreePredicate =
      pkg:
      builtins.elem (lib.getName pkg) [
        "linux-firmware"
        "microcode-intel"
        "intel-ucode"
        "amd-ucode"
        "microcode-amd"
      ];
  };

  services.journald.settings.Journal = {
    Storage = "persistent";
    SystemMaxUse = "256M";
    SystemKeepFree = "1G";
  };
  # A laptop used as the host keeps running with its lid closed; its power button shuts both guests down cleanly.
  services.logind.settings.Login = {
    HandleLidSwitch = "ignore";
    HandleLidSwitchExternalPower = "ignore";
    HandleLidSwitchDocked = "ignore";
    HandlePowerKey = "poweroff";
  };
  services.udisks2.enable = false;
  documentation.enable = false;
  programs.command-not-found.enable = false;
  environment.defaultPackages = [ ];

  assertions = [
    {
      assertion = isx86;
      message = "the combined host is built for x86_64 UEFI machines only";
    }
  ];
}
