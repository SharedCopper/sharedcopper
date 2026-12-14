#!/usr/bin/env bash
# Core-level selection test: KiCad's PCB_SELECTION_TOOL in the core (core-harness/src/selection.h).
#  1. selection-plan.mjs explores the board with the wasm core and writes a script of selection steps
#     with pcbnew's expected answers (click, modifiers, box, drag start, long click, filter, locked
#     items, the edit tools' selection);
#  2. the native harness and the wasm harness replay it (`core-harness select`);
#  3. selection-check.mjs: native == wasm at every step, and the expectations hold.
# Then the same native/wasm comparison on a grid of clicks over a dense corpus board, and Tab (Altium's) on it.
#
#   scripts/selection/smoke.sh [board.kicad_pcb] [dense-board.kicad_pcb]
#   (defaults: the ESP-XB2 head test copy; KiCad's vme-wren demo)
# Output: build/selection/smoke/ (scripts, native/wasm answers, report-*.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
dense=${2:-$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb}
OUT=$BUILD/selection/smoke
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
CORE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs
for f in "$board" "$dense" "$NATIVE" "$WASM" "$CORE"; do [ -e "$f" ] || die "missing $f"; done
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

# Each run works on its own copy of the board (with its project file)
copy_board() { # board name -> path of the copy
  local src=$1 name=$2 stem dir
  stem=$(basename "$src" .kicad_pcb)
  dir=$OUT/$name
  mkdir -p "$dir"
  cp "$src" "$dir/"
  [ -f "${src%.kicad_pcb}.kicad_pro" ] && cp "${src%.kicad_pcb}.kicad_pro" "$dir/"
  printf '%s' "$dir/$stem.kicad_pcb"
}

replay() { # tag board script -> native and wasm answers (native-<tag>.json, wasm-<tag>.json)
  local tag=$1 src=$2 script=$3 side b cfg
  local -a cmd
  for side in native wasm; do
    b=$(copy_board "$src" "$side-$tag")
    cfg=$(config_dir "$side-$tag")
    if [ "$side" = native ]; then cmd=(in_image native env "KICAD_CONFIG_HOME=$cfg" "$NATIVE")
    else cmd=(in_image emsdk env "KICAD_CONFIG_HOME=$cfg" node "$WASM"); fi
    "${cmd[@]}" select "$b" "$script" "$OUT/$side-$tag.json" >>"$OUT/log.txt" 2>&1 ||
      { log "$side harness failed on $tag (see log.txt)"; tail -5 "$OUT/log.txt" >&2; return 1; }
  done
}

status=0
log "plan on $(basename "$board")"
in_image emsdk node "$ROOT/core-harness/test/selection-plan.mjs" "$CORE" "$board" "$OUT/script-flows.json" 2>&1 | tee -a "$OUT/log.txt" || status=1
log "replay: native and wasm"
replay flows "$board" "$OUT/script-flows.json" || status=1
in_image emsdk node "$ROOT/core-harness/test/selection-check.mjs" "$OUT/script-flows.json" "$OUT/native-flows.json" \
  "$OUT/wasm-flows.json" "$OUT/report-flows.json" || status=1

log "grid of clicks on $(basename "$dense")"
in_image emsdk node "$ROOT/core-harness/test/selection-plan.mjs" "$CORE" "$dense" "$OUT/script-grid.json" --grid 40 2>&1 | tee -a "$OUT/log.txt" || status=1
replay grid "$dense" "$OUT/script-grid.json" || status=1
in_image emsdk node "$ROOT/core-harness/test/selection-check.mjs" "$OUT/script-grid.json" "$OUT/native-grid.json" \
  "$OUT/wasm-grid.json" "$OUT/report-grid.json" || status=1

log "Tab (Altium's) on $(basename "$dense")"
in_image emsdk node "$ROOT/core-harness/test/selection-plan.mjs" "$CORE" "$dense" "$OUT/script-tab.json" --tab 2>&1 | tee -a "$OUT/log.txt" || status=1
replay tab "$dense" "$OUT/script-tab.json" || status=1
in_image emsdk node "$ROOT/core-harness/test/selection-check.mjs" "$OUT/script-tab.json" "$OUT/native-tab.json" \
  "$OUT/wasm-tab.json" "$OUT/report-tab.json" || status=1
exit "$status"
