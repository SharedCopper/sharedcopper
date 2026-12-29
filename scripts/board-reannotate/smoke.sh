#!/usr/bin/env bash
# Core-level test of Reannotate by Position (core-harness/test/board-reannotate-smoke.mjs;
# core-harness/src/board_reannotate.cpp): orders, scopes, what is left alone, and demo projects' schematics following.
#   scripts/board-reannotate/smoke.sh
# Output: build/board-reannotate/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-reannotate
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/board-reannotate-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$BUILD/src/kicad/demos" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
