#!/usr/bin/env bash
# The M0 measurement suite: comparisons on the corpus, the Embind smoke test, and module sizes.
# Output: build/compare/summary.txt, build/compare/embind.jsonl, build/compare/sizes.txt.
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"
C=$BUILD/compare
K=$BUILD/wasm/kicad/extra/core-harness

bash "$ROOT/scripts/compare/run.sh" \
  demos/pic_programmer/pic_programmer.kicad_pcb \
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb \
  demos/stickhub/StickHub.kicad_pcb \
  demos/cm5_minima/CM5_MINIMA_3.kicad_pcb \
  demos/video/video.kicad_pcb \
  demos/tiny_tapeout/tinytapeout-demo.kicad_pcb \
  qa/data/pcbnew/api_kitchen_sink.kicad_pcb \
  qa/data/pcbnew/intersectingzones.kicad_pcb \
  qa/data/pcbnew/issue23339_zone_layer_rules.kicad_pcb \
  demos/vme-wren/vme-wren.kicad_pcb

: >"$C/embind.jsonl"
for b in pic_programmer video; do
  in_image emsdk node "$ROOT/core-harness/test/embind-smoke.mjs" "$K/kicad-web-core.mjs" \
    "$C/runs/$b/oracle/drc/$b.kicad_pcb" \
    "$C/runs/$b/oracle/upgrade/$b.kicad_pcb" 2>/dev/null | tail -1 >>"$C/embind.jsonl" || true
done
in_image emsdk node "$ROOT/core-harness/test/sizes.mjs" "$K/core-harness.wasm" "$K/kicad-web-core.wasm" \
  "$K/kicad-web-core.mjs" | tee "$C/sizes.txt"
cat "$C/embind.jsonl"
