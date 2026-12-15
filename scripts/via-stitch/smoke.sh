#!/usr/bin/env bash
# M11 a4 core-level test: via stitching (pcb_drawing.h's "viaStitch" tool and via_stitch.h, KiCad patches 0119 and 0120).
#  1. scripts/project-sync/smoke.sh with scripts/via-stitch/steps.json on three copies of the
#     kit-dev-coldfire-xilinx_5213 demo (GND fills on B.Cu and In1.Cu), native and wasm: Draw Via Stitch area's outline and its properties dialog (a GND stitch), the dialog on the placed
#     stitch (its layout), Exclude From Stitching, Clear Via Stitching Exclusions, a via fence (Guard mode) along a
#     track, a dialog cancelled, an undo; every edit is an op group that converges on every copy, native == wasm.
#  2. KiCad reading the result: the pristine kicad-cli's own save (`pcb upgrade --force`) of the final board is
#     ours (ids aside), and differs from the original.
#
#   scripts/via-stitch/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/via-stitch/ (sync/: the project-sync smoke's files; resave/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/via-stitch
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT/resave"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

status=0
log "Via stitching steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/via-stitch/steps.json \
  bash "$ROOT/scripts/project-sync/smoke.sh" "${projects[@]}" | tee "$OUT/summary.txt" || status=1

log "KiCad's own save of the final boards"
FONTS=$(bash "$ROOT/scripts/fonts.sh" | tail -1)
for p in "${projects[@]}"; do
  name=$(basename "$p" .kicad_pcb)
  ours=$OUT/sync/sync-native-$name.json.copy0.kicad_pcb
  mkdir -p "$OUT/resave/$name"
  cp "$ours" "$OUT/resave/$name/$name.kicad_pcb"
  in_image native env "KICAD_STOCK_DATA_HOME=$ORACLE/share/kicad" "FONTCONFIG_FILE=$FONTS/fonts.conf" \
    "LD_LIBRARY_PATH=$ORACLE/lib" "KICAD_CONFIG_HOME=$OUT/resave/cfg" \
    "$ORACLE/bin/kicad-cli" pcb upgrade --force "$OUT/resave/$name/$name.kicad_pcb" >/dev/null || status=1
  if cmp -s <(grep -v '(uuid ' "$ours") <(grep -v '(uuid ' "$OUT/resave/$name/$name.kicad_pcb"); then
    echo "  $name: kicad-cli's save is ours" | tee -a "$OUT/summary.txt"
  else
    echo "  $name: kicad-cli's save DIFFERS" | tee -a "$OUT/summary.txt"
    diff <(grep -v '(uuid ' "$ours") <(grep -v '(uuid ' "$OUT/resave/$name/$name.kicad_pcb") | head -20
    status=1
  fi
  if cmp -s "$ours" "$SRC/$p"; then
    echo "  $name: unchanged from the original" | tee -a "$OUT/summary.txt"
    status=1
  fi
done
exit "$status"
