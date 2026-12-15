#!/usr/bin/env bash
# M11 a5 core-level test: dragging a placed generator's handles (point_edit.h on generators, KiCad patch 0121).
#  1. scripts/project-sync/smoke.sh with scripts/generator-edit/steps.json on three copies of the
#     kit-dev-coldfire-xilinx_5213 demo, native and wasm: a tuning pattern placed, its end and amplitude handles
#     dragged, a drag cancelled; a via stitch area placed and its outline's corner dragged, undone; every edit is an
#     op group that converges on every copy, native == wasm.
#  2. KiCad reading the result: the pristine kicad-cli's own save (`pcb upgrade --force`) of the final board is
#     ours (ids aside), and differs from the original.
#
#   scripts/generator-edit/smoke.sh [demos/<dir>/<name>.kicad_pcb ...]
# Output: build/generator-edit/ (sync/: the project-sync smoke's files; resave/; summary.txt)
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

OUT=$BUILD/generator-edit
ORACLE=$BUILD/native/oracle-install
SRC=$BUILD/src/kicad
[ -x "$ORACLE/bin/kicad-cli" ] || die "missing $ORACLE/bin/kicad-cli (scripts/build-native.sh oracle)"
rm -rf "$OUT"
mkdir -p "$OUT/resave"
export LC_ALL=C TZ=UTC

projects=("$@")
[ ${#projects[@]} -gt 0 ] || projects=(demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_pcb)

status=0
log "Generator handle steps (project-sync smoke)"
OUT=$OUT/sync STEPS=$ROOT/scripts/generator-edit/steps.json \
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
