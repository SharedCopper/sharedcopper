#!/usr/bin/env bash
# The jobs of KiCad's jobsets, under Node (core-harness/test/jobsets-smoke.mjs).
#
#   scripts/jobsets/smoke.sh [demo…]
# Output: build/jobsets/<demo>.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/jobsets
mkdir -p "$OUT"
failed=0
for demo in ${*:-pic_programmer complex_hierarchy}; do
  echo "== $demo"
  in_image emsdk node "$ROOT/core-harness/test/jobsets-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
    "$BUILD/src/kicad/demos/$demo" "$demo" "$BUILD/src/kicad" >"$OUT/$demo.txt" 2>&1 || failed=1
  grep -E "^(ok|FAIL) " "$OUT/$demo.txt" || tail -20 "$OUT/$demo.txt"
done
exit $failed
