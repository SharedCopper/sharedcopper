#!/usr/bin/env bash
# M11 f1 core-level test: the DRC panel (core-harness/src/pcb_drc.h).
#  1. scripts/project-sync/smoke.sh with scripts/drc/steps.json on three copies of each project, native and wasm:
#     DRC on the live board finds per check what the server's job finds on the copy as it saves; violations
#     excluded with a comment, included again, undone and their comment edited, as ops every copy follows; a
#     server report shown on another copy; Save Report as text and JSON; a gone violation refused; a custom rule's
#     violations excluded together; a check ignored (its markers gone, listed as ignored) and undone; the parity
#     tests with the project's schematic; Delete All Markers; every step converges, native == wasm.
#  2. KiCad reading the result (scripts/drc/oracle.py): the pristine kicad-cli's DRC on the final board and its
#     project file lists as many excluded violations as our core's and the panel's last run.
#
#   scripts/drc/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/drc/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/drc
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
log "DRC panel steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/drc/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad reading the final files: kicad-cli's DRC with the exclusions"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/drc/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
