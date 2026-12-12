# whombat-combined: what the combined host does for each of its two guests (Whombat and Whombat Home, each a virtual
# machine of its own on one physical machine). The host's units call it; the combined installer uses its `budget`.
#
#   whombat-combined prepare <guest>     root, before the guest starts: its identity (network address, firmware
#                                        variables, machine id), its resource budget, its network and its disk's state
#   whombat-combined run <guest>         the guest's own user: its installer while its disk is blank, then the guest
#   whombat-combined stop <guest>        the guest's own user: shut the guest down cleanly, then stop it
#   whombat-combined cleanup <guest>     root, after the guest stopped: its network
#   whombat-combined disk-state <guest>  the guest's own user: partitioned, blank or foreign
#   whombat-combined budget <guest> [--facts FILE]   the guest's processors and memory on this machine (JSON)
#   whombat-combined status              one line per guest, for the console and the logs
#   whombat-combined assess              the host's boot assessment: each guest started, or stopped for a known reason
#
# Everything reads /etc/whombat-combined/config.json (or $WHOMBAT_COMBINED_CONFIG), which the host's module writes.
{
  lib,
  writeShellApplication,
  coreutils,
  util-linux,
  gawk,
  gnugrep,
  jq,
  iproute2,
  socat,
  diffutils,
  systemd,
  hardware,
}:
writeShellApplication {
  name = "whombat-combined";
  runtimeInputs = [
    coreutils
    util-linux
    gawk
    gnugrep
    jq
    iproute2
    socat
    diffutils
    systemd
    hardware
  ];
  # jq's own variables are written in single quotes on purpose.
  excludeShellChecks = [ "SC2016" ];
  text = ''
    config=''${WHOMBAT_COMBINED_CONFIG:-/etc/whombat-combined/config.json}
    c() { jq -r "$@" "$config"; }
    die() { echo "whombat-combined: $*" >&2; exit 1; }
    # A disk that holds something else than its product: the guest stays off and its unit isn't restarted.
    attention=78

    guest_known() {
      [ -n "''${1:-}" ] || die "which guest?"
      [ "$(c --arg g "$1" '.guests | has($g)')" = true ] || die "no guest named $1"
    }
    g_() { c --arg g "$g" ".guests[\$g]$1"; }

    state_dir() { echo "$(c .stateDir)/$g"; }
    run_dir() { echo "$(c .runDir)/$g"; }

    # The guest's volume: the partition named for it in the host disk's own partition table, on the disk the host
    # itself runs from. The kernel names it (PARTNAME), so nothing on the host reads what the guest wrote into it.
    volume() {
      local root_disk part name pdisk
      root_disk=$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" 2>/dev/null | head -n1)
      name=$(g_ .partName)
      for part in /sys/class/block/*; do
        [ -e "$part/partition" ] || continue
        grep -qx "PARTNAME=$name" "$part/uevent" 2>/dev/null || continue
        pdisk=$(basename "$(dirname "$(readlink -f "$part")")")
        if [ -n "$root_disk" ] && [ "$pdisk" != "$root_disk" ]; then
          echo "whombat-combined: ignoring $name on $pdisk: the host runs from $root_disk" >&2
          continue
        fi
        echo "/dev/$(basename "$part")"
        return 0
      done
      return 1
    }

    # The partition names appear before either product starts copying files. Only a separate
    # completion record tells us whether an installation with these partitions actually finished.
    # Runs as the guest's user: what the guest wrote is read with its own rights only.
    disk_state() {
      local dev size mib=1048576 names want rc=0
      dev=''${1:-$(cat "$(run_dir)/device")}
      if [ -b "$dev" ]; then size=$(blockdev --getsize64 "$dev"); else size=$(stat -c %s "$dev"); fi
      names=$(sfdisk --json "$dev" 2>/dev/null | jq -r '.partitiontable.partitions[]?.name // empty' 2>/dev/null || true)
      want=$(g_ '.diskLabels[]')
      if [ -n "$want" ] && [ -z "$(comm -23 <(sort -u <<<"$want") <(sort -u <<<"$names"))" ]; then
        echo partitioned
        return
      fi
      blkid -p "$dev" >/dev/null 2>&1 || rc=$?
      if [ "$rc" = 2 ] && [ "$size" -ge $((2 * mib)) ] &&
        cmp -s -n "$mib" "$dev" /dev/zero &&
        cmp -s -n "$mib" "$dev" /dev/zero "$((size - mib))"; then
        echo blank
      else
        echo foreign
      fi
    }

    # Processors and memory: a guest's own numbers where the host's configuration fixes them, and what is left for
    # the one that takes the rest. Decided once (by the installer, or at the guest's first start) and kept.
    budget() {
      local facts total_mib cpus reserve overhead fixed mem want_cpus min_mem
      if [ "''${1:-}" = --facts ]; then facts=$(cat "$2"); else facts=$(appliance-platform-hardware facts); fi
      total_mib=$(( $(jq -r .memoryBytes <<<"$facts") / 1048576 ))
      cpus=$(jq -r .cpus <<<"$facts")
      reserve=$(c .hostReserveMiB)
      overhead=$(c .overheadMiB)
      # Every guest's memory and overhead that is fixed, plus the overhead of those that take the rest.
      fixed=$(c --argjson o "$overhead" '[.guests[] | (.memoryMiB // 0) + $o] | add')
      mem=$(g_ '.memoryMiB // empty')
      if [ -z "$mem" ]; then
        mem=$(( total_mib - reserve - fixed ))
      fi
      min_mem=$(g_ .minMemoryMiB)
      if [ "$mem" -lt "$min_mem" ]; then
        die "not enough memory for $(g_ .title): $mem MiB left of $total_mib MiB, $min_mem MiB needed"
      fi
      want_cpus=$(g_ '.cpus // empty')
      [ -n "$want_cpus" ] || want_cpus=$cpus
      [ "$want_cpus" -le "$cpus" ] || want_cpus=$cpus
      [ "$want_cpus" -ge "$(g_ .minCpus)" ] || die "$(g_ .title) needs $(g_ .minCpus) processor threads, the machine has $cpus"
      jq -cn --argjson cpus "$want_cpus" --argjson mem "$mem" '{v: 1, cpus: $cpus, memoryMiB: $mem}'
    }

    valid_budget() {
      jq -e '.v == 1 and (.cpus | type == "number" and . >= 1 and . <= 1024 and . == floor)
        and (.memoryMiB | type == "number" and . >= 256 and . == floor)' "$1" >/dev/null 2>&1
    }

    # The network card the guests share: the one named in the configuration, else the one chosen before while it is
    # still there, else the first wired card with a cable in, else the first wired card.
    parent_nic() {
      local want facts chosen st
      st=$(c .stateDir)
      want=$(c '.network.interface // empty')
      if [ -n "$want" ]; then echo "$want"; return; fi
      # Both guests can start together. Keep the choice and its write together
      # under one lock, released when the command substitution returns.
      exec 8<"$st"
      flock -x 8
      facts=$(appliance-platform-hardware facts)
      if [ -s "$st/network-card" ]; then
        chosen=$(jq -r --arg mac "$(cat "$st/network-card")" '[.nics[] | select(.wired and .mac == $mac)][0].name // empty' <<<"$facts")
        if [ -n "$chosen" ]; then echo "$chosen"; return; fi
      fi
      chosen=$(jq -r '([.nics[] | select(.wired and .carrier == true)] + [.nics[] | select(.wired)])[0] // empty | .name' <<<"$facts")
      if [ -n "$chosen" ]; then
        jq -r --arg n "$chosen" '.nics[] | select(.name == $n) | .mac' <<<"$facts" > "$st/network-card.tmp"
        mv "$st/network-card.tmp" "$st/network-card"
      fi
      echo "$chosen"
    }

    tap_name() { echo "wbc-$g"; }

    # The guest stays off until a person decides: its run exits with $attention, which isn't restarted.
    needs_attention() {
      local rd
      rd=$(run_dir)
      echo "whombat-combined: $(g_ .title) stays off: $1" >&2
      printf '%s\n' "$1" > "$rd/attention"
      echo attention > "$rd/phase"
      chown "$(g_ .user):$(g_ .user)" "$rd/phase" "$rd/attention"
    }

    prepare() {
      local st rd user uid gid dev state mac budget_file vars tap parent idx mem cpus screen media label
      st=$(state_dir); rd=$(run_dir)
      user=$(g_ .user)
      uid=$(id -u "$user"); gid=$(id -g "$user")
      mountpoint -q "$(c .stateDir)" || die "the host's state volume isn't mounted at $(c .stateDir)"
      install -d -m 0755 -o root -g root "$st"
      # systemd made the run folder (RuntimeDirectory); it is the guest user's alone.
      install -d -m 0700 -o "$user" -g "$user" "$rd"
      rm -f "$rd/stopping" "$rd/attention"
      # Its identity on the network and to its firmware: made once, kept across host reinstalls.
      if [ ! -s "$st/mac" ]; then
        # Locally administered, unicast.
        read -ra bytes < <(od -An -N5 -tu1 /dev/urandom)
        printf '02:%02x:%02x:%02x:%02x:%02x\n' "''${bytes[@]}" > "$st/mac.tmp"
        mv "$st/mac.tmp" "$st/mac"
      fi
      grep -qxE '02(:[0-9a-f]{2}){5}' "$st/mac" || die "$st/mac isn't a locally administered address"
      if [ ! -s "$st/uuid" ]; then
        cat /proc/sys/kernel/random/uuid > "$st/uuid.tmp"
        mv "$st/uuid.tmp" "$st/uuid"
      fi
      grep -qxE '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' "$st/uuid" || die "$st/uuid isn't a UUID"
      budget_file=$st/budget.json
      if ! valid_budget "$budget_file"; then
        budget > "$budget_file.tmp"
        mv "$budget_file.tmp" "$budget_file"
      fi
      valid_budget "$budget_file" || die "$budget_file isn't a budget"
      chmod 0644 "$st/mac" "$st/uuid" "$budget_file"
      # The firmware's variables are the guest's own (its boot entries); a firmware of another size starts fresh.
      vars=$st/firmware
      install -d -m 0700 -o "$user" -g "$user" "$vars"
      if [ ! -s "$vars/vars.fd" ] || [ "$(stat -c %s "$vars/vars.fd")" != "$(stat -c %s "$(c .firmware.vars)")" ]; then
        install -m 0600 -o "$user" -g "$user" "$(c .firmware.vars)" "$vars/vars.fd"
      fi
      # The screen's socket: a folder of its own, set-group-id, so the socket QEMU makes there is the screen's group.
      screen=$(c .screenDir)/$g
      install -d -m 2750 -o "$user" -g "$(c .screenGroup)" "$screen"
      rm -f "$screen/spice.sock"

      for _ in $(seq 30); do
        dev=$(volume) && break
        udevadm settle --timeout=2 || true
        sleep 1
      done
      [ -n "''${dev:-}" ] || die "no volume named $(g_ .partName) on the host's disk"
      # The host's udev rule gives the volume to the guest's user; check it holds.
      chown "$user:$user" "$dev"
      chmod 0600 "$dev"
      echo "$dev" > "$rd/device"

      state=$(setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all \
        env WHOMBAT_COMBINED_CONFIG="$config" "$0" disk-state "$g" "$dev")
      case "$state" in
        partitioned)
          if [ ! -f "$vars/installed" ]; then
            needs_attention "installation did not finish. Use --keep-guests --reset-guest $g with the combined installer"
            return 0
          fi
          echo run > "$rd/phase"
          ;;
        blank)
          if [ -e "$vars/installed" ]; then
            needs_attention "the previously installed volume looks empty. Check the disk before resetting $g"
            return 0
          fi
          media=$(c .mediaDir)/$g.iso
          label=$(blkid -p -o value -s LABEL "$media" 2>/dev/null || true)
          if [ ! -s "$media" ]; then
            needs_attention "its disk is blank and there is no installer for it ($media)"
            return 0
          fi
          if ! g_ '.installerLabels[]' | grep -qxF -- "$label"; then
            needs_attention "its disk is blank and $media is labelled '$label', not its installer"
            return 0
          fi
          echo install > "$rd/phase"
          ;;
        *)
          needs_attention "its disk holds something else (an install that stopped half way, or another system). Run the combined installer with --keep-guests --reset-guest $g to install it again"
          return 0
          ;;
      esac
      echo "whombat-combined: $(g_ .title): disk $state, starting in phase $(cat "$rd/phase")"

      # Its own network card on the wire: a macvtap in bridge mode on the shared wired card. The guests reach the
      # network and each other as two machines on it; neither reaches the host, which has no address.
      tap=$(tap_name)
      ip link del "$tap" 2>/dev/null || true
      parent=$(parent_nic)
      if [ -n "$parent" ]; then
        ip link set "$parent" up
        # Set the final address at creation so udev never sees a random one.
        mac=$(cat "$st/mac")
        ip link add link "$parent" name "$tap" address "$mac" type macvtap mode bridge
        ip link set "$tap" up
        idx=$(cat "/sys/class/net/$tap/ifindex")
        for _ in $(seq 20); do [ -c "/dev/tap$idx" ] && break; sleep 0.25; done
        [ -c "/dev/tap$idx" ] || die "/dev/tap$idx didn't appear"
        [ "$(cat "/sys/class/net/$tap/address")" = "$mac" ] || die "$tap lost its guest address"
        chown "$user:$user" "/dev/tap$idx"
        chmod 0600 "/dev/tap$idx"
        echo "$idx" > "$rd/tap"
      else
        echo "whombat-combined: no wired network card: $(g_ .title) starts without a network" >&2
        rm -f "$rd/tap"
      fi
      # What prepare wrote there is for the guest's own user, who reads it at start.
      chown -R "$user:$user" "$rd"

      # Its share of the machine, on its own slice: memory it may not exceed, memory the host keeps for it under
      # pressure, and its weight when both want the processors or the disk.
      mem=$(jq -r .memoryMiB "$budget_file"); cpus=$(jq -r .cpus "$budget_file")
      systemctl set-property --runtime "$(g_ .slice)" \
        "MemoryMax=$(( mem + $(c .overheadMiB) ))M" "MemoryLow=''${mem}M" \
        "CPUWeight=$(g_ .cpuWeight)" "IOWeight=$(g_ .ioWeight)" "TasksMax=4096"
      echo "whombat-combined: $(g_ .title): $cpus processor threads, $mem MiB"
    }

    qemu_args() {
      local st rd mac uuid cpus mem accel cpu
      st=$(state_dir); rd=$(run_dir)
      mac=$(cat "$st/mac"); uuid=$(cat "$st/uuid")
      cpus=$(jq -r .cpus "$st/budget.json"); mem=$(jq -r .memoryMiB "$st/budget.json")
      if [ -c /dev/kvm ] && [ -w /dev/kvm ]; then
        accel=kvm cpu=host
      elif [ "$(c .softwareCpu)" = true ]; then
        # A small translation cache: the default (1 GiB) is more than the guest's overhead allowance.
        accel=tcg,tb-size=128 cpu=max
        echo "whombat-combined: no KVM: emulating the processor (tests only)" >&2
      else
        die "this machine offers no hardware virtualisation (/dev/kvm)"
      fi
      args=(
        -name "guest=$g,debug-threads=on"
        -nodefaults -no-user-config
        -machine "q35,smm=off"
        -accel "$accel"
        -cpu "$cpu"
        -smp "$cpus"
        -m "''${mem}M"
        -overcommit mem-lock=off
        -drive "if=pflash,format=raw,unit=0,readonly=on,file=$(c .firmware.code)"
        -drive "if=pflash,format=raw,unit=1,file=$st/firmware/vars.fd"
        -uuid "$uuid"
        -smbios "type=1,manufacturer=Whombat,product=Whombat combined guest,serial=$(g_ .serial)"
        -rtc base=utc
        -drive "if=none,id=disk0,format=raw,file=$(cat "$rd/device"),cache=none,aio=native,discard=unmap"
        -device "virtio-blk-pci,drive=disk0,serial=$(g_ .serial),bootindex=1"
        -device i6300esb
        -action watchdog=reset
        -device virtio-serial-pci
        -chardev "socket,id=qga0,path=$rd/qga.sock,server=on,wait=off"
        -device "virtserialport,chardev=qga0,name=org.qemu.guest_agent.0"
        -chardev "socket,id=con0,path=$rd/console.sock,server=on,wait=off,logfile=$rd/console.log,logappend=on"
        -serial chardev:con0
        -qmp "unix:$rd/qmp.sock,server=on,wait=off"
        -vga std
        -spice "unix=on,addr=$(c .screenDir)/$g/spice.sock,disable-ticketing=on"
        # A port for every USB device the guest may be given, whether plugged in or not.
        -device "qemu-xhci,id=xhci,p2=15,p3=4"
        -device "usb-tablet,bus=xhci.0"
        -object "rng-random,id=rng0,filename=/dev/urandom"
        -device "virtio-rng-pci,rng=rng0"
        -display none
        -sandbox "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny"
        -msg timestamp=on
      )
      if [ -s "$rd/tap" ]; then
        args+=(-netdev "tap,id=net0,fd=3$vhost" -device "virtio-net-pci,netdev=net0,mac=$mac")
      fi
      local id
      while read -r id; do
        [ -n "$id" ] || continue
        args+=(-device "usb-host,bus=xhci.0,vendorid=0x''${id%%:*},productid=0x''${id##*:}")
      done < <(g_ '.usb[]')
    }

    run() {
      local rd phase rc vars product serial
      rd=$(run_dir)
      phase=$(cat "$rd/phase")
      if [ "$phase" = attention ]; then
        echo "whombat-combined: $(g_ .title) stays off: $(cat "$rd/attention" 2>/dev/null || echo "its disk needs a person")" >&2
        exit "$attention"
      fi
      open_net
      qemu_args
      if [ "$phase" = install ]; then
        product=$(g_ .product)
        serial=$(g_ .serial)
        vars=$(state_dir)/firmware
        jq -cn --arg p "$product" --arg s "$serial" '{v: 1, product: $p, serial: $s, receipt: true}' > "$rd/install.json"
        rm -f "$rd/receipt"
        echo "whombat-combined: $(g_ .title): starting its installer"
        rc=0
        timeout --foreground --kill-after=30s 1h "$(c .qemu)" "''${args[@]}" -no-reboot \
          -chardev "file,id=receipt,path=$rd/receipt" \
          -device "virtserialport,chardev=receipt,name=org.whombat.install" \
          -drive "if=none,id=cd0,format=raw,readonly=on,media=cdrom,file=$(c .mediaDir)/$g.iso" \
          -device "ide-cd,bus=ide.1,drive=cd0,bootindex=2" \
          -fw_cfg "name=opt/org.whombat/install,file=$rd/install.json" || rc=$?
        if [ -e "$rd/stopping" ]; then exit 0; fi
        if [ "$rc" != 0 ] || ! cmp -s "$rd/receipt" <(printf 'installed %s %s\n' "$product" "$serial") ||
          [ "$(disk_state)" != partitioned ]; then
          echo "whombat-combined: $(g_ .title)'s installer did not confirm completion. It stays off" >&2
          exit "$attention"
        fi
        # Persist only the verified result, after the installer has flushed its disk and exited.
        install -m 0600 "$rd/receipt" "$vars/installed.tmp"
        mv "$vars/installed.tmp" "$vars/installed"
        sync -f "$vars"
        echo "whombat-combined: $(g_ .title) is installed; starting it"
        echo run > "$rd/phase"
      fi
      # The installer's QEMU owned the network's handles: the guest's own gets fresh ones.
      open_net
      exec "$(c .qemu)" "''${args[@]}"
    }

    # The guest's network card (fd 3) and its in-kernel acceleration (fd 4), opened for one QEMU.
    open_net() {
      local rd
      rd=$(run_dir)
      exec 3>&- 4>&-
      vhost=""
      if [ -s "$rd/tap" ]; then
        exec 3<>"/dev/tap$(cat "$rd/tap")"
        if [ -r /dev/vhost-net ] && [ -w /dev/vhost-net ]; then
          exec 4<>/dev/vhost-net
          vhost=",vhost=on,vhostfd=4"
        fi
      fi
    }

    # The guest agent's shutdown first (both products allow it), the power button second, then wait.
    stop() {
      local rd wait pid
      rd=$(run_dir)
      : > "$rd/stopping"
      pid=''${MAINPID:-}
      wait=$(c .stopTimeoutSec)
      if [ -S "$rd/qga.sock" ]; then
        printf '{"execute":"guest-shutdown","arguments":{"mode":"powerdown"}}\n' |
          timeout 5 socat -t 3 - "UNIX-CONNECT:$rd/qga.sock" >/dev/null 2>&1 || true
      fi
      if [ -S "$rd/qmp.sock" ]; then
        printf '{"execute":"qmp_capabilities"}\n{"execute":"system_powerdown"}\n' |
          timeout 5 socat -t 2 - "UNIX-CONNECT:$rd/qmp.sock" >/dev/null 2>&1 || true
      fi
      [ -n "$pid" ] || return 0
      for _ in $(seq "$wait"); do
        kill -0 "$pid" 2>/dev/null || return 0
        sleep 1
      done
      echo "whombat-combined: $(g_ .title) didn't shut down within $wait s; stopping it" >&2
      printf '{"execute":"qmp_capabilities"}\n{"execute":"quit"}\n' |
        timeout 5 socat -t 2 - "UNIX-CONNECT:$rd/qmp.sock" >/dev/null 2>&1 || true
    }

    cleanup() {
      ip link del "$(tap_name)" 2>/dev/null || true
      rm -f "$(c .screenDir)/$g/spice.sock"
    }

    status_line() {
      local unit active result phase rd
      rd=$(run_dir)
      unit=$(g_ .unit)
      active=$(systemctl show -P ActiveState "$unit" 2>/dev/null || echo unknown)
      result=$(systemctl show -P ExecMainStatus "$unit" 2>/dev/null || echo 0)
      phase=$(cat "$rd/phase" 2>/dev/null || echo "")
      case "$active:$phase" in
        active:install | activating:install) echo "installing" ;;
        active:run) echo "running" ;;
        activating:*) echo "starting" ;;
        *:attention) echo "needs attention: check the disk and installation" ;;
        failed:*) if [ "$result" = "$attention" ]; then echo "needs attention: check the disk and installation"; else echo "stopped after a failure"; fi ;;
        *) echo "off" ;;
      esac
    }

    status() {
      local name
      for name in $(c '.guests | to_entries | sort_by(.value.vt) | .[].key'); do
        g=$name
        printf '%-14s %s (screen: Ctrl+Alt+F%s)\n' "$(g_ .title)" "$(status_line)" "$(g_ .vt)"
      done
    }

    # Each guest's unit has left starting: running, or stopped because its disk needs a person. Held for settleSec.
    assess() {
      local settle since now ok name unit active result
      settle=$(c .assessSettleSec)
      since=""
      while :; do
        ok=1
        if [ "$(c .softwareCpu)" != true ] && [ ! -c /dev/kvm ]; then ok=0; fi
        mountpoint -q "$(c .stateDir)" || ok=0
        for name in $(c '.guests | keys[]'); do
          g=$name
          unit=$(g_ .unit)
          active=$(systemctl show -P ActiveState "$unit")
          result=$(systemctl show -P ExecMainStatus "$unit")
          case "$active" in
            active) ;;
            failed) [ "$result" = "$attention" ] || ok=0 ;;
            *) ok=0 ;;
          esac
        done
        now=$(date +%s)
        if [ "$ok" = 1 ]; then
          [ -n "$since" ] || since=$now
          if [ $((now - since)) -ge "$settle" ]; then echo "combined host assessment: passed"; return 0; fi
        else
          since=""
        fi
        sleep 2
      done
    }

    cmd=''${1:-}
    shift || true
    case "$cmd" in
      prepare | run | stop | cleanup) guest_known "''${1:-}"; g=$1; "$cmd" ;;
      disk-state) guest_known "''${1:-}"; g=$1; disk_state "''${2:-}" ;;
      budget) guest_known "''${1:-}"; g=$1; shift; budget "$@" ;;
      status) status ;;
      assess) assess ;;
      *) echo "usage: whombat-combined prepare|run|stop|cleanup|disk-state|budget <guest> | status | assess" >&2; exit 2 ;;
    esac
  '';
  meta.description = "Run Whombat and Whombat Home side by side as two virtual machines on one machine";
  meta.license = lib.licenses.agpl3Only;
}
