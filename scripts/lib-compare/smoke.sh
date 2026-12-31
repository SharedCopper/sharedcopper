#!/usr/bin/env bash
# Core-level test of Compare with File for libraries (core-harness/test/lib-compare-smoke.mjs;
# core-harness/src/lib_compare.h): two symbol libraries and two footprint libraries that differ in known ways.
#   scripts/lib-compare/smoke.sh
# Output: build/lib-compare/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/lib-compare
mkdir -p "$OUT"
status=0
in_image emsdk node "$ROOT/core-harness/test/lib-compare-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
