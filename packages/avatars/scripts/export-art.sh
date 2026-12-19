#!/usr/bin/env bash
# Makes the app's pictures of Dusty and his friends (packages/avatars/art/) from the approved masters in
# docs/design-handoff/dusty/approved/. Run it after a master is added or replaced, then commit both.
#
#   packages/avatars/scripts/export-art.sh        (FFMPEG=/path/to/ffmpeg when it isn't on PATH)
#
# Avatar masters are 1254 × 1254 with a transparent background. Each state gives:
#   dusty-<state>-160.webp  the bust for 40–53 px (3× screens)
#   dusty-<state>-480.webp  the bust from 54 px up
#   dusty-<state>-head.webp the head crop for 25–39 px: the square from x 99, y 0, 1056 wide
# and the small head (one drawing, simplified for tiny sizes) gives dusty-small.webp for 24 px and below.
# Card masters are 828 × 391 (36:17) and give <name>@2x.webp (720 × 340).
# Figure masters (Dusty standing) are 1024 × 1536 with a transparent background and give figures/<pose>@2x.webp
# (400 × 600) and figures/<pose>@3x.webp (600 × 900); the daily paintings (the empty Inbox's) are figures too, in
# daily/<name>@2x.webp and daily/<name>@3x.webp, apart so the box's console page doesn't copy them.
# Council masters (docs/design-handoff/dusty/approved/council/) are the council's elders, 1024 × 1024 on transparency,
# one per elder and pose (<elder>-<pose>.webp), and the burrow's wall (room.webp, 1536 × 512, opaque). Each elder and
# pose gives council/<elder>-<pose>@2x.webp (300 × 300) and @3x.webp (450 × 450); each elder's agreeing head gives
# council/<elder>-face.webp (96 × 96, the square in FACES below); the wall gives council/room.webp at its own size.
# Voice masters (Dusty dressed for a way of talking) are avatar busts and give voices/<face>.webp (240 × 240, a tile up
# to 80 px on a 3× screen); plain Dusty's is the idle bust.
#
# Dusty's friends (docs/decisions/agent-looks.md): approved/friends/<look>/ holds each friend's masters laid out like
# Dusty's (avatar/, figures/, daily/, cards/asking.webp, voices/) and gives art/looks/<look>/ the same files, the busts
# named <look>-<state>-160.webp and so on. The device cards are one painting, inspecting.webp (the friend in Dusty's
# place on his NAS card), put over each of Dusty's device cards through references/05-device-edit-mask.png (white: the
# device), so every device keeps its own pixels. Then scripts/look-maps.mjs writes the web's and the phone's file maps.
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
src="$root/docs/design-handoff/dusty/approved"
out="$root/packages/avatars/art"
ffmpeg=${FFMPEG:-ffmpeg}

# Clean Lanczos alpha ringing on transparent outputs: snap near-empty and near-opaque pixels and quantize
# intermediate edge alpha to 4-step levels so WebP's lossless ALPH chunk stays compact without visible haloing.
alpha_clean="geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(alpha(X,Y),4),0,if(gt(alpha(X,Y),251),255,round(alpha(X,Y)/4)*4))'"

webp() { # <input> <filter> <quality> <output>
  "$ffmpeg" -loglevel error -y -i "$1" -vf "$2" -c:v libwebp -quality "$3" -compression_level 6 -map_metadata -1 "$4"
}

webp_alpha() { # <input> <filter> <quality> <output>
  webp "$1" "format=rgba,$2,$alpha_clean" "$3" "$4"
}

rm -rf "$out"
mkdir -p "$out/cards" "$out/figures" "$out/daily" "$out/voices" "$out/council"

for master in "$src"/avatar/*.webp; do
  state=$(basename "$master" .webp)
  [ "$state" = small ] && continue
  webp_alpha "$master" 'scale=160:160:flags=lanczos' 80 "$out/dusty-$state-160.webp"
  webp_alpha "$master" 'scale=480:480:flags=lanczos' 78 "$out/dusty-$state-480.webp"
  webp_alpha "$master" 'crop=1056:1056:99:0,scale=120:120:flags=lanczos' 80 "$out/dusty-$state-head.webp"
done
webp_alpha "$src/avatar/small.webp" 'scale=72:72:flags=lanczos' 80 "$out/dusty-small.webp"

for master in "$src"/cards/*.webp; do
  name=$(basename "$master" .webp)
  webp "$master" 'scale=720:340:flags=lanczos' 78 "$out/cards/$name@2x.webp"
done

# A figure stands on the page itself, so its empty parts must stay fully clear: scaled in its own colour format they
# come out at alpha 1, a faint box around him. Scaling in RGBA and snapping edge ringing keeps them at 0.
for master in "$src"/figures/*.webp; do
  pose=$(basename "$master" .webp)
  webp_alpha "$master" 'scale=400:600:flags=lanczos' 78 "$out/figures/$pose@2x.webp"
  webp_alpha "$master" 'scale=600:900:flags=lanczos' 78 "$out/figures/$pose@3x.webp"
done
for master in "$src"/daily/*.webp; do
  name=$(basename "$master" .webp)
  webp_alpha "$master" 'scale=400:600:flags=lanczos' 78 "$out/daily/$name@2x.webp"
  webp_alpha "$master" 'scale=600:900:flags=lanczos' 78 "$out/daily/$name@3x.webp"
done

# Each elder's head as a square of its agreeing painting (x, y, side in the master's pixels): the heads differ in
# height and width, so each has its own.
declare -A FACES=(
  [scholar]=173:44:620
  [tinker]=211:96:580
  [weaver]=186:96:580
  [wanderer]=178:26:600
)
for master in "$src"/council/*-*.webp; do
  name=$(basename "$master" .webp)
  webp_alpha "$master" 'scale=300:300:flags=lanczos' 78 "$out/council/$name@2x.webp"
  webp_alpha "$master" 'scale=450:450:flags=lanczos' 78 "$out/council/$name@3x.webp"
done
for elder in "${!FACES[@]}"; do
  IFS=: read -r x y side <<<"${FACES[$elder]}"
  webp_alpha "$src/council/$elder-agrees.webp" "crop=$side:$side:$x:$y,scale=96:96:flags=lanczos" 80 \
    "$out/council/$elder-face.webp"
done
webp "$src/council/room.webp" 'scale=1536:512:flags=lanczos' 78 "$out/council/room.webp"

webp_alpha "$src/avatar/idle.webp" 'scale=240:240:flags=lanczos' 80 "$out/voices/dusty.webp"
for master in "$src"/voices/*.webp; do
  webp_alpha "$master" 'scale=240:240:flags=lanczos' 80 "$out/voices/$(basename "$master")"
done

# A friend's head square, where its ears or head thing reach further than Dusty's (crop=w:h:x:y in the master).
declare -A HEADS=(
  [penny]=1100:1100:84:0
)
mask="$root/docs/design-handoff/dusty/references/05-device-edit-mask.png"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/export-art.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
export_friend() { # <approved/friends/<look>/>: one friend's files, as Dusty's above
  local dir=$1 look dest head master state kind name device card cards
  look=$(basename "$dir")
  dest="$out/looks/$look"
  mkdir -p "$dest/cards" "$dest/figures" "$dest/daily" "$dest/voices"
  head=${HEADS[$look]:-1056:1056:99:0}
  for master in "$dir"avatar/*.webp; do
    state=$(basename "$master" .webp)
    [ -e "$master" ] && [ "$state" != small ] || continue
    webp_alpha "$master" 'scale=160:160:flags=lanczos' 80 "$dest/$look-$state-160.webp"
    webp_alpha "$master" 'scale=480:480:flags=lanczos' 78 "$dest/$look-$state-480.webp"
    webp_alpha "$master" "crop=$head,scale=120:120:flags=lanczos" 80 "$dest/$look-$state-head.webp"
  done
  if [ -f "$dir/avatar/small.webp" ]; then
    webp_alpha "$dir/avatar/small.webp" 'scale=72:72:flags=lanczos' 80 "$dest/$look-small.webp"
  fi
  for kind in figures daily; do
    for master in "$dir$kind"/*.webp; do
      [ -e "$master" ] || continue
      name=$(basename "$master" .webp)
      webp_alpha "$master" 'scale=400:600:flags=lanczos' 78 "$dest/$kind/$name@2x.webp"
      webp_alpha "$master" 'scale=600:900:flags=lanczos' 78 "$dest/$kind/$name@3x.webp"
    done
  done
  cards=()
  if [ -f "$dir/inspecting.webp" ]; then
    for device in "$src"/cards/*.webp; do
      name=$(basename "$device" .webp)
      [ "$name" = asking ] && continue
      "$ffmpeg" -loglevel error -y -i "$dir/inspecting.webp" -i "$device" -i "$mask" -filter_complex \
        '[0]format=gbrp[f];[1]format=gbrp[d];[2]format=gray,format=gbrp[m];[f][d][m]maskedmerge' \
        "$tmp/$look-$name.png"
      cards+=("$tmp/$look-$name.png")
    done
  fi
  [ -f "$dir/cards/asking.webp" ] && cards+=("$dir/cards/asking.webp")
  for card in "${cards[@]}"; do
    name=$(basename "${card%.*}")
    name=${name#"$look-"}
    webp "$card" 'scale=720:340:flags=lanczos' 78 "$dest/cards/$name@2x.webp"
  done
  if [ -f "$dir/avatar/idle.webp" ]; then
    webp_alpha "$dir/avatar/idle.webp" 'scale=240:240:flags=lanczos' 80 "$dest/voices/dusty.webp"
  fi
  for master in "$dir"voices/*.webp; do
    [ -e "$master" ] || continue
    webp_alpha "$master" 'scale=240:240:flags=lanczos' 80 "$dest/voices/$(basename "$master")"
  done
}
# The friends one per process at once: each is as many files as Dusty.
pids=()
for dir in "$src"/friends/*/; do
  export_friend "$dir" &
  pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid"; done
# Every friend's file and its SHA-256, which src/looks.test.ts checks: only a new export changes them.
if [ -d "$out/looks" ]; then
  (cd "$out/looks" && find . -name '*.webp' | sed 's|^\./||' | LC_ALL=C sort | xargs sha256sum) >"$out/looks/SHA256SUMS"
fi
node "$(dirname "$0")/look-maps.mjs"

echo "wrote $(find "$out" -name '*.webp' | wc -l) files to ${out#"$root"/}"
