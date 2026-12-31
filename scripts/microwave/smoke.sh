#!/usr/bin/env bash
# Core-level test of the microwave shapes (core-harness/test/microwave-smoke.mjs) on demo boards.
#   scripts/microwave/smoke.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
status=0
for board in complex_hierarchy/complex_hierarchy kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213; do
  in_image emsdk node "$ROOT/core-harness/test/microwave-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
    "$BUILD/src/kicad/demos/$board.kicad_pcb" || status=1
done
exit $status
