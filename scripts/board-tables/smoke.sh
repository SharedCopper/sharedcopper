#!/usr/bin/env bash
# Core-level test of what KiCad makes of a board for its fabrication drawing (core-harness/test/board-tables-smoke.mjs;
# core-harness/src/board_tables.cpp): characteristics, stackup table, drill chart, drill map, and drill symbols.
#   scripts/board-tables/smoke.sh
# Output: build/board-tables/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-tables
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/board-tables-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
