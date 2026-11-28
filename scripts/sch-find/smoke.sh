#!/usr/bin/env bash
# M10 e core-level test: Find / Find and Replace and the net navigator (core-harness/src/sch_find.h).
#  1. scripts/project-sync/smoke.sh with scripts/sch-find/steps.json on three copies of each project, native
#     and wasm: Find with each of the dialog's options (match case, whole words, regex, pins, hidden fields,
#     net names, the current sheet only) lists the same matches on every copy; the net navigator's nets and a
#     net's items; Replace (one match) and Replace All (power symbols' values, references with and without
#     "Replace matches in reference designators") as one op group each, undo and redo: every step converges,
#     native == wasm.
#  2. KiCad reading the result (scripts/sch-find/oracle.py): the pristine pinned kicad-cli's XML netlist of
#     the final files (GND replaced by GND_A) has the nets ours has.
#
#   scripts/sch-find/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/sch-find/ (sync/: the project-sync smoke's files; oracle/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/sch-find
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
log "Find and Replace steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/sch-find/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad reading the final files: kicad-cli's XML netlist"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/sch-find/oracle.py" \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
