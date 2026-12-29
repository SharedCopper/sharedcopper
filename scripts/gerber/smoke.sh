#!/usr/bin/env bash
# M14 core-level test: the Gerber viewer's module (core-harness/test/gerber-smoke.mjs, kicad-web-gerber) on a demo
# board's fabrication files and gerbview's own test files, against the pristine kicad-cli: `gerber info` (items,
# apertures, bounding box, copper area), `gerber convert png` (the same bytes), and `gerber diff` of two layers. The
# board it makes from the files is then read by kicad-cli too.
#
#   scripts/gerber/smoke.sh
# Output: build/gerber/ (oracle/: kicad-cli's; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/gerber
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
DEMO=$SRC/demos/tiny_tapeout/pcba/gerber/v0p9p4
QA=$SRC/qa/data/gerbview
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
rm -rf "$OUT"
mkdir -p "$OUT/oracle" "$OUT/cfg"
export LC_ALL=C TZ=UTC

cli() {
  in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
    "LD_LIBRARY_PATH=$ORACLE/lib" "KICAD_CONFIG_HOME=$OUT/cfg" "$ORACLE/bin/kicad-cli" "$@"
}

log "kicad-cli's numbers and pictures"
for f in "$DEMO"/*.gbr "$DEMO"/*.drl "$QA"/*.gbr "$QA"/excellon/repeat_holes.drl; do
  name=$(basename "$f")
  cli gerber info --format json --area "$f" 2>>"$OUT/log.txt" | sed -n '/^{/,/^}/p' >"$OUT/oracle/$name.json" || true
  [ -s "$OUT/oracle/$name.json" ] || rm -f "$OUT/oracle/$name.json"
  cli gerber convert png --dpi 200 -o "$OUT/oracle/$name.png" "$f" >>"$OUT/log.txt" 2>&1 || true
done
cli gerber diff --format json -o "$OUT/oracle/diff.json" "$DEMO/tinytapeout-demo-In1_Cu.gbr" "$DEMO/tinytapeout-demo-In2_Cu.gbr" \
  >>"$OUT/log.txt" 2>&1 || true

status=0
in_image emsdk node "$ROOT/core-harness/test/gerber-smoke.mjs" "$BUILD/wasm/kicad/extra/core-harness/kicad-web-gerber.mjs" "$SRC" \
  "$OUT/oracle" 2>"$OUT/smoke.txt" || status=1
grep -E "^(ok|FAIL) " "$OUT/smoke.txt" | tee "$OUT/summary.txt" || tail -20 "$OUT/smoke.txt"

if cli pcb export stats --format json -o "$OUT/made.json" "$OUT/oracle/made.kicad_pcb" >>"$OUT/log.txt" 2>&1; then
  echo "ok   kicad-cli reads the board made from the files" | tee -a "$OUT/summary.txt"
else
  echo "FAIL kicad-cli reads the board made from the files" | tee -a "$OUT/summary.txt"
  status=1
fi
exit "$status"
