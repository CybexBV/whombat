# whombat-charge-limit (power.nix), as root: gives the battery's charge limit to the firmware. The level is the owner's
# choice, which the manager keeps in WHOMBAT_CHARGE_LIMIT_FILE (manager/internal/chargelimit), else the image's,
# WHOMBAT_CHARGE_LIMIT. It sets the level on every system battery that takes one; else it turns on the machine's own
# battery care.
#
# Only what differs is written (a firmware's NVRAM isn't written every hour), and only what changed is logged (`<5>`,
# notice; refusals `<4>`): the unit logs nothing below notice, so the hourly look is quiet. POWER_SUPPLY and SEEN are
# for the tests (chargelimit's script_test.go), which run it against a made-up /sys.

want=${WHOMBAT_CHARGE_LIMIT:?}
choice=${WHOMBAT_CHARGE_LIMIT_FILE:?}
supplies=${POWER_SUPPLY:-/sys/class/power_supply}
seen=${SEEN:-/run/whombat-charge-limit}

# A plain file only, so the manager can't point root at a pipe or another file. Its first line, as the manager reads it.
if [ -f "$choice" ] && [ ! -L "$choice" ]; then
  v=$(head -c 8 "$choice" | head -n 1)
  case "$v" in
    [5-9][0-9] | 100) want=$v ;;
  esac
fi

# What each battery showed after the last change: a firmware that rounds the level (Dell's 55 % at the least, LG's 80
# or 100) keeps its own without a write every time.
mkdir -p "$seen"
for b in "$supplies"/*; do
  [ "$(cat "$b/type" 2>/dev/null)" = Battery ] || continue
  [ "$(cat "$b/scope" 2>/dev/null)" = Device ] && continue
  [ "$(cat "$b/present" 2>/dev/null)" = 0 ] && continue
  name=${b##*/}
  end=$b/charge_control_end_threshold
  types=$b/charge_types
  mode=""
  [ -r "$types" ] && mode=$(sed -n 's/.*\[\([A-Za-z_]*\)\].*/\1/p' "$types")
  if [ -e "$end" ]; then
    changed=""
    # "" where the firmware can't be read yet (asus-wmi before its first write).
    now=$(cat "$end" 2>/dev/null)
    if [ "$now" != "$want" ] && [ "$(cat "$seen/$name" 2>/dev/null)" != "$want $now" ]; then
      # A start threshold at or above the new level refuses it (thinkpad_acpi's factory 96, cros_charge-control): lower
      # it first, so charging starts again 5 below the level.
      s=$(cat "$b/charge_control_start_threshold" 2>/dev/null)
      case "$s" in
        [0-9] | [0-9][0-9] | 100)
          if [ "$want" -lt 100 ] && [ "$s" -ge "$want" ]; then
            echo $((want - 5)) >"$b/charge_control_start_threshold" 2>/dev/null
          fi
          ;;
      esac
      if echo "$want" >"$end" 2>/dev/null; then
        :
      elif [ "$want" -lt 80 ] && echo 80 >"$end" 2>/dev/null; then
        # lg-laptop takes only 80 or 100.
        echo "<5>$name: the firmware takes no limit below 80 %"
      else
        echo "<4>$name: the firmware refused a charge limit of $want %"
      fi
      now=$(cat "$end" 2>/dev/null)
      echo "$want $now" >"$seen/$name"
      changed=1
    fi
    # dell-laptop holds the thresholds only in Custom (UPower writes them first, then Custom, too); without a limit,
    # Standard again.
    if [ "$want" -lt 100 ] && [ -n "$mode" ] && [ "$mode" != Custom ] && grep -qw Custom "$types"; then
      if echo Custom >"$types" 2>/dev/null; then
        mode=Custom
        changed=1
      else
        echo "<4>$name: the firmware refused the Custom charge type"
      fi
    elif [ "$want" -eq 100 ] && [ "$mode" = Custom ] && grep -qw Standard "$types"; then
      if echo Standard >"$types" 2>/dev/null; then
        mode=Standard
        changed=1
      fi
    fi
    if [ -n "$changed" ]; then
      echo "<5>$name: charge limit $want %, the firmware holds ${now:-?} %${mode:+ ($mode)}"
    fi
  elif [ -n "$mode" ] && grep -qw Long_Life "$types"; then
    # Only the machine's own battery care, at a level it decides (ideapad-laptop's conservation mode): on with any
    # limit, off without one.
    if [ "$want" -lt 100 ] && [ "$mode" != Long_Life ]; then
      if echo Long_Life >"$types" 2>/dev/null; then
        echo "<5>$name: its own battery care is on"
      else
        echo "<4>$name: the firmware refused its own battery care"
      fi
    elif [ "$want" -eq 100 ] && [ "$mode" = Long_Life ]; then
      if echo Standard >"$types" 2>/dev/null; then
        echo "<5>$name: its own battery care is off"
      fi
    fi
  fi
done
exit 0
