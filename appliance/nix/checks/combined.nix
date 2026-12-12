# Whombat and Whombat Home on one machine, evaluated: the host runs neither product and holds none of their keys, each
# guest is confined to its own user, volume, slice and devices, the host has no network address, and Whombat's own
# installers ask nothing of a person only when the combined host asks (the factory's never). The build runs the tools'
# shell checks and reads the host's configuration file. The VM test is combined-install.
{
  lib,
  pkgs,
  mkBare,
  host,
  installer,
  whombatInstaller,
  factoryInstaller,
}:
let
  s = host.systemd.services;
  guests = host.whombat.combined.guests;
  etc = lib.attrNames host.environment.etc;
  unitNames = lib.attrNames s;
  # The shared files stand alone: Whombat Home builds them without any Whombat module.
  bare =
    (mkBare "x86_64-linux" [
      ../platform/guest-install.nix
      {
        appliancePlatform.guestInstall = {
          enable = true;
          product = "example";
          command = "/run/current-system/sw/bin/true";
        };
        fileSystems."/" = {
          device = "/dev/null";
          fsType = "ext4";
        };
        boot.loader.grub.enable = false;
        system.stateVersion = "26.11";
      }
    ]).config;
  guestInstallUnit = c: p: c.systemd.services."${p}-guest-install" or null;
  wi = guestInstallUnit whombatInstaller "whombat";
in
# The host runs nothing of either product: no runtime, manager, database, Home service or their keys.
assert lib.all (n: lib.hasPrefix "whombat-combined" n || !(lib.hasPrefix "whombat" n)) unitNames;
assert !(s ? postgresql) && !(s ? whombat-manager) && !(s ? whombat-home-core);
assert lib.all (e: !(lib.hasPrefix "whombat/" e) && !(lib.hasPrefix "whombat-home/" e)) etc;
assert lib.elem "whombat-combined/config.json" etc;
# The platform's host policy and boot.
assert !host.services.openssh.enable && !host.users.mutableUsers && host.nix.settings.max-jobs == 0;
assert host.boot.lanzaboote.enable && !host.boot.lanzaboote.autoEnrollKeys.enable;
assert s ? whombat-combined-boot-assessment && s ? whombat-combined-boot-failed;
assert lib.hasInfix "whombat-combined assess"
  s.whombat-combined-boot-assessment.serviceConfig.ExecStart;
# Nothing on a guest's volume is mounted or assembled by the host.
assert !host.services.lvm.enable && !host.boot.swraid.enable;
# Not even the early boot probes them.
assert lib.any (
  p: lib.hasInfix "whombat-combined-initrd-udev-rules" (toString p)
) host.boot.initrd.services.udev.packages;
assert lib.all (
  fs:
  !(lib.hasInfix "combined-whombat" (fs.device or ""))
  && !(lib.hasInfix "combined-home" (fs.device or ""))
) (lib.attrValues host.fileSystems);
assert
  host.fileSystems."/var/lib/whombat-combined".device == "/dev/disk/by-partlabel/combined-state";
# No address of its own: the wired cards carry the guests' only.
assert !host.networking.useDHCP;
assert
  let
    n = host.systemd.network.networks."20-whombat-combined-wired";
  in
  n.networkConfig.DHCP == "no"
  && n.networkConfig.LinkLocalAddressing == "no"
  && !n.networkConfig.IPv6AcceptRA;
assert host.systemd.network.networks."10-whombat-combined-guests".linkConfig.Unmanaged;
# Each guest: its own user, slice, devices and sandbox; a disk that needs a person isn't restarted.
assert
  lib.attrNames guests == [
    "home"
    "whombat"
  ];
assert guests.home.uid != guests.whombat.uid;
assert
  guests.home.cpuWeight > guests.whombat.cpuWeight && guests.home.ioWeight > guests.whombat.ioWeight;
assert guests.home.memoryMiB != null && guests.whombat.memoryMiB == null;
assert guests.home.installerLabels != guests.whombat.installerLabels;
assert guests.whombat.usb == [ ] && guests.home.usb != [ ];
assert lib.all (
  g:
  let
    u = s.${lib.removeSuffix ".service" g.unit};
    sc = u.serviceConfig;
  in
  sc.User == g.user
  && sc.Group == g.user
  && sc.Slice == g.slice
  && sc.SupplementaryGroups == [ "kvm" ]
  && lib.hasPrefix "+" sc.ExecStartPre
  && lib.hasPrefix "+" sc.ExecStopPost
  && sc.DevicePolicy == "closed"
  && sc.CapabilityBoundingSet == ""
  && sc.NoNewPrivileges
  && sc.ProtectSystem == "strict"
  && sc.RestartPreventExitStatus == [ 78 ]
  && sc.Restart == "on-failure"
  && lib.elem "/dev/kvm rw" sc.DeviceAllow
  && (g.usb != [ ] -> lib.elem "char-usb_device rw" sc.DeviceAllow)
  && (g.usb == [ ] -> !(lib.elem "char-usb_device rw" sc.DeviceAllow))
  && host.users.users.${g.user}.isSystemUser
  && host.users.users.${g.user}.extraGroups == [ "kvm" ]
) (lib.attrValues guests);
# Each guest's screen on its own console; no login prompt on the host.
assert s.whombat-combined-screen-whombat.serviceConfig.TTYPath == "/dev/tty1";
assert s.whombat-combined-screen-home.serviceConfig.TTYPath == "/dev/tty2";
assert s.whombat-combined-status.serviceConfig.TTYPath == "/dev/tty3";
# A viewer connected at QEMU 11.1's exit crashed it: that release line runs with the fix.
assert
  lib.versions.majorMinor host.whombat.combined.qemuPackage.version == "11.1"
  -> lib.any (
    p: lib.hasSuffix "qemu-spice-input-cleanup.patch" (toString p)
  ) host.whombat.combined.qemuPackage.patches;
# The combined installer carries the host and refuses no Whombat or Home installation silently: its script is the host's.
assert installer.isoImage.volumeID == "WHOMBAT-COMBINED";
# The ISO evaluates, with Whombat's installer ISO in it.
assert lib.hasSuffix ".drv" installer.system.build.isoImage.drvPath;
assert installer.whombat.combinedInstaller.whombatIso != null;
assert !(installer.systemd.services ? whombat-guest-install);
assert lib.hasInfix "whombat-installer.iso" (
  toString installer.whombat.combinedInstaller.whombatIso
);
# Whombat's installer installs by itself only when asked through fw_cfg, onto a blank disk, Whombat only; the factory's
# never.
assert wi != null;
assert
  wi.unitConfig.ConditionPathExists
  == "/sys/firmware/qemu_fw_cfg/by_name/opt/org.whombat/install/raw";
assert lib.hasInfix "/bin/whombat-install --yes-erase-disk --disk \"$disk\"" wi.script;
assert lib.hasInfix "isn't blank; nothing was installed" wi.script;
assert lib.elem "qemu_fw_cfg" whombatInstaller.boot.kernelModules;
assert lib.any (file: file.target == "/whombat-guest-whombat-receipt-v1") whombatInstaller.isoImage.contents;
assert guestInstallUnit factoryInstaller "whombat" == null;
assert !(lib.any (file: file.target == "/whombat-guest-whombat-receipt-v1") factoryInstaller.isoImage.contents);
assert bare.systemd.services ? example-guest-install;
pkgs.runCommand "combined-config-check"
  {
    nativeBuildInputs = [
      pkgs.jq
      pkgs.util-linux
    ];
    # Built: the tools pass their shell checks (writeShellApplication). The installer's own script is built by the VM
    # test (combined-install): building it here would build the host and Whombat's installer ISO.
    tools = [
      host.whombat.combined.tool
      host.whombat.combined.hardwareTool
    ];
  }
  ''
    jq -e '.v == 1 and (.guests | keys) == ["home", "whombat"]
      and .guests.whombat.partName == "combined-whombat" and .guests.home.partName == "combined-home"
      and .guests.whombat.serial != .guests.home.serial
      and (.guests.home.usb | length) > 0
      and .softwareCpu == false
      and (.qemu | endswith("/bin/qemu-system-x86_64"))' ${host.whombat.combined.configFile}
    for t in $tools; do test -x "$t/bin/"*; done

    # The second port gets a link only after the hardware probe first runs.
    # The two guests see the same card even when no cable is plugged in.
    source ${../combined/network-card.sh}
    mkdir state run
    c() { case "$1" in .stateDir) echo state;; .runDir) echo run;; *) echo;; esac; }
    appliance-platform-hardware() {
      local connected=false
      if test -f plugged; then connected=true; fi
      jq -nc --argjson connected "$connected" '{nics:[
        {name:"eth0",mac:"AA",wired:true,carrier:false},
        {name:"eth1",mac:"BB",wired:true,carrier:$connected}
      ]}'
    }
    sleep() { touch plugged; }
    test "$(parent_nic)" = eth1
    test "$(cat state/network-card)" = BB
    rm plugged
    test "$(parent_nic)" = eth1
    rm state/network-card
    sleep() { :; }
    test "$(parent_nic)" = eth0
    test ! -e state/network-card
    touch plugged
    test "$(parent_nic)" = eth0
    rm run/network-card
    test "$(parent_nic)" = eth1
    touch $out
  ''
