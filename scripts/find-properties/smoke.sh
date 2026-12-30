#!/usr/bin/env bash
# Core-level test of Find by Properties and Match Properties (core-harness/test/find-properties-smoke.mjs): every property
# of the items on whole boards, and the expression each search makes, on KiCad's own evaluator.
#
#   scripts/find-properties/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/find-properties-smoke/log.txt
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
OUT=$BUILD/find-properties-smoke
mkdir -p "$OUT"
demos=$BUILD/src/kicad/demos
boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=("$demos"/{complex_hierarchy/complex_hierarchy,pic_programmer/pic_programmer,constraints/constraints,microwave/microwave,multichannel/multichannel_mixer}.kicad_pcb)
status=0
in_image emsdk node "$ROOT/core-harness/test/find-properties-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
  "${boards[@]}" >"$OUT/stdout.txt" 2>"$OUT/log.txt" || status=1
grep -E "^(ok|FAIL) |checks passed" "$OUT/log.txt" || tail -20 "$OUT/log.txt"
exit $status
