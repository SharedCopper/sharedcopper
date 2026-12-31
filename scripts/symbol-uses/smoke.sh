#!/usr/bin/env bash
# Core-level test of what symbols say about footprints (core-harness/test/symbol-uses-smoke.mjs;
# core-harness/src/sch_symbols.h LibSymbolUses()): a library of the test's, and KiCad's libraries against the index that
# scripts/symlib/ bundles.
#   scripts/symbol-uses/smoke.sh
# Output: build/symbol-uses/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/symbol-uses
mkdir -p "$OUT"
SYMLIB=$(bash "$ROOT/scripts/symlib/fetch.sh" | tail -1)
status=0
in_image emsdk node "$ROOT/core-harness/test/symbol-uses-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$SYMLIB" \
  2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
