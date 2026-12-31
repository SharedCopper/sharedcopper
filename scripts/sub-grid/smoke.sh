#!/usr/bin/env bash
# Core-level test of sub-grids, and the footprints that turn with them (core-harness/test/sub-grid-smoke.mjs) on
# demo boards.
#   scripts/sub-grid/smoke.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
status=0
for board in cm5_minima/CM5_MINIMA_3 pic_programmer/pic_programmer kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213; do
  in_image emsdk node "$ROOT/core-harness/test/sub-grid-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
    "$BUILD/src/kicad/demos/$board.kicad_pcb" || status=1
done
exit $status
