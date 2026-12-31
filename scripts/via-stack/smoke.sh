#!/usr/bin/env bash
# Core-level test of Place Microvia Stacks, its properties, and Create Microvia Stack (core-harness/test/via-stack-smoke.mjs) on
# demo boards with inner layers.
#   scripts/via-stack/smoke.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
status=0
for board in cm5_minima/CM5_MINIMA_3 royalblue54L_feather/RoyalBlue54L-Feather kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213; do
  in_image emsdk node "$ROOT/core-harness/test/via-stack-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
    "$BUILD/src/kicad/demos/$board.kicad_pcb" || status=1
done
exit $status
