#!/usr/bin/env bash
# The schematic Embind check alone (the last part of scripts/compare/sch-suite.sh): kicad-web-core.mjs
# on a few demo hierarchies, against the oracle outputs of a finished suite run.
#   scripts/compare/sch-embind.sh [compare dir, default build/compare-sch]
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
C=${1:-$BUILD/compare-sch}
SRC=$BUILD/src/kicad
K=$BUILD/wasm/kicad/extra/core-harness
: >"$C/embind.jsonl"
for p in complex_hierarchy pic_programmer video kit-dev-coldfire-xilinx_5213; do
  [ -d "$C/runs/$p/oracle" ] || continue
  in_image emsdk node "$ROOT/core-harness/test/sch-embind-smoke.mjs" "$K/kicad-web-core.mjs" \
    "$SRC/demos/$p" "$p.kicad_sch" "$C/runs/$p/oracle/upgrade/$p.kicad_sch.d/$p.kicad_sch" \
    "$C/runs/$p/oracle/erc/erc.json" "$C/runs/$p/oracle/netlist/out.net" \
    "$C/runs/$p/native/netlist/out.net" 2>"$C/runs/$p/embind.log" |
    tail -1 >>"$C/embind.jsonl" || true
done
cat "$C/embind.jsonl"
