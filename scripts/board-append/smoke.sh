#!/usr/bin/env bash
# Core-level test of Append Board (core-harness/test/board-append-smoke.mjs; core-harness/src/pcb_design_blocks.cpp):
# layers, nets, the group, Esc, undo, and a second copy, on small boards and on KiCad's demos.
#   scripts/board-append/smoke.sh
# Output: build/board-append/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-append
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/board-append-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$BUILD/src/kicad/demos" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
