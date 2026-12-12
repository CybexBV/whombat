# Use the self-install test's own installer, signed release fixtures and target. The request
# travels through QEMU firmware and the installed disk boots separately with no installer.
{
  applianceModules,
  lib,
  pkgs,
  recoveryProbeUki,
  ...
}:
let
  base = import ./install-vm.nix {
    inherit
      applianceModules
      lib
      pkgs
      recoveryProbeUki
      ;
  };
  request = pkgs.writeText "install-whombat.json" (builtins.toJSON {
    v = 1;
    product = "whombat";
    serial = "target";
  });
in
{
  name = "whombat-install-guest";
  nodes = base.nodes // {
    installer = {
      imports = [ base.nodes.installer ];
      virtualisation.qemu.options = [ "-fw_cfg name=opt/org.whombat/install,file=${request}" ];
    };
  };
  testScript =
    { nodes, ... }:
    ''
      import datetime as dt, os

      control.start()
      with subtest("the product installer accepts the requested disk with no second installer on screen"):
          installer.start()
          installer.wait_until_succeeds("systemctl show -P ActiveState whombat-guest-install | grep -qx activating", timeout=120)
          installer.fail("systemctl is-active whombat-installer-ui.service")
          installer.fail("systemctl is-active whombat-kiosk.service")
          installer.wait_for_shutdown(timeout=dt.timedelta(minutes=8))
          state = str(installer.state_dir)
          os.environ["NIX_DISK_IMAGE"] = os.path.join(state, "empty0.qcow2")
          os.environ["WB_XFER_DISK"] = os.path.join(state, "empty1.qcow2")
          os.environ["WB_QGA_SOCK"] = os.path.join(os.environ["TMPDIR"], "guest-qga.sock")

      with subtest("the guest boots its own system and makes its own identity"):
          control.wait_for_unit("tuf-channels.service")
          control.succeed(
              "tufrepo add-fake-release --dir /srv/tuf/fixtures/dev/repo --channel development"
              " --id ${nodes.target.whombat.provisioning.selfFactoryRelease} --host-version 26.05.1 --runtime-version 1.0.0"
              " && chmod -R a+rX /srv/tuf/fixtures/dev/repo"
          )
          target.start(allow_reboot=True)
          target.wait_for_unit("multi-user.target")
          target.succeed("test $(readlink -f /run/current-system) = ${nodes.target.system.build.toplevel}")
          target.succeed("test $(findmnt -n -o SOURCE /) = $(readlink -f /dev/disk/by-partlabel/whombat-root)")
          target.wait_for_unit("whombat-manager.service", timeout=240)
          target.wait_for_unit("whombat-server.service")
          target.succeed("test -e /persist/identity/device.json")
          target.fail("systemctl cat whombat-guest-install.service")
          target.shutdown()
          control.shutdown()
    '';
}
