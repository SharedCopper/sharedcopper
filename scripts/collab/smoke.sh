#!/usr/bin/env bash
# Core-level collaboration test + protobuf round-trip fidelity report (core-harness/test/collab-smoke.mjs)
# on the corpus, with the wasm core under Node, after items that share a KIID (duplicate-kiids-smoke.mjs). Run where the core was built (sentinel).
#   scripts/collab/smoke.sh [main-board-stem] [fidelity-board-stem ...]
# Output: build/collab/smoke.json (+ smoke.log), summary on stdout.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
main=${1:-pic_programmer}
shift || true
more=("$@")
[ ${#more[@]} -gt 0 ] || more=(StickHub video tinytapeout-demo api_kitchen_sink complex_hierarchy vme-wren CM5_MINIMA_3
  intersectingzones issue23339_zone_layer_rules)
runs=$BUILD/compare/runs
board() { echo "$runs/$1/oracle/drc/$1.kicad_pcb"; }
args=()
for b in "${more[@]}"; do args+=("$(board "$b")"); done
mkdir -p "$BUILD/collab"
node "$ROOT/core-harness/test/duplicate-kiids-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs"
set +e
OUT=$BUILD/collab/smoke.json node "$ROOT/core-harness/test/collab-smoke.mjs" \
  "$BUILD/wasm/kicad/extra/core-harness/kicad-web-core.mjs" "$(board "$main")" "${args[@]}" >"$BUILD/collab/smoke.log" 2>&1
status=$?
set -e
python3 "$ROOT/scripts/collab/smoke-summary.py" "$BUILD/collab/smoke.json" || tail -30 "$BUILD/collab/smoke.log"
exit $status
