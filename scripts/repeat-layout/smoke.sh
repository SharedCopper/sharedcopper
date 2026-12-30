#!/usr/bin/env bash
# Core-level test of Repeat Layout (core-harness/test/repeat-layout-smoke.mjs; core-harness/src/layout_channels.cpp):
# what repeats, the choices, linked layouts, undo, and a second copy, on a KiCad demo with 16 channels.
#   scripts/repeat-layout/smoke.sh
# Output: build/repeat-layout/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/repeat-layout
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/repeat-layout-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$BUILD/src/kicad/demos" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
