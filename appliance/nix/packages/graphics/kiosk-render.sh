# whombat-kiosk-render: whether the kiosk draws with the graphics chip or in software (NX-531), and what it learnt.
#
#   choose    print "gpu <card> <render node> <driver> <key>" or "software <why>"; the launcher runs it before cage
#   ok <key>  the chip has drawn the screen for a minute: keep using it
#   stopping  from ExecStop=: a stop someone asked for (the main process is still there), not a failure
#   stopped   from ExecStopPost=: a kiosk that failed on the chip draws in software from its next start
#
# The chip is used only when everything agrees: a real graphics chip's driver drives the display that is connected,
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
setVerdict() { printf '%s\n' "$2" >"$state/gpu-$1.new" && mv -f "$state/gpu-$1.new" "$state/gpu-$1"; }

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
  mkdir -p "$state"
  rm -f "$state/current" "$state/stop-requested"
  local force card="" boot="" c conn drv node key out vendor renderer v
  force=$(override)
  [ "$force" = software ] && software "(turned off with whombat.kiosk.render)"

  # The card that drives the display: one with a connected output (the boot display first), else the boot display.
  for c in "$sysfs"/class/drm/card[0-9]*; do
    [ -e "$c" ] || continue
    case ${c##*/} in *-*) continue ;; esac
    conn=""
    for s in "$c"/"${c##*/}"-*/status "$sysfs"/class/drm/"${c##*/}"-*/status; do
      [ -r "$s" ] && [ "$(cat "$s")" = connected ] && conn=1
    done
    if [ -n "$conn" ]; then
      if [ "$(cat "$c/device/boot_vga" 2>/dev/null)" = 1 ] || [ -z "$card" ]; then card=${c##*/}; fi
    fi
    [ "$(cat "$c/device/boot_vga" 2>/dev/null)" = 1 ] && boot=${c##*/}
  done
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

  # NVIDIA: its own OpenGL driver isn't in the image (Chromium refuses it); zink draws OpenGL through NVK (Turing and
  # newer), and on older cards the probe fails.
  if [ "$drv" = nouveau ]; then export MESA_LOADER_DRIVER_OVERRIDE=zink; fi
  if ! out=$(timeout 15 "$probe" "$dev/dri/$node" 2>"$state/probe.err"); then
    setVerdict "$key" "failed $now"
    software "(the chip didn't draw: $drv: $(tail -n 1 "$state/probe.err" | head -c 200))"
  fi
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
    " ")
      setVerdict "$key" "failed $now"
      software "(the probe didn't name the driver)"
      ;;
  esac
  case $v in ok*) ;; *) setVerdict "$key" "trying $now" ;; esac
  printf '%s\n' "$key" >"$state/current"
  echo "gpu $card $node $drv $key $renderer"
}

case ${1:-} in
  choose) choose ;;
  ok)
    # Only the start that is still running on the chip (a sleeper that outlived its kiosk changes nothing).
    key=${2:-}
    [ -n "$key" ] && [ "$(cat "$state/current" 2>/dev/null)" = "$key" ] || exit 0
    case $(verdict "$key") in trying*) setVerdict "$key" ok ;; esac
    ;;
  stopping)
    # ExecStop= runs after a requested stop and after the main process exited by itself; systemd unsets MAINPID in
    # the second case.
    [ -n "${MAINPID:-}" ] && : >"$state/stop-requested"
    exit 0
    ;;
  stopped)
    key=$(cat "$state/current" 2>/dev/null || true)
    [ -n "$key" ] || exit 0
    clean=""
    [ -e "$state/stop-requested" ] || [ "${SERVICE_RESULT:-}" = success ] && clean=1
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
    echo "usage: whombat-kiosk-render choose | ok <key> | stopping | stopped" >&2
    exit 2
    ;;
esac
