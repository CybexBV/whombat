# The combined installer's command (docs/runbooks/install-combined.md; its ISO is combined-installer-iso.nix): puts the
# combined host (combined-host.nix) on a machine's disk beside a volume for each guest, with each guest's own installer
# ISO. At the host's first start each guest boots its product's own installer, which installs onto its volume
# (../platform/guest-install.nix).
#
#   whombat-combined-install --disk /dev/nvme0n1 --yes-erase-disk [--home-iso FILE|auto] [--whombat-iso FILE]
#                            [--home-size 64G]
#   whombat-combined-install --disk /dev/nvme0n1 --keep-guests [--reset-guest whombat|home]… [--home-iso …]
#   whombat-combined-install --check
#
# --yes-erase-disk  a fresh install: refuses a disk that holds a Whombat, a Whombat Home or a combined installation.
# --keep-guests     the host again (its two partitions only): both guests' volumes, identities and data stay. Each
#                   guest's budget is decided again for this machine, and the installer ISOs given are kept for later.
# --reset-guest g   with --keep-guests: erase one guest's volume, so its installer installs it again at the next start.
# --home-iso auto   Whombat Home's installer from a second USB stick (its label WHOMBAT-HOME-INSTALL).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.whombat.combinedInstaller;
  host = cfg.host.config;
  combined = host.whombat.combined;
  system = host.system.build.toplevel;
  closure = pkgs.closureInfo { rootPaths = [ system ]; };
  guests = combined.guests;
  guestNames = lib.attrNames guests;
  g = name: guests.${name};
  minVolume = lib.mapAttrs (_: x: x.minVolumeBytes) guests;
  isoOf =
    name:
    if name == "whombat" then
      cfg.whombatIso
    else if name == "home" then
      cfg.homeIso
    else
      null;

  install = pkgs.writeShellApplication {
    name = "whombat-combined-install";
    runtimeInputs = with pkgs; [
      coreutils
      util-linux
      dosfstools
      e2fsprogs
      systemd
      gnugrep
      gawk
      findutils
      jq
      cdrkit
      whombat-installer-ui
      combined.tool
      combined.hardwareTool
      config.system.build.nixos-install
      config.nix.package
    ];
    text = ''
      disk="" yes=0 keep=0 erase_guests=0 check_only=0 home_size=${cfg.homeSize}
      whombat_iso=${if cfg.whombatIso == null then "" else lib.escapeShellArg "${cfg.whombatIso}"}
      home_iso=${if cfg.homeIso == null then "" else lib.escapeShellArg "${cfg.homeIso}"}
      resets=()
      umask 0022
      export WHOMBAT_COMBINED_CONFIG=${combined.configFile}
      mnt=/mnt/whombat-combined-target
      mib=1048576
      started=0
      cleanup() {
        rc=$?
        if [ "$rc" != 0 ] && [ "$started" = 1 ]; then umount -R "$mnt" 2>/dev/null || true; fi
      }
      trap cleanup EXIT
      usage() {
        sed -n 's/^#U //p' <<'EOF'
      #U whombat-combined-install --check
      #U whombat-combined-install --disk /dev/<disk> --yes-erase-disk [--erase-guests] [--home-iso FILE|auto] [--whombat-iso FILE] [--home-size 64G]
      #U whombat-combined-install --disk /dev/<disk> --keep-guests [--reset-guest whombat|home]... [--home-iso FILE|auto] [--whombat-iso FILE]
      EOF
      }
      while [ $# -gt 0 ]; do
        case "$1" in
          --disk) disk=$2; shift 2 ;;
          --yes-erase-disk) yes=1; shift ;;
          --keep-guests) keep=1; shift ;;
          --erase-guests) erase_guests=1; shift ;;
          --reset-guest) resets+=("$2"); shift 2 ;;
          --home-iso) home_iso=$2; shift 2 ;;
          --whombat-iso) whombat_iso=$2; shift 2 ;;
          --home-size) home_size=$2; shift 2 ;;
          --check) check_only=1; shift ;;
          -h | --help) usage; exit 0 ;;
          *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
        esac
      done

      exec 9>/run/whombat-combined-install.lock
      flock -n 9 || { echo "another installation is running" >&2; exit 1; }

      # The machine first: both products at once need UEFI, the processor's virtualisation, a wired card (Wi-Fi can't
      # carry two machines' addresses), and the processors and memory for both.
      echo "== checking this machine"
      problems=0
      appliance-platform-hardware check --uefi ${lib.optionalString cfg.requireKvm "--kvm"} --wired-nic \
        --min-cpus ${toString cfg.minCpus} --min-memory-bytes ${toString cfg.minMemoryBytes} || problems=1
      facts=$(mktemp)
      appliance-platform-hardware facts > "$facts"
      for name in ${lib.concatStringsSep " " guestNames}; do
        whombat-combined budget "$name" --facts "$facts" >/dev/null || problems=1
      done
      if [ "$problems" != 0 ]; then
        echo "this machine can't run Whombat and Whombat Home side by side (each product's own installer may still fit it)" >&2
        exit 2
      fi
      if [ "$check_only" = 1 ]; then
        echo "== this machine can run both; disks:"
        lsblk -d -o PATH,SIZE,TRAN,MODEL
        usage
        exit 0
      fi

      [ -n "$disk" ] || { usage >&2; exit 2; }
      [ -b "$disk" ] || { echo "--disk must be a block device" >&2; exit 2; }
      if [ "$yes" = 1 ] && [ "$keep" = 1 ]; then echo "--yes-erase-disk and --keep-guests: choose one" >&2; exit 2; fi
      if [ "$erase_guests" = 1 ] && [ "$yes" != 1 ]; then echo "--erase-guests requires --yes-erase-disk" >&2; exit 2; fi
      if [ "$yes" = 0 ] && [ "$keep" = 0 ]; then
        echo "refusing without --yes-erase-disk (a fresh install) or --keep-guests (the host again, the guests kept)" >&2
        exit 2
      fi
      if [ "''${#resets[@]}" -gt 0 ] && [ "$keep" = 0 ]; then echo "--reset-guest goes with --keep-guests" >&2; exit 2; fi
      known=" ${lib.concatStringsSep " " guestNames} "
      for r in "''${resets[@]}"; do
        case "$known" in *" $r "*) ;; *) echo "--reset-guest: no guest named $r" >&2; exit 2 ;; esac
      done
      disk=$(readlink -f "$disk")

      # Check both products' media before touching the target. An older image can have
      # the right label and boot loader but never send the host a completion reply.
      if [ "$home_iso" = auto ]; then
        home_iso=$(lsblk -nrpo PATH,LABEL | awk '$2 == "WHOMBAT-HOME-INSTALL" && !found { print $1; found=1 }')
        [ -n "$home_iso" ] || { echo "--home-iso auto: no Whombat Home installer stick found (label WHOMBAT-HOME-INSTALL)" >&2; exit 2; }
      fi
      check_iso() {
        local name=$1 iso=$2 labels=$3 label type backing paths
        [ -n "$iso" ] || { echo "no installer for $name: give it with --$name-iso" >&2; return 1; }
        [ -e "$iso" ] || { echo "$iso: not found" >&2; return 1; }
        # A raw installer can occupy the whole target or one of its partitions.
        if [ -b "$iso" ]; then
          backing=$(lsblk -snrpo PATH "$iso") && [ -n "$backing" ] ||
            { echo "can't identify the disk holding $iso" >&2; return 1; }
          if grep -qxF -- "$disk" <<<"$backing"; then
            echo "$disk holds the $name installer" >&2; return 1
          fi
        fi
        type=$(blkid -p -o value -s TYPE "$iso" 2>/dev/null || true)
        label=$(blkid -p -o value -s LABEL "$iso" 2>/dev/null || true)
        [ "$type" = iso9660 ] || { echo "$iso isn't an ISO image" >&2; return 1; }
        grep -qxF -- "$label" <<<"$labels" || { echo "$iso is labelled '$label', not $name's installer" >&2; return 1; }
        paths=$(isoinfo -R -f -i "$iso" 2>/dev/null) || { echo "can't read $iso" >&2; return 1; }
        grep -ixFq '/EFI/BOOT/BOOTX64.EFI' <<<"$paths" ||
          { echo "$iso doesn't start with UEFI" >&2; return 1; }
        grep -xFq "/whombat-guest-$name-receipt-v1" <<<"$paths" ||
          { echo "$iso can't confirm guest installation. Use a newer $name installer." >&2; return 1; }
      }
      # A file's size; on a stick, the ISO's own volume or the last partition after it (a hybrid ISO carries its UEFI
      # boot partition behind the volume), whichever ends later.
      iso_bytes() {
        local vol ends
        if [ ! -b "$1" ]; then stat -L -c %s "$1"; return; fi
        vol=$(isosize "$1")
        ends=$(sfdisk --json "$1" 2>/dev/null |
          jq -r '(.partitiontable.sectorsize // 512) as $s | [.partitiontable.partitions[]? | (.start + .size) * $s] | max // 0' ||
          echo 0)
        if [ "$ends" -gt "$vol" ]; then echo "$ends"; else echo "$vol"; fi
      }
      check_iso whombat "$whombat_iso" ${lib.escapeShellArg (lib.concatStringsSep "\n" (g "whombat").installerLabels)} || exit 2
      check_iso home "$home_iso" ${lib.escapeShellArg (lib.concatStringsSep "\n" (g "home").installerLabels)} || exit 2
      whombat_bytes=$(iso_bytes "$whombat_iso")
      home_bytes=$(iso_bytes "$home_iso")

      esp_bytes=$(numfmt --from=iec ${cfg.espSize})
      root_bytes=$(numfmt --from=iec ${cfg.rootSize})
      state_bytes=$(numfmt --from=iec ${cfg.stateSize})
      home_bytes_vol=$(numfmt --from=iec "$home_size")
      total=$(cat ${closure}/total-nar-size)
      if [ "$root_bytes" -lt $((total + whombat_bytes + home_bytes + 1073741824)) ]; then
        echo "the host's partition (${cfg.rootSize}) is too small for its system and both installers" >&2; exit 2
      fi
      if [ "$home_bytes_vol" -lt ${toString minVolume.home} ]; then
        echo "--home-size: Whombat Home needs at least ${toString minVolume.home} bytes" >&2; exit 2
      fi
      required=$((esp_bytes + root_bytes + state_bytes + home_bytes_vol + ${toString minVolume.whombat} + 8 * mib))

      # The disk: a whole internal disk that isn't the installer, a stick or in use, and big enough for both.
      whombat-installer-ui --check-disk "$disk" --medium-label ${lib.escapeShellArg cfg.mediumLabel} --minimum-disk-bytes "$required"
      # What the disk holds, read from the disk itself: udev's view (lsblk) can still miss a table written a moment ago,
      # and a disk that looked blank would be erased.
      udevadm settle || true
      rc=0
      pttype=$(blkid -p -o value -s PTTYPE "$disk" 2>/dev/null) || rc=$?
      if [ "$rc" != 0 ] && [ "$rc" != 2 ]; then
        echo "can't tell what $disk holds; this installer never erases a product's data, so it stops here" >&2
        exit 1
      fi
      labels=""
      if [ -n "$pttype" ]; then
        labels=$(sfdisk --json "$disk" | jq -r '.partitiontable.partitions[]?.name // empty') ||
          { echo "can't read the partitions on $disk; this installer never erases a product's data, so it stops here" >&2; exit 1; }
      fi
      # The partitions are found by their labels at every boot: another disk with a combined installation would make
      # them ambiguous.
      others=$(lsblk -nrpo PARTLABEL,PKNAME | awk -v d="$disk" '$1 ~ /^combined-/ && $2 != d { print $2 }' | sort -u | tr '\n' ' ')
      if [ -n "$others" ]; then
        echo "another disk already holds a combined installation ($others): erase or remove it first" >&2; exit 1
      fi

      part() {
        local path
        path=$(lsblk -nrpo PATH,PARTLABEL "$disk" | awk -v label="$1" '$2 == label { print $1 }')
        [ -b "$path" ] || return 1
        echo "$path"
      }
      # Newly allocated and reset volumes must read as zeros throughout. Old files may otherwise
      # show up inside a guest after a change of layout. An ordinary discard makes no such promise.
      blank_volume() {
        local dev=$1 size
        size=$(blockdev --getsize64 "$dev")
        echo "== clearing $dev ($size bytes)"
        blkdiscard --zeroout "$dev" </dev/null ||
          dd if=/dev/zero of="$dev" bs=4M iflag=count_bytes count="$size" conv=fsync status=progress
      }

      layout="combined-esp combined-root combined-state ${
        lib.concatMapStringsSep " " (n: (g n).partName) guestNames
      }"
      if [ "$keep" = 1 ]; then
        for l in $layout; do
          grep -qxF "$l" <<<"$labels" || { echo "$disk holds no combined installation (no $l): install with --yes-erase-disk" >&2; exit 1; }
          part "$l" >/dev/null || { echo "can't identify $l on $disk" >&2; exit 1; }
        done
        # Check the existing layout before formatting the host or resetting either guest.
        state_check=$(mktemp -d)
        mount -t ext4 -o ro,noload "$(part combined-state)" "$state_check"
        valid=0
        jq -e '.v == 1' "$state_check/layout.json" >/dev/null 2>&1 && valid=1
        umount "$state_check"
        rmdir "$state_check"
        [ "$valid" = 1 ] || { echo "the state partition isn't a combined host's" >&2; exit 1; }
        if [ "$(blockdev --getsize64 "$(part combined-root)")" -lt $((total + whombat_bytes + home_bytes + 1073741824)) ]; then
          echo "the existing host partition is too small for this system and both installers" >&2; exit 2
        fi
      else
        if grep -q '^combined-' <<<"$labels" && [ "$erase_guests" = 0 ]; then
          echo "$disk already holds Whombat and Whombat Home side by side. --keep-guests installs the host again and keeps both;" >&2
          echo "--yes-erase-disk --erase-guests starts again and erases both guests' data." >&2
          exit 1
        fi
        if grep -qE '^whombat-' <<<"$labels"; then
          echo "$disk holds a Whombat or Whombat Home installation. Back it up and erase it with its own installer," >&2
          echo "or choose another disk: this installer never erases a product's data." >&2
          exit 1
        fi
      fi

      started=1
      if [ "$keep" = 0 ]; then
        echo "== partitioning $disk"
        wipefs -a -q "$disk"
        sfdisk -q --label gpt "$disk" <<EOF
      size=${cfg.espSize}, type=uefi, name=combined-esp
      size=${cfg.rootSize}, type=linux, name=combined-root
      size=${cfg.stateSize}, type=linux, name=combined-state
      size=$home_size, type=linux, name=${(g "home").partName}
      type=linux, name=${(g "whombat").partName}
      EOF
        udevadm settle
        for l in $layout; do
          for _ in $(seq 50); do part "$l" >/dev/null && break; sleep 0.2; done
          part "$l" >/dev/null || { echo "partition $l did not appear on $disk" >&2; exit 1; }
        done
        whombat_vol=$(blockdev --getsize64 "$(part ${(g "whombat").partName})")
        [ "$whombat_vol" -ge ${toString minVolume.whombat} ] || { echo "Whombat's volume came out too small" >&2; exit 1; }
        for n in ${
          lib.concatMapStringsSep " " (n: (g n).partName) guestNames
        }; do blank_volume "$(part "$n")"; done
        mkfs.ext4 -q -F -L combined-state "$(part combined-state)"
      fi
      echo "== the host's file systems"
      mkfs.vfat -F 32 -n COMBINED "$(part combined-esp)" >/dev/null
      mkfs.ext4 -q -F -L combined-root "$(part combined-root)"
      mkdir -p "$mnt"
      mount "$(part combined-root)" "$mnt"
      mkdir -p "$mnt/boot" "$mnt${combined.stateDir}" "$mnt${combined.mediaDir}"
      mount -o umask=0077 "$(part combined-esp)" "$mnt/boot"
      mount "$(part combined-state)" "$mnt${combined.stateDir}"
      for r in "''${resets[@]}"; do
        # A previous installation's receipt cannot enable a half-written replacement,
        # even if the power goes out during the reset.
        rm -f "$mnt${combined.stateDir}/$r/firmware/installed"
        sync -f "$mnt${combined.stateDir}"
        echo "== erasing $r's volume: its installer installs it again at the next start"
        blank_volume "$(part "combined-$r")"
      done

      echo "== installing the host"
      nixos-install --system ${system} --root "$mnt" --no-root-passwd --no-channel-copy
      # The installed generation is the known-good one.
      for f in "$mnt"/boot/EFI/Linux/nixos-*+*.efi; do
        [ -e "$f" ] || continue
        mv "$f" "''${f%%+*}.efi"
      done
      rm -f "$mnt/boot/loader/random-seed" "$mnt/var/lib/systemd/random-seed"
      : > "$mnt/etc/machine-id" 2>/dev/null || true

      echo "== each guest's installer and budget"
      dd if="$whombat_iso" of="$mnt${combined.mediaDir}/whombat.iso.tmp" bs=4M iflag=count_bytes count="$whombat_bytes" status=none
      dd if="$home_iso" of="$mnt${combined.mediaDir}/home.iso.tmp" bs=4M iflag=count_bytes count="$home_bytes" status=none
      chmod 0644 "$mnt${combined.mediaDir}"/*.iso.tmp
      mv "$mnt${combined.mediaDir}/whombat.iso.tmp" "$mnt${combined.mediaDir}/whombat.iso"
      mv "$mnt${combined.mediaDir}/home.iso.tmp" "$mnt${combined.mediaDir}/home.iso"
      for name in ${lib.concatStringsSep " " guestNames}; do
        install -d -m 0755 -o root -g root "$mnt${combined.stateDir}/$name"
        whombat-combined budget "$name" --facts "$facts" > "$mnt${combined.stateDir}/$name/budget.json"
        echo "   $name: $(cat "$mnt${combined.stateDir}/$name/budget.json")"
      done
      # A host reinstall keeps the original layout. Never truncate the record
      # needed to try again if power fails during a reinstall.
      if [ "$keep" = 0 ]; then
        jq -cn --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '{v: 1, installedAt: $at}' > "$mnt${combined.stateDir}/layout.json"
      fi

      sync
      umount "$mnt${combined.stateDir}" "$mnt/boot"
      umount "$mnt"
      started=0
      echo "== done: remove the installer and restart. Whombat's screen is on Ctrl+Alt+F1, Whombat Home's on F2."
    '';
  };
in
{
  imports = [ ../modules/kernel.nix ];

  options.whombat.combinedInstaller = {
    host = lib.mkOption {
      type = lib.types.raw;
      description = "The combined host's NixOS system (nixosSystem's result) the installer puts on the disk.";
    };
    whombatIso = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = "Whombat's installer ISO, carried on this installer. null: --whombat-iso at install time.";
    };
    homeIso = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = "Whombat Home's installer ISO, carried on this installer. null: --home-iso at install time.";
    };
    espSize = lib.mkOption {
      type = lib.types.str;
      default = "1G";
    };
    rootSize = lib.mkOption {
      type = lib.types.str;
      default = "32G";
    };
    stateSize = lib.mkOption {
      type = lib.types.str;
      default = "1G";
    };
    homeSize = lib.mkOption {
      type = lib.types.str;
      default = "64G";
    };
    minCpus = lib.mkOption {
      type = lib.types.ints.positive;
      default = 4;
    };
    minMemoryBytes = lib.mkOption {
      type = lib.types.ints.positive;
      # 11 GiB: what a 12 GB machine shows; the host, both guests and their overhead.
      default = 11811160064;
    };
    requireKvm = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Refuse a machine without hardware virtualisation. Off only in tests without nested virtualisation.";
    };
    mediumLabel = lib.mkOption {
      type = lib.types.str;
      default = "WHOMBAT-COMBINED";
    };
    installScript = lib.mkOption {
      type = lib.types.package;
      readOnly = true;
      default = install;
    };
  };

  config = {
    boot.kernelModules = [
      "kvm-intel"
      "kvm-amd"
    ];
    environment.systemPackages = [
      install
      combined.hardwareTool
    ];
  };
}
