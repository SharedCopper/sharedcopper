#!/usr/bin/env bash
# Core-level placement test (M6): pcbnew's placement tools on KiCad's own code in the core
# (core-harness/src/placement.h, KiCad patches 0034+).
#  1. placement-plan.mjs picks footprints and pads with the wasm core and writes a script of selection
#     and placement steps, each action between a "boxes" step before and after;
#  2. the native harness and the wasm harness replay it (`core-harness select`);
#  3. placement-check.mjs: native == wasm at every step, and every result is what pcbnew's rules
#     give, recomputed from the boxes before.
#
#   scripts/placement/smoke.sh [board.kicad_pcb ...]
#   (defaults: the ESP-XB2 head test copy; KiCad's vme-wren demo)
# Output: build/placement/smoke/<board>/ (script, native/wasm answers, report.json), log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=("$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb"
  "$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb")
OUT=$BUILD/placement/smoke
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
CORE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs
for f in "${boards[@]}" "$NATIVE" "$WASM" "$CORE"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT"

export LC_ALL=C TZ=UTC
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
export KICAD_WEB_FONT_DIRS=$FONTS

config_dir() { # name -> fresh KICAD_CONFIG_HOME (as scripts/compare/run.sh)
  local d=$OUT/cfg-$1
  for v in "$d" "$d/10.99"; do
    mkdir -p "$v"
    printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
    printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
    printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
  done
  printf '%s' "$d"
}

copy_board() { # board dir -> path of the copy (with its project file)
  local src=$1 dir=$2 stem
  stem=$(basename "$src" .kicad_pcb)
  mkdir -p "$dir"
  cp "$src" "$dir/"
  [ -f "${src%.kicad_pcb}.kicad_pro" ] && cp "${src%.kicad_pcb}.kicad_pro" "$dir/"
  printf '%s' "$dir/$stem.kicad_pcb"
}

status=0
for board in "${boards[@]}"; do
  name=$(basename "$board" .kicad_pcb)
  D=$OUT/$name
  mkdir -p "$D"
  log "plan on $name"
  in_image emsdk node "$ROOT/core-harness/test/placement-plan.mjs" "$CORE" "$board" "$D/script.json" 2>&1 |
    tee -a "$OUT/log.txt" || { status=1; continue; }
  for side in native wasm; do
    b=$(copy_board "$board" "$D/$side")
    cfg=$(config_dir "$name-$side")
    if [ "$side" = native ]; then cmd=(in_image native env "KICAD_CONFIG_HOME=$cfg" "$NATIVE")
    else cmd=(in_image emsdk env "KICAD_CONFIG_HOME=$cfg" node "$WASM"); fi
    "${cmd[@]}" select "$b" "$D/script.json" "$D/$side.json" >>"$OUT/log.txt" 2>&1 ||
      { log "$side harness failed on $name (see log.txt)"; tail -5 "$OUT/log.txt" >&2; status=1; }
  done
  log "check $name"
  in_image emsdk node "$ROOT/core-harness/test/placement-check.mjs" "$D/script.json" "$D/native.json" \
    "$D/wasm.json" "$D/report.json" || status=1
done
exit "$status"
