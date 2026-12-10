# whombat-charge-limit (power.nix), as root: gives the battery's charge limit to the firmware. The level is the owner's
# choice, which the manager keeps in WHOMBAT_CHARGE_LIMIT_FILE (manager/internal/chargelimit), else the image's,
# WHOMBAT_CHARGE_LIMIT. It sets the level on every system battery that takes one; else it turns on the machine's own
# battery care.
#
# Only what differs is written (a firmware's NVRAM isn't written every hour), and only what changed is logged (`<5>`,
# notice; refusals `<4>`, once per level): the unit logs nothing below notice, so the hourly look is quiet. A refused
# write is tried again at every run. POWER_SUPPLY and SEEN are for the tests (chargelimit's script_test.go), which run
# it against a made-up /sys.

want=${WHOMBAT_CHARGE_LIMIT:?}
choice=${WHOMBAT_CHARGE_LIMIT_FILE:?}
supplies=${POWER_SUPPLY:-/sys/class/power_supply}
seen=${SEEN:-/run/whombat-charge-limit}

# The manager owns the file and its folder, so root reads it in one open that follows no link and doesn't wait (a
# pipe swapped in reads as nothing), at most 8 bytes, its first line, as the manager reads it.
if [ -f "$choice" ] && [ ! -L "${choice%/*}" ]; then
  v=$(dd if="$choice" iflag=nofollow,nonblock bs=8 count=1 status=none 2>/dev/null | tr '\0' x | head -n 1)
  case "$v" in
    [5-9][0-9] | 100) want=$v ;;
  esac
fi

# A refusal is logged once per level and battery; the write is tried again at every run.
refused() {
  if [ "$(cat "$seen/$name.refused" 2>/dev/null)" != "$want $1" ]; then
    echo "<4>$name: the firmware refused $1"
    echo "$want $1" >"$seen/$name.refused"
  fi
}

# What each battery showed after its last change, so a firmware that rounds the level (Dell's 55 % at the least, LG's
# 80 or 100) keeps its own without a write every time.
mkdir -p "$seen"
for b in "$supplies"/*; do
  [ "$(cat "$b/type" 2>/dev/null)" = Battery ] || continue
  [ "$(cat "$b/scope" 2>/dev/null)" = Device ] && continue
  [ "$(cat "$b/present" 2>/dev/null)" = 0 ] && continue
  name=${b##*/}
  end=$b/charge_control_end_threshold
  start=$b/charge_control_start_threshold
  types=$b/charge_types
  mode=""
  [ -r "$types" ] && mode=$(sed -n 's/.*\[\([^]]*\)\].*/\1/p' "$types")
  if [ -e "$end" ]; then
    changed=""
    # "" where the firmware can't be read yet (asus-wmi before its first write).
    now=$(cat "$end" 2>/dev/null)
    # Charging starts again 5 below the level; at no limit, below 95. Only where the firmware has a start threshold
    # (thinkpad_acpi, huawei-wmi, system76, cros_charge-control, dell-laptop).
    s=$(cat "$start" 2>/dev/null)
    case "$s" in
      [0-9] | [0-9][0-9] | 100) ;;
      *) s="" ;;
    esac
    from=95
    [ "$want" -lt 100 ] && from=$((want - 5))
    if { [ "$now" != "$want" ] || { [ -n "$s" ] && [ "$s" != "$from" ]; }; } &&
      [ "$(cat "$seen/$name" 2>/dev/null)" != "$want $now $s" ]; then
      # A start at or above the end is refused (thinkpad_acpi's factory start is 96): going down, the start first;
      # going up, the end first.
      if [ -n "$s" ] && [ "$from" -lt "${now:-100}" ]; then
        echo "$from" 2>/dev/null >"$start" || refused "a start threshold of $from %"
      fi
      kept=""
      if echo "$want" 2>/dev/null >"$end"; then
        kept=1
      elif [ "$want" -lt 80 ] && echo 80 2>/dev/null >"$end"; then
        # lg-laptop takes only 80 or 100.
        kept=1
        echo "<5>$name: the firmware takes no limit below 80 %"
      else
        refused "a charge limit of $want %"
      fi
      if [ -n "$s" ] && [ "$from" -ge "${now:-100}" ]; then
        echo "$from" 2>/dev/null >"$start" || refused "a start threshold of $from %"
      fi
      now=$(cat "$end" 2>/dev/null)
      s=$(cat "$start" 2>/dev/null)
      if [ -n "$kept" ]; then
        echo "$want $now $s" >"$seen/$name"
        rm -f "$seen/$name.refused"
        changed=1
      fi
    fi
    # dell-laptop holds the thresholds only in Custom (UPower writes them first, then Custom, too); without a limit,
    # Standard again.
    if [ -r "$types" ] && [ "$want" -lt 100 ] && [ "$mode" != Custom ] && grep -qw Custom "$types"; then
      if echo Custom 2>/dev/null >"$types"; then
        mode=Custom
        changed=1
      else
        refused "the Custom charge type"
      fi
    elif [ -r "$types" ] && [ "$want" -eq 100 ] && [ "$mode" = Custom ] && grep -qw Standard "$types"; then
      if echo Standard 2>/dev/null >"$types"; then
        mode=Standard
        changed=1
      else
        refused "the Standard charge type"
      fi
    fi
    if [ -n "$changed" ]; then
      echo "<5>$name: charge limit $want %, the firmware holds ${now:-?} %${mode:+ ($mode)}"
    fi
  elif [ -r "$types" ] && grep -qw Long_Life "$types"; then
    # Only the machine's own battery care, at a level it decides (ideapad-laptop's conservation mode): on with any
    # limit, off without one.
    if [ "$want" -lt 100 ] && [ "$mode" != Long_Life ]; then
      if echo Long_Life 2>/dev/null >"$types"; then
        echo "<5>$name: its own battery care is on"
      else
        refused "its own battery care"
      fi
    elif [ "$want" -eq 100 ] && [ "$mode" = Long_Life ] && grep -qw Standard "$types"; then
      if echo Standard 2>/dev/null >"$types"; then
        echo "<5>$name: its own battery care is off"
      else
        refused "the Standard charge type"
      fi
    fi
  fi
done
exit 0
