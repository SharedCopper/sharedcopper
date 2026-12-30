#!/usr/bin/env bash
# M13 core-level test: the 3D view's scene (core-harness/src/board_scene.h). `core-harness scene` on KiCad's demo
# boards, native and wasm, each read and checked as the page reads it (scripts/view3d/check.mjs), native == wasm. Then
# Render Image (core-harness/test/view3d-smoke.mjs) and a footprint's 3D models (fp-models-smoke.mjs) in the wasm core,
# and the VRML and IDF exports (export-3d-smoke.mjs) in the one with OpenCASCADE.
#
#   scripts/view3d/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/view3d/ (native/ and wasm/: the scenes; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/view3d
SRC=$BUILD/src/kicad
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
boards=("$@")
# (two sides and through holes; blind vias with a drill of 10 nm, a stackup's colors, and zones on inner layers; one
#  side; no outline; slots, and parts on both sides)
[ ${#boards[@]} -gt 0 ] || boards=(demos/pic_programmer/pic_programmer.kicad_pcb
  demos/royalblue54L_feather/RoyalBlue54L-Feather.kicad_pcb demos/ecc83/ecc83-pp.kicad_pcb
  demos/constraints/constraints.kicad_pcb demos/stickhub/StickHub.kicad_pcb)
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
rm -rf "$OUT"
mkdir -p "$OUT/native" "$OUT/wasm"
export LC_ALL=C TZ=UTC

config_dir() { # name -> fresh KICAD_CONFIG_HOME
  local d=$OUT/cfg/$1
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  done
  printf '%s' "$d"
}

status=0
for pcb in "${boards[@]}"; do
  name=$(basename "$pcb" .kicad_pcb)
  scenes=()
  for side in native wasm; do
    # (a copy: loading a board may write beside it)
    work=$OUT/runs/$side-$name
    mkdir -p "$work"
    cp "$SRC/${pcb%.kicad_pcb}".kicad_p* "$work/"
    ENV=(env "KICAD_CONFIG_HOME=$(config_dir "$side-$name")" "KICAD_WEB_FONT_DIRS=$FONTS" "FONTCONFIG_FILE=$FONTS/fonts.conf")
    case $side in
      native) CMD=(in_image native "${ENV[@]}" "$NATIVE") ;;
      wasm)   CMD=(in_image emsdk "${ENV[@]}" node "$WASM") ;;
    esac
    if ! "${CMD[@]}" scene "$work/$name.kicad_pcb" '{}' "$OUT/$side/$name.scene" >>"$OUT/log.txt" 2>&1; then
      log "scene: $side failed on $name (log.txt)"
      status=1
    fi
    scenes+=("$OUT/$side/$name.scene")
  done
  in_image playwright node "$ROOT/scripts/view3d/check.mjs" "$SRC/$pcb" "${scenes[@]}" | tee -a "$OUT/summary.txt" || status=1
done
for pcb in demos/pic_programmer/pic_programmer.kicad_pcb demos/ecc83/ecc83-pp.kicad_pcb; do
  in_image emsdk node "$ROOT/core-harness/test/view3d-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$SRC/$pcb" 2>"$OUT/render.txt" || status=1
  grep -E "^(ok|FAIL) " "$OUT/render.txt" | tee -a "$OUT/summary.txt" || tail -20 "$OUT/render.txt"
done
in_image emsdk node "$ROOT/core-harness/test/fp-models-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$SRC/demos/stickhub/StickHub.kicad_pcb" 2>"$OUT/models.txt" || status=1
grep -E "^(ok|FAIL) " "$OUT/models.txt" | tee -a "$OUT/summary.txt" || tail -20 "$OUT/models.txt"
in_image emsdk node "$ROOT/core-harness/test/export-3d-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core-mcad.mjs" "$SRC/demos" 2>"$OUT/exports.txt" || status=1
grep -E "^(ok|FAIL) " "$OUT/exports.txt" | tee -a "$OUT/summary.txt" || tail -20 "$OUT/exports.txt"
exit "$status"
