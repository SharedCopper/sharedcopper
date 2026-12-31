#!/usr/bin/env bash
# Core-level test of the relative skew of two tracks (core-harness/test/pcb-skew-smoke.mjs; core-harness/src/pcb_skew.h):
# a pair with a detour of a known length on one track, from either end, two tracks that aren't a pair, a via in each pad.
#   scripts/track-skew/smoke.sh
# Output: build/track-skew/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/track-skew
mkdir -p "$OUT"
status=0
in_image emsdk node "$ROOT/core-harness/test/pcb-skew-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
