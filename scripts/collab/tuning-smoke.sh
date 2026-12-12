#!/usr/bin/env bash
# The length tuning tools (core-harness/test/tuning-smoke.mjs): the wasm core under Node on a KiCad demo with
# single-ended tracks and diff pairs. Run where the core was built (sentinel).
#   scripts/collab/tuning-smoke.sh [board.kicad_pcb]   (default: KiCad's vme-wren demo)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
CORE=$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs
board=${1:-$BUILD/src/kicad/demos/vme-wren/vme-wren.kicad_pcb}
for f in "$CORE" "$board"; do [ -e "$f" ] || die "missing $f"; done
in_image emsdk node "$ROOT/core-harness/test/tuning-smoke.mjs" "$CORE" "$board"
