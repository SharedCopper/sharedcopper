#!/usr/bin/env bash
# Screenshots for the public website (app/test/site-shots.mjs): the document server (data dir) and two signed-in
# headless Chromium pages ("Alex" and "Riley") in the Playwright image, staged on KiCad's public pic_programmer demo:
# the hero (live routing, light and dark), the schematic with Update PCB and the Symbol Fields Table, a history
# compare, and Fabrication Outputs. 1680×1050 at deviceScaleFactor 2, PNG. Nothing opens on any screen.
#
#   scripts/site-shots-test.sh [webgpu|cairo]    (default: webgpu)
# Output: build/site-shots/<renderer>/ (the PNGs, results.json with the frame audit, the data dir)
#
#   scripts/site-shots-test.sh clips [webgpu|cairo]
# The looping clips (site-shots.mjs --clips): the hero in a run of its own (its route and undo add versions to the
# board's history), then Update PCB and the history compare. Frames at 2× in the image, then encoded here on the
# host's NVIDIA GPU (nvidia-smi and ffmpeg's av1_nvenc/h264_nvenc required: no CPU fallback): 30 fps, 1920 px wide,
# AV1 (about 2 MB) and H.264 (yuv420p, about 4 MB), MP4 with +faststart, silent. The PNG frames are decoded and
# converted to BT.709 YUV 4:2:0 on the CPU (there's no hardware PNG decoder); the scaling and encoding run on the GPU.
# Output: build/site-clips/out/<clip>-<light|dark>.{av1.mp4,h264.mp4,poster.png} and clips.json
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
clips=
if [ "${1:-}" = clips ]; then
  clips=1
  shift
  command -v nvidia-smi >/dev/null && nvidia-smi -L >&2 || die "no NVIDIA GPU here (nvidia-smi): the clips are encoded on the GPU"
  encoders=$(ffmpeg -hide_banner -encoders 2>/dev/null)
  for e in av1_nvenc h264_nvenc; do grep -q " $e " <<<"$encoders" || die "ffmpeg has no $e"; done
fi
r=${1:-webgpu}
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
[ -f "$CORE/kicad-web-core.mjs" ] || die "missing $CORE (scripts/core-image.sh or scripts/build-kicad-wasm.sh)"
log "building the app and the server's dependencies"
(cd "$ROOT/app" && bun install --frozen-lockfile >/dev/null && bun run build >&2)
(cd "$ROOT/server" && bun install --frozen-lockfile >/dev/null)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
FPLIB=$(bash "$ROOT/scripts/fplib/fetch.sh" | tail -1)
shots() {
  in_image playwright node "$ROOT/app/test/site-shots.mjs" \
    --server "$ROOT/server/src/main.ts" --core "$CORE" --fonts "$FONTS" --symlib "$SYMLIB" --fplib "$FPLIB" \
    --app "$ROOT/app/dist" --demos "$DEMOS" --renderer "$r" "$@"
}
if [ -z "$clips" ]; then
  log "site screenshots ($r)"
  shots --out "$BUILD/site-shots/$r"
  exit 0
fi

CLIPS=$BUILD/site-clips
OUT=$CLIPS/out
mkdir -p "$OUT" && rm -f "$OUT"/*.mp4 "$OUT"/*.png "$OUT/clips.json"
for set in a b,c; do
  log "site clips $set ($r)"
  shots --out "$CLIPS/run-${set/,/}" --clips "$set"
done

# One clip's frames (<dir>/%05d.png) to MP4 on the GPU at about @a mb MB: VBR at that average over its length
encode() {
  local dir=$1 codec=$2 mb=$3 file=$4 frames rate
  frames=$(find "$dir" -name '*.png' | wc -l)
  rate=$((mb * 8 * 1000 * 92 / 100 * 30 / frames))
  local args=(-c:v "$codec" -preset p7 -tune hq -rc vbr -multipass fullres -rc-lookahead 32 -g 600
    -b:v "${rate}k" -maxrate "$((rate * 2))k" -bufsize "$((rate * 4))k")
  [ "$codec" = h264_nvenc ] && args+=(-profile:v high)
  ffmpeg -hide_banner -loglevel error -y -init_hw_device cuda=gpu:0 -filter_hw_device gpu \
    -framerate 30 -i "$dir/%05d.png" \
    -vf "scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,hwupload,scale_cuda=1920:-2:interp_algo=lanczos" \
    "${args[@]}" -color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv \
    -an -movflags +faststart "$file"
}
summary=()
for run in "$CLIPS"/run-*; do
  for dir in "$run"/clips/*-light "$run"/clips/*-dark; do
    [ -d "$dir" ] || continue
    name=$(basename "$dir")
    log "encoding $name"
    encode "$dir" av1_nvenc 2 "$OUT/$name.av1.mp4"
    encode "$dir" h264_nvenc 4 "$OUT/$name.h264.mp4"
    cp "$dir/00000.png" "$OUT/$name.poster.png"
    for f in "$OUT/$name".*.mp4; do
      summary+=("$(ffprobe -v error -select_streams v:0 -count_frames \
        -show_entries stream=codec_name,width,height,pix_fmt,nb_read_frames,color_space:format=duration,size \
        -of json "$f" | jq -c --arg file "$(basename "$f")" '{file: $file} + .streams[0] + .format')")
    done
  done
done
printf '%s\n' "${summary[@]}" | jq -s . >"$OUT/clips.json"
cat "$OUT/clips.json"
