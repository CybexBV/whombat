# What a machine has, read the same way by every Whombat product's installer and by the combined host: its firmware,
# processors, memory, hardware virtualisation, network cards and disks, and whether it meets a product's minimum.
#
# Whombat (the combined installer and host, appliance/nix/combined) and Whombat Home can build this file unchanged with
# `pkgs.callPackage`: it reads no option of either product, only the machine. Each product keeps its own minimums and
# its own words for a person; this tool only reports facts and names what is missing.
#
#   appliance-platform-hardware facts
#       One JSON object: uefi, arch, virtualisation, cpus, memoryBytes, kvm {device, extension}, iommu, tpm2,
#       nics [{name, mac, wired, wireless, carrier, driver}], disks [{path, sizeBytes, transport, removable,
#       readOnly, rotational, model, serial}].
#   appliance-platform-hardware check [--uefi] [--kvm] [--wired-nic] [--min-cpus N] [--min-memory-bytes N]
#       Exit 0 when every requirement holds; otherwise one line per missing requirement on stderr
#       (`<requirement>: <what is missing>`) and exit 3.
{
  writeShellApplication,
  coreutils,
  util-linux,
  gawk,
  gnugrep,
  jq,
  systemd,
}:
writeShellApplication {
  name = "appliance-platform-hardware";
  runtimeInputs = [
    coreutils
    util-linux
    gawk
    gnugrep
    jq
    systemd
  ];
  text = ''
    sys=''${APPLIANCE_PLATFORM_SYSFS:-/sys}
    proc=''${APPLIANCE_PLATFORM_PROCFS:-/proc}
    dev=''${APPLIANCE_PLATFORM_DEVFS:-/dev}

    bool() { if "$@"; then echo true; else echo false; fi; }

    # The processor's own virtualisation extension. The kernel clears the flag when the firmware turned it off.
    extension() {
      if grep -qw vmx "$proc/cpuinfo" 2>/dev/null; then echo '"vmx"'
      elif grep -qw svm "$proc/cpuinfo" 2>/dev/null; then echo '"svm"'
      else echo null; fi
    }

    tpm2() {
      local t
      for t in "$sys"/class/tpm/tpm*; do
        [ -e "$t" ] || continue
        if [ "$(cat "$t/tpm_version_major" 2>/dev/null || echo 2)" = 2 ]; then return 0; fi
      done
      return 1
    }

    iommu() {
      local g
      for g in "$sys"/class/iommu/*; do
        if [ -e "$g" ]; then return 0; fi
      done
      return 1
    }

    # Network cards that are hardware (a device behind them), Ethernet framing (type 1). A card with a wireless
    # directory or a phy is Wi-Fi: it can't carry more than one address of its own, so it can't be shared by guests.
    nics() {
      local n name wired wireless carrier driver
      for n in "$sys"/class/net/*; do
        name=''${n##*/}
        if [ "$name" = lo ] || [ ! -e "$n/device" ]; then continue; fi
        if [ "$(cat "$n/type" 2>/dev/null)" != 1 ]; then continue; fi
        wireless=false
        if [ -e "$n/wireless" ] || [ -e "$n/phy80211" ]; then wireless=true; fi
        wired=true
        [ "$wireless" = false ] || wired=false
        carrier=$(cat "$n/carrier" 2>/dev/null || true)
        case "$carrier" in 1) carrier=true ;; 0) carrier=false ;; *) carrier=null ;; esac
        driver=$(basename "$(readlink "$n/device/driver" 2>/dev/null || echo unknown)")
        jq -cn --arg name "$name" --arg mac "$(cat "$n/address" 2>/dev/null || true)" --arg driver "$driver" \
          --argjson wired "$wired" --argjson wireless "$wireless" --argjson carrier "$carrier" \
          '{name: $name, mac: $mac, wired: $wired, wireless: $wireless, carrier: $carrier, driver: $driver}'
      done | jq -s .
    }

    disks() {
      lsblk -J -b -d -o PATH,SIZE,TYPE,TRAN,RM,RO,ROTA,MODEL,SERIAL 2>/dev/null |
        jq '[.blockdevices[]? | select(.type == "disk")
          | select((.path // "") | test("^/dev/(loop|ram|zram)") | not)
          | {path, sizeBytes: (.size | tonumber? // 0), transport: .tran,
             removable: (.rm == true or .rm == "1"), readOnly: (.ro == true or .ro == "1"),
             rotational: (.rota == true or .rota == "1"),
             model: ((.model // "") | gsub("^\\s+|\\s+$"; "")), serial: ((.serial // "") | gsub("^\\s+|\\s+$"; ""))}]' ||
        echo '[]'
    }

    facts() {
      local mem cpus virt
      mem=$(awk '/^MemTotal:/ { print $2 * 1024 }' "$proc/meminfo" 2>/dev/null || echo 0)
      cpus=$(nproc --all)
      virt=$(systemd-detect-virt 2>/dev/null || true)
      jq -n \
        --argjson uefi "$(bool test -d "$sys/firmware/efi")" \
        --arg arch "$(uname -m)" \
        --arg virt "''${virt:-none}" \
        --argjson cpus "''${cpus:-0}" \
        --argjson mem "''${mem:-0}" \
        --argjson kvmDevice "$(bool test -c "$dev/kvm")" \
        --argjson extension "$(extension)" \
        --argjson iommu "$(bool iommu)" \
        --argjson tpm2 "$(bool tpm2)" \
        --argjson nics "$(nics)" \
        --argjson disks "$(disks)" \
        '{uefi: $uefi, arch: $arch, virtualisation: $virt, cpus: $cpus, memoryBytes: $mem,
          kvm: {device: $kvmDevice, extension: $extension}, iommu: $iommu, tpm2: $tpm2, nics: $nics, disks: $disks}'
    }

    check() {
      local want_uefi=0 want_kvm=0 want_wired=0 min_cpus=0 min_mem=0 f missing=0
      while [ $# -gt 0 ]; do
        case "$1" in
          --uefi) want_uefi=1; shift ;;
          --kvm) want_kvm=1; shift ;;
          --wired-nic) want_wired=1; shift ;;
          --min-cpus) min_cpus=$2; shift 2 ;;
          --min-memory-bytes) min_mem=$2; shift 2 ;;
          *) echo "unknown argument: $1" >&2; exit 2 ;;
        esac
      done
      case "$min_cpus$min_mem" in *[!0-9]*) echo "--min-cpus and --min-memory-bytes take whole numbers" >&2; exit 2 ;; esac
      f=$(facts)
      if [ "$want_uefi" = 1 ] && [ "$(jq -r .uefi <<<"$f")" != true ]; then
        echo "uefi: the machine started without UEFI firmware (legacy BIOS or CSM)" >&2; missing=1
      fi
      if [ "$want_kvm" = 1 ]; then
        if [ "$(jq -r '.kvm.extension // empty' <<<"$f")" = "" ]; then
          echo "kvm: the processor's virtualisation (Intel VT-x or AMD-V) is missing or turned off in the firmware" >&2; missing=1
        elif [ "$(jq -r .kvm.device <<<"$f")" != true ]; then
          echo "kvm: the kernel offers no virtual machines (/dev/kvm is missing)" >&2; missing=1
        fi
      fi
      if [ "$want_wired" = 1 ] && [ "$(jq '[.nics[] | select(.wired)] | length' <<<"$f")" = 0 ]; then
        echo "wired-nic: no wired network card (Wi-Fi alone can't be shared by two systems)" >&2; missing=1
      fi
      if [ "$(jq -r .cpus <<<"$f")" -lt "$min_cpus" ]; then
        echo "cpus: $(jq -r .cpus <<<"$f") processor threads, $min_cpus needed" >&2; missing=1
      fi
      if [ "$(jq -r .memoryBytes <<<"$f")" -lt "$min_mem" ]; then
        echo "memory: $(( $(jq -r .memoryBytes <<<"$f") / 1048576 )) MiB, $(( min_mem / 1048576 )) MiB needed" >&2; missing=1
      fi
      [ "$missing" = 0 ] || exit 3
    }

    case "''${1:-}" in
      facts) facts ;;
      check) shift; check "$@" ;;
      *) echo "usage: appliance-platform-hardware facts | check [--uefi] [--kvm] [--wired-nic] [--min-cpus N] [--min-memory-bytes N]" >&2; exit 2 ;;
    esac
  '';
}
