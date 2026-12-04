# whombat-kiosk-render: whether the kiosk draws with the graphics chip or in software (NX-531), and what it learnt.
#
#   choose        print "gpu <card> <render node> <driver> <key> <renderer>" or "software <why>"; the launcher runs it
#                 before cage
#   ok <key> <invocation>
#                 the chip has drawn the screen for a minute in that start of the unit (INVOCATION_ID): keep using it
#   stopping  from ExecStop=: a stop someone asked for (the main process is still there), not a failure
#   stopped   from ExecStopPost=: a kiosk that failed on the chip draws in software from its next start
#
# The chip is used only when everything agrees: a real graphics chip's driver drives the displays that are connected,
# its render node is there, the drivers are installed, and whombat-gpu-probe draws with it (in a time limit) through
# a driver that is neither a software renderer nor one Chromium refuses. What happened is kept per chip, driver build
# and kernel (`key`) in the state directory: "trying" from the start until the screen ran a minute, then "ok"; a start
# that fails while "trying" (cage or Chromium gave up, or the box froze and was switched off) makes it "failed", and so
# do two failures a day apart or less once it was "ok". "failed" draws in software until the chip, its driver build or
# the kernel changes, so an update tries the chip again once.
#
# `whombat.kiosk.render=software|gpu` on the kernel's command line, or the same word in <state>/render (support writes
# it), overrides the choice: gpu still needs a chip that passes the probe, but ignores an earlier failure.
#
# The paths are variables so that checks.console can run it against made-up machines.
sysfs=${WHOMBAT_RENDER_SYSFS:-/sys}
dev=${WHOMBAT_RENDER_DEV:-/dev}
drivers=${WHOMBAT_RENDER_DRIVERS:-/run/opengl-driver}
cmdline=${WHOMBAT_RENDER_CMDLINE:-/proc/cmdline}
probe=${WHOMBAT_RENDER_PROBE:-whombat-gpu-probe}
kernel=${WHOMBAT_RENDER_KERNEL:-$(uname -r)}
state=${WHOMBAT_RENDER_STATE:-${STATE_DIRECTORY:-/var/lib/whombat-kiosk}}
now=${WHOMBAT_RENDER_NOW:-$(date +%s)}
probeSeconds=${WHOMBAT_RENDER_PROBE_SECONDS:-12}
invocation=${INVOCATION_ID:-none}

# The drivers of real graphics chips. virtio_gpu only draws with the chip when the host lends it one (virgl); the
# probe tells. Everything else (bochs, qxl, cirrus, vmwgfx, hyperv_drm, vboxvideo, ast, mgag200, the firmware's
# framebuffers) draws in software.
candidate() {
  case $1 in
    amdgpu | radeon | i915 | xe | nouveau | virtio_gpu) return 0 ;;
    *) return 1 ;;
  esac
}

software() {
  echo "software $*"
  exit 0
}

verdict() { if [ -f "$state/gpu-$1" ]; then head -c 200 "$state/gpu-$1"; fi; }
# Written whole, and on the disk before anything goes on: a box that freezes right after must find it at its next start.
setVerdict() {
  printf '%s\n' "$2" >"$state/gpu-$1.new"
  sync "$state/gpu-$1.new"
  mv -f "$state/gpu-$1.new" "$state/gpu-$1"
  sync "$state"
}

override() {
  local w=""
  [ -r "$state/render" ] && w=$(tr -dc '[:lower:]' <"$state/render")
  local args=()
  [ -r "$cmdline" ] && { read -r -a args <"$cmdline" || true; }
  for a in "${args[@]}"; do
    case $a in whombat.kiosk.render=*) w=${a#whombat.kiosk.render=} ;; esac
  done
  case $w in software | gpu) echo "$w" ;; esac
}

choose() {
  rm -f "$state/current" "$state/stop-requested"
  local force card="" boot="" cards=0 c conn drv node key out vendor renderer v
  force=$(override)
  [ "$force" = software ] && software "(turned off with whombat.kiosk.render)"

  # The card that drives the displays: the one with connected outputs, else the boot display. Displays on two cards
  # draw in software: cage on the chip uses one card, and the other's displays would stay dark.
  for c in "$sysfs"/class/drm/card[0-9]*; do
    [ -e "$c" ] || continue
    case ${c##*/} in *-*) continue ;; esac
    conn=""
    for s in "$c"/"${c##*/}"-*/status "$sysfs"/class/drm/"${c##*/}"-*/status; do
      [ -r "$s" ] && [ "$(cat "$s")" = connected ] && conn=1
    done
    if [ -n "$conn" ]; then
      card=${c##*/}
      cards=$((cards + 1))
    fi
    [ "$(cat "$c/device/boot_vga" 2>/dev/null)" = 1 ] && boot=${c##*/}
  done
  [ "$cards" -le 1 ] || software "(displays on $cards graphics chips)"
  [ -n "$card" ] || card=$boot
  [ -n "$card" ] || software "(no connected display on a graphics chip)"

  drv=$(readlink -f "$sysfs/class/drm/$card/device/driver" 2>/dev/null || true)
  drv=${drv##*/}
  candidate "$drv" || software "(the display's driver is ${drv:-unknown}, not a graphics chip's)"
  node=""
  for n in "$sysfs"/class/drm/"$card"/device/drm/renderD*; do
    [ -e "$n" ] && node=${n##*/} && break
  done
  [ -n "$node" ] || software "($card has no render node)"
  # At boot udev may not have opened the node to everyone yet (its rule makes render nodes 0666): wait 3 s for it.
  for _ in $(seq 30); do
    [ -r "$dev/dri/$node" ] && [ -w "$dev/dri/$node" ] && break
    sleep 0.1
  done
  if ! [ -r "$dev/dri/$node" ] || ! [ -w "$dev/dri/$node" ]; then software "(can't open $dev/dri/$node)"; fi
  if ! [ -e "$drivers/lib/gbm/dri_gbm.so" ] || ! [ -e "$drivers/share/glvnd/egl_vendor.d/50_mesa.json" ]; then
    software "(no graphics drivers in $drivers)"
  fi

  key=$(printf '%s %s %s %s %s %s' \
    "$(cat "$sysfs/class/drm/$card/device/vendor" 2>/dev/null)" \
    "$(cat "$sysfs/class/drm/$card/device/device" 2>/dev/null)" \
    "$(cat "$sysfs/class/drm/$card/device/revision" 2>/dev/null)" \
    "$drv" "$(readlink -f "$drivers")" "$kernel" | sha256sum | cut -c1-16)
  v=$(verdict "$key")
  if [ "$force" != gpu ]; then
    case $v in
      failed*) software "(the chip failed before: $drv, $key)" ;;
      trying*)
        setVerdict "$key" "failed $now"
        software "(the chip didn't bring the screen up last time: $drv, $key)"
        ;;
    esac
  fi

  # From here on the chip is in use: "trying" on the disk first, so a probe or a start that freezes the box is a
  # failure at the next start. A chip that was fine stays "ok" (its failures count from there).
  case $v in ok*) ;; *) setVerdict "$key" "trying $now" ;; esac

  # NVIDIA: its own OpenGL driver isn't in the image (Chromium refuses it); zink draws OpenGL through NVK (Turing and
  # newer), and on older cards the probe fails. The probe's output goes to files, so a child it leaves behind can't
  # hold this up, and a probe that ignores the time limit is killed.
  if [ "$drv" = nouveau ]; then export MESA_LOADER_DRIVER_OVERRIDE=zink; fi
  if ! MESA_SHADER_CACHE_DISABLE=1 timeout -k 3 "$probeSeconds" "$probe" "$dev/dri/$node" >"$state/probe.out" 2>"$state/probe.err" 9>&-; then
    setVerdict "$key" "failed $now"
    software "(the chip didn't draw: $drv: $(tail -n 1 "$state/probe.err" | head -c 200))"
  fi
  out=$(head -c 4096 "$state/probe.out")
  vendor=$(printf '%s' "$out" | jq -r '.vendor // ""' 2>/dev/null || true)
  renderer=$(printf '%s' "$out" | jq -r '.renderer // ""' 2>/dev/null || true)
  case "${vendor,,} ${renderer,,}" in
    *llvmpipe* | *softpipe* | *swrast* | *lavapipe* | *swiftshader*)
      setVerdict "$key" "failed $now"
      software "(only a software renderer: $renderer)"
      ;;
    nouveau*)
      setVerdict "$key" "failed $now"
      software "(Chromium refuses nouveau's own driver: $renderer)"
      ;;
    *"(nvk tu"* | *"(nvk ga"* | *"(nvk ad"* | *"(nvk gb"*) ;;
    *nvk*)
      # NVK runs on Maxwell, Pascal and Volta too, but nouveau can't raise their clocks there: slower than software.
      setVerdict "$key" "failed $now"
      software "(NVIDIA before Turing: $renderer)"
      ;;
    " ")
      setVerdict "$key" "failed $now"
      software "(the probe didn't name the driver)"
      ;;
  esac
  printf '%s %s\n' "$key" "$invocation" >"$state/current"
  echo "gpu $card $node $drv $key $renderer"
}

# One at a time: a choice, an ok and the end of a stop never interleave. Never for long: a choice that can't have the
# lock draws in software, the rest give up. (`stopping` only leaves a file, and must be quick: the stop has 5 s.)
mkdir -p "$state"
case ${1:-} in
  choose | ok | stopped)
    exec 9>"$state/lock"
    if ! flock -w 20 9; then
      [ "$1" = choose ] && software "(another choice is still running)"
      exit 0
    fi
    ;;
esac

case ${1:-} in
  choose) choose ;;
  ok)
    # Only the start that is still running on the chip: a sleeper that outlived its kiosk (the session's processes
    # may stay) names another start of the unit and changes nothing.
    [ -n "${2:-}" ] && [ "$(cat "$state/current" 2>/dev/null)" = "${2:-} ${3:-}" ] || exit 0
    case $(verdict "$2") in trying*) setVerdict "$2" ok ;; esac
    ;;
  stopping)
    # ExecStop= runs after a requested stop and after the main process exited by itself; systemd unsets MAINPID in
    # the second case. This runs before anything is killed, so the main process is still there for a requested stop.
    [ -n "${MAINPID:-}" ] && : >"$state/stop-requested"
    exit 0
    ;;
  stopped)
    # Only this start's: one left from before the box was switched off isn't (its "trying" must stay for the next
    # choice to see).
    key="" inv=""
    if [ -f "$state/current" ]; then read -r key inv <"$state/current" || true; fi
    [ -n "$key" ] && [ "$inv" = "$invocation" ] || exit 0
    # Only a stop someone asked for is clean: a kiosk that ended by itself, even with 0, didn't keep the screen.
    clean=""
    [ -e "$state/stop-requested" ] && clean=1
    rm -f "$state/current" "$state/stop-requested"
    v=$(verdict "$key")
    if [ -n "$clean" ]; then
      # Stopped before the chip proved itself: the next start tries it again.
      case $v in trying*) rm -f "$state/gpu-$key" ;; esac
      exit 0
    fi
    case $v in
      trying*) setVerdict "$key" "failed $now" ;;
      "ok "*)
        if [ $((now - ${v#ok })) -lt 86400 ] 2>/dev/null; then setVerdict "$key" "failed $now"; else setVerdict "$key" "ok $now"; fi
        ;;
      ok) setVerdict "$key" "ok $now" ;;
    esac
    echo "whombat-kiosk: the kiosk stopped on the graphics chip (${SERVICE_RESULT:-?}); it is now: $(verdict "$key")" >&2
    ;;
  *)
    echo "usage: whombat-kiosk-render choose | ok <key> <invocation> | stopping | stopped" >&2
    exit 2
    ;;
esac
