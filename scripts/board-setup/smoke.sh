#!/usr/bin/env bash
# M11 e1 core-level test: Board Setup's Net Classes and Text Variables (the project file's pieces the board shares
# with the schematic: core-harness/src/project_pieces.h), changed from the board.
#  1. scripts/project-sync/smoke.sh with scripts/board-setup/steps.json on three copies of each project, native and
#     wasm: the Default's clearance, track width and via size changed, a class added with pcbnew's columns and two
#     pattern assignments, a text variable, an undo, each on the board and then the same change on the schematic
#     (as the page sends both); KiCad's refusals (a class name in use, the Default's clearance removed, a clearance
#     over 500 mm) the same on both; every step converges, every copy's board holds what its schematic holds,
#     native == wasm (DRC's report on the live board included).
#  2. KiCad reading the result (scripts/board-setup/oracle.py): both copies of the project file hold the last
#     state, and the pristine pinned kicad-cli's DRC on the saved board with the board's project file equals our
#     core's DRC on the live board (the net classes took effect in the session as on loading), and differs from its
#     DRC on the original files.
#
#   scripts/board-setup/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/board-setup/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/board-setup
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT/oracle"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

status=0
log "Board Setup steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/board-setup/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad reading the final files: both project files, kicad-cli's DRC"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/board-setup/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
