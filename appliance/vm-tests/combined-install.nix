# Whombat and Whombat Home on one machine (docs/runbooks/install-combined.md), end to end, with stand-ins for both
# products (./combined/standin.nix: real installer ISOs with the shared guest-install module, real installed systems
# with the platform's boot and host policy):
#   1. The combined installer checks the machine and refuses what it must: no erase word, the wrong product's ISO in a
#      guest's place, a disk holding a standalone Whombat, a disk too small, a combined disk installed afresh. Then it
#      lays out the host and both guests' volumes, blank at both ends, with each guest's budget and installer.
#   2. The host starts from that disk; each guest boots its own product's installer, which installs onto its own
#      volume only because the host asked, and then starts from it. The host's boot assessment passes.
#   3. Each guest is a machine of its own: its identity (network address, machine UUID, firmware variables, machine
#      id), one disk, its own user on the host; the host never probes, mounts or reads a guest's volume, and one
#      guest's user can't read the other's.
#   4. Budgets: each guest's memory, its slice's ceiling and floor, and Home's greater weight; Home stays responsive
#      while Whombat keeps every processor busy.
#   5. Network: each guest gets its own address from the local network's DHCP and reaches it and the other guest; the
#      host has no address, and a guest can't reach the host even when the host is given one.
#   6. A USB radio (an FTDI serial adapter) goes to Whombat Home, not to Whombat.
#   7. Restarts stay with their guest: a reboot inside Whombat, its unit restarted (its screen shown: QEMU ends
#      cleanly), its QEMU killed, its kernel hung (its own watchdog resets it) leave Home's QEMU and boot untouched;
#      Home switched off from inside stays off.
#   8. Each guest's screen on its own console (its login prompt, read with OCR through cage and SPICE), the status on
#      the next. Whombat switched off from inside while its screen is shown stays off, its unit not failed.
#   9. The host shuts both guests down cleanly. Installing the host again with --keep-guests --reset-guest home keeps
#      Whombat as it was (identity, data, address) and installs Home again from its installer.
#  10. An interrupted install or a guest volume that holds something else stays off and shows as needing attention.
{
  lib,
  pkgs,
  lanzabooteModule,
  ...
}:
let
  standins = import ./combined/standin.nix { inherit pkgs lib lanzabooteModule; };
  GiB = 1024 * 1024 * 1024;
in
{
  name = "whombat-combined-install";
  enableOCR = true;
  globalTimeout = 7200;

  nodes = {
    # The machine both run on, booted from the disk the installer wrote.
    host =
      { lib, pkgs, ... }:
      {
        imports = [
          lanzabooteModule
          ../nix/profiles/combined-host.nix
        ];
        whombat.combined = {
          # Nested virtualisation where the test machine offers it, emulation where it doesn't.
          softwareCpu = true;
          hostReserveMiB = 512;
          overheadMiB = 384;
          stopTimeoutSec = 60;
          assessSettleSec = 10;
          network.interface = "eth1";
          guests.whombat = {
            memoryMiB = lib.mkForce 1024;
            minMemoryMiB = lib.mkForce 512;
            minCpus = lib.mkForce 1;
            minVolumeBytes = lib.mkForce (4 * GiB);
          };
          guests.home = {
            memoryMiB = lib.mkForce 768;
            minMemoryMiB = lib.mkForce 512;
            cpus = lib.mkForce 1;
            minCpus = lib.mkForce 1;
            minVolumeBytes = lib.mkForce (3 * GiB);
          };
        };
        # The test's node name, over the profile's default.
        networking.hostName = lib.mkForce "host";
        hardware.enableRedistributableFirmware = lib.mkForce false;
        hardware.cpu.intel.updateMicrocode = lib.mkForce false;
        hardware.cpu.amd.updateMicrocode = lib.mkForce false;
        # No address of its own on the test network either.
        networking.interfaces = lib.mkForce { };
        environment.etc."combined-test/qga.py".source = ./combined/qga.py;
        environment.etc."combined-test/qmp.py".source = ./combined/qmp.py;
        environment.systemPackages = [
          pkgs.python3
          pkgs.kbd
        ];
        virtualisation = {
          directBoot.enable = false;
          mountHostNixStore = false;
          useDefaultFilesystems = false;
          fileSystems = lib.mkForce { };
          useEFIBoot = true;
          diskImage = null;
          memorySize = 5120;
          cores = 3;
          vlans = [ 1 ];
          qemu.options = [
            ''-drive if=none,id=disk0,format=qcow2,file="$WB_COMBINED_DISK"''
            "-device virtio-blk-pci,drive=disk0,bootindex=1"
            # A USB serial adapter (FTDI 0403:6001), as a P1 cable or a radio would be.
            "-device qemu-xhci,id=testxhci"
            # A file backend counts as connected; QEMU plugs a USB serial device in only then (a null one never is).
            "-chardev file,id=usbserial0,path=/dev/null"
            "-device usb-serial,bus=testxhci.0,chardev=usbserial0"
          ];
        };
      };

    installer =
      { nodes, pkgs, ... }:
      {
        imports = [ ../nix/profiles/combined-installer-base.nix ];
        whombat.combinedInstaller = {
          host.config = nodes.host;
          whombatIso = standins.whombat.iso;
          espSize = "512M";
          rootSize = "10G";
          stateSize = "128M";
          homeSize = "4G";
          minCpus = 2;
          minMemoryBytes = GiB;
          requireKvm = false;
        };
        virtualisation.useEFIBoot = true;
        virtualisation.memorySize = 4096;
        # The machine as the host will see it: the shares are decided for its processors.
        virtualisation.cores = 3;
        virtualisation.additionalPaths = [ standins.home.iso ];
        environment.systemPackages = [
          pkgs.cdrkit
          pkgs.jq
        ];
        virtualisation.emptyDiskImages = [
          {
            size = 24576;
            driveConfig.deviceExtraOpts.serial = "target";
          }
          {
            size = 8192;
            driveConfig.deviceExtraOpts.serial = "small";
          }
        ];
      };

    # The local network: DHCP, and a machine to reach.
    lan =
      { ... }:
      {
        networking.firewall.enable = false;
        services.dnsmasq = {
          enable = true;
          resolveLocalQueries = false;
          settings = {
            port = 0;
            interface = "eth1";
            bind-interfaces = true;
            dhcp-range = [ "192.168.1.100,192.168.1.150,1h" ];
            dhcp-leasefile = "/var/lib/dnsmasq/dnsmasq.leases";
          };
        };
      };
  };

  testScript =
    { nodes, ... }:
    ''
      import os, shlex, time

      TARGET = "/dev/disk/by-id/virtio-target"
      SMALL = "/dev/disk/by-id/virtio-small"
      WHOMBAT_ISO = "${standins.whombat.iso}"
      HOME_ISO = "${standins.home.iso}"
      LAN = "${nodes.lan.networking.primaryIPAddress}"
      G = ["whombat", "home"]
      MEM = {"whombat": 1024, "home": 768}
      WEIGHT = {"whombat": 100, "home": 400}
      STATE = "/var/lib/whombat-combined"

      def sh(m, cmd):
          return m.succeed(cmd).strip()

      def qga(g, what, cmd):
          return f"python3 /etc/combined-test/qga.py {g} {what} {shlex.quote(cmd)}"

      def q(g, cmd):
          return sh(host, qga(g, "exec", cmd))

      def q_fail(g, cmd):
          host.fail(qga(g, "exec", cmd))

      def spawn(g, cmd):
          host.succeed(qga(g, "spawn", cmd))

      def unit(g):
          return f"whombat-combined-guest-{g}"

      def pid(g):
          return sh(host, f"systemctl show -P MainPID {unit(g)}")

      def prop(g, p):
          return sh(host, f"systemctl show -P {p} {unit(g)}")

      def boot_id(g):
          return q(g, "cat /proc/sys/kernel/random/boot_id")

      def viewer_connected(g):
          # A shell test: the guest's screen has its viewer connected, keyboard included (SPICE's inputs channel).
          return f"python3 /etc/combined-test/qmp.py {g} query-spice | grep -c '\"channel-type\": 3'"

      def wait_running(g, timeout=2400):
          host.wait_until_succeeds(f"grep -qx run /run/whombat-combined/{g}/phase", timeout=timeout)
          host.wait_until_succeeds(qga(g, "exec", "systemctl is-active standin-identity.service"), timeout=timeout)

      def wait_new_boot(g, old, timeout=900):
          host.wait_until_succeeds(
              f"b=$({qga(g, 'exec', 'cat /proc/sys/kernel/random/boot_id')}) && [ \"$b\" != {old} ]", timeout=timeout)
          wait_running(g)

      def install(args):
          return installer.succeed(f"whombat-combined-install {args} 2>&1")

      def refused(args, words):
          out = installer.fail(f"whombat-combined-install {args} 2>&1")
          assert words in out, f"expected {words!r} in: {out}"

      with subtest("the combined installer refuses what it must, then lays out the host and both volumes"):
          installer.start()
          installer.wait_for_unit("multi-user.target")
          print(installer.succeed("whombat-combined-install --check 2>&1"))
          refused(f"--disk {TARGET} --home-iso {HOME_ISO}", "refusing without --yes-erase-disk")
          refused(f"--disk {TARGET} --yes-erase-disk --home-iso {WHOMBAT_ISO}", "not home's installer")
          refused(f"--disk {TARGET} --yes-erase-disk --whombat-iso {HOME_ISO} --home-iso {HOME_ISO}", "not whombat's installer")
          # A previous installer carries the right label and loader but cannot send the reply.
          installer.succeed("mkdir -p /run/old/EFI/BOOT && touch /run/old/EFI/BOOT/BOOTX64.EFI")
          for name, label in [("home", "WHOMBAT-HOME-INSTALL"), ("whombat", "WHOMBAT-INSTALLER")]:
              installer.succeed(f"genisoimage -quiet -R -V {label} -o /run/old.iso /run/old")
              media = "--home-iso /run/old.iso" if name == "home" else f"--home-iso {HOME_ISO} --whombat-iso /run/old.iso"
              refused(f"--disk {TARGET} --yes-erase-disk {media}", "can't confirm guest installation")
              installer.succeed(f"cmp -n 1048576 {TARGET} /dev/zero")
          refused(f"--disk {SMALL} --yes-erase-disk --home-iso {HOME_ISO}", "too-small")
          refused(f"--disk {TARGET} --keep-guests --erase-guests --home-iso {HOME_ISO}", "requires --yes-erase-disk")
          installer.succeed(f"dd if={HOME_ISO} of={SMALL} bs=4M conv=fsync && udevadm trigger --action=change {SMALL} && udevadm settle")
          for image in [SMALL, "auto"]:
              refused(f"--disk {SMALL} --yes-erase-disk --home-iso {image}", "holds the home installer")
          installer.succeed(f"cmp -n $(stat -Lc %s {HOME_ISO}) {SMALL} {HOME_ISO}")
          installer.succeed(f"wipefs -a {SMALL} && printf 'label: gpt\\nsize=1G\\n' | sfdisk -q {SMALL} && udevadm settle")
          refused(f"--disk {SMALL} --yes-erase-disk --whombat-iso {SMALL}-part1 --home-iso {HOME_ISO}", "holds the whombat installer")
          refused(f"--disk {TARGET} --keep-guests --reset-guest garden --home-iso {HOME_ISO}", "no guest named garden")
          # A disk holding a standalone Whombat keeps it, also right after another tool wrote its table, before the
          # kernel and udev have caught up: the installer reads the disk itself.
          installer.succeed(f"printf 'label: gpt\\nsize=64M, name=whombat-esp\\nsize=64M, name=whombat-root\\nname=whombat-persist\\n' | sfdisk -q --no-reread --no-tell-kernel {TARGET}")
          refused(f"--disk {TARGET} --yes-erase-disk --home-iso {HOME_ISO}", "never erases a product's data")
          refused(f"--disk {TARGET} --keep-guests --home-iso {HOME_ISO}", "holds no combined installation")
          assert "whombat-persist" in installer.succeed(f"sfdisk --json {TARGET}")
          installer.succeed(f"wipefs -a {TARGET}")

          out = install(f"--disk {TARGET} --yes-erase-disk --home-iso {HOME_ISO}")
          print(out)
          labels = installer.succeed(f"lsblk -nro PARTLABEL {TARGET}").split()
          assert labels == ["combined-esp", "combined-root", "combined-state", "combined-home", "combined-whombat"], labels
          for g in G:
              dev = sh(installer, f"lsblk -nrpo PATH,PARTLABEL {TARGET} | awk '$2 == \"combined-{g}\" {{ print $1 }}'")
              size = int(sh(installer, f"blockdev --getsize64 {dev}"))
              installer.succeed(f"cmp -n 8388608 {dev} /dev/zero")
              installer.succeed(f"cmp -n 8388608 {dev} /dev/zero {size - 8388608}")
          installer.succeed(f"mount {TARGET}-part2 /mnt && mount {TARGET}-part3 /mnt{STATE}")
          for g in G:
              installer.succeed(f"jq -e '.v == 1 and .memoryMiB == {MEM[g]}' /mnt{STATE}/{g}/budget.json")
          installer.succeed(f"jq -e '.v == 1' /mnt{STATE}/layout.json")
          layout = sh(installer, f"cat /mnt{STATE}/layout.json")
          installer.succeed(f"cmp /mnt/var/lib/whombat-combined-media/whombat.iso {WHOMBAT_ISO}")
          installer.succeed(f"cmp /mnt/var/lib/whombat-combined-media/home.iso {HOME_ISO}")
          installer.succeed(f"umount /mnt{STATE} /mnt")
          refused(f"--disk {TARGET} --yes-erase-disk --home-iso {HOME_ISO}", "already holds Whombat and Whombat Home")
          installer.shutdown()
          os.environ["WB_COMBINED_DISK"] = os.path.join(str(installer.state_dir), "empty0.qcow2")

      with subtest("each guest boots its own installer, which installs onto its own volume, then starts from it"):
          host.start(allow_reboot=True)
          host.wait_for_unit("multi-user.target")
          # A last sector beyond the last whole MiB still belongs to the disk.
          host.succeed("truncate -s 2097664 /run/uneven")
          assert sh(host, "whombat-combined disk-state home /run/uneven") == "blank"
          host.succeed("printf X | dd of=/run/uneven bs=1 seek=2097663 conv=notrunc")
          assert sh(host, "whombat-combined disk-state home /run/uneven") == "foreign"
          print("nested KVM:", host.succeed("test -c /dev/kvm && echo yes || echo 'no, emulated'"))
          for g in G:
              wait_running(g)
          for g in G:
              assert q(g, "cat /etc/standin-product") == g
              console = host.succeed(f"cat /run/whombat-combined/{g}/console.log")
              assert f"== installing {g} on /dev/vda, as this machine asked" in console, console[-3000:]
              host.succeed(f"journalctl -b -u {unit(g)} | grep -c 'is installed; starting it'")
          host.wait_for_unit("whombat-combined-boot-assessment.service")

      with subtest("each guest is a machine of its own, and the host never reads their volumes"):
          ident = {g: q(g, "cat /persist/identity") for g in G}
          assert ident["whombat"] and ident["home"] and ident["whombat"] != ident["home"], ident
          assert q("whombat", "cat /etc/machine-id") != q("home", "cat /etc/machine-id")
          mac = {g: sh(host, f"cat {STATE}/{g}/mac") for g in G}
          uuid = {g: sh(host, f"cat {STATE}/{g}/uuid") for g in G}
          assert mac["whombat"] != mac["home"] and uuid["whombat"] != uuid["home"]
          vol = {}
          for g, other in [("whombat", "home"), ("home", "whombat")]:
              assert mac[g] in q(g, "cat /sys/class/net/e*/address"), mac[g]
              assert q(g, "cat /sys/class/dmi/id/product_uuid") == uuid[g]
              assert q(g, "lsblk -dn -o TYPE").split() == ["disk"], "a guest sees one disk"
              host.succeed(f"test -s {STATE}/{g}/firmware/vars.fd")
              host.succeed(f"test -s {STATE}/{g}/firmware/installed")
              assert sh(host, f"stat -c %U {STATE}/{g}/firmware/vars.fd") == f"whombat-combined-{g}"
              vol[g] = sh(host, f"cat /run/whombat-combined/{g}/device")
              props = host.succeed(f"udevadm info --query=property {vol[g]}")
              assert "ID_FS_TYPE" not in props and "ID_PART_TABLE_TYPE" not in props, props
              host.fail(f"test -e /dev/disk/by-partlabel/combined-{g}")
              assert sh(host, f"stat -c '%U %a' {vol[g]}") == f"whombat-combined-{g} 600"
              host.fail(f"grep -q '^{vol[g]} ' /proc/mounts")
              host.fail(f"runuser -u whombat-combined-{other} -- dd if={vol[g]} of=/dev/null count=1")
              assert sh(host, f"stat -c %U /proc/{pid(g)}") == f"whombat-combined-{g}"

      with subtest("each guest has its budget, and Home weighs more"):
          for g in G:
              sl = f"whombat-combined-{g}.slice"
              assert sh(host, f"systemctl show -P MemoryMax {sl}") == str((MEM[g] + 384) * 1048576)
              assert sh(host, f"systemctl show -P MemoryLow {sl}") == str(MEM[g] * 1048576)
              assert sh(host, f"systemctl show -P CPUWeight {sl}") == str(WEIGHT[g])
              assert prop(g, "ControlGroup").endswith(f"/whombat-combined.slice/{sl}/{unit(g)}.service")
              assert f"-m {MEM[g]}M" in host.succeed(f"tr '\\0' ' ' < /proc/{pid(g)}/cmdline")
              kib = int(q(g, "awk '/^MemTotal:/ { print $2 }' /proc/meminfo"))
              assert MEM[g] * 1024 * 0.8 < kib <= MEM[g] * 1024, kib
          assert q("whombat", "nproc") == sh(host, "nproc"), "Whombat takes every processor thread"
          assert q("home", "nproc") == "1"

      with subtest("the guests are two machines on the network; the host has no address and is out of their reach"):
          for g in G:
              assert sh(host, f"cat /sys/class/net/wbc-{g}/address") == mac[g]
              assert "inet" not in host.succeed(f"ip addr show dev wbc-{g}")
              lan.wait_until_succeeds(f"grep -qi ' {mac[g]} ' /var/lib/dnsmasq/dnsmasq.leases", timeout=600)
          ip = {g: q(g, "ip -4 -o addr show scope global | awk '{ print $4 }' | cut -d/ -f1") for g in G}
          print(ip)
          for g in G:
              assert ip[g].startswith("192.168.1.1"), ip
              q(g, f"ping -c1 -W5 {LAN}")
              lan.succeed(f"ping -c1 -W5 {ip[g]}")
          q("whombat", f"ping -c1 -W5 {ip['home']}")
          q("home", f"ping -c1 -W5 {ip['whombat']}")
          assert "inet" not in host.succeed("ip addr show dev eth1"), "the host has no address"
          host.succeed("ip addr add 192.168.1.250/24 dev eth1")
          lan.wait_until_succeeds("ping -c1 -W2 192.168.1.250", timeout=60)
          q_fail("whombat", "ping -c2 -W2 192.168.1.250")
          q_fail("home", "ping -c2 -W2 192.168.1.250")
          host.succeed("ip addr del 192.168.1.250/24 dev eth1")

      with subtest("a USB radio goes to Whombat Home"):
          host.wait_until_succeeds(qga("home", "exec", "cat /sys/bus/usb/devices/*/idVendor | grep -qx 0403"), timeout=120)
          q_fail("whombat", "cat /sys/bus/usb/devices/*/idVendor | grep -qx 0403")

      with subtest("Home stays responsive while Whombat keeps every processor busy"):
          loop = "s=$(date +%s%N); i=0; while [ $i -lt 200000 ]; do i=$((i+1)); done; e=$(date +%s%N); echo $(( (e-s)/1000000 ))"
          base = min(int(q("home", loop)) for _ in range(3))
          spawn("whombat", "for i in $(seq $(nproc)); do timeout 300 sh -c 'while :; do :; done' & done; wait")
          time.sleep(10)
          busy = max(int(q("home", loop)) for _ in range(3))
          print(f"Home's loop: {base} ms alone, {busy} ms with Whombat busy")
          assert busy < base * 2.5 + 500, (base, busy)
          q("whombat", "pkill -f 'while [:]' || true")

      with subtest("restarts stay with their guest"):
          home = (pid("home"), boot_id("home"))
          def home_untouched():
              assert (pid("home"), boot_id("home")) == home, "Home was touched"
          # A reboot inside Whombat (an update's restart): the same QEMU, a new boot.
          p, b = pid("whombat"), boot_id("whombat")
          spawn("whombat", "sleep 1; systemctl reboot")
          wait_new_boot("whombat", b)
          assert pid("whombat") == p
          home_untouched()
          # Its unit restarted by the host while its screen is shown: QEMU ends as asked, not by a crash.
          host.wait_until_succeeds(viewer_connected("whombat"), timeout=120)
          host.succeed(f"systemctl restart {unit('whombat')}")
          wait_running("whombat")
          host.fail(f"journalctl -u {unit('whombat')} | grep -c -e 'Failed with result' -e 'status=11/SEGV'")
          assert q("whombat", "cat /persist/identity") == ident["whombat"]
          home_untouched()
          # Its QEMU killed: the host starts it again.
          n = int(prop("whombat", "NRestarts"))
          host.succeed(f"kill -9 {pid('whombat')}")
          host.wait_until_succeeds(f"[ $(systemctl show -P NRestarts {unit('whombat')}) -gt {n} ]", timeout=120)
          wait_running("whombat")
          home_untouched()
          # Its kernel hangs: its own watchdog resets it, the same QEMU.
          p, b = pid("whombat"), boot_id("whombat")
          spawn("whombat", "sleep 1; echo 0 > /proc/sys/kernel/panic; echo 1 > /proc/sys/kernel/sysrq; echo c > /proc/sysrq-trigger")
          wait_new_boot("whombat", b)
          assert pid("whombat") == p
          home_untouched()
          # Home switched off from inside stays off; Whombat goes on.
          spawn("home", "sleep 1; systemctl poweroff")
          host.wait_until_succeeds(f"[ $(systemctl show -P ActiveState {unit('home')}) = inactive ]", timeout=300)
          time.sleep(20)
          assert prop("home", "ActiveState") == "inactive"
          assert "Whombat Home   off" in host.succeed("whombat-combined status"), host.succeed("whombat-combined status")
          q("whombat", f"ping -c1 -W5 {LAN}")
          host.succeed(f"systemctl start {unit('home')}")
          wait_running("home")
          assert q("home", "cat /persist/identity") == ident["home"]

      with subtest("each guest's screen is on a console of its own, the status on the next"):
          host.wait_for_unit("whombat-combined-screen-whombat.service")
          host.wait_for_unit("whombat-combined-screen-home.service")
          host.succeed("chvt 1")
          # Each guest's own login prompt, which names the guest.
          host.wait_for_text("standin.{0,3}whombat login", timeout=300)
          host.screenshot("combined-screen-whombat")
          host.succeed("chvt 2")
          host.wait_for_text("standin.{0,3}home login", timeout=300)
          host.screenshot("combined-screen-home")
          host.succeed("chvt 3")
          host.wait_for_text("running", timeout=120)
          host.screenshot("combined-status")
          host.succeed("chvt 1")
          # Whombat switched off from inside while its screen is shown stays off, and its QEMU ended cleanly.
          host.wait_until_succeeds(viewer_connected("whombat"), timeout=120)
          spawn("whombat", "sleep 1; systemctl poweroff")
          host.wait_until_succeeds(f"[ $(systemctl show -P ActiveState {unit('whombat')}) = inactive ]", timeout=300)
          time.sleep(20)
          assert prop("whombat", "ActiveState") == "inactive"
          assert prop("whombat", "Result") == "success", prop("whombat", "Result")
          host.succeed(f"systemctl start {unit('whombat')}")
          wait_running("whombat")

      with subtest("installing the host again keeps Whombat as it was and installs Home again"):
          clean = int(q("whombat", "cat /persist/clean-shutdowns 2>/dev/null || echo 0"))
          host.shutdown()
          installer.start()
          installer.wait_for_unit("multi-user.target")
          refused(f"--disk {TARGET} --yes-erase-disk --home-iso {HOME_ISO}", "already holds Whombat and Whombat Home")
          reset = f"--disk {TARGET} --keep-guests --reset-guest home --home-iso {HOME_ISO}"
          # Simulate old data far from either edge of the volume being reset. Check the
          # state file before touching this volume or the host's own filesystems.
          marker = f"{TARGET}-part4"
          installer.succeed(f"printf X | dd of={marker} bs=1M seek=512 conv=notrunc,fsync")
          installer.succeed(f"mount {TARGET}-part3 /mnt && mv /mnt/layout.json /mnt/saved && umount /mnt")
          refused(reset, "state partition")
          installer.succeed(f"test \"$(dd if={marker} bs=1 skip=536870912 count=1 status=none)\" = X")
          installer.succeed(f"mount {TARGET}-part3 /mnt && mv /mnt/saved /mnt/layout.json && umount /mnt")
          print(install(reset))
          installer.succeed(f"cmp -n 1048576 {marker} /dev/zero 536870912")
          installer.succeed(f"mount {TARGET}-part3 /mnt && test -s /mnt/whombat/firmware/installed && ! test -e /mnt/home/firmware/installed")
          assert sh(installer, "cat /mnt/layout.json") == layout
          installer.succeed("umount /mnt")
          installer.shutdown()
          host.start(allow_reboot=True)
          host.wait_for_unit("multi-user.target")
          for g in G:
              wait_running(g)
          # The host shut Whombat down cleanly, and its data, address and identity are as they were.
          assert int(q("whombat", "cat /persist/clean-shutdowns")) == clean + 1
          assert q("whombat", "cat /persist/identity") == ident["whombat"]
          assert q("home", "cat /persist/identity") != ident["home"], "Home was installed again"
          for g in G:
              assert sh(host, f"cat {STATE}/{g}/mac") == mac[g]
              assert sh(host, f"cat {STATE}/{g}/uuid") == uuid[g]
          host.succeed(f"journalctl -b -u {unit('whombat')} | grep -c 'disk partitioned, starting in phase run'")
          host.fail(f"journalctl -b -u {unit('whombat')} | grep -c 'starting its installer'")
          host.succeed(f"journalctl -b -u {unit('home')} | grep -c 'starting its installer'")

      with subtest("power lost after partitioning leaves the interrupted guest off, also on the next start"):
          home_pid = pid("home")
          dev = sh(host, "cat /run/whombat-combined/whombat/device")
          host.succeed(f"systemctl stop {unit('whombat')}")
          host.succeed(f"rm {STATE}/whombat/firmware/installed && dd if=/dev/zero of={dev} bs=4M iflag=count_bytes count=$(blockdev --getsize64 {dev}) conv=fsync")
          host.succeed(f"systemctl start {unit('whombat')}")
          host.wait_until_succeeds("grep -q 'standin: partition table ready' /run/whombat-combined/whombat/console.log", timeout=300)
          # QEMU exits cleanly on quit. The missing reply must still prevent a boot.
          host.succeed("python3 /etc/combined-test/qmp.py whombat quit")
          host.wait_until_succeeds(f"test $(systemctl show -P ExecMainStatus {unit('whombat')}) = 78")
          assert sh(host, f"whombat-combined disk-state whombat {dev}") == "partitioned"
          host.fail(f"test -e {STATE}/whombat/firmware/installed")
          host.succeed(f"systemctl start {unit('whombat')} || true")
          host.wait_until_succeeds(f"test $(systemctl show -P ActiveState {unit('whombat')}) = failed")
          assert "needs attention" in host.succeed("whombat-combined status")
          assert pid("home") == home_pid

      with subtest("a volume that holds something else stays off"):
          home_pid = pid("home")
          host.succeed(f"printf 'label: gpt\\nname=something-else\\n' | sfdisk -q {dev}")
          host.succeed(f"systemctl start {unit('whombat')} || true")
          host.wait_until_succeeds(f"[ $(systemctl show -P ActiveState {unit('whombat')}) = failed ]", timeout=120)
          n = prop("whombat", "NRestarts")
          time.sleep(30)
          assert prop("whombat", "ActiveState") == "failed" and prop("whombat", "NRestarts") == n
          assert "needs attention" in host.succeed("whombat-combined status")
          assert pid("home") == home_pid
    '';
}
