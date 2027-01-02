#!/usr/bin/env bash
# More screenshots for the public website (app/test/site-features.mjs), beside scripts/site-shots-test.sh's: one scene
# per feature, each light and dark, and two looping demos (a board turning in 3D, and a part tuned in the simulator).
# They show the published image, unpacked, so a picture shows what people get, and nothing has to be built. Each scene
# has a server and a headless browser of its own, and they run side by side (about two minutes for the pictures, and
# three for the demos). Nothing opens on any screen.
#
#   REVISION=<commit> scripts/site-features-test.sh [scene...]    (no scene: every picture)
#   REVISION=<commit> scripts/site-features-test.sh places <id>...   (what the link /go/<id> opens, for each)
#   REVISION=<commit> scripts/site-features-test.sh clips         (the demos, encoded on the host's NVIDIA GPU)
# REVISION is the deployed commit (its /health says which). JOBS_AT_ONCE: how many scenes side by side (6).
# Output: build/site-features/out/ (the PNGs, each scene's log and <scene>0/results.json), and out/encoded/ for the demos
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
: "${REVISION:?the commit of the published image, such as the one /health gives}"
DEMOS=$BUILD/src/kicad/demos
[ -d "$DEMOS/pic_programmer" ] || die "missing $DEMOS (scripts/fetch-kicad.sh)"
T=$BUILD/site-features
OUT=$T/out
APP=$T/app-$REVISION
mkdir -p "$OUT"

if [ ! -f "$APP/.ready" ]; then
  log "unpacking the image of $REVISION"
  image=ghcr.io/sharedcopper/sharedcopper:$REVISION
  # (It's public: an empty config, so that a saved sign-in which has expired doesn't get in the way)
  mkdir -p "$T/docker-anonymous"
  DOCKER_CONFIG=$T/docker-anonymous docker pull -q "$image" >&2
  box=$(docker create "$image")
  mkdir -p "$APP"
  docker cp -q "$box:/app/." "$APP"
  docker rm "$box" >/dev/null
  touch "$APP/.ready"
fi
# The recorder runs beside the image's own server code; the accounts come from the tests' helper
mkdir -p "$APP/app/test" "$APP/app/src/places" "$APP/server/test" "$APP/docs"
cp -r "$ROOT/app/src/places/." "$APP/app/src/places/"
cp -r "$ROOT/app/test/." "$APP/app/test/"
cp -r "$ROOT/server/test/." "$APP/server/test/"
cp -r "$ROOT/docs/guide" "$APP/docs/"

PLAYWRIGHT=$(ensure_image playwright)
# What must not be in a picture, besides what the recorder knows (addresses, emails, errors)
HIDE=$(hostname)
one() {
  local scene=${1%@*} frames=0-0 id=${1/@/-} places= status=0
  [[ $1 == *@* ]] && frames=${1#*@}
  # (places@<batch>-0: its ids are in a file)
  [ "$scene" != places ] || places=$(<"$OUT/$id.ids")
  docker run --rm --init -u "$(id -u):$(id -g)" -v "$T:$T" -v "$DEMOS:$DEMOS:ro" -w "$APP" -e HOME="$OUT" --cpus 4 \
    -e SITE_SHOTS_HIDE="$HIDE" "$PLAYWRIGHT" nice -n 10 timeout 540 \
    node app/test/site-features.mjs --scene "$scene" --frames "$frames" --places "$places" --server "$APP/server/src/main.ts" \
    --core "$APP/core" --fonts "$APP/fonts" --fplib "$APP/fplib" --symlib "$APP/symlib" --app "$APP/web" \
    --demos "$DEMOS" --out "$OUT" >"$OUT/$id.log" 2>&1 || status=$?
  echo "$1: $([ $status = 0 ] && echo ok || echo "FAILED, $OUT/$id.log")"
  [ $status = 0 ] || tail -5 "$OUT/$id.log"
  return $status
}
export -f one
export T OUT APP DEMOS PLAYWRIGHT HIDE
run() { printf '%s\n' "$@" | xargs -P "${JOBS_AT_ONCE:-6}" -I{} bash -c 'one {}'; }

if [ "${1:-}" = places ]; then
  shift
  [ $# -gt 0 ] || die "which places? (app/src/places/places.ts)"
  at_once=${JOBS_AT_ONCE:-6}
  rm -f "$OUT"/places-*.ids
  n=0
  for id; do
    f=$OUT/places-$((n++ % at_once))-0.ids
    [ ! -s "$f" ] || printf , >>"$f"
    printf %s "$id" >>"$f"
  done
  batches=()
  for f in "$OUT"/places-*.ids; do b=$(basename "$f" .ids); batches+=("places@${b#places-}"); done
  run "${batches[@]}"
  exit 0
fi

if [ "${1:-}" != clips ]; then
  [ $# -gt 0 ] || set -- view-3d simulator gerbers symbol-editor footprint-editor length-tuning agents share plugins drc \
    erc bom calculator pin-planner schematic board-setup
  run "$@"
  exit 0
fi

command -v nvidia-smi >/dev/null && nvidia-smi -L >&2 || die "no NVIDIA GPU here (nvidia-smi): the demos are encoded on the GPU"
encoders=$(ffmpeg -hide_banner -encoders 2>/dev/null)
for e in av1_nvenc h264_nvenc; do grep -q " $e " <<<"$encoders" || die "ffmpeg has no $e"; done
rm -f "$OUT"/clips/*/*.png
run clip-tune@{0-16,16-31,31-46,46-61,61-76,76-91} clip-view-3d@{0-30,30-60,60-90,90-120,120-150,150-180}
# The tuning runs there and back: its way back is the same frames again
for t in light dark; do
  for ((i = 91; i < 180; i++)); do cp "$OUT/clips/tune-$t/$(printf %05d $((180 - i))).png" "$OUT/clips/tune-$t/$(printf %05d "$i").png"; done
done
# As scripts/site-shots-test.sh encodes its clips: 30 fps, 1920 px wide, AV1 and H.264, about 1 MB each
mkdir -p "$OUT/encoded"
for dir in "$OUT"/clips/*-light "$OUT"/clips/*-dark; do
  name=$(basename "$dir")
  frames=$(find "$dir" -name '*.png' | wc -l)
  [ "$frames" = 180 ] || die "$name has $frames frames, not 180"
  rate=$((8 * 1000 * 92 / 100 * 30 / frames))
  for codec in av1 h264; do
    args=(-c:v "${codec}_nvenc" -preset p7 -tune hq -rc vbr -multipass fullres -rc-lookahead 32 -g 600
      -b:v "${rate}k" -maxrate "$((rate * 2))k" -bufsize "$((rate * 4))k")
    [ "$codec" = h264 ] && args+=(-profile:v high)
    ffmpeg -hide_banner -loglevel error -y -init_hw_device cuda=gpu:0 -filter_hw_device gpu \
      -framerate 30 -i "$dir/%05d.png" \
      -vf "scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,hwupload,scale_cuda=1920:-2:interp_algo=lanczos" \
      "${args[@]}" -color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv \
      -an -movflags +faststart "$OUT/encoded/$name.$codec.mp4"
  done
  cp "$dir/00000.png" "$OUT/encoded/$name.png"
done
ls -l "$OUT/encoded" >&2
