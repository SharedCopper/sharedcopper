#!/usr/bin/env bash
# M11 g core-level test: kicad-cli's board exports as the core's jobs (core-harness/src/pcb_exports.h, KiCad patch
# 0081), as the server runs them: on a board loaded fresh. Every export of scripts/pcb-exports/exports.json
# (Gerbers three ways, drill files with maps and a report, positions, IPC-2581, ODB++, IPC-D-356, GenCAD, HyperLynx,
# SVG, DXF, PDF, PostScript and PNG plots, statistics, stackup, the BOM) on each board by the pristine pinned
# kicad-cli, by the native harness and by the wasm harness (`core-harness export`): native == wasm == kicad-cli for
# every file, but for what carries the time, the tool's version and the input's path (scripts/pcb-exports/oracle.py,
# scripts/lib/export_compare.py).
#
#   scripts/pcb-exports/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/pcb-exports/ (<board>/{cli,native,wasm}-<n>/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/pcb-exports
ORACLE=$BUILD/native/oracle-install
NATIVE=$BUILD/native/core/extra/core-harness/core-harness
WASM=$BUILD/wasm/kicad/extra/core-harness/core-harness.js
SRC=$BUILD/src/kicad
EXPORTS=$ROOT/scripts/pcb-exports/exports.json
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
for f in "$NATIVE" "$WASM"; do [ -e "$f" ] || die "missing $f"; done
rm -rf "$OUT"
mkdir -p "$OUT"
# (UTF-8, as the core runs: values such as "100µF" are text)
export LC_ALL=C.UTF-8 TZ=UTC

boards=("$@")
[ ${#boards[@]} -gt 0 ] || boards=(demos/pic_programmer/pic_programmer.kicad_pcb demos/video/video.kicad_pcb
  demos/complex_hierarchy/complex_hierarchy.kicad_pcb
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb
  demos/stickhub/StickHub.kicad_pcb demos/cm5_minima/CM5_MINIMA_3.kicad_pcb
  demos/tiny_tapeout/tinytapeout-demo.kicad_pcb)

status=0
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
log "kicad-cli and the native harness"
in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
  "KICAD_WEB_FONT_DIRS=$FONTS" python3 -I "$ROOT/scripts/pcb-exports/oracle.py" prepare \
  "$ORACLE/bin/kicad-cli" "$ORACLE/lib" "$NATIVE" "$EXPORTS" "$OUT" "${boards[@]/#/$SRC/}" |
  tee "$OUT/summary.txt" || status=1

log "the wasm harness"
# Side by side, each job with its own copy of the settings kicad-cli and the native harness left in $OUT/cfg
# (scripts/compare/parallel-jobs.sh)
in_image emsdk env "KICAD_WEB_FONT_DIRS=$FONTS" bash "$ROOT/scripts/compare/parallel-jobs.sh" \
  "$OUT/jobs.tsv" "$OUT/cfg" "$((JOBS / 2))" node "$WASM" export
{
  first=1
  printf "{"
  while IFS=$'\t' read -r pcb cmd opts dir; do
    [ -n "$pcb" ] || continue
    rc=$(cat "$dir.rc")
    [ $first = 1 ] || printf ","
    first=0
    printf '\n "%s %s wasm": %d' "$(basename "$(dirname "$dir")")" "${dir##*-}" "$rc"
  done <"$OUT/jobs.tsv"
  printf "\n}\n"
} >"$OUT/codes-wasm.json"

log "native == wasm == kicad-cli"
in_image native python3 -I "$ROOT/scripts/pcb-exports/oracle.py" compare "$EXPORTS" "$OUT" "${boards[@]/#/$SRC/}" |
  tee -a "$OUT/summary.txt" || status=1
exit "$status"
