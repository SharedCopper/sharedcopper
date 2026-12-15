#!/usr/bin/env bash
# M11 f4 core-level test: pcbnew's Measure tool (core-harness/src/pcb_measure.h).
#  scripts/project-sync/smoke.sh with scripts/measure/steps.json on three copies of each project, native and
#  wasm: the ruler's figures for scripted points (and in each unit), a drag, Shift's 45° steps, the origin
#  snapping onto a footprint's origin on its pad, Esc clearing the ruler then ending the tool, the ruler drawn
#  and redrawn by the viewer; nothing is an op (every step converges); native == wasm.
#
#   scripts/measure/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/measure/ (sync/: the project-sync smoke's files; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/measure
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb demos/video/video.kicad_pcb)

log "Measure tool steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/measure/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt"
