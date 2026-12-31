#!/usr/bin/env bash
# Core-level test of Remove Unused Pads, Swap Layers, and Global Deletions (core-harness/test/bulk-edit-smoke.mjs) on
# demo boards with inner layers: tuned tracks and groups on one, blind and micro vias and teardrops on the other.
#   scripts/bulk-edit/smoke.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
status=0
for board in cm5_minima/CM5_MINIMA_3 royalblue54L_feather/RoyalBlue54L-Feather; do
  in_image emsdk node "$ROOT/core-harness/test/bulk-edit-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" \
    "$BUILD/src/kicad/demos/$board.kicad_pcb" || status=1
done
exit $status
