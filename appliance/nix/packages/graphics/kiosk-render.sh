# whombat-kiosk-render: whether the kiosk draws with the graphics chip or in software (NX-531), and what it learnt.
#
#   choose        print "gpu <card> <render node> <driver> <key> <renderer>" or "software <why>"; the launcher runs it
#                 before cage
#   ok <key> <invocation>
#                 the chip has drawn the screen for a minute in that start of the unit (INVOCATION_ID): keep using it
#   fail <key> <invocation> <why>
#                 whombat-kiosk-gpu-watch saw that start's chip hang, or Chromium stop drawing with it: one failure
#                 (exits 0 only when it counted it)
#   override      print the override (software, gpu or nothing)
#   abandon       the launcher gave up on a choice that took too long: that start's chip failed
#   stopping      from ExecStop=: a stop someone asked for (the main process is still there), not a failure; it names
#                 the start it belongs to
#   stopped       from ExecStopPost=: a kiosk that failed on the chip draws in software from its next start (a stop
#                 someone asked for, or WHOMBAT_RENDER_SYSTEM_STOPPING=1 while the box shuts down, is clean)
#
# The chip is used only when everything agrees: a real graphics chip's driver drives the displays that are connected,
# its render node is there, the drivers are installed, and whombat-gpu-probe draws with it (in a time limit) through
# a driver that is neither a software renderer nor one Chromium refuses. What happened is kept per chip, driver build
# and kernel (`key`) in the state directory: the chip's verdict ("trying" until the screen ran a minute, then "ok";
# "failed") and `current`, the start on the chip under way ("<key> <invocation>", with " ok" once it ran a minute),
# both written to the disk before the probe opens the chip. A start that fails before its minute (cage or Chromium gave
# up or ended by themselves, the probe failed or hung) makes the chip "failed"; so does a `current` without " ok"
# found at the next start (that start froze the box and it was switched off), whatever the verdict was. Once the chip
# was "ok", a start that ends by itself or is found with " ok" at the next start (it froze later) is one failure, and
# two failures a day apart or less make it "failed". "failed" draws in software until the chip, its driver build or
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
setFile() {
  printf '%s\n' "$2" >"$state/$1.new"
  sync "$state/$1.new"
  mv -f "$state/$1.new" "$state/$1"
  sync "$state"
}
setVerdict() { setFile "gpu-$1" "$2"; }
# The start on the chip under way: key, invocation, and "ok" once it ran a minute.
readCurrent() {
  ckey="" cinv="" cok=""
  if [ -f "$state/current" ]; then read -r ckey cinv cok <"$state/current" || true; fi
}

# One failure of a start on the chip: "trying" fails at once, "ok" at the second failure within a day.
countFailure() {
  local v t
  v=$(verdict "$1")
  case $v in
    trying*) setVerdict "$1" "failed $now" ;;
    "ok "*)
      t=${v#ok }
      case $t in "" | *[!0-9]*) t=0 ;; esac
      # A clock that went back can't tell: that failure counts as the first.
      if [ "$now" -ge "$t" ] && [ $((now - t)) -lt 86400 ]; then setVerdict "$1" "failed $now"; else setVerdict "$1" "ok $now"; fi
      ;;
    ok) setVerdict "$1" "ok $now" ;;
  esac
}

# Whether this start was asked to stop (ExecStop= names the start it belongs to).
stopRequested() { [ -f "$state/stop-requested" ] && [ "$(head -c 200 "$state/stop-requested")" = "$invocation" ]; }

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
  # A start on the chip that was neither stopped nor seen to end: it froze the box and was switched off. Before its
  # minute the chip is off at once; after it, it counts as one failure.
  readCurrent
  if [ -n "$ckey" ] && [ "$cinv" != "$invocation" ]; then
    if [ "$cok" = ok ]; then
      countFailure "$ckey"
      echo "whombat-kiosk: the last start on the graphics chip froze after it ran; it is now: $(verdict "$ckey")" >&2
    else
      setVerdict "$ckey" "failed $now"
      echo "whombat-kiosk: the last start on the graphics chip never finished; the chip is off ($ckey)" >&2
    fi
  fi
  rm -f "$state/current"
  # A stop of another start is stale; this start's own (a stop while it chooses) must stay for `stopped`.
  stopRequested || rm -f "$state/stop-requested"
  # The machine is looked at without the lock (it may wait for udev); what is kept is decided under it again below.
  flock -u 9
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

  flock -w 5 9 || software "(another choice is still running)"
  stopRequested && software "(the kiosk is stopping)"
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

  # From here on the chip is in use: the start and "trying" on the disk first, so a probe or a start that freezes the
  # box is a failure at the next start. A chip that was fine stays "ok" (its failures count from there). The start
  # comes first: a choice killed between the two leaves a start its stop can clear, never a "trying" nobody owns. The
  # lock is free while the probe runs: a stop meanwhile ends this start, and the choice then changes nothing.
  setFile current "$key $invocation"
  case $v in ok*) ;; *) setVerdict "$key" "trying $now" ;; esac
  flock -u 9

  # NVIDIA: its own OpenGL driver isn't in the image (Chromium refuses it); zink draws OpenGL through NVK (Turing and
  # newer), and on older cards the probe fails. The probe's output goes to files, so a child it leaves behind can't
  # hold this up, and a probe that ignores the time limit is killed. In the choice's process group (--foreground), so
  # the launcher's TERM at a stop reaches it too.
  if [ "$drv" = nouveau ]; then
    export MESA_LOADER_DRIVER_OVERRIDE=zink VK_DRIVER_FILES="$drivers/share/vulkan/icd.d/nouveau_icd.x86_64.json"
  fi
  local ok=1
  MESA_SHADER_CACHE_DISABLE=1 timeout --foreground -k 3 "$probeSeconds" "$probe" "$dev/dri/$node" >"$state/probe.out" \
    2>"$state/probe.err" 9>&- || ok=""
  if ! flock -w 5 9; then
    # Something else holds the lock: leave no trace of this try, so the next start tries the chip again.
    readCurrent
    if [ "$ckey $cinv" = "$key $invocation" ]; then
      rm -f "$state/current"
      if [ -n "$v" ]; then setVerdict "$key" "$v"; else rm -f "$state/gpu-$key"; fi
      sync "$state"
    fi
    software "(the probe's answer came too late)"
  fi
  readCurrent
  [ "$ckey $cinv" = "$key $invocation" ] || software "(the kiosk stopped while the chip was tried)"
  if [ -z "$ok" ]; then
    failChip "$key"
    software "(the chip didn't draw: $drv: $(tail -n 1 "$state/probe.err" | head -c 200))"
  fi
  out=$(head -c 4096 "$state/probe.out")
  vendor=$(printf '%s' "$out" | jq -r '.vendor // ""' 2>/dev/null || true)
  renderer=$(printf '%s' "$out" | jq -r '.renderer // ""' 2>/dev/null || true)
  if [ -z "$renderer" ]; then
    failChip "$key"
    software "(the probe didn't name the driver)"
  fi
  case "${vendor,,} ${renderer,,}" in
    *llvmpipe* | *softpipe* | *swrast* | *lavapipe* | *swiftshader*)
      failChip "$key"
      software "(only a software renderer: $renderer)"
      ;;
  esac
  # NVIDIA only through NVK on Turing or newer (TU, GA, AD, GB): Chromium refuses nouveau's own OpenGL driver, and
  # NVK on Maxwell, Pascal and Volta runs without the card's clocks, slower than software.
  if [ "$drv" = nouveau ]; then
    case ${renderer,,} in
      *"(nvk tu"* | *"(nvk ga"* | *"(nvk ad"* | *"(nvk gb"*) ;;
      *nvk*)
        failChip "$key"
        software "(NVIDIA before Turing: $renderer)"
        ;;
      *)
        failChip "$key"
        software "(NVIDIA without NVK: $vendor $renderer)"
        ;;
    esac
  fi
  echo "gpu $card $node $drv $key $renderer"
}

# This start's chip failed before it was used: "failed", and no start under way.
failChip() {
  setVerdict "$1" "failed $now"
  rm -f "$state/current"
  sync "$state"
}

# One at a time: a choice, an ok and the end of a stop never interleave. Never for long: a choice that can't have the
# lock draws in software, the rest give up. (`stopping` only leaves a file, and the stop has 5 s.)
mkdir -p "$state"
case ${1:-} in
  choose | ok | fail | abandon | stopped)
    exec 9>"$state/lock"
    wait=3
    [ "$1" = choose ] && wait=10
    if ! flock -w "$wait" 9; then
      [ "$1" = choose ] && software "(another choice is still running)"
      exit 4
    fi
    ;;
esac

case ${1:-} in
  choose) choose ;;
  ok)
    # Only the start that is still running on the chip: a watcher of an earlier start changes nothing.
    readCurrent
    [ -n "${2:-}" ] && [ "$ckey $cinv" = "${2:-} ${3:-}" ] || exit 0
    case $(verdict "$2") in trying*) setVerdict "$2" ok ;; esac
    setFile current "$ckey $cinv ok"
    ;;
  fail)
    # The watcher restarts the kiosk next; the start is over first (on the disk), so neither that stop nor a TERM in
    # the middle of this counts the same failure twice.
    readCurrent
    [ -n "${2:-}" ] && [ "$ckey $cinv" = "${2:-} ${3:-}" ] || exit 3
    rm -f "$state/current"
    sync "$state"
    countFailure "$2"
    echo "whombat-kiosk: ${4:-the graphics chip failed}; it is now: $(verdict "$2")" >&2
    ;;
  override) override ;;
  abandon)
    readCurrent
    [ -n "$ckey" ] && [ "$cinv" = "$invocation" ] && [ "$cok" != ok ] || exit 0
    failChip "$ckey"
    echo "whombat-kiosk: the choice on the graphics chip took too long; the chip is off ($ckey)" >&2
    ;;
  stopping)
    # ExecStop= runs after a requested stop and after the main process exited by itself; systemd unsets MAINPID in
    # the second case. This runs before anything is killed, so the main process is still there for a requested stop.
    if [ -n "${MAINPID:-}" ]; then printf '%s' "$invocation" >"$state/stop-requested"; fi
    exit 0
    ;;
  stopped)
    # Only this start's: one left from before the box was switched off isn't (its "trying" must stay for the next
    # choice to see).
    readCurrent
    key=$ckey
    if [ -z "$key" ] || [ "$cinv" != "$invocation" ]; then
      # This start never used the chip: its stop note is done with.
      if stopRequested; then rm -f "$state/stop-requested"; fi
      exit 0
    fi
    # Only a stop someone asked for is clean: a kiosk that ended by itself, even with 0, didn't keep the screen.
    clean=""
    stopRequested && clean=1
    # The box shutting down (the launcher's wrapper asks systemd): its session ended before ExecStop= could tell.
    if [ "${WHOMBAT_RENDER_SYSTEM_STOPPING:-}" = 1 ]; then clean=1; fi
    rm -f "$state/current" "$state/stop-requested"
    if [ -n "$clean" ]; then
      # Stopped before the chip proved itself: the next start tries it again.
      case $(verdict "$key") in trying*) rm -f "$state/gpu-$key" ;; esac
      exit 0
    fi
    countFailure "$key"
    echo "whombat-kiosk: the kiosk stopped on the graphics chip (${SERVICE_RESULT:-?}); it is now: $(verdict "$key")" >&2
    ;;
  *)
    echo "usage: whombat-kiosk-render choose | ok <key> <invocation> | fail <key> <invocation> <why> | override | abandon | stopping | stopped" >&2
    exit 2
    ;;
esac
