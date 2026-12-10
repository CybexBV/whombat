# whombat-charge-limit (power.nix), as root: gives the battery's charge limit to the firmware. The level is the owner's
# choice, which the manager keeps in WHOMBAT_CHARGE_LIMIT_FILE (manager/internal/chargelimit), else the image's,
# WHOMBAT_CHARGE_LIMIT. It sets the level on every system battery that takes one; else it turns on the machine's own
# battery care.
#
# Only what differs is written (a firmware's NVRAM isn't written every hour), and only what changed is logged (`<5>`,
# notice; refusals `<4>`, once per level and kind of write): the unit logs nothing below notice, so the hourly look is
# quiet. A refused write is tried again at every run. POWER_SUPPLY and SEEN are for the tests (chargelimit's
# script_test.go), which run it against a made-up /sys.

image=${WHOMBAT_CHARGE_LIMIT:?}
choice=${WHOMBAT_CHARGE_LIMIT_FILE:?}
supplies=${POWER_SUPPLY:-/sys/class/power_supply}
seen=${SEEN:-/run/whombat-charge-limit}

# The level to keep. The manager owns the file and its folder, so root reads it in one open that follows no link and
# doesn't wait (a pipe swapped in reads as nothing), at most 8 bytes, its first line, as the manager reads it.
level() {
  v=""
  if [ -f "$choice" ] && [ ! -L "${choice%/*}" ]; then
    v=$(dd if="$choice" iflag=nofollow,nonblock bs=8 count=1 status=none 2>/dev/null | tr '\0' x | head -n 1)
  fi
  case "$v" in
    [5-9][0-9] | 100) echo "$v" ;;
    *) echo "$image" ;;
  esac
}

# A threshold as a number, or "" where it can't be read (asus-wmi before its first write) or reads as something else.
num() {
  v=$(cat "$1" 2>/dev/null)
  case "$v" in
    [0-9] | [0-9][0-9] | 100) echo "$v" ;;
  esac
}

# A refusal is logged once per level, battery and kind of write (end, start, types); the write is tried again at every
# run, and a write that takes forgets its refusal.
refused() {
  if [ "$(cat "$seen/$name.refused.$1" 2>/dev/null)" != "$want $2" ]; then
    echo "<4>$name: the firmware refused $2"
    echo "$want $2" >"$seen/$name.refused.$1"
  fi
}
took() { rm -f "$seen/$name.refused.$1"; }

# Whether the battery offers a charge type (in avail, read once per battery).
offers() {
  case " $avail " in
    *" $1 "* | *" [$1] "*) return 0 ;;
  esac
  return 1
}

# put KIND VALUE FILE WHAT: one write to the firmware.
put() {
  if echo "$2" 2>/dev/null >"$3"; then
    took "$1"
  else
    refused "$1" "$4"
    return 1
  fi
}

battery() {
  b=$1
  [ "$(cat "$b/type" 2>/dev/null)" = Battery ] || return 0
  [ "$(cat "$b/scope" 2>/dev/null)" = Device ] && return 0
  [ "$(cat "$b/present" 2>/dev/null)" = 0 ] && return 0
  name=${b##*/}
  end=$b/charge_control_end_threshold
  start=$b/charge_control_start_threshold
  types=$b/charge_types
  # The charge types, read once: the modes, the current one in brackets ("[Standard] Long_Life").
  avail=""
  [ -r "$types" ] && avail=$(cat "$types" 2>/dev/null)
  mode=""
  case "$avail" in
    *\[*\]*)
      mode=${avail#*\[}
      mode=${mode%%\]*}
      ;;
  esac
  if [ -e "$end" ]; then
    changed=""
    now=$(num "$end")
    # Charging starts again 5 below the level; at no limit, below 90 (msi-ec takes no start above 90). Only where the
    # firmware has a start threshold (thinkpad_acpi, huawei-wmi, system76, cros_charge-control, dell-laptop, msi-ec).
    s=$(num "$start")
    from=90
    [ "$want" -lt 100 ] && from=$((want - 5))
    # What it showed after its last change, so a firmware that rounds the level (Dell's 55 % at the least, msi-ec's
    # start) keeps its own without a write every time. Kept only when every write it needed took: a refused one is
    # tried again at the next run.
    if { [ "$now" != "$want" ] || { [ -n "$s" ] && [ "$s" != "$from" ]; }; } &&
      [ "$(cat "$seen/$name" 2>/dev/null)" != "$want $now $s" ]; then
      done=1
      # A start at or above the end is refused (thinkpad_acpi's factory start is 96): going down, the start first;
      # going up, the end first.
      if [ -n "$s" ] && [ "$s" != "$from" ] && [ "$from" -lt "${now:-100}" ]; then
        if put start "$from" "$start" "a start threshold of $from %"; then changed=1; else done=""; fi
      fi
      kept=""
      # Read again: on msi-ec the start just written moved the end.
      if [ "$(num "$end")" = "$want" ]; then
        kept=$want
      elif echo "$want" 2>/dev/null >"$end"; then
        kept=$want
        changed=1
      elif [ -z "$s" ] && [ "$want" -lt 100 ] && [ "$want" -ne 80 ]; then
        # lg-laptop and toshiba_acpi take only 80 or 100 (and have no start): 80 for a lower level, and the owner's
        # level tried again at every run (a refused write changes nothing).
        done=""
        if [ "$now" = 80 ]; then
          kept=80
        elif echo 80 2>/dev/null >"$end"; then
          kept=80
          changed=1
          echo "<5>$name: the firmware takes 80 % instead of $want %"
        fi
      fi
      if [ -n "$kept" ]; then
        took end
        if [ -n "$s" ] && [ "$s" != "$from" ] && [ "$from" -ge "${now:-100}" ]; then
          if put start "$from" "$start" "a start threshold of $from %"; then changed=1; else done=""; fi
          # msi-ec keeps one level: its start reads as the end minus 10, so writing the start moved the end. The end
          # is what counts, so it is written last.
          [ "$(num "$end")" = "$kept" ] || put end "$kept" "$end" "a charge limit of $kept %" || done=""
        fi
        now=$(num "$end")
        s=$(num "$start")
        if [ -n "$done" ]; then
          echo "$want $now $s" >"$seen/$name"
        fi
      else
        refused end "a charge limit of $want %"
      fi
    fi
    # dell-laptop holds the thresholds only in Custom (UPower writes them first, then Custom, too); without a limit,
    # Standard again.
    if [ "$want" -lt 100 ] && [ "$mode" != Custom ] && offers Custom; then
      put types Custom "$types" "the Custom charge type" && mode=Custom && changed=1
    elif [ "$want" -eq 100 ] && [ "$mode" = Custom ] && offers Standard; then
      put types Standard "$types" "the Standard charge type" && mode=Standard && changed=1
    fi
    if [ -n "$changed" ]; then
      echo "<5>$name: charge limit $want %, the firmware holds ${now:-?} %${mode:+ ($mode)}"
    fi
  elif offers Long_Life; then
    # Only the machine's own battery care, at a level it decides (ideapad-laptop's conservation mode): on with any
    # limit, off without one.
    if [ "$want" -lt 100 ] && [ "$mode" != Long_Life ]; then
      put types Long_Life "$types" "its own battery care" && echo "<5>$name: its own battery care is on"
    elif [ "$want" -eq 100 ] && [ "$mode" = Long_Life ] && offers Standard; then
      put types Standard "$types" "the Standard charge type" && echo "<5>$name: its own battery care is off"
    fi
  fi
  return 0
}

mkdir -p "$seen"
want=$(level)
# systemd watches the file again only after a run ends: a choice made during one is read here once more, and given
# while it keeps changing (three times at most).
for _ in 1 2 3; do
  for b in "$supplies"/*; do
    battery "$b"
  done
  next=$(level)
  [ "$next" = "$want" ] && break
  want=$next
done
exit 0
