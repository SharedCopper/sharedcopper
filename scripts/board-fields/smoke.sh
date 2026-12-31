#!/usr/bin/env bash
# Core-level test of the board's Footprint Fields Table (core-harness/test/board-fields-smoke.mjs;
# core-harness/src/board_fields_table.cpp): edits, a new field, scopes, design variants, the BOM and the board's presets,
# each shared through a second copy and undone, and what others change while the table is open.
#   scripts/board-fields/smoke.sh
# Output: build/board-fields/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-fields
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/board-fields-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$BUILD/src/kicad/demos/complex_hierarchy" \
  complex_hierarchy.kicad_pcb >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
