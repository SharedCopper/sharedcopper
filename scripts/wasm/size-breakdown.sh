#!/usr/bin/env bash
# Where the bytes of kicad-web-core.wasm come from, per static archive and per group (runs inside
# the emsdk image): scripts/wasm/size_breakdown.py without size-report.sh's wasm-opt passes.
#   in_image emsdk bash scripts/wasm/size-breakdown.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
K=$BUILD/wasm/kicad/extra/core-harness
mapfile -t archives < <(find "$BUILD/wasm/kicad" "$BUILD/wasm/sysroot/lib" \
  "$EM_CACHE/sysroot/lib/wasm32-emscripten" -name '*.a' 2>/dev/null)
python3 "$ROOT/scripts/wasm/size_breakdown.py" "$K/kicad-web-core.wasm" "$K/kicad-web-core.mjs.symbols" \
  /emsdk/upstream/bin/llvm-nm "${archives[@]}"
