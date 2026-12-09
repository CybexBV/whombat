# whombat-kiosk-gpu-watch: while a start of the kiosk draws with the graphics chip, whether the chip keeps working
# (NX-531). It runs as root beside whombat-kiosk.service (bound to it, so it ends with that start) and:
#
# - marks the start "ok" once Chromium's GPU process has drawn with the chip (the driver mapped) for 45 s;
# - fails the start when the kernel says the chip hung or was reset, or when Chromium stops drawing with the chip (its
#   GPU process gave up on it), or hasn't drawn with it after 3 minutes of running: `whombat-kiosk-render fail`
#   counts one failure, and the kiosk restarts, on the chip again or, once the chip is "failed", in software.
#
# A crash or a freeze is the kiosk's own stop (whombat-kiosk-render stopped) or the next start's; this sees what keeps
# running while the screen is wrong. While the console sleeps (quiet hours, nobody using it) Chromium isn't there,
# and that is no failure.
#
# The launcher writes its choice to <run>/render: "gpu <device> <key> <invocation> <driver>" (the device as the
# kernel names it in its messages, such as 0000:c4:00.0) or "software".
#
# `whombat-kiosk-gpu-watch --hung <device> <driver> <line>` only says whether a kernel line is a hang of that chip
# (checks.kiosk-render tries it with each driver's words).
run=${WHOMBAT_WATCH_RUN:-/run/whombat-kiosk}
proc=${WHOMBAT_WATCH_PROC:-/proc}
user=${WHOMBAT_WATCH_USER:-whombat-kiosk}
unit=whombat-kiosk.service

# The process a job-level hang names ("in chromium [1234]", "chromium[1234]: job timeout") is the kiosk's: speech
# uses AMD's and Intel's chips too, and its own hangs aren't the screen's.
guilty() {
  local p
  p=$(printf '%s\n' "$1" | grep -oE '\[[0-9]+\]' | tail -n 1 | tr -d '[]' || true)
  [ -n "$p" ] && [ "$(stat -c %U "$proc/$p" 2>/dev/null || true)" = "$user" ]
}

# What the kernel says when a chip hangs or is reset, for this chip's device only.
hung() {
  local device=$1 drv=$2 line=$3
  case $line in *"$device"*) ;; *) return 1 ;; esac
  # nouveau: every timeout and channel fault, as nothing else here uses NVIDIA's chip (speech is AMD's and Intel's).
  if [ "$drv" = nouveau ]; then
    case $line in
      *"job timeout"* | *"rc scheduled"* | *"fifo: fault"* | *"gsp: rc engn"* | *"mmu fault"* | *"channel "*" killed"*) return 0 ;;
    esac
  fi
  case $line in
    # The whole chip, whoever caused it: amdgpu, radeon, i915, xe.
    *"GPU reset begin"* | *"GPU lockup"* | *"Resetting chip"* | *"reset started"* | *"reset failed"* | *"wedged"*)
      return 0
      ;;
    # One job: only the kiosk's own (i915 and xe name the process).
    *"GPU HANG"* | *"Timedout job"*) guilty "$line" ;;
    *) return 1 ;;
  esac
}

if [ "${1:-}" = --hung ]; then
  hung "$2" "$3" "$4"
  exit
fi

# whombat-kiosk-render as the kiosk's user: its state belongs to it.
asKiosk() { setpriv --reuid="$user" --regid="$user" --clear-groups whombat-kiosk-render "$@"; }
invocation() { systemctl show -P InvocationID "$unit"; }
# Seconds since boot: the watcher's own intervals don't jump with the clock.
uptimeS() {
  local u
  read -r u _ <"$proc/uptime"
  echo "${u%.*}"
}

# Chromium's GPU process: 0 drawing with the chip (the driver mapped, no fallback on its command line), 1 not there
# (starting, started again after a crash, or the console asleep), 2 there without the chip. Sets gpuPid (cached while
# the process stays the kiosk's GPU process so steady checks don't scan all of /proc).
gpuPid=""
gpuProcess() {
  local cmd=""
  if [ -n "$gpuPid" ] && [ -r "$proc/$gpuPid/cmdline" ]; then
    cmd=$(tr '\0' ' ' <"$proc/$gpuPid/cmdline" 2>/dev/null) || cmd=""
    case " $cmd " in
      *"type=gpu-process"*)
        [ "$(stat -c %U "$proc/$gpuPid" 2>/dev/null || true)" = "$user" ] || cmd=""
        ;;
      *) cmd="" ;;
    esac
  fi
  if [ -z "$cmd" ]; then
    gpuPid=$(pgrep -n -u "$user" -f 'type=gpu-process' || true)
    [ -n "$gpuPid" ] || return 1
    cmd=$(tr '\0' ' ' <"$proc/$gpuPid/cmdline" 2>/dev/null) || return 1
    [ -n "$cmd" ] || return 1
  fi
  # Gone in between: not there, rather than there without the chip.
  [ -r "$proc/$gpuPid/maps" ] || return 1
  case " $cmd " in *swiftshader* | *" --disable-gpu "* | *"--use-gl=disabled"* | *" --disable-gpu-compositing "*) return 2 ;; esac
  if grep -q libgallium "$proc/$gpuPid/maps" 2>/dev/null; then return 0; fi
  [ -r "$proc/$gpuPid/maps" ] || return 1
  return 2
}
# How long the GPU process has run, in seconds (its start in clock ticks since boot, /proc/<pid>/stat field 22).
gpuAge() {
  local stat rest started f
  stat=$(cat "$proc/$gpuPid/stat" 2>/dev/null) || {
    echo 0
    return
  }
  rest=${stat##*) }
  read -r -a f <<<"$rest"
  started=${f[19]:-}
  case $started in "" | *[!0-9]*)
    echo 0
    return
    ;;
  esac
  # Linux counts it in USER_HZ, 100 a second on every architecture it runs on here.
  echo $(($(uptimeS) - started / 100))
}

inv=$(invocation)
[ -n "$inv" ] || exit 0
what="" device="" key="" rinv="" drv=""
until [ -r "$run/render" ]; do
  # Before the choice: the token, the active VT, the probe (the launcher's own limits).
  [ "$(invocation)" = "$inv" ] || exit 0
  sleep 1
done
read -r what device key rinv drv <"$run/render" || true
if [ "$what" != gpu ] || [ "$rinv" != "$inv" ] || [ -z "$device" ] || [ -z "$key" ]; then exit 0; fi
forced=$(asKiosk override || true)
echo "watching the graphics chip $device for this start of the kiosk"

fail() {
  echo "whombat-kiosk: $1"
  # Only a failure this start recorded restarts it (not a stale start's, nor one that lost the lock).
  asKiosk fail "$key" "$inv" "$1" || exit 0
  if [ "$forced" = gpu ]; then
    echo "whombat.kiosk.render=gpu keeps the chip on: no restart"
    exit 0
  fi
  # As the display's restart does: not counted against the kiosk's start limit (the text console isn't for this). A
  # stop already under way wins (try-restart, and a queued stop fails this job).
  systemctl reset-failed "$unit" || true
  systemctl --no-block --job-mode=fail try-restart "$unit" || true
  exit 0
}

# The kernel's log from this start of the kiosk on (cage may have started before this watcher), through a descriptor
# of our own: when journalctl ends, its coprocess variable goes, the descriptor reads the end and opens it again.
since=$(systemctl show -P ExecMainStartTimestamp --timestamp=unix "$unit")
since=${since#@}
case $since in "" | *[!0-9]*) since=$(($(date +%s) - 60)) ;; esac
klog=""
openKernel() {
  coproc KERNEL { exec journalctl -k -f -o short-unix --since "@$since"; }
  exec {klog}<&"${KERNEL[0]}"
}
openKernel

ok="" without=0 noDraw=0
last=$(uptimeS)
next=$last
while :; do
  # Before the chip is proven ok, check every 10 s; once ok, poll every 60 s (kernel hangs still wake read at once).
  interval=10
  [ -n "$ok" ] && interval=60
  if IFS= read -r -t "$interval" line <&"$klog"; then
    ts=${line%% *}
    ts=${ts%.*}
    case $ts in "" | *[!0-9]*) ;; *) since=$ts ;; esac
    # The kernel's own words, without the journal's time, host and "kernel:".
    if hung "$device" "$drv" "$line"; then fail "the graphics chip hung (${line#*: })"; fi
  elif [ $? -le 128 ]; then
    # journalctl ended: open it again from the last line it gave.
    exec {klog}<&-
    sleep 2
    openKernel
  fi
  now=$(uptimeS)
  [ "$now" -ge "$next" ] || continue
  # Not this start's any more (systemd stops this watcher with it; should that come late, the next start has its own).
  [ "$(invocation)" = "$inv" ] || exit 0
  elapsed=$((now - last))
  last=$now
  if [ -n "$ok" ]; then next=$((now + 60)); else next=$((now + 10)); fi
  state=0
  gpuProcess || state=$?
  case $state in
    0)
      without=0 noDraw=0
      if [ -z "$ok" ] && [ "$(gpuAge)" -ge 45 ]; then
        if asKiosk ok "$key" "$inv"; then
          ok=1
          echo "the graphics chip drew for a minute: it stays"
        fi
      fi
      ;;
    2)
      # Seen twice in a row without the chip: it gave up on it (a new one maps the driver in a second).
      without=$((without + 1))
      [ "$without" -lt 2 ] || fail "Chromium stopped drawing with the graphics chip"
      ;;
    *)
      without=0
      # Not drawing with it while Chromium runs; while the console sleeps there is no Chromium and nothing to see.
      if [ -z "$ok" ] && pgrep -u "$user" -f -- '--app=' >/dev/null; then
        noDraw=$((noDraw + elapsed))
        [ "$noDraw" -lt 180 ] || fail "Chromium never drew with the graphics chip"
      fi
      ;;
  esac
done
