#!/usr/bin/env bash
# Edit Library Links, Compare with Library, and a definition that changes under placed symbols, under Node
# (core-harness/test/library-links-smoke.mjs).
#
#   scripts/library-links/smoke.sh
# Output: build/library-links/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
demo=pic_programmer
OUT=$BUILD/library-links
mkdir -p "$OUT"
set +e
in_image emsdk node "$ROOT/core-harness/test/library-links-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "$BUILD/src/kicad/demos/$demo" "$demo.kicad_sch" >"$OUT/log.txt" 2>&1
status=$?
set -e
grep -E "^(ok|FAIL) " "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
