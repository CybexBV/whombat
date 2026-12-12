# Both guests can start together. Keep the choice and its write under one lock
# until the command substitution returns, even on a first boot without a cable.
parent_nic() {
  local want facts chosen st rd record mac attempt
  want=$(c '.network.interface // empty')
  if [ -n "$want" ]; then echo "$want"; return; fi
  st=$(c .stateDir)
  rd=$(c .runDir)
  exec 8<"$st"
  flock -x 8
  facts=$(appliance-platform-hardware facts)
  for record in "$st/network-card" "$rd/network-card"; do
    [ -s "$record" ] || continue
    chosen=$(jq -r --arg mac "$(cat "$record")" '[.nics[] | select(.wired and .mac == $mac)][0].name // empty' <<<"$facts")
    if [ -n "$chosen" ]; then echo "$chosen"; return; fi
  done

  # networkd can start before Ethernet has negotiated a link. Persist only a
  # confirmed port. If still offline, share one fallback for this boot only.
  record="$st/network-card"
  for ((attempt=0; ; attempt++)); do
    chosen=$(jq -r '[.nics[] | select(.wired and .carrier == true)][0].name // empty' <<<"$facts")
    if [ -n "$chosen" ]; then break; fi
    if [ "$attempt" -ge 10 ]; then
      chosen=$(jq -r '[.nics[] | select(.wired)][0].name // empty' <<<"$facts")
      record="$rd/network-card"
      break
    fi
    sleep 1
    facts=$(appliance-platform-hardware facts)
  done
  if [ -n "$chosen" ]; then
    mac=$(jq -r --arg n "$chosen" '.nics[] | select(.name == $n) | .mac' <<<"$facts")
    printf '%s\n' "$mac" > "$record.tmp"
    mv "$record.tmp" "$record"
  fi
  echo "$chosen"
}
