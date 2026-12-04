# whombat-kiosk-render against made-up machines (NX-531): which display card it picks, when it draws with the chip and
# when in software, and what it remembers after a start fails. Sysfs, /dev, the drivers and the probe are stand-ins in
# the build sandbox. `nix build .#checks.x86_64-linux.kiosk-render`.
{
  runCommand,
  writeShellScript,
  util-linux,
  renderTool,
  gpuWatch,
}:
let
  # The probe: what FAKE_PROBE says ("fail", "hang" or the JSON it prints); it notes the driver override it saw and
  # the chip's verdict while it ran.
  probe = writeShellScript "fake-gpu-probe" ''
    printf '%s\n' "''${MESA_LOADER_DRIVER_OVERRIDE:-}" > "$FAKE_SEEN"
    printf '%s\n' "''${VK_DRIVER_FILES:-}" > "$FAKE_SEEN.vk"
    cat "$WHOMBAT_RENDER_STATE"/gpu-* > "$FAKE_SEEN.verdict" 2>/dev/null || true
    case $FAKE_PROBE in
      fail) echo "whombat-gpu-probe: no GBM device (no driver for this chip)" >&2; exit 1 ;;
      hang) trap "" TERM; echo "stuck" >&2; sleep 30 & wait; sleep 30 ;;
      slow) sleep 3; printf '%s\n' "$FAKE_SLOW" ;;
      *) printf '%s\n' "$FAKE_PROBE" ;;
    esac
  '';
in
runCommand "kiosk-render-check" { } ''
  set -euo pipefail
  render=${renderTool}/bin/whombat-kiosk-render
  amd='{"vendor":"AMD","renderer":"AMD Radeon 8050S Graphics (radeonsi, gfx1151, ACO, DRM 3.64, 7.2.7)","version":"OpenGL ES 3.2 Mesa 26.1.8"}'

  # A machine: card<N> with a driver, its outputs (name=connected|disconnected), whether it is the boot display, and
  # a render node.
  fresh() {
    root=$(mktemp -d)
    export WHOMBAT_RENDER_SYSFS=$root/sys WHOMBAT_RENDER_DEV=$root/dev WHOMBAT_RENDER_DRIVERS=$root/drivers
    export WHOMBAT_RENDER_CMDLINE=$root/cmdline WHOMBAT_RENDER_STATE=$root/state WHOMBAT_RENDER_PROBE=${probe}
    export WHOMBAT_RENDER_KERNEL=7.2.7 WHOMBAT_RENDER_NOW=1000000 FAKE_SEEN=$root/seen FAKE_PROBE=$amd
    export WHOMBAT_RENDER_PROBE_SECONDS=2
    mkdir -p $root/sys/class/drm $root/dev/dri $root/drivers/lib/gbm $root/drivers/share/glvnd/egl_vendor.d
    touch $root/drivers/lib/gbm/dri_gbm.so $root/drivers/share/glvnd/egl_vendor.d/50_mesa.json
    echo "BOOT_IMAGE=/boot/kernel quiet" > $root/cmdline
  }
  card() {
    local n=$1 drv=$2 boot=$3 node=$4 vendor=$5
    shift 5
    local d=$WHOMBAT_RENDER_SYSFS/class/drm/card$n
    mkdir -p $d/device $WHOMBAT_RENDER_SYSFS/drivers/$drv
    ln -s $WHOMBAT_RENDER_SYSFS/drivers/$drv $d/device/driver
    echo "$vendor" > $d/device/vendor; echo 0x1586 > $d/device/device; echo 0xc1 > $d/device/revision
    echo "$boot" > $d/device/boot_vga
    if [ "$node" != - ]; then
      mkdir -p $d/device/drm/$node; touch $WHOMBAT_RENDER_DEV/dri/$node; chmod 666 $WHOMBAT_RENDER_DEV/dri/$node
    fi
    for o in "$@"; do
      mkdir -p $WHOMBAT_RENDER_SYSFS/class/drm/card$n-''${o%%=*}
      echo "''${o#*=}" > $WHOMBAT_RENDER_SYSFS/class/drm/card$n-''${o%%=*}/status
    done
  }
  expect() {
    local got
    got=$($render choose)
    case $got in
      $1) echo "ok: $got" ;;
      *) echo "FAIL: wanted $1, got: $got"; exit 1 ;;
    esac
  }
  verdict() { cat $WHOMBAT_RENDER_STATE/gpu-* 2>/dev/null | head -1; }
  want_verdict() {
    case "$(verdict)" in
      $1) ;;
      *) echo "FAIL: the chip's verdict is '$(verdict)', not $1"; exit 1 ;;
    esac
  }

  echo "== Home: AMD on the internal panel"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected HDMI-A-1=disconnected
  expect "gpu card1 renderD128 amdgpu * AMD Radeon 8050S Graphics (radeonsi*"
  want_verdict "trying *"
  [ -z "$(cat $FAKE_SEEN)" ]
  # "trying" was on the disk before the probe opened the chip.
  grep -q '^trying ' $FAKE_SEEN.verdict
  read -r key inv < $WHOMBAT_RENDER_STATE/current
  [ "$inv" = none ]
  $render ok wrongkey none; want_verdict "trying *"
  $render ok "$key" none; want_verdict ok
  # A requested stop (MAINPID still set when ExecStop= runs) is no failure.
  MAINPID=42 $render stopping; SERVICE_RESULT=exit-code $render stopped; want_verdict ok
  expect "gpu card1 renderD128 amdgpu *"
  # One failure once it was fine: still the chip; a second within a day: software.
  SERVICE_RESULT=exit-code $render stopped; want_verdict "ok 1000000"
  expect "gpu card1 *"
  WHOMBAT_RENDER_NOW=1050000 SERVICE_RESULT=core-dump $render stopped; want_verdict "failed *"
  expect "software (the chip failed before*"
  [ ! -e $WHOMBAT_RENDER_STATE/current ]
  # Software stays software: a stop then changes nothing.
  SERVICE_RESULT=exit-code $render stopped; want_verdict "failed *"
  # An update of the drivers tries the chip again.
  mv $root/drivers $root/drivers2; export WHOMBAT_RENDER_DRIVERS=$root/drivers2
  expect "gpu card1 renderD128 amdgpu *"

  echo "== a start that fails on the chip before it proved itself: software from the next start"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"
  SERVICE_RESULT=exit-code $render stopped; want_verdict "failed *"
  expect "software (the chip failed before*"

  echo "== an old start's timer can't approve a new start"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=first expect "gpu card1 *"
  INVOCATION_ID=first MAINPID=42 $render stopping; INVOCATION_ID=first $render stopped
  INVOCATION_ID=second expect "gpu card1 *"
  $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" first; want_verdict "trying *"
  $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" second; want_verdict ok

  echo "== a start's leftover from before a power cut: a stop before the next choice keeps its \"trying\""
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=lastboot expect "gpu card1 *"
  INVOCATION_ID=thisboot MAINPID=42 $render stopping; INVOCATION_ID=thisboot $render stopped
  want_verdict "trying *"
  [ ! -e $WHOMBAT_RENDER_STATE/stop-requested ]
  INVOCATION_ID=thisboot expect "software (the chip failed before*"

  echo "== a chip that was fine, then a start that froze the box: off"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a expect "gpu card1 *"; $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" a; want_verdict ok
  INVOCATION_ID=a MAINPID=1 $render stopping; INVOCATION_ID=a $render stopped
  INVOCATION_ID=b expect "gpu card1 *"
  INVOCATION_ID=c expect "software (the chip failed before*"
  echo "== a chip that ran its minute, then the box froze: one failure; a second within a day: off"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a expect "gpu card1 *"; $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" a
  INVOCATION_ID=b expect "gpu card1 *"; want_verdict "ok 1000000"
  $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" b
  WHOMBAT_RENDER_NOW=1050000 INVOCATION_ID=c expect "software (the chip failed before*"
  want_verdict "failed 1050000"

  echo "== the watcher: a hang once the chip was fine is one failure, a second within a day turns it off"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a expect "gpu card1 *"
  key=$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)
  $render ok "$key" a
  $render fail "$key" a "the graphics chip hung"; want_verdict "ok 1000000"
  [ ! -e $WHOMBAT_RENDER_STATE/current ]
  # The restart that follows counts nothing again.
  INVOCATION_ID=a MAINPID=1 $render stopping; INVOCATION_ID=a $render stopped; want_verdict "ok 1000000"
  INVOCATION_ID=b expect "gpu card1 *"
  # An earlier start's watcher changes nothing.
  if $render fail "$key" a "the graphics chip hung"; then echo "FAIL: a stale start's failure counted"; exit 1; fi
  want_verdict "ok 1000000"
  WHOMBAT_RENDER_NOW=1050000 $render fail "$key" b "Chromium stopped drawing with the graphics chip"
  want_verdict "failed 1050000"
  INVOCATION_ID=c expect "software (the chip failed before*"

  echo "== the watcher: a chip still trying that hangs is off at once"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a expect "gpu card1 *"
  $render fail "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" a "Chromium never drew with the graphics chip"
  want_verdict "failed *"

  echo "== the box shutting down: clean, even when the session ended before ExecStop= saw a main process"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a expect "gpu card1 *"
  $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" a
  INVOCATION_ID=a $render stopping
  INVOCATION_ID=a WHOMBAT_RENDER_SYSTEM_STOPPING=1 SERVICE_RESULT=success $render stopped; want_verdict ok
  [ ! -e $WHOMBAT_RENDER_STATE/current ]

  echo "== the watcher's kernel words, per driver, for its own chip only"
  watch=${gpuWatch}/bin/whombat-kiosk-gpu-watch
  export WHOMBAT_WATCH_PROC=$root/proc WHOMBAT_WATCH_USER=$(id -un)
  # A made-up /proc: 1234 is the kiosk's (this user's), 999 isn't there (speech's, as far as this can tell).
  mkdir -p $root/proc/1234
  hang() { $watch --hung "$1" "$2" "$3" || { echo "FAIL: not a hang of $1: $3"; exit 1; }; }
  nohang() { if $watch --hung "$1" "$2" "$3"; then echo "FAIL: a hang of $1: $3"; exit 1; fi; }
  k="1796413601.123456 whombat kernel:"
  hang 0000:c4:00.0 amdgpu "$k amdgpu 0000:c4:00.0: amdgpu: GPU reset begin!"
  nohang 0000:c4:00.0 amdgpu "$k amdgpu 0000:c5:00.0: amdgpu: GPU reset begin!"
  nohang 0000:c4:00.0 amdgpu "$k amdgpu 0000:c4:00.0: amdgpu: ring gfx_0.0.0 timeout, but soft recovered"
  hang 0000:01:00.0 radeon "$k radeon 0000:01:00.0: GPU lockup (current fence id 0x00000000000a1b2c last fence id 0x00000000000a1b2d on ring 0)"
  hang 0000:00:02.0 i915 "$k i915 0000:00:02.0: [drm] Resetting chip for stopped heartbeat on rcs0"
  hang 0000:00:02.0 i915 "$k i915 0000:00:02.0: [drm] GPU HANG: ecode 12:1:85dffffb, in chromium [1234]"
  nohang 0000:00:02.0 i915 "$k i915 0000:00:02.0: [drm] GPU HANG: ecode 12:1:85dffffb, in whisper-server [999]"
  hang 0000:00:02.0 xe "$k xe 0000:00:02.0: [drm] GT0: Timedout job: seqno=4242, lrc_seqno=4242, guc_id=2, flags=0x0 in chromium [1234]"
  nohang 0000:00:02.0 xe "$k xe 0000:00:02.0: [drm] GT0: Timedout job: seqno=4242, lrc_seqno=4242, guc_id=2, flags=0x0 in whisper-server [999]"
  hang 0000:00:02.0 xe "$k xe 0000:00:02.0: [drm] GT0: reset started"
  hang 0000:00:02.0 xe "$k xe 0000:00:02.0: [drm] CRITICAL: Xe has declared device 0000:00:02.0 as wedged."
  hang 0000:01:00.0 nouveau "$k nouveau 0000:01:00.0: chromium[1234]: job timeout, channel 3 killed!"
  hang 0000:01:00.0 nouveau "$k nouveau 0000:01:00.0: fifo: fault 00 [VIRT_READ] at 0000000000a1b000 engine 40 [gr] client 13 [GPC0/PE_0] reason 02 [PTE] on channel 3"
  nohang 0000:01:00.0 amdgpu "$k amdgpu 0000:01:00.0: amdgpu: [gfxhub] page fault (src_id:0 ring:24 vmid:3 pasid:32771)"
  echo "ok: the watcher's kernel words"

  echo "== a stop flag another start left: not this start's stop"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a MAINPID=1 $render stopping; INVOCATION_ID=a $render stopped
  INVOCATION_ID=b expect "gpu card1 *"
  [ ! -e $WHOMBAT_RENDER_STATE/stop-requested ]
  printf a > $WHOMBAT_RENDER_STATE/stop-requested
  INVOCATION_ID=b SERVICE_RESULT=signal $render stopped; want_verdict "failed *"

  echo "== a stop while the chip is being chosen: no try, no verdict"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  INVOCATION_ID=a MAINPID=1 $render stopping
  INVOCATION_ID=a expect "software (the kiosk is stopping)"
  [ -z "$(verdict)" ] && [ ! -e $WHOMBAT_RENDER_STATE/current ]

  echo "== the probe's answer can't have the lock: no trace of the try"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  FAKE_SLOW=$amd FAKE_PROBE=slow WHOMBAT_RENDER_PROBE_SECONDS=6 INVOCATION_ID=a $render choose > $root/choice &
  chooser=$!
  sleep 1
  ${util-linux}/bin/flock $WHOMBAT_RENDER_STATE/lock sleep 10 &
  holder=$!
  wait $chooser
  grep -q "software (the probe's answer came too late)" $root/choice
  [ -z "$(verdict)" ] && [ ! -e $WHOMBAT_RENDER_STATE/current ]
  kill $holder; wait $holder || true

  echo "== a stop while the probe runs: no verdict, and the choice changes nothing after"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  FAKE_SLOW=$amd FAKE_PROBE=slow INVOCATION_ID=a $render choose > $root/choice &
  chooser=$!
  sleep 1
  INVOCATION_ID=a MAINPID=1 $render stopping; INVOCATION_ID=a $render stopped
  wait $chooser
  grep -q "software (the kiosk stopped while the chip was tried)" $root/choice
  [ -z "$(verdict)" ] && [ ! -e $WHOMBAT_RENDER_STATE/current ]

  echo "== a choice the launcher gave up on: the chip is off"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  FAKE_SLOW=$amd FAKE_PROBE=slow INVOCATION_ID=a timeout 1 $render choose || true
  INVOCATION_ID=a $render abandon; want_verdict "failed *"
  [ ! -e $WHOMBAT_RENDER_STATE/current ]
  INVOCATION_ID=b expect "software (the chip failed before*"

  echo "== failures more than a day apart on a chip that was fine: still the chip"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"; $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" none
  SERVICE_RESULT=exit-code $render stopped; want_verdict "ok 1000000"
  expect "gpu card1 *"
  WHOMBAT_RENDER_NOW=1100000 SERVICE_RESULT=exit-code $render stopped; want_verdict "ok 1100000"
  expect "gpu card1 *"

  echo "== no boot_vga or revision in sysfs (virtio-gpu has neither)"
  fresh; card 0 virtio_gpu 1 renderD128 0x1af4 Virtual-1=connected
  rm $WHOMBAT_RENDER_SYSFS/class/drm/card0/device/boot_vga $WHOMBAT_RENDER_SYSFS/class/drm/card0/device/revision
  FAKE_PROBE='{"vendor":"Mesa","renderer":"virgl (Intel(R) Xe Graphics (TGL GT2))","version":"OpenGL ES 3.2 Mesa"}' expect "gpu card0 renderD128 virtio_gpu *"

  echo "== a kiosk that ended by itself, even with success: a failure"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"
  SERVICE_RESULT=success $render stopped; want_verdict "failed *"

  echo "== a probe that ignores the time limit: killed, software"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  t0=$(date +%s)
  FAKE_PROBE=hang expect "software (the chip didn't draw: amdgpu: stuck)"
  [ $(($(date +%s) - t0)) -lt 15 ] || { echo "FAIL: the probe held the choice up"; exit 1; }
  want_verdict "failed *"

  echo "== displays on two chips: software, so none stays dark"
  fresh; card 0 i915 1 renderD128 0x8086 eDP-1=connected; card 1 nouveau 0 renderD129 0x10de HDMI-A-1=connected
  expect "software (displays on 2 graphics chips)"

  echo "== a clean stop while trying: the chip is tried again"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"
  MAINPID=42 $render stopping; SERVICE_RESULT=exit-code $render stopped
  [ -z "$(verdict)" ]
  expect "gpu card1 *"

  echo "== the box froze while trying (no stop at all): software"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"
  expect "software (the chip didn't bring the screen up last time*"
  want_verdict "failed *"

  echo "== the probe can't draw: software, remembered"
  fresh; card 1 i915 1 renderD128 0x8086 eDP-1=connected
  FAKE_PROBE=fail expect "software (the chip didn't draw: i915: whombat-gpu-probe: no GBM device*"
  want_verdict "failed *"
  expect "software (the chip failed before*"

  echo "== Intel, Xe"
  fresh; card 0 xe 1 renderD128 0x8086 DP-1=connected
  FAKE_PROBE='{"vendor":"Intel","renderer":"Mesa Intel(R) Arc(tm) Graphics (LNL)","version":"OpenGL ES 3.2 Mesa 26.1.8"}' expect "gpu card0 renderD128 xe *"

  echo "== a hybrid laptop: Intel drives the panel, NVIDIA has nothing connected"
  fresh; card 0 i915 1 renderD128 0x8086 eDP-1=connected; card 1 nouveau 0 renderD129 0x10de HDMI-A-1=disconnected
  expect "gpu card0 renderD128 i915 *"

  echo "== NVIDIA on the display: zink on NVK"
  fresh; card 0 nouveau 1 renderD128 0x10de DP-1=connected
  FAKE_PROBE='{"vendor":"Mesa","renderer":"zink Vulkan 1.4(NVIDIA GeForce RTX 3060 (NVK GA106))","version":"OpenGL ES 3.2 Mesa 26.1.8"}' expect "gpu card0 renderD128 nouveau *"
  [ "$(cat $FAKE_SEEN)" = zink ]
  [ "$(cat $FAKE_SEEN.vk)" = "$WHOMBAT_RENDER_DRIVERS/share/vulkan/icd.d/nouveau_icd.x86_64.json" ]
  echo "== NVIDIA, a newer card mesa has no name for yet"
  fresh; card 0 nouveau 1 renderD128 0x10de DP-1=connected
  FAKE_PROBE='{"vendor":"Mesa","renderer":"zink Vulkan 1.4(NVK GB206)","version":"OpenGL ES 3.2 Mesa 26.1.8"}' expect "gpu card0 renderD128 nouveau *"
  echo "== an NVIDIA display that zink drew on another chip's Vulkan: software"
  fresh; card 0 nouveau 1 renderD128 0x10de DP-1=connected
  FAKE_PROBE='{"vendor":"Mesa","renderer":"zink Vulkan 1.4(AMD Radeon Graphics (RADV RAPHAEL_MENDOCINO))","version":"OpenGL ES 3.2 Mesa"}' expect "software (NVIDIA without NVK*"
  echo "== a driver with a vendor but no renderer: software"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  FAKE_PROBE='{"vendor":"AMD","renderer":"","version":"OpenGL ES 3.2 Mesa"}' expect "software (the probe didn't name the driver)"
  echo "== a damaged verdict or a clock that went back: one failure, not off"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"; $render ok "$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)" none
  key=$(cut -d' ' -f1 $WHOMBAT_RENDER_STATE/current)
  echo "ok x1" > $WHOMBAT_RENDER_STATE/gpu-$key
  SERVICE_RESULT=exit-code $render stopped; want_verdict "ok 1000000"
  expect "gpu card1 *"
  echo "ok 2000000" > $WHOMBAT_RENDER_STATE/gpu-$key
  SERVICE_RESULT=exit-code $render stopped; want_verdict "ok 1000000"
  echo "== NVIDIA before Turing: NVK runs, but without its clocks: software"
  fresh; card 0 nouveau 1 renderD128 0x10de DP-1=connected
  FAKE_PROBE='{"vendor":"Mesa","renderer":"zink Vulkan 1.4(NVIDIA GeForce GTX 1060 6GB (NVK GP106))","version":"OpenGL ES 3.2 Mesa 26.1.8"}' expect "software (NVIDIA before Turing*"
  echo "== a choice that can't have the lock: software, within its wait"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  mkdir -p $WHOMBAT_RENDER_STATE
  ${util-linux}/bin/flock $WHOMBAT_RENDER_STATE/lock sleep 25 &
  holder=$!
  sleep 1
  expect "software (another choice is still running)"
  # The stop's first step doesn't wait for it.
  MAINPID=42 $render stopping; [ -e $WHOMBAT_RENDER_STATE/stop-requested ]
  kill $holder; wait $holder || true
  echo "== nouveau's own OpenGL driver: Chromium refuses it"
  fresh; card 0 nouveau 1 renderD128 0x10de DP-1=connected
  FAKE_PROBE='{"vendor":"nouveau","renderer":"NV124","version":"OpenGL ES 3.2 Mesa"}' expect "software (NVIDIA without NVK*"

  echo "== VMs: virgl with the host's chip, virgl on llvmpipe, 2D-only and emulated adapters"
  fresh; card 0 virtio_gpu 1 renderD128 0x1af4 Virtual-1=connected
  FAKE_PROBE='{"vendor":"Mesa","renderer":"virgl (AMD Radeon RX 7600 (radeonsi, navi33, ACO, DRM 3.59))","version":"OpenGL ES 3.2 Mesa"}' expect "gpu card0 renderD128 virtio_gpu *"
  fresh; card 0 virtio_gpu 1 renderD128 0x1af4 Virtual-1=connected
  FAKE_PROBE='{"vendor":"Mesa","renderer":"virgl (LLVMPIPE (LLVM 19.1.7, 256 bits))","version":"OpenGL ES 3.2 Mesa"}' expect "software (only a software renderer*"
  fresh; card 0 virtio_gpu 1 - 0x1af4 Virtual-1=connected
  expect "software (card0 has no render node)"
  for drv in bochs-drm qxl vmwgfx hyperv_drm vboxvideo simpledrm ast; do
    fresh; card 0 $drv 1 renderD128 0x1234 Virtual-1=connected
    expect "software (the display's driver is $drv, not a graphics chip's)"
  done

  echo "== a server: the BMC's adapter drives the monitor, a GPU beside it has none"
  fresh; card 0 ast 1 - 0x1a03 VGA-1=connected; card 1 amdgpu 0 renderD128 0x1002 DP-1=disconnected
  expect "software (the display's driver is ast, not a graphics chip's)"

  echo "== nothing connected: the boot display"
  fresh; card 1 amdgpu 1 renderD128 0x1002 HDMI-A-1=disconnected
  expect "gpu card1 renderD128 amdgpu *"
  echo "== nothing connected and no boot display: software"
  fresh; card 1 amdgpu 0 renderD128 0x1002 HDMI-A-1=disconnected
  expect "software (no connected display on a graphics chip)"

  echo "== no drivers installed: software"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected; rm $WHOMBAT_RENDER_DRIVERS/lib/gbm/dri_gbm.so
  expect "software (no graphics drivers in *"
  echo "== a render node the kiosk can't open: software"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected; chmod 000 $WHOMBAT_RENDER_DEV/dri/renderD128
  expect "software (can't open *"

  echo "== the overrides"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  echo "BOOT_IMAGE=/boot/kernel whombat.kiosk.render=software quiet" > $WHOMBAT_RENDER_CMDLINE
  expect "software (turned off with whombat.kiosk.render)"
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  mkdir -p $WHOMBAT_RENDER_STATE; echo software > $WHOMBAT_RENDER_STATE/render
  expect "software (turned off with whombat.kiosk.render)"
  # gpu ignores an earlier failure, but not a probe that fails.
  fresh; card 1 amdgpu 1 renderD128 0x1002 eDP-1=connected
  expect "gpu card1 *"; SERVICE_RESULT=exit-code $render stopped; want_verdict "failed *"
  echo gpu > $WHOMBAT_RENDER_STATE/render
  expect "gpu card1 renderD128 amdgpu *"
  FAKE_PROBE=fail expect "software (the chip didn't draw*"

  touch $out
''
