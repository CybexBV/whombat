# Stand-ins for Whombat and Whombat Home in the combined host's test: small systems with each product's partition
# labels and installer label, the platform's boot (boot counting, the watchdog) and host policy, and the shared
# guest-install module on their installer ISO, so the host starts real installers and real installed systems without
# building either product. The guest agent allows everything here (the products allow a short list): the test reads
# and drives the guests through it.
{
  pkgs,
  lib,
  lanzabooteModule,
}:
let
  eval =
    modules:
    import (pkgs.path + "/nixos/lib/eval-config.nix") {
      inherit lib;
      system = null;
      modules = [
        {
          nixpkgs.pkgs = pkgs;
          system.stateVersion = "26.11";
        }
      ]
      ++ modules;
    };

  standin =
    {
      product,
      title,
      prefix,
      installerLabel,
    }:
    let
      installed = eval [
        lanzabooteModule
        ../../nix/platform/host.nix
        ../../nix/platform/boot.nix
        (
          { config, ... }:
          {
            networking.hostName = "standin-${product}";
            environment.etc."standin-product".text = product;
            boot.initrd.availableKernelModules = [
              "virtio_pci"
              "virtio_blk"
            ];
            boot.kernelParams = [
              "console=tty1"
              "console=ttyS0,115200"
            ];
            fileSystems = {
              "/" = {
                device = "/dev/disk/by-partlabel/${prefix}root";
                fsType = "ext4";
              };
              "/boot" = {
                device = "/dev/disk/by-partlabel/${prefix}esp";
                fsType = "vfat";
                options = [ "umask=0077" ];
              };
              "/persist" = {
                device = "/dev/disk/by-partlabel/${prefix}persist";
                fsType = "ext4";
              };
            };
            appliancePlatform.host.enable = true;
            boot.lanzaboote.autoEnrollKeys.enable = false;
            appliancePlatform.boot = {
              enable = true;
              name = "standin";
              tries = 2;
              configurationLimit = 2;
              pkiBundle = "/var/lib/sbctl";
              # Short, so a hung guest is reset soon (the test hangs one).
              runtimeWatchdogSec = "10s";
              assessment = {
                description = "Stand-in boot assessment";
                after = [ "standin-identity.service" ];
                command = "${pkgs.coreutils}/bin/true";
                timeoutSec = 60;
                user = "nobody";
                group = "nogroup";
              };
              failure = {
                description = "Stand-in failed assessment";
                reboot = true;
                countedMessage = "counted";
                rebootMessage = "rebooting";
                blessedMessage = "blessed";
              };
            };
            services.qemuGuest.enable = true;
            networking.useNetworkd = true;
            networking.useDHCP = false;
            networking.firewall.enable = false;
            systemd.network.networks."10-wired" = {
              matchConfig.Type = "ether";
              networkConfig.DHCP = "ipv4";
            };
            # Its identity, made at its first start on its own disk, and a count of clean shutdowns.
            systemd.services.standin-identity = {
              wantedBy = [ "multi-user.target" ];
              unitConfig.RequiresMountsFor = [ "/persist" ];
              serviceConfig = {
                Type = "oneshot";
                RemainAfterExit = true;
                ExecStop = pkgs.writeShellScript "standin-clean-shutdown" ''
                  n=$(cat /persist/clean-shutdowns 2>/dev/null || echo 0)
                  echo $((n + 1)) > /persist/clean-shutdowns
                  ${pkgs.coreutils}/bin/sync
                '';
              };
              path = [ pkgs.coreutils ];
              script = ''
                [ -s /persist/identity ] || od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > /persist/identity
              '';
            };
            # Its screen (the login prompt names it) large enough to read from the host's screen.
            console.font = "ter-v32b";
            console.packages = [ pkgs.terminus_font ];
            environment.systemPackages = [
              pkgs.iputils
              pkgs.util-linux
            ];
          }
        )
      ];

      install = pkgs.writeShellApplication {
        name = "standin-install";
        runtimeInputs = [
          pkgs.coreutils
          pkgs.util-linux
          pkgs.dosfstools
          pkgs.e2fsprogs
          pkgs.gawk
          pkgs.systemd
        ];
        text = ''
          disk=$1
          wipefs -a -q "$disk"
          sfdisk -q --label gpt "$disk" <<EOF
          size=256M, type=uefi, name=${prefix}esp
          size=2560M, type=linux, name=${prefix}root
          type=linux, name=${prefix}persist
          EOF
          sync
          echo 'standin: partition table ready'
          udevadm settle
          part() { lsblk -nrpo PATH,PARTLABEL "$disk" | awk -v l="$1" '$2 == l { print $1 }'; }
          for l in ${prefix}esp ${prefix}root ${prefix}persist; do
            for _ in $(seq 50); do [ -b "$(part "$l")" ] && break; sleep 0.2; done
          done
          mkfs.vfat -F 32 "$(part ${prefix}esp)" >/dev/null
          mkfs.ext4 -q -F "$(part ${prefix}root)"
          mkfs.ext4 -q -F "$(part ${prefix}persist)"
          mkdir -p /mnt
          mount "$(part ${prefix}root)" /mnt
          mkdir -p /mnt/boot /mnt/persist
          mount -o umask=0077 "$(part ${prefix}esp)" /mnt/boot
          mount "$(part ${prefix}persist)" /mnt/persist
          nixos-install --system ${installed.config.system.build.toplevel} --root /mnt --no-root-passwd --no-channel-copy
          for f in /mnt/boot/EFI/Linux/nixos-*+*.efi; do
            [ -e "$f" ] || continue
            mv "$f" "''${f%%+*}.efi"
          done
          umount /mnt/persist /mnt/boot /mnt
        '';
      };

      installer = eval [
        (pkgs.path + "/nixos/modules/installer/cd-dvd/iso-image.nix")
        (pkgs.path + "/nixos/modules/profiles/minimal.nix")
        ../../nix/platform/guest-install.nix
        (
          { config, ... }:
          {
            isoImage.volumeID = installerLabel;
            isoImage.makeEfiBootable = true;
            isoImage.makeUsbBootable = false;
            image.baseName = lib.mkForce "standin-${product}-installer";
            isoImage.storeContents = [ installed.config.system.build.toplevel ];
            boot.loader.timeout = lib.mkForce 1;
            boot.initrd.availableKernelModules = [
              "ahci"
              "sr_mod"
              "virtio_pci"
              "virtio_blk"
            ];
            boot.kernelParams = [
              "console=tty1"
              "console=ttyS0,115200"
            ];
            appliancePlatform.guestInstall = {
              enable = true;
              inherit product;
              command = "${install}/bin/standin-install";
              path = [
                config.system.build.nixos-install
                config.nix.package
              ];
            };
            services.getty.autologinUser = lib.mkForce null;
          }
        )
      ];
    in
    {
      inherit title;
      toplevel = installed.config.system.build.toplevel;
      iso = "${installer.config.system.build.isoImage}/iso/${installer.config.image.fileName}";
      installerConfig = installer.config;
    };
in
{
  whombat = standin {
    product = "whombat";
    title = "Whombat";
    prefix = "whombat-";
    installerLabel = "WHOMBAT-INSTALLER";
  };
  home = standin {
    product = "home";
    title = "Whombat Home";
    prefix = "whombat-home-";
    installerLabel = "WHOMBAT-HOME-INSTALL";
  };
}
