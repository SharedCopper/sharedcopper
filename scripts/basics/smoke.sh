#!/usr/bin/env bash
# Core-level test of the editing basics (core-harness/test/basics-smoke.mjs): rotate, flip, box
# selection, copy and paste (one item and the whole board), each shared through a server copy.
#   scripts/basics/smoke.sh [board.kicad_pcb]   (default: the ESP-XB2 head test copy)
# Output: build/basics/smoke/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
board=${1:-$ROOT/.cache/testboards/esp-xb2-head/esp-xb2-head.kicad_pcb}
OUT=$BUILD/basics/smoke
mkdir -p "$OUT"
set +e
OUT_BOARD=$OUT/final.kicad_pcb OUT=$OUT/report.json \
  node "$ROOT/core-harness/test/basics-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$board" >"$OUT/stdout.json" 2>"$OUT/log.txt"
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
