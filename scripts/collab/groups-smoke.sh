#!/usr/bin/env bash
# Groups and generators as collaboration ops (core-harness/test/collab-groups-smoke.mjs): the wasm core under
# Node on KiCad demos with groups and tuning patterns. Run where the core was built (sentinel).
#   scripts/collab/groups-smoke.sh [board.kicad_pcb ...]
#   (default: KiCad's CM5_MINIMA_3 and vme-wren demos)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
DEMOS=$BUILD/src/kicad/demos
CORE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs
boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=("$DEMOS/cm5_minima/CM5_MINIMA_3.kicad_pcb" "$DEMOS/vme-wren/vme-wren.kicad_pcb")
for f in "$CORE" "${boards[@]}"; do [ -e "$f" ] || die "missing $f"; done
in_image emsdk node "$ROOT/core-harness/test/collab-groups-smoke.mjs" "$CORE" "${boards[@]}"
