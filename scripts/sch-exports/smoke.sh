#!/usr/bin/env bash
# M10 f core-level test: kicad-cli's schematic plots and netlists as the core's jobs (core-harness/src/sch_exports.h,
# KiCad patch 0077), as the server runs them: on a project's files loaded fresh.
#  1. scripts/project-sync/smoke.sh with scripts/sch-exports/steps.json on three copies of each project: two
#     collaborative edits (Setup's text size and junctions, a text variable); the server copy's files are the
#     final files.
#  2. Every export of scripts/sch-exports/exports.json (the eight netlist formats; SVG in colour and black and white
#     without the drawing sheet, DXF, PostScript, PDF of every page and of page 1, PNG) on the final files by the
#     pristine pinned kicad-cli, by the native harness and by the wasm harness (`core-harness sch export`):
#     native == wasm == kicad-cli for every file, but for what carries the time, the tool's version and the
#     input's path (scripts/sch-exports/oracle.py).
#
#   scripts/sch-exports/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/sch-exports/ (sync/: the project-sync smoke's files; oracle/<project>/{cli,native,wasm}-<n>/;
# summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/sch-exports
ORACLE=$BUILD/native/oracle-install
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
SRC=$BUILD/src/kicad
EXPORTS=$ROOT/scripts/sch-exports/exports.json
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
for f in "$NATIVE" "$WASM"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT/oracle"
# (UTF-8: a value such as "100µF" is read as text, as desktop KiCad reads it; the C locale drops the µ)
export LC_ALL=C.UTF-8 TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

status=0
log "Collaborative edits (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/sch-exports/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
log "kicad-cli and the native harness on the final files"
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/sch-exports/oracle.py" prepare \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$NATIVE" "$EXPORTS" "$OUT/sync" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1

log "the wasm harness on the final files"
# Side by side, each job with its own copy of the settings kicad-cli and the native harness left in $OUT/oracle/cfg
# (scripts/compare/parallel-jobs.sh)
in_image emsdk env "KICAD_WEB_FONT_DIRS=$FONTS" bash "$ROOT/scripts/compare/parallel-jobs.sh" \
  "$OUT/oracle/jobs.tsv" "$OUT/oracle/cfg" "$((JOBS / 2))" node "$WASM" sch export
failed=$(while IFS=$'\t' read -r sch kind opts dir; do
  [ -n "$sch" ] || continue
  [ "$(cat "$dir.rc")" = 0 ] || echo "  wasm $kind $opts on $sch failed: $(tail -c 300 "$dir.stderr")"
done <"$OUT/oracle/jobs.tsv")
[ -z "$failed" ] || { printf '%s\n' "$failed" | tee -a "$OUT/summary.txt"; status=1; }

log "native == wasm == kicad-cli"
in_image native python3 -I "$ROOT/scripts/sch-exports/oracle.py" compare "$EXPORTS" "$OUT/oracle" "${projects[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
