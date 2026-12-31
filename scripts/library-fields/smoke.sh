#!/usr/bin/env bash
# Core-level test of the fields tables of a symbol library and a footprint library (core-harness/test/library-fields-smoke.mjs;
# core-harness/src/lib_fields_table.h): edits, derived symbols, a new field, scopes and presets, each shared through a second
# copy and undone, and what others change while the table is open.
#   scripts/library-fields/smoke.sh
# Output: build/library-fields/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/library-fields
DEMOS=$BUILD/src/kicad/demos
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/library-fields-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$DEMOS/pic_programmer/pic_programmer.kicad_sym" \
  "$DEMOS/ecc83/footprints.pretty" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
