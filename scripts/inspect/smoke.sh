#!/usr/bin/env bash
# M11 f3 core-level test: Board Statistics and the inspection reports (core-harness/src/pcb_inspect.h).
#  1. scripts/project-sync/smoke.sh with scripts/inspect/steps.json on three copies of each project, native and
#     wasm: Board Statistics with the dialog's options, the same on the live board and a fresh load of the saved
#     board; every step converges, native == wasm.
#  2. KiCad reading the result (scripts/inspect/oracle.py): the pristine kicad-cli's `pcb export stats` on the
#     final board with each set of options gives the same report as our core.
#
#   scripts/inspect/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/inspect/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/inspect
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT/oracle"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb demos/video/video.kicad_pcb)

status=0
log "Board Statistics and inspection report steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/inspect/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad reading the final board: kicad-cli's board statistics"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/inspect/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
