#!/usr/bin/env bash
# Core-level test of how a board is shown (core-harness/test/saved-views-smoke.mjs; core-harness/src/saved_views.cpp):
# layer presets and viewports of the project, the view from the back, and outlines instead of filled shapes.
#   scripts/saved-views/smoke.sh
# Output: build/saved-views/ (report.json, log.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/saved-views
mkdir -p "$OUT"
status=0
in_image emsdk env "OUT=$OUT/report.json" node "$ROOT/core-harness/test/saved-views-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" >"$OUT/stdout.json" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
