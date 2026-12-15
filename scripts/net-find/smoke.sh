#!/usr/bin/env bash
# M11 f2 core-level test: Find and the net inspector (core-harness/src/pcb_find.h, pcb_net_inspector.h).
#  1. scripts/project-sync/smoke.sh with scripts/net-find/steps.json on three copies of each project, native and
#     wasm: Find with each of the dialog's options gives the hits a fresh load of the saved board gives; a DRC
#     marker found; the inspector's nets the same on the live board and a fresh load; Rename Net and Delete Net
#     as op groups every copy follows, refused for a name in use, an empty name or a gone net, and undone; every
#     step converges, native == wasm.
#  2. The board file (scripts/net-find/oracle.py): the last list's nets, pads, vias and routed lengths against a
#     count over the final saved board.
#
#   scripts/net-find/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/net-find/ (sync/: the project-sync smoke's files; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/net-find
rm -rf "$OUT"
mkdir -p "$OUT"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb demos/video/video.kicad_pcb)

status=0
log "Find and net inspector steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/net-find/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "The board file: nets, pads, vias and routed lengths"
python3 -I "$ROOT/scripts/net-find/oracle.py" "$OUT/sync" "${projects[@]/#/$BUILD/src/kicad/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
