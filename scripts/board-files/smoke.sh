#!/usr/bin/env bash
# Core-level test of the files a board exchanges with other programs (core-harness/test/board-files-smoke.mjs): netlists,
# Specctra designs and sessions, footprint reports, and footprint associations.
#
#   scripts/board-files/smoke.sh [demo name ...]
# Output: build/board-files-smoke/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/board-files-smoke
mkdir -p "$OUT"
status=0
in_image emsdk node "$ROOT/core-harness/test/board-files-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos" "$@" >"$OUT/stdout.txt" 2>"$OUT/log.txt" || status=1
cat "$OUT/stdout.txt" "$OUT/log.txt" | grep -E "^(ok|FAIL) |checks passed" || tail -20 "$OUT/log.txt"
exit $status
