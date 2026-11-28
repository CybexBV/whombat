#!/usr/bin/env bash
# Makes the app's Dusty pictures (packages/avatars/art/) from the approved masters in
# docs/design-handoff/dusty/approved/. Run it after a master is added or replaced, then commit both.
#
#   packages/avatars/scripts/export-art.sh        (FFMPEG=/path/to/ffmpeg when it isn't on PATH)
#
# Avatar masters are 1254 × 1254 with a transparent background. Each state gives:
#   dusty-<state>-160.webp  the bust for 40–53 px (3× screens)
#   dusty-<state>-480.webp  the bust from 54 px up
#   dusty-<state>-head.webp the head crop for 25–39 px: the square from x 99, y 0, 1056 wide
# and the small head (one drawing, simplified for tiny sizes) gives dusty-small.webp for 24 px and below.
# Card masters are 828 × 391 (36:17) and give <name>@2x.webp (720 × 340) and <name>@3x.webp (1080 × 510).
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
src="$root/docs/design-handoff/dusty/approved"
out="$root/packages/avatars/art"
ffmpeg=${FFMPEG:-ffmpeg}

webp() { # <input> <filter> <quality> <output>
  "$ffmpeg" -loglevel error -y -i "$1" -vf "$2" -c:v libwebp -quality "$3" -compression_level 6 -map_metadata -1 "$4"
}

rm -rf "$out"
mkdir -p "$out/cards"

for master in "$src"/avatar/*.webp; do
  state=$(basename "$master" .webp)
  [ "$state" = small ] && continue
  webp "$master" 'scale=160:160:flags=lanczos' 88 "$out/dusty-$state-160.webp"
  webp "$master" 'scale=480:480:flags=lanczos' 86 "$out/dusty-$state-480.webp"
  webp "$master" 'crop=1056:1056:99:0,scale=120:120:flags=lanczos' 88 "$out/dusty-$state-head.webp"
done
webp "$src/avatar/small.webp" 'scale=72:72:flags=lanczos' 90 "$out/dusty-small.webp"

for master in "$src"/cards/*.webp; do
  name=$(basename "$master" .webp)
  webp "$master" 'scale=720:340:flags=lanczos' 84 "$out/cards/$name@2x.webp"
  webp "$master" 'scale=1080:510:flags=lanczos' 84 "$out/cards/$name@3x.webp"
done

echo "wrote $(find "$out" -name '*.webp' | wc -l) files to ${out#"$root"/}"
