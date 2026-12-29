#!/usr/bin/env bash
# Core-level test of moving items as KiCad's tools do (core-harness/test/board-moves-smoke.mjs; core-harness/src/move_aim.cpp
# and KiCad patches 0179 and 0180): what a pointer picks up and where it puts it, alignment guides, Pack and Move, Grab
# Nearest Unconnected Footprints, Mirror about a line, and Copy with Reference, each shared through a second copy and undone.
#   scripts/board-moves/smoke.sh
# Output: build/board-moves/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-moves
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/board-moves-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
