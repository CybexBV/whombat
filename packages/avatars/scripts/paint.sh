#!/usr/bin/env bash
# Paints new pictures of Dusty the way the approved ones were made (docs/design-handoff/dusty/README.md, "How to make
# a picture"), so another person or agent gets the same character, canvas and finish.
#
#   packages/avatars/scripts/paint.sh run [--dry-run] <brief.md> <work folder> [name…]
#       one Codex run per picture, six at once, then `check` on each chosen picture
#   packages/avatars/scripts/paint.sh check <picture>…
#       its size and how far it stands from each edge; a light and a dark preview beside it
#   packages/avatars/scripts/paint.sh approve <picture.png> <docs/design-handoff/dusty/approved/…/name.webp>
#       the master, encoded like the others (then add it to manifest.json and run export-art.sh)
#
# <brief.md> is laid out like docs/design-handoff/dusty/prompts/daily.md: a "## … brief" section every picture shares,
# then one "- <name>: <what he does>" line per picture (a short note in brackets after the name is fine). Leave out the
# names to paint every picture in it. The brief names its inputs by their path in docs/design-handoff/dusty/
# (`approved/figures/day.webp`, `references/01-dusty-character.png`); they are copied into the work folder as PNG.
#
# The work folder is outside every git repository: each picture gets a folder there with its prompt (prompt.md), every
# attempt (raw/), the chosen <name>.png and Codex's last reply (codex-reply.md, or a report it links: the final prompt
# there goes into the brief's "## Final prompts").
#
# Codex offers its image tool only on its own OpenAI provider with a ChatGPT sign-in on a paid plan. DUSTY_MODEL and
# DUSTY_EFFORT choose another model or effort (try one picture first), DUSTY_PARALLEL how many run at once, FFMPEG and
# CODEX the programs.
set -euo pipefail

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
dusty="$root/docs/design-handoff/dusty"
ffmpeg=$(command -v "${FFMPEG:-ffmpeg}") || { echo "paint: ffmpeg not found (FFMPEG=/path/to/ffmpeg)" >&2; exit 2; }
export FFMPEG=$ffmpeg
export DUSTY_MODEL=${DUSTY_MODEL:-gpt-6.2-sol}
export DUSTY_EFFORT=${DUSTY_EFFORT:-xhigh}

# A picture line of the brief: "- name: …" or "- name (a note): …", the name in lower case.
picture_line='^- [a-z][a-z0-9-]*( \([^)]*\))?: '

usage() { sed -n '5,11p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

paint_one() { # <work folder> <name>: one Codex run
  local dir="$1/$2"
  "${CODEX:-codex}" exec --skip-git-repo-check -c model_provider=openai -m "$DUSTY_MODEL" \
    -c model_reasoning_effort="$DUSTY_EFFORT" -s workspace-write -C "$dir" -o "$dir/codex-reply.md" - \
    <"$dir/prompt.md" >"$dir/codex.log" 2>&1 || true
  if [ -f "$dir/$2.png" ]; then echo "paint: $2 painted"; else echo "paint: $2 has no picture; see $dir/codex.log"; fi
}

check() { # <picture>…
  local f w h fmt box x1 x2 y1 y2 base dir
  for f in "$@"; do
    read -r w h fmt < <("$ffmpeg" -hide_banner -i "$f" 2>&1 |
      sed -nE 's/.*Video: [a-z0-9]+, ([a-z0-9]+)[(,].* ([0-9]+)x([0-9]+).*/\2 \3 \1/p' | head -1)
    [ -n "${w:-}" ] || { echo "paint: can't read $f" >&2; return 1; }
    base=$(basename "${f%.*}") dir=$(dirname "$f")
    # A card's file may carry an alpha channel that is opaque everywhere: only real transparency counts.
    local clear=false
    if [[ $fmt == *a* ]] && ! "$ffmpeg" -hide_banner -loglevel info -i "$f" \
      -vf 'alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN' -f null - 2>&1 | grep -q 'YMIN=255'; then
      clear=true
    fi
    if $clear; then
      box=$("$ffmpeg" -loglevel info -i "$f" -vf 'alphaextract,bbox=min_val=24' -f null - 2>&1 |
        grep -o 'x1:[0-9]* x2:[0-9]* y1:[0-9]* y2:[0-9]*' | tail -1)
      read -r x1 x2 y1 y2 < <(echo "$box" | sed -E 's/[a-z0-9]+://g')
      echo "$base: ${w} × ${h}, painted x $x1–$x2, y $y1–$y2; clear: top $y1, left $x1, right $((w - 1 - x2)), bottom $((h - 1 - y2)) px"
      # A figure (1024 × 1536) stands on one floor line with room on every side; an avatar's bust meets its edges.
      if [ "$w" = 1024 ] && [ "$h" = 1536 ]; then
        if [ "$y2" -lt 1480 ] || [ "$y2" -gt 1500 ]; then
          echo "  ! what stands on the floor ends at y $y2; every figure's floor line is at y 1490"
        fi
        if [ "$x1" -lt 24 ] || [ "$y1" -lt 24 ] || [ $((w - 1 - x2)) -lt 24 ] || [ $((h - 1 - y2)) -lt 24 ]; then
          echo "  ! closer than 24 px to an edge"
        fi
      fi
    else
      echo "$base: ${w} × ${h}, no transparency (a card is fine; a figure or an avatar needs it)"
    fi
    # Judge it where the app shows it: about 200 px tall for a figure, 360 px wide for a card.
    local fit='scale=-2:200:flags=lanczos'
    [ "$w" -gt "$h" ] && fit='scale=360:-2:flags=lanczos'
    "$ffmpeg" -loglevel error -y -i "$f" -filter_complex \
      "color=c=0xfbf9f5:s=${w}x${h}[l];color=c=0x1c1815:s=${w}x${h}[d];[0:v]format=rgba,split[a][b];[l][a]overlay=format=auto:shortest=1,${fit}[lo];[d][b]overlay=format=auto:shortest=1,${fit}[do]" \
      -map '[lo]' -frames:v 1 "$dir/$base-light.png" -map '[do]' -frames:v 1 "$dir/$base-dark.png"
    echo "  previews: $dir/$base-light.png, $dir/$base-dark.png"
  done
}

run() { # [--dry-run] <brief.md> <work folder> [name…]
  local dry=false
  [ "${1:-}" = --dry-run ] && { dry=true; shift; }
  [ $# -ge 2 ] || usage
  local brief=$1 work=$2
  shift 2
  [ -f "$brief" ] || { echo "paint: no brief at $brief" >&2; exit 2; }
  mkdir -p "$work/inputs"
  work=$(cd "$work" && pwd)
  if git -C "$work" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "paint: $work is inside a git repository; Codex's runs must not touch one: choose a folder outside it" >&2
    exit 2
  fi

  # The shared brief, without its picture lines (a brief for several pictures at once lists them inside it).
  local shared
  shared=$(awk '/^## /{ if (on) exit; if (tolower($0) ~ /brief/) { on = 1; next } } on' "$brief" |
    grep -vE "$picture_line" | sed '/./,$!d' | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')
  [ -n "$shared" ] || { echo "paint: $brief has no \"## … brief\" section" >&2; exit 2; }

  # The picture lines, read now so their own inputs are copied with the shared brief's.
  local lines name line names=()
  lines=$(awk '/^## Final prompts/{ exit } 1' "$brief" | grep -E "$picture_line" || true)

  # Its inputs, as PNG in the work folder, named in the prompt by that copy: the shared brief's, and those a picture's
  # own line names (a friend's figure to edit, the picture of Dusty it follows).
  local path png
  while read -r path; do
    [ -n "$path" ] || continue
    [ -f "$dusty/$path" ] || { echo "paint: the brief names $path, which isn't in ${dusty#"$root"/}" >&2; exit 2; }
    png="$work/inputs/$(echo "${path%.*}" | tr / -).png"
    [ -f "$png" ] || "$ffmpeg" -loglevel error -y -i "$dusty/$path" "$png"
    shared=${shared//"$path (as PNG)"/$png}
    shared=${shared//"$path"/$png}
    lines=${lines//"$path (as PNG)"/$png}
    lines=${lines//"$path"/$png}
  done < <(printf '%s\n%s\n' "$shared" "$lines" | grep -oE '\b(references|approved)/[A-Za-z0-9._/-]+\.(png|webp)' | sort -u)
  shared=${shared//"ffmpeg is ffmpeg"/"ffmpeg is $ffmpeg"}

  if [ $# = 0 ]; then
    mapfile -t names < <(echo "$lines" | sed -E 's/^- ([a-z][a-z0-9-]*).*/\1/')
    set -- "${names[@]}"
    names=()
  fi
  for name in "$@"; do
    line=$(echo "$lines" | grep -E "^- $name( \(|:)" | head -1)
    [ -n "$line" ] || { echo "paint: $brief has no picture called $name" >&2; exit 2; }
    mkdir -p "$work/$name/raw"
    printf '%s\n\nOutput folder: %s\n\nThe picture:\n%s\n' "$shared" "$work/$name" "$line" >"$work/$name/prompt.md"
    names+=("$name")
  done
  echo "paint: a prompt for each of ${#names[@]} pictures in $work (model $DUSTY_MODEL, effort $DUSTY_EFFORT)"
  $dry && return 0

  printf '%s\n' "${names[@]}" | xargs -P "${DUSTY_PARALLEL:-6}" -I{} "$0" _one "$work" {}
  for name in "${names[@]}"; do
    [ -f "$work/$name/$name.png" ] && check "$work/$name/$name.png"
  done
  echo "paint: judge each beside references/01-dusty-character.png on its previews, then \`paint.sh approve\` the chosen ones"
}

approve() { # <picture.png> <approved/…/name.webp>
  [ $# = 2 ] || usage
  local src=$1 dest=$2
  case "$(cd "$(dirname "$dest")" 2>/dev/null && pwd)/" in
  "$dusty/approved/"*) ;;
  *) echo "paint: $dest isn't in ${dusty#"$root"/}/approved/" >&2; exit 2 ;;
  esac
  # Cards stay lossless (a device edit is composited over the original pixel for pixel); figures and avatars are
  # near-lossless with their transparency.
  case "$dest" in
  */approved/cards/*) "$ffmpeg" -loglevel error -y -i "$src" -c:v libwebp -lossless 1 -compression_level 6 -map_metadata -1 "$dest" ;;
  *) "$ffmpeg" -loglevel error -y -i "$src" -pix_fmt yuva420p -c:v libwebp -quality 95 -compression_level 6 -map_metadata -1 "$dest" ;;
  esac
  echo "paint: wrote $dest; add it to manifest.json, keep its final prompt in prompts/, run export-art.sh"
}

case "${1:-}" in
run) shift; run "$@" ;;
check) shift; [ $# -gt 0 ] || usage; check "$@" ;;
approve) shift; approve "$@" ;;
_one) shift; paint_one "$@" ;;
*) usage ;;
esac
