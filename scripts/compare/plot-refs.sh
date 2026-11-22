#!/usr/bin/env bash
# Reference plots for the viewer comparison: the native kicad-cli oracle's `pcb export png` of
# single layers without drill marks, so their coverage can be compared pixel for pixel with the
# viewer's rendering of the same layer (app/test/run.mjs). Anti-aliased: with --no-antialias Cairo
# drops lines thinner than a pixel (pic_programmer's board edge vanished at 150 dpi).
#
#   scripts/compare/plot-refs.sh [board-stem ...]   (boards from the last scripts/compare runs)
#   env: DPI (default 200), LAYERS (default F.Cu,B.Cu,F.SilkS,Edge.Cuts)
# Output: build/viewer/refs/<stem>/<layer with . -> _>/<kicad-cli's file name>.png
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

DPI=${DPI:-200}
LAYERS=${LAYERS:-F.Cu,B.Cu,F.SilkS,Edge.Cuts}
RUNS=$BUILD/compare/runs
OUT=$BUILD/viewer/refs
ORACLE_PREFIX=${ORACLE_PREFIX:-$BUILD/native/oracle-install}
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)

stems=("$@")
if [ ${#stems[@]} -eq 0 ]; then
  for d in "$RUNS"/*/oracle/drc; do stems+=("$(basename "$(dirname "$(dirname "$d")")")"); done
fi

cfg=$BUILD/viewer/cfg
for v in "$cfg" "$cfg/10.99"; do
  mkdir -p "$v"
  printf 'MaximumThreads=8\n' >"$v/kicad_advanced"
  printf '(fp_lib_table\n  (version 7)\n)\n' >"$v/fp-lib-table"
  printf '(sym_lib_table\n  (version 7)\n)\n' >"$v/sym-lib-table"
done

for stem in "${stems[@]}"; do
  board=$RUNS/$stem/oracle/drc/$stem.kicad_pcb
  [ -f "$board" ] || { echo "skip $stem: no $board" >&2; continue; }
  IFS=, read -ra ls <<<"$LAYERS"
  for layer in "${ls[@]}"; do
    d=$OUT/$stem/${layer//./_}
    rm -rf "$d"; mkdir -p "$d"
    start=$(date +%s%3N)
    in_image native env LC_ALL=C TZ=UTC KICAD_CONFIG_HOME="$cfg" LD_LIBRARY_PATH="$ORACLE_PREFIX/lib" \
      KICAD_STOCK_DATA_HOME="$ORACLE_PREFIX/share/kicad" FONTCONFIG_FILE="$FONTS/fonts.conf" \
      "$ORACLE_PREFIX/bin/kicad-cli" pcb export png --layers "$layer" --dpi "$DPI" \
      --drill-shape-opt 0 -o "$d" "$board" >"$d.log" 2>&1 || { echo "  $stem $layer FAILED" >&2; tail -5 "$d.log" >&2; continue; }
    echo "  $stem $layer $(( $(date +%s%3N) - start )) ms: $(ls "$d")" >&2
  done
done
