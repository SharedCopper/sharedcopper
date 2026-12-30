#!/usr/bin/env bash
# The board module (kicad-web-board: the core without the schematic, core-harness/src/board_faces.cpp) does with a board
# what the full core does: core tests of the board's half, run on it. The full core's own runs are the other steps.
#   scripts/board-module/smoke.sh
# Output: build/board-module/<test>.log
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/board-module
DEMOS=$BUILD/src/kicad/demos
BOARD=$DEMOS/complex_hierarchy/complex_hierarchy.kicad_pcb
mkdir -p "$OUT"
status=0
run() {
  local t=$1
  shift
  if in_image emsdk env "OUT=$OUT/$t.json" "OUT_BOARD=$OUT/$t.kicad_pcb" node "$ROOT/core-harness/test/$t-smoke.mjs" \
    "$BUILD/wasm/kicad/extra/core-harness/kicad-web-board.mjs" "$@" >"$OUT/$t.out" 2>"$OUT/$t.log"; then
    echo "ok   $t: $(grep -cE '^ok ' "$OUT/$t.log" || true) checks"
  else
    echo "FAIL $t"
    grep -E "^FAIL " "$OUT/$t.log" || tail -20 "$OUT/$t.log"
    status=1
  fi
}
run basics "$BOARD"
run board-moves
run board-append "$DEMOS"
run board-tables "$DEMOS"
run repeat-layout "$DEMOS"
run saved-views "$DEMOS"
run embind "$DEMOS/pic_programmer/pic_programmer.kicad_pcb"
exit $status
