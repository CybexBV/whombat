# Installing without a person at the screen when the machine's own hypervisor asks for it: the combined host (Whombat
# and Whombat Home on one machine, appliance/nix/combined) starts each product's own installer in a virtual machine of
# its own and asks it, through a QEMU firmware configuration file, to install onto that machine's one disk.
#
# The request is JSON in fw_cfg `opt/org.whombat/install`: {"v": 1, "product": "<name>", "serial": "<disk serial>"}.
# Only a hypervisor can set fw_cfg, so on real hardware this unit never starts. The installer then installs only when:
# the request names this installer's own product (one product's installer never installs the other), the disk with
# that serial is a whole virtio disk, and the disk is blank (no signature anywhere blkid knows, and its first and last
# MiB are zeros). The optional "receipt":true asks for a positive reply over the installer-only virtio port
# after the product's command and sync both succeed. Turning the machine off alone never counts as success.
#
# Whombat (appliance/nix/profiles/installer-base.nix) and Whombat Home import this file unchanged; each passes its
# product name and its own install command, which keeps every check of its own.
{
  config,
  lib,
  options,
  pkgs,
  ...
}:
let
  cfg = config.appliancePlatform.guestInstall;
  inherit (lib) mkOption types;
  request = "/sys/firmware/qemu_fw_cfg/by_name/opt/org.whombat/install/raw";
  unit = "${cfg.product}-guest-install";
  # Advertise support for completion replies before the host prepares any disk.
  # The same install service can also be evaluated without the ISO module.
  isoMarker = lib.optionalAttrs (options ? isoImage.contents) {
    isoImage.contents = [
      {
        source = pkgs.writeText "guest-install-receipt" "org.whombat.install\n";
        target = "/whombat-guest-${cfg.product}-receipt-v1";
      }
    ];
  };
in
{
  options.appliancePlatform.guestInstall = {
    enable = lib.mkEnableOption "installing onto a blank virtual disk when the machine's hypervisor asks for this product";
    product = mkOption {
      type = types.strMatching "[a-z][a-z0-9-]*";
      example = "whombat";
      description = "The product this installer installs. A request for any other product installs nothing.";
    };
    command = mkOption {
      type = types.str;
      example = "/nix/store/…/bin/example-install --yes-erase-disk --disk";
      description = "The product's install command, without its disk: the disk's path is added as its last argument.";
    };
    path = mkOption {
      type = types.listOf types.package;
      default = [ ];
      description = "Packages the install command needs on its PATH.";
    };
    requestFile = mkOption {
      type = types.str;
      readOnly = true;
      default = request;
      description = "Where the request appears in the installer. Products may read it in their messages.";
    };
  };

  config = lib.mkIf cfg.enable (isoMarker // {
    boot.kernelModules = [
      "qemu_fw_cfg"
      "virtio_console"
    ];

    systemd.services.${unit} = {
      description = "Install ${cfg.product} because this machine's hypervisor asked for it";
      wantedBy = [ "multi-user.target" ];
      after = [
        "systemd-modules-load.service"
        "local-fs.target"
        "systemd-udevd.service"
      ];
      unitConfig.ConditionPathExists = request;
      path = [
        pkgs.coreutils
        pkgs.util-linux
        pkgs.diffutils
        pkgs.jq
        pkgs.systemd
      ]
      ++ cfg.path;
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        StandardOutput = "journal+console";
        StandardError = "journal+console";
      };
      script = ''
        set -euo pipefail
        doc=$(head -c 4096 ${request})
        if ! jq -e 'type == "object" and .v == 1 and (.product | type == "string") and (.serial | type == "string")' \
          <<<"$doc" >/dev/null 2>&1; then
          echo "${unit}: the machine's install request isn't one this installer reads; nothing was installed" >&2
          exit 1
        fi
        product=$(jq -r .product <<<"$doc")
        serial=$(jq -r .serial <<<"$doc")
        receipt=""
        if jq -e '.receipt == true' <<<"$doc" >/dev/null; then
          # A failed command must also return control to the host. A bare firmware request
          # keeps its diagnostic screen on failure, as there may be nobody watching the exit.
          trap 'systemctl poweroff --no-block || true' EXIT
          receipt=/dev/virtio-ports/org.whombat.install
          udevadm wait --timeout=30 "$receipt"
          [ -c "$receipt" ] || exit 1
        fi
        if [ "$product" != ${lib.escapeShellArg cfg.product} ]; then
          echo "${unit}: the machine asked for $product, and this is the ${cfg.product} installer; nothing was installed" >&2
          exit 1
        fi
        case "$serial" in
          "" | *[!A-Za-z0-9._-]*) echo "${unit}: the disk's serial in the request isn't valid; nothing was installed" >&2; exit 1 ;;
        esac
        if [ "''${#serial}" -gt 20 ]; then
          echo "${unit}: the disk's serial in the request is too long; nothing was installed" >&2
          exit 1
        fi

        link=/dev/disk/by-id/virtio-$serial
        for _ in $(seq 60); do
          [ -b "$link" ] && break
          udevadm settle --timeout=5 || true
          sleep 1
        done
        if [ ! -b "$link" ]; then
          echo "${unit}: no virtio disk with serial $serial; nothing was installed" >&2
          exit 1
        fi
        disk=$(readlink -f "$link")
        if [ "$(lsblk -dnro TYPE "$disk")" != disk ]; then
          echo "${unit}: $disk isn't a whole disk; nothing was installed" >&2
          exit 1
        fi

        # Blank means nothing anyone wrote: no partition, no signature blkid knows, and zeros at both ends (where
        # partition tables and most file systems keep their headers). A disk that ever held anything is left alone.
        rc=0
        blkid -p "$disk" >/dev/null 2>&1 || rc=$?
        size=$(blockdev --getsize64 "$disk")
        mib=1048576
        if [ "$rc" != 2 ] || [ -n "$(lsblk -nro NAME "$disk" | tail -n +2)" ] || [ "$size" -lt $((2 * mib)) ] ||
          ! cmp -s -n "$mib" "$disk" /dev/zero ||
          ! cmp -s -n "$mib" "$disk" /dev/zero "$((size - mib))"; then
          echo "${unit}: $disk isn't blank; nothing was installed (the machine's owner erases it when they mean to)" >&2
          exit 1
        fi

        echo "== installing ${cfg.product} on $disk, as this machine asked"
        ${cfg.command} "$disk"
        sync
        echo "== ${cfg.product} is installed; switching off so the machine starts it from its disk"
        if [ -n "$receipt" ]; then
          printf 'installed %s %s\n' "$product" "$serial" > "$receipt"
        else
          systemctl poweroff --no-block
        fi
      '';
    };
  });
}
