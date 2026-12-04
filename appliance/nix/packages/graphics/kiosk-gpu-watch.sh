# whombat-kiosk-gpu-watch: while a start of the kiosk draws with the graphics chip, whether the chip keeps working
# (NX-531). It runs as root beside whombat-kiosk.service (bound to it, so it ends with that start) and:
#
# - marks the start "ok" once Chromium has drawn with the chip for a minute (its GPU process has the driver loaded);
# - fails the start when the kernel says the chip hung or was reset, or when Chromium stops drawing with the chip (its
#   GPU process gave up on it, or never used it): `whombat-kiosk-render fail` counts one failure, and the kiosk
#   restarts, on the chip again or, once the chip is "failed", in software.
#
# A crash or a freeze is the kiosk's own stop (whombat-kiosk-render stopped) or the next start's; this sees what keeps
# running while the screen is wrong.
#
# The launcher writes its choice to <run>/render: "gpu <device> <key> <invocation>" (the device as the kernel names it
# in its messages, such as 0000:c4:00.0) or "software".
run=${WHOMBAT_WATCH_RUN:-/run/whombat-kiosk}
user=${WHOMBAT_WATCH_USER:-whombat-kiosk}
unit=whombat-kiosk.service

# whombat-kiosk-render as the kiosk's user: its state belongs to it.
asKiosk() { setpriv --reuid="$user" --regid="$user" --clear-groups whombat-kiosk-render "$@"; }
invocation() { systemctl show -P InvocationID "$unit"; }

inv=$(invocation)
[ -n "$inv" ] || exit 0
what="" device="" key="" rinv=""
until [ -r "$run/render" ]; do
  # Before the choice: the token, the active VT, the probe (the launcher's own limits).
  [ "$(invocation)" = "$inv" ] || exit 0
  sleep 2
done
read -r what device key rinv <"$run/render" || true
if [ "$what" != gpu ] || [ "$rinv" != "$inv" ] || [ -z "$device" ] || [ -z "$key" ]; then exit 0; fi
echo "watching the graphics chip $device for this start of the kiosk"

fail() {
  echo "whombat-kiosk: $1"
  asKiosk fail "$key" "$inv" "$1" || true
  # As the display's restart does: not counted against the kiosk's start limit (the text console isn't for this).
  systemctl reset-failed "$unit" || true
  systemctl --no-block restart "$unit"
  exit 0
}

# What the kernel says when a chip hangs or is reset, per driver, for this chip's device only.
hung() {
  case $1 in *"$device"*) ;; *) return 1 ;; esac
  case $1 in
    # amdgpu, radeon
    *"GPU reset begin"* | *"ring "*" timeout"* | *"GPU lockup"* | *"stalled for more than"*) return 0 ;;
    # i915, xe
    *"GPU HANG"* | *"Resetting chip"* | *"Resetting "*" for "* | *"Timedout job"* | *"Engine reset"*) return 0 ;;
    # nouveau
    *"rc scheduled"* | *"fifo: fault"* | *"gsp: rc engn"* | *"mmu fault"*) return 0 ;;
  esac
  return 1
}

# Chromium's GPU process: 0 drawing with the chip (the driver mapped, no fallback on its command line), 1 not there
# (starting, or started again after a crash), 2 there without the chip.
gpuProcess() {
  local p cmd
  p=$(pgrep -u "$user" -f 'type=gpu-process' | head -n 1)
  [ -n "$p" ] || return 1
  cmd=$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null) || return 1
  [ -n "$cmd" ] || return 1
  case " $cmd " in *swiftshader* | *" --disable-gpu "* | *"--use-gl=disabled"* | *" --disable-gpu-compositing "*) return 2 ;; esac
  grep -q 'libgallium' "/proc/$p/maps" 2>/dev/null || return 2
  return 0
}

coproc KERNEL { exec journalctl -k -f -n 0 -o cat; }
start=$(date +%s)
next=$((start + 60))
ok="" without=0
while :; do
  if IFS= read -r -t 10 line <&"${KERNEL[0]}"; then
    if hung "$line"; then fail "the graphics chip hung (${line:0:200})"; fi
  elif [ $? -le 128 ]; then
    # The kernel's log ended (journalctl gone): keep watching Chromium.
    sleep 10
  fi
  now=$(date +%s)
  [ "$now" -ge "$next" ] || continue
  # A GPU process seen without the chip twice in a row has given up on it (a new one maps the driver in a second).
  state=0
  gpuProcess || state=$?
  case $state in
    0)
      without=0
      if [ -z "$ok" ]; then
        asKiosk ok "$key" "$inv" || true
        ok=1
        echo "the graphics chip drew for a minute: it stays"
      fi
      ;;
    2)
      without=$((without + 1))
      [ "$without" -lt 2 ] || fail "Chromium stopped drawing with the graphics chip"
      ;;
    *)
      without=0
      if [ -z "$ok" ] && [ "$now" -ge $((start + 180)) ]; then fail "Chromium never drew with the graphics chip"; fi
      ;;
  esac
  if [ -n "$ok" ]; then next=$((now + 30)); else next=$((now + 10)); fi
done
